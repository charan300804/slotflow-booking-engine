export type TenantCategory =
  | 'CLINIC'
  | 'MENTOR'
  | 'COACHING'
  | 'FITNESS'
  | 'BEAUTY_WELLNESS'
  | 'OTHER';

export type PaymentGatewayName = 'STRIPE' | 'RAZORPAY';

export type BookingStatus =
  | 'PENDING_PAYMENT'
  | 'CONFIRMED'
  | 'CANCELLED'
  | 'EXPIRED'
  | 'PAYMENT_FAILED'
  | 'REFUND_PENDING'
  | 'REFUNDED';

export type PaymentStatus =
  | 'CREATED'
  | 'PENDING'
  | 'AUTHORIZED'
  | 'CAPTURED'
  | 'FAILED'
  | 'REFUND_PENDING'
  | 'REFUNDED';

export interface PublicTenantDto {
  _id: string;
  name: string;
  slug: string;
  category: TenantCategory;
  description?: string;
  logoUrl?: string;
  contact?: {
    email?: string;
    phone?: string;
  };
  address?: {
    line1?: string;
    city?: string;
    state?: string;
    country?: string;
    postalCode?: string;
  };
  timezone: string;
  currency: string;
  branding?: {
    supportEmail?: string;
    primaryColor?: string;
  };
  bookingSettings: {
    slotStepMinutes: 15;
    defaultHoldMinutes: number;
    minNoticeMinutes: number;
    maxAdvanceBookingDays: number;
    cancellationWindowMinutes: number;
  };
  enabledGateways: PaymentGatewayName[];
}

export interface PublicServiceDto {
  _id: string;
  tenantId: string;
  name: string;
  slug: string;
  description?: string;
  category?: string;
  durationMinutes: number;
  beforeBufferMinutes: number;
  afterBufferMinutes: number;
  priceMinor: number;
  currency: string;
  minNoticeMinutes?: number;
  maxAdvanceBookingDays?: number;
  isActive: boolean;
  displayOrder: number;
}

export interface PublicProviderDto {
  _id: string;
  tenantId: string;
  userId: string;
  displayName: string;
  slug: string;
  bio?: string;
  specialty?: string;
  timezone: string;
  serviceIds: string[];
  isActive: boolean;
}

export interface AvailableSlotDto {
  slotStartUtc: string;
  serviceEndUtc: string;
  localStartDisplay: string;
  localOffset: string;
}

export interface AvailabilityResponseDto {
  providerTimezone: string;
  slots: AvailableSlotDto[];
}

export interface BookingDto {
  _id: string;
  tenantId: string;
  bookingCode: string;
  providerId: string;
  serviceId: string;
  customerId: string;
  status: BookingStatus;
  serviceStartUtc: string;
  serviceEndUtc: string;
  providerTimezone: string;
  tenantTimezone: string;
  serviceSnapshot: {
    name: string;
    durationMinutes: number;
    beforeBufferMinutes: number;
    afterBufferMinutes: number;
    priceMinor: number;
    currency: string;
  };
  providerSnapshot: {
    displayName: string;
    userId: string;
  };
  customerSnapshot: {
    fullName: string;
    email: string;
  };
  pricing: {
    subtotalMinor: number;
    taxMinor: number;
    totalMinor: number;
    refundedMinor: number;
    currency: string;
  };
  hold: {
    expiresAt: string;
    expiredAt?: string;
    releasedAt?: string;
  };
  cancellation?: {
    cancelledAt?: string;
    reason?: string;
    refundEligible?: boolean;
  };
  notes?: string;
  createdAt: string;
  updatedAt: string;
}

export interface PaymentDto {
  _id: string;
  tenantId: string;
  bookingId: string;
  providerId: string;
  customerId: string;
  gateway: PaymentGatewayName;
  attemptNumber: number;
  amountMinor: number;
  refundedAmountMinor: number;
  currency: string;
  status: PaymentStatus;
  reconciliationStatus: string;
  gatewayOrderId?: string;
  gatewayPaymentIntentId?: string;
  gatewayPaymentId?: string;
  failureReason?: string;
  createdAt: string;
  updatedAt: string;
}

export interface PaymentSessionDto {
  gateway: PaymentGatewayName;
  gatewayOrderId?: string;
  gatewayPaymentIntentId?: string;
  clientPayload: Record<string, string | number>;
}

export const TENANT_CATEGORY_LABELS: Record<TenantCategory, string> = {
  CLINIC: 'Clinic',
  MENTOR: 'Mentor',
  COACHING: 'Coaching',
  FITNESS: 'Fitness',
  BEAUTY_WELLNESS: 'Beauty & Wellness',
  OTHER: 'Other',
};
