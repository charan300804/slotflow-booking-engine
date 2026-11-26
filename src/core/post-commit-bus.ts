import { EventEmitter } from 'node:events';

export type BookingStatusEvent =
  | 'PENDING_PAYMENT'
  | 'CONFIRMED'
  | 'CANCELLED'
  | 'EXPIRED'
  | 'PAYMENT_FAILED'
  | 'REFUND_PENDING'
  | 'REFUNDED';

export type PaymentStatusEvent =
  'CREATED' | 'PENDING' | 'AUTHORIZED' | 'CAPTURED' | 'FAILED' | 'REFUND_PENDING' | 'REFUNDED';

export interface DomainEventMap {
  'slot:held': {
    tenantId: string;
    providerId: string;
    slotStartUtc: string[];
    expiresAt: string;
  };
  'slot:released': {
    tenantId: string;
    providerId: string;
    slotStartUtc: string[];
    reason?: 'HOLD_EXPIRED' | 'CANCELLED' | 'PAYMENT_FAILED' | 'REFUNDED';
  };
  'slot:unavailable': {
    tenantId: string;
    providerId: string;
    slotStartUtc: string[];
  };
  'booking:created': {
    tenantId: string;
    bookingId: string;
    providerId: string;
    customerId: string;
    status: BookingStatusEvent;
    serviceStartUtc: string;
    holdExpiresAt: string;
  };
  'booking:confirmed': {
    tenantId: string;
    bookingId: string;
    providerId: string;
    customerId: string;
    status: BookingStatusEvent;
    serviceStartUtc: string;
    confirmedAt: string;
  };
  'booking:cancelled': {
    tenantId: string;
    bookingId: string;
    providerId: string;
    customerId: string;
    status: BookingStatusEvent;
    cancelledAt: string;
  };
  'booking:expired': {
    tenantId: string;
    bookingId: string;
    providerId: string;
    customerId: string;
    status: BookingStatusEvent;
    expiredAt: string;
  };
  'payment:updated': {
    tenantId: string;
    bookingId: string;
    paymentId: string;
    providerId: string;
    customerId: string;
    status: PaymentStatusEvent;
    amountMinor: number;
    currency: string;
    failureCode?: string;
    failureReason?: string;
  };
  'reconciliation:alert': {
    tenantId: string;
    bookingId: string;
    paymentId?: string;
    reconciliationStatus: string;
    message: string;
    detectedAt: string;
  };
  'email:wakeup': {
    outboxId?: string;
    reason?: string;
  };
}

export type DomainEventName = keyof DomainEventMap;
export type DomainEventHandler<K extends DomainEventName> = (
  payload: DomainEventMap[K],
) => void | Promise<void>;

export type DomainEventErrorHandler = (event: DomainEventName, err: unknown) => void;

export class PostCommitBus {
  private readonly emitter = new EventEmitter();
  private readonly listenerMap = new Map<unknown, (payload: unknown) => void>();
  private errorHandler: DomainEventErrorHandler | null = null;

  constructor() {
    this.emitter.setMaxListeners(50);
  }

  public setErrorHandler(handler: DomainEventErrorHandler | null): void {
    this.errorHandler = handler;
  }

  public publish<K extends DomainEventName>(event: K, payload: DomainEventMap[K]): void {
    this.emitter.emit(event, payload);
  }

  public subscribe<K extends DomainEventName>(
    event: K,
    handler: DomainEventHandler<K>,
  ): () => void {
    const wrapped = (payload: unknown): void => {
      try {
        const result = handler(payload as DomainEventMap[K]);
        if (result instanceof Promise) {
          result.catch((err: unknown) => {
            this.reportError(event, err);
          });
        }
      } catch (err) {
        this.reportError(event, err);
      }
    };

    this.listenerMap.set(handler, wrapped);
    this.emitter.on(event, wrapped);

    return () => {
      this.unsubscribe(event, handler);
    };
  }

  public unsubscribe<K extends DomainEventName>(event: K, handler: DomainEventHandler<K>): void {
    const wrapped = this.listenerMap.get(handler);
    if (wrapped) {
      this.emitter.off(event, wrapped);
      this.listenerMap.delete(handler);
    }
  }

  public removeAllListeners(event?: DomainEventName): void {
    if (event) {
      this.emitter.removeAllListeners(event);
    } else {
      this.emitter.removeAllListeners();
      this.listenerMap.clear();
    }
  }

  private reportError(event: DomainEventName, err: unknown): void {
    if (this.errorHandler) {
      this.errorHandler(event, err);
    }
  }
}

export const postCommitBus = new PostCommitBus();
