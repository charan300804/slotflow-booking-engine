import type http from 'node:http';
import { Types } from 'mongoose';
import { type DefaultEventsMap, Server as SocketIOServer, type Socket } from 'socket.io';
import { z } from 'zod';
import { env } from '../../core/env';
import { logger } from '../../core/logger';
import { type DomainEventMap, postCommitBus } from '../../core/post-commit-bus';
import { ProviderProfileModel } from '../catalog/provider-profile.model';
import { type AuthContext, verifyAccessTokenForSocket } from '../identity/auth.middleware';
import { TenantMembershipModel } from '../tenants/tenant-membership.model';
import { TenantModel } from '../tenants/tenant.model';

export interface RealtimeServerHandle {
  io: SocketIOServer;
  close: () => Promise<void>;
}

export interface RoomSubscriptionAck {
  ok: boolean;
  room?: string;
  error?: 'UNAUTHORIZED' | 'FORBIDDEN' | 'INVALID_INPUT' | 'NOT_FOUND' | 'INTERNAL_ERROR';
}

type AckCallback = (res: RoomSubscriptionAck) => void;

interface AuthedSocketData {
  user?: AuthContext;
}

const objectIdStringSchema = z
  .string()
  .trim()
  .refine((val) => Types.ObjectId.isValid(val), 'Invalid ObjectId');

const slotsSubscribeSchema = z.object({
  tenantId: objectIdStringSchema,
  providerId: objectIdStringSchema,
});

const customerSubscribeSchema = z.object({
  tenantId: objectIdStringSchema,
  customerId: objectIdStringSchema.optional(),
});

const providerSubscribeSchema = z.object({
  tenantId: objectIdStringSchema,
  providerId: objectIdStringSchema,
});

const adminSubscribeSchema = z.object({
  tenantId: objectIdStringSchema,
});

export function getSlotsRoom(tenantId: string, providerId: string): string {
  return `tenant:${tenantId}:provider:${providerId}:slots`;
}

export function getCustomerRoom(tenantId: string, customerId: string): string {
  return `tenant:${tenantId}:customer:${customerId}`;
}

export function getProviderRoom(tenantId: string, providerId: string): string {
  return `tenant:${tenantId}:provider:${providerId}`;
}

export function getAdminRoom(tenantId: string): string {
  return `tenant:${tenantId}:admin`;
}

function sendAck(ack: unknown, result: RoomSubscriptionAck): void {
  if (typeof ack === 'function') {
    (ack as AckCallback)(result);
  }
}

async function isTenantActive(tenantId: string): Promise<boolean> {
  const tenant = await TenantModel.findOne({ _id: tenantId, status: 'ACTIVE' })
    .select('_id')
    .lean();
  return Boolean(tenant);
}

function registerAsyncHandler(
  socket: Socket<DefaultEventsMap, DefaultEventsMap, DefaultEventsMap, AuthedSocketData>,
  event: string,
  handler: (payload: unknown, ack: unknown) => Promise<void>,
): void {
  socket.on(event, (payload: unknown, ack: unknown) => {
    handler(payload, ack).catch((err: unknown) => {
      logger.error({ err, event, socketId: socket.id }, 'Unhandled Socket.IO event handler error');
      sendAck(ack, { ok: false, error: 'INTERNAL_ERROR' });
    });
  });
}

