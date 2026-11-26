import type { ClientSession, Types } from 'mongoose';

export interface ActiveSlotClaimRecord {
  slotStartUtc: Date;
  status: 'HELD' | 'CONFIRMED';
  expiresAt?: Date | null;
}

export interface SlotClaimReaderPort {
  findActiveClaimsInRange(
    tenantId: Types.ObjectId,
    providerId: Types.ObjectId,
    rangeStartUtc: Date,
    rangeEndUtc: Date,
    session?: ClientSession,
  ): Promise<ActiveSlotClaimRecord[]>;
}

let registeredSlotClaimReaderPort: SlotClaimReaderPort | null = null;

export function setSlotClaimReaderPort(port: SlotClaimReaderPort | null): void {
  registeredSlotClaimReaderPort = port;
}

export function getSlotClaimReaderPort(): SlotClaimReaderPort | null {
  return registeredSlotClaimReaderPort;
}
