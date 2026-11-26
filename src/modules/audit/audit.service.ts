import { type ClientSession, Types } from 'mongoose';
import { trusted } from '../../core/db';
import { ValidationError } from '../../core/errors';
import {
  type AuditActorRole,
  type AuditLogDocument,
  AuditLogModel,
  type AuditResourceType,
} from './audit-log.model';

const SENSITIVE_METADATA_KEYS = new Set([
  'password',
  'passwordhash',
  'token',
  'refreshtoken',
  'tokenhash',
  'secret',
  'clientsecret',
  'apikey',
  'card',
  'pan',
  'cvv',
  'authorization',
  'cookie',
  'x-csrf-token',
  'stripe-signature',
  'x-razorpay-signature',
]);

const MAX_METADATA_BYTES = 4096;

function redactValue(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) {
    return value;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (value instanceof Types.ObjectId) {
    return value.toString();
  }
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (depth >= 4) {
    return '[TRUNCATED_DEPTH]';
  }
  if (Array.isArray(value)) {
    return value.slice(0, 25).map((item) => redactValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_METADATA_KEYS.has(k.toLowerCase())) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactValue(v, depth + 1);
      }
    }
    return out;
  }
  if (typeof value === 'bigint' || typeof value === 'symbol') {
    return value.toString();
  }
  return '[UNSERIALIZABLE]';
}

export function sanitizeAuditMetadata(
  metadata?: Record<string, unknown>,
): Record<string, unknown> | undefined {
  if (!metadata) {
    return undefined;
  }

  const sanitized = redactValue(metadata) as Record<string, unknown>;
  const serialized = JSON.stringify(sanitized);
  if (Buffer.byteLength(serialized, 'utf8') <= MAX_METADATA_BYTES) {
    return sanitized;
  }

  // Fit within 4 KB Atlas M0 budget while keeping audit correlation intact
  const trimmed: Record<string, unknown> = {
    _truncated: true,
    _originalBytes: Buffer.byteLength(serialized, 'utf8'),
  };
  for (const [key, val] of Object.entries(sanitized)) {
    const candidate = { ...trimmed, [key]: val };
    if (Buffer.byteLength(JSON.stringify(candidate), 'utf8') <= MAX_METADATA_BYTES) {
      trimmed[key] = val;
    } else {
      break;
    }
  }
  return trimmed;
}

export interface RecordAuditInput {
  tenantId?: Types.ObjectId | string | null;
  actorUserId?: Types.ObjectId | string | null;
  actorRole: AuditActorRole;
  action: string;
  resourceType: AuditResourceType;
  resourceId: Types.ObjectId | string;
  correlationId?: string;
  metadata?: Record<string, unknown>;
}

function toOptionalObjectId(value?: Types.ObjectId | string | null): Types.ObjectId | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (value instanceof Types.ObjectId) {
    return value;
  }
  if (!Types.ObjectId.isValid(value)) {
    throw new ValidationError(`Invalid ObjectId in audit log payload: ${value}`);
  }
  return new Types.ObjectId(value);
}

export async function recordAudit(
  input: RecordAuditInput,
  session?: ClientSession,
): Promise<AuditLogDocument> {
  const payload = {
    tenantId: toOptionalObjectId(input.tenantId),
    actorUserId: toOptionalObjectId(input.actorUserId),
    actorRole: input.actorRole,
    action: input.action.trim().toUpperCase(),
    resourceType: input.resourceType,
    resourceId:
      input.resourceId instanceof Types.ObjectId
        ? input.resourceId.toString()
        : input.resourceId.trim(),
    ...(input.correlationId ? { correlationId: input.correlationId } : {}),
    ...(input.metadata ? { metadata: sanitizeAuditMetadata(input.metadata) } : {}),
  };

  const docs = await AuditLogModel.create([payload], session ? { session } : undefined);
  return docs[0]!;
}

export interface AuditLogFilters {
  resourceType?: AuditResourceType;
  resourceId?: string;
  action?: string;
  actorUserId?: Types.ObjectId | string;
  fromUtc?: Date;
  toUtc?: Date;
}

export interface AuditLogPagination {
  page: number;
  limit: number;
}

export interface PaginatedAuditLogsResult {
  items: Array<{
    _id: Types.ObjectId;
    tenantId: Types.ObjectId | null;
    actorUserId: Types.ObjectId | null;
    actorRole: AuditActorRole;
    action: string;
    resourceType: AuditResourceType;
    resourceId: string;
    correlationId?: string;
    metadata?: Record<string, unknown>;
    createdAt: Date;
  }>;
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export async function listTenantAuditLogs(
  tenantId: Types.ObjectId,
  filters: AuditLogFilters = {},
  pagination: AuditLogPagination = { page: 1, limit: 20 },
): Promise<PaginatedAuditLogsResult> {
  if (!(tenantId instanceof Types.ObjectId)) {
    throw new ValidationError('tenantId must be a valid ObjectId');
  }

  const page = Math.max(1, Math.floor(pagination.page));
  const limit = Math.min(100, Math.max(1, Math.floor(pagination.limit)));
  const skip = (page - 1) * limit;

  const query: Record<string, unknown> = { tenantId };
  if (filters.resourceType) {
    query.resourceType = filters.resourceType;
  }
  if (filters.resourceId) {
    query.resourceId = filters.resourceId.trim();
  }
  if (filters.action) {
    query.action = filters.action.trim().toUpperCase();
  }
  if (filters.actorUserId) {
    query.actorUserId = toOptionalObjectId(filters.actorUserId);
  }
  if (filters.fromUtc || filters.toUtc) {
    const createdAtFilter: Record<string, Date> = {};
    if (filters.fromUtc) {
      createdAtFilter.$gte = filters.fromUtc;
    }
    if (filters.toUtc) {
      createdAtFilter.$lt = filters.toUtc;
    }
    query.createdAt = trusted(createdAtFilter);
  }

  const [items, total] = await Promise.all([
    AuditLogModel.find(query).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit).lean(),
    AuditLogModel.countDocuments(query),
  ]);

  return {
    items,
    total,
    page,
    limit,
    totalPages: Math.ceil(total / limit),
  };
}