export function attachRealtimeServer(httpServer: http.Server): RealtimeServerHandle {
  const io = new SocketIOServer<
    DefaultEventsMap,
    DefaultEventsMap,
    DefaultEventsMap,
    AuthedSocketData
  >(httpServer, {
    cors: {
      origin: env.CORS_ORIGINS,
      credentials: true,
    },
    transports: ['websocket', 'polling'],
  });

  // Handshake JWT authentication — reject unauthenticated, expired, wrong-secret, or revoked tokens.
  io.use((socket, next) => {
    const rawToken: unknown = socket.handshake.auth?.token;
    if (typeof rawToken !== 'string' || rawToken.trim().length === 0) {
      next(new Error('UNAUTHORIZED'));
      return;
    }

    verifyAccessTokenForSocket(rawToken)
      .then((auth) => {
        socket.data.user = auth;
        next();
      })
      .catch(() => {
        next(new Error('UNAUTHORIZED'));
      });
  });

  io.on('connection', (socket) => {
    const getAuthedUser = (): AuthContext | null => socket.data.user ?? null;

    // 1. Public-to-tenant-member live availability slot room (zero PII)
    registerAsyncHandler(socket, 'subscribe:slots', async (payload, ack) => {
      const user = getAuthedUser();
      if (!user) {
        sendAck(ack, { ok: false, error: 'UNAUTHORIZED' });
        return;
      }

      const parsed = slotsSubscribeSchema.safeParse(payload);
      if (!parsed.success) {
        sendAck(ack, { ok: false, error: 'INVALID_INPUT' });
        return;
      }

      const { tenantId, providerId } = parsed.data;
      const [tenantActive, provider] = await Promise.all([
        isTenantActive(tenantId),
        ProviderProfileModel.findOne({ _id: providerId, tenantId, isActive: true })
          .select('_id')
          .lean(),
      ]);

      if (!tenantActive || !provider) {
        sendAck(ack, { ok: false, error: 'NOT_FOUND' });
        return;
      }

      const room = getSlotsRoom(tenantId, providerId);
      await socket.join(room);
      sendAck(ack, { ok: true, room });
    });

    registerAsyncHandler(socket, 'unsubscribe:slots', async (payload, ack) => {
      const parsed = slotsSubscribeSchema.safeParse(payload);
      if (!parsed.success) {
        sendAck(ack, { ok: false, error: 'INVALID_INPUT' });
        return;
      }

      const room = getSlotsRoom(parsed.data.tenantId, parsed.data.providerId);
      await socket.leave(room);
      sendAck(ack, { ok: true, room });
    });

    // 2. Customer private room (and alias subscribe:booking-updates)
    const handleCustomerSubscribe = async (payload: unknown, ack: unknown): Promise<void> => {
      const user = getAuthedUser();
      if (!user) {
        sendAck(ack, { ok: false, error: 'UNAUTHORIZED' });
        return;
      }

      const parsed = customerSubscribeSchema.safeParse(payload);
      if (!parsed.success) {
        sendAck(ack, { ok: false, error: 'INVALID_INPUT' });
        return;
      }

      const { tenantId } = parsed.data;
      const targetCustomerId = parsed.data.customerId ?? user.userId;
      if (targetCustomerId !== user.userId) {
        sendAck(ack, { ok: false, error: 'FORBIDDEN' });
        return;
      }

      const [tenantActive, membership] = await Promise.all([
        isTenantActive(tenantId),
        TenantMembershipModel.findOne({
          tenantId,
          userId: user.userId,
          status: 'ACTIVE',
        })
          .select('_id')
          .lean(),
      ]);

      if (!tenantActive || !membership) {
        sendAck(ack, { ok: false, error: 'FORBIDDEN' });
        return;
      }

      const room = getCustomerRoom(tenantId, targetCustomerId);
      await socket.join(room);
      sendAck(ack, { ok: true, room });
    };

    registerAsyncHandler(socket, 'subscribe:customer', handleCustomerSubscribe);
    registerAsyncHandler(socket, 'subscribe:booking-updates', handleCustomerSubscribe);

    registerAsyncHandler(socket, 'unsubscribe:customer', async (payload, ack) => {
      const user = getAuthedUser();
      if (!user) {
        sendAck(ack, { ok: false, error: 'UNAUTHORIZED' });
        return;
      }

      const parsed = customerSubscribeSchema.safeParse(payload);
      if (!parsed.success) {
        sendAck(ack, { ok: false, error: 'INVALID_INPUT' });
        return;
      }

      const targetCustomerId = parsed.data.customerId ?? user.userId;
      if (targetCustomerId !== user.userId) {
        sendAck(ack, { ok: false, error: 'FORBIDDEN' });
        return;
      }

      const room = getCustomerRoom(parsed.data.tenantId, targetCustomerId);
      await socket.leave(room);
      sendAck(ack, { ok: true, room });
    });

    // 3. Provider private schedule room
    registerAsyncHandler(socket, 'subscribe:provider', async (payload, ack) => {
      const user = getAuthedUser();
      if (!user) {
        sendAck(ack, { ok: false, error: 'UNAUTHORIZED' });
        return;
      }

      const parsed = providerSubscribeSchema.safeParse(payload);
      if (!parsed.success) {
        sendAck(ack, { ok: false, error: 'INVALID_INPUT' });
        return;
      }

      const { tenantId, providerId } = parsed.data;
      const [tenantActive, membership] = await Promise.all([
        isTenantActive(tenantId),
        TenantMembershipModel.findOne({
          tenantId,
          userId: user.userId,
          status: 'ACTIVE',
        })
          .select('role')
          .lean(),
      ]);

      if (!tenantActive || !membership) {
        sendAck(ack, { ok: false, error: 'FORBIDDEN' });
        return;
      }

      if (membership.role === 'TENANT_ADMIN') {
        const provider = await ProviderProfileModel.findOne({
          _id: providerId,
          tenantId,
          isActive: true,
        })
          .select('_id')
          .lean();
        if (!provider) {
          sendAck(ack, { ok: false, error: 'NOT_FOUND' });
          return;
        }
      } else if (membership.role === 'PROVIDER') {
        const provider = await ProviderProfileModel.findOne({
          _id: providerId,
          tenantId,
          userId: user.userId,
          isActive: true,
        })
          .select('_id')
          .lean();
        if (!provider) {
          sendAck(ack, { ok: false, error: 'FORBIDDEN' });
          return;
        }
      } else {
        sendAck(ack, { ok: false, error: 'FORBIDDEN' });
        return;
      }

      const room = getProviderRoom(tenantId, providerId);
      await socket.join(room);
      sendAck(ack, { ok: true, room });
    });

    registerAsyncHandler(socket, 'unsubscribe:provider', async (payload, ack) => {
      const parsed = providerSubscribeSchema.safeParse(payload);
      if (!parsed.success) {
        sendAck(ack, { ok: false, error: 'INVALID_INPUT' });
        return;
      }

      const room = getProviderRoom(parsed.data.tenantId, parsed.data.providerId);
      await socket.leave(room);
      sendAck(ack, { ok: true, room });
    });

    // 4. Tenant admin operational feed
    registerAsyncHandler(socket, 'subscribe:admin', async (payload, ack) => {
      const user = getAuthedUser();
      if (!user) {
        sendAck(ack, { ok: false, error: 'UNAUTHORIZED' });
        return;
      }

      const parsed = adminSubscribeSchema.safeParse(payload);
      if (!parsed.success) {
        sendAck(ack, { ok: false, error: 'INVALID_INPUT' });
        return;
      }

      const { tenantId } = parsed.data;
      const [tenantActive, membership] = await Promise.all([
        isTenantActive(tenantId),
        TenantMembershipModel.findOne({
          tenantId,
          userId: user.userId,
          role: 'TENANT_ADMIN',
          status: 'ACTIVE',
        })
          .select('_id')
          .lean(),
      ]);

      if (!tenantActive || !membership) {
        sendAck(ack, { ok: false, error: 'FORBIDDEN' });
        return;
      }

      const room = getAdminRoom(tenantId);
      await socket.join(room);
      sendAck(ack, { ok: true, room });
    });

    registerAsyncHandler(socket, 'unsubscribe:admin', async (payload, ack) => {
      const parsed = adminSubscribeSchema.safeParse(payload);
      if (!parsed.success) {
        sendAck(ack, { ok: false, error: 'INVALID_INPUT' });
        return;
      }

      const room = getAdminRoom(parsed.data.tenantId);
      await socket.leave(room);
      sendAck(ack, { ok: true, room });
    });
  });

  // Subscribe to post-commit domain events and fan out to authorized rooms.
  const unsubscribers: Array<() => void> = [
    postCommitBus.subscribe('slot:held', (payload: DomainEventMap['slot:held']) => {
      io.to(getSlotsRoom(payload.tenantId, payload.providerId)).emit('slot:held', {
        tenantId: payload.tenantId,
        providerId: payload.providerId,
        slotStartUtc: payload.slotStartUtc,
        expiresAt: payload.expiresAt,
      });
    }),

    postCommitBus.subscribe('slot:released', (payload: DomainEventMap['slot:released']) => {
      io.to(getSlotsRoom(payload.tenantId, payload.providerId)).emit('slot:released', {
        tenantId: payload.tenantId,
        providerId: payload.providerId,
        slotStartUtc: payload.slotStartUtc,
        ...(payload.reason ? { reason: payload.reason } : {}),
      });
    }),

    postCommitBus.subscribe('slot:unavailable', (payload: DomainEventMap['slot:unavailable']) => {
      io.to(getSlotsRoom(payload.tenantId, payload.providerId)).emit('slot:unavailable', {
        tenantId: payload.tenantId,
        providerId: payload.providerId,
        slotStartUtc: payload.slotStartUtc,
      });
    }),

    postCommitBus.subscribe('booking:created', (payload: DomainEventMap['booking:created']) => {
      io.to([
        getCustomerRoom(payload.tenantId, payload.customerId),
        getProviderRoom(payload.tenantId, payload.providerId),
        getAdminRoom(payload.tenantId),
      ]).emit('booking:created', payload);
    }),

    postCommitBus.subscribe('booking:confirmed', (payload: DomainEventMap['booking:confirmed']) => {
      io.to([
        getCustomerRoom(payload.tenantId, payload.customerId),
        getProviderRoom(payload.tenantId, payload.providerId),
        getAdminRoom(payload.tenantId),
      ]).emit('booking:confirmed', payload);
    }),

    postCommitBus.subscribe('booking:cancelled', (payload: DomainEventMap['booking:cancelled']) => {
      io.to([
        getCustomerRoom(payload.tenantId, payload.customerId),
        getProviderRoom(payload.tenantId, payload.providerId),
        getAdminRoom(payload.tenantId),
      ]).emit('booking:cancelled', payload);
    }),

    postCommitBus.subscribe('booking:expired', (payload: DomainEventMap['booking:expired']) => {
      io.to([
        getCustomerRoom(payload.tenantId, payload.customerId),
        getProviderRoom(payload.tenantId, payload.providerId),
        getAdminRoom(payload.tenantId),
      ]).emit('booking:expired', payload);
    }),

    postCommitBus.subscribe('payment:updated', (payload: DomainEventMap['payment:updated']) => {
      io.to([
        getCustomerRoom(payload.tenantId, payload.customerId),
        getAdminRoom(payload.tenantId),
      ]).emit('payment:updated', payload);
    }),

    postCommitBus.subscribe(
      'reconciliation:alert',
      (payload: DomainEventMap['reconciliation:alert']) => {
        io.to(getAdminRoom(payload.tenantId)).emit('reconciliation:alert', payload);
      },
    ),
  ];

  let closed = false;

  const close = async (): Promise<void> => {
    if (closed) {
      return;
    }
    closed = true;

    for (const unsubscribe of unsubscribers) {
      unsubscribe();
    }

    await new Promise<void>((resolve) => {
      void io.close(() => {
        resolve();
      });
    });
  };

  return { io, close };
}
