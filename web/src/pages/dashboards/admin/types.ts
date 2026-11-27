export type AdminTab =
  | 'overview'
  | 'bookings'
  | 'services'
  | 'team'
  | 'availability'
  | 'payments'
  | 'settings'
  | 'audit';

export interface TenantAdminView {
  _id: string;
  name: string;
  slug: string;
  category: string;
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
  status: 'ACTIVE' | 'SUSPENDED';
  timezone: string;
  currency: string;
  bookingSettings: {
    slotStepMinutes: number;
    defaultHoldMinutes: number;
    minNoticeMinutes: number;
    maxAdvanceBookingDays: number;
    cancellationWindowMinutes: number;
  };
  paymentConfig: {
    enabledGateways: Array<'STRIPE' | 'RAZORPAY'>;
    defaultGateway: 'STRIPE' | 'RAZORPAY';
  };
  branding?: {
    supportEmail?: string;
    primaryColor?: string;
  };
}

export interface CurrencyRevenueMetric {
  currency: string;
  grossRevenueMinor: number;
  refundedAmountMinor: number;
  netRevenueMinor: number;
  capturedCount: number;
  refundCount: number;
}

export interface TenantAnalyticsOverview {
  tenantId: string;
  range: { fromUtc: string; toUtc: string };
  revenueByCurrency: CurrencyRevenueMetric[];
  bookingsByStatus: {
    total: number;
    PENDING_PAYMENT: number;
    CONFIRMED: number;
    CANCELLED: number;
    EXPIRED: number;
    PAYMENT_FAILED: number;
    REFUND_PENDING: number;
    REFUNDED: number;
  };
  topServices: Array<{
    serviceId: string;
    serviceName: string;
    currency: string;
    bookingCount: number;
    confirmedCount: number;
    revenueMinor: number;
  }>;
  topProviders: Array<{
    providerId: string;
    providerName: string;
    currency: string;
    bookingCount: number;
    confirmedCount: number;
    grossRevenueMinor: number;
    refundedAmountMinor: number;
    netRevenueMinor: number;
  }>;
  dailySeries: Array<{
    date: string;
    bookingsTotal: number;
    bookingsConfirmed: number;
    bookingsCancelled: number;
    bookingsExpired: number;
    revenueByCurrency: CurrencyRevenueMetric[];
  }>;
}

export interface ServiceItem {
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

export interface ProviderItem {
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

export interface TenantMemberItem {
  _id: string;
  tenantId: string;
  userId: string;
  role: 'TENANT_ADMIN' | 'PROVIDER' | 'CUSTOMER';
  status: 'ACTIVE' | 'INVITED' | 'SUSPENDED';
  joinedAt?: string | null;
  createdAt: string;
  user: {
    id: string;
    email: string;
    fullName: string;
    phone?: string;
    status: string;
  } | null;
}

export interface BookingItem {
  _id: string;
  tenantId?: string;
  bookingCode: string;
  providerId: string;
  serviceId: string;
  customerId?: string;
  status: string;
  serviceStartUtc: string;
  serviceEndUtc: string;
  providerTimezone?: string;
  tenantTimezone?: string;
  serviceSnapshot: {
    name: string;
    durationMinutes: number;
    beforeBufferMinutes?: number;
    afterBufferMinutes?: number;
    priceMinor: number;
    currency: string;
  };
  providerSnapshot: { displayName: string; userId?: string };
  customerSnapshot: { fullName: string; email: string };
  pricing: {
    subtotalMinor?: number;
    taxMinor?: number;
    totalMinor: number;
    refundedMinor: number;
    currency: string;
  };
  hold?: {
    expiresAt: string;
    expiredAt?: string;
    releasedAt?: string;
  };
  cancellation?: {
    cancelledAt?: string;
    cancelledByRole?: string;
    reason?: string;
    refundEligible?: boolean;
  };
  reconciliation?: {
    status: string;
    detectedAt?: string;
    resolvedAt?: string;
    notes?: string;
  };
  notes?: string;
  createdAt?: string;
}

export interface PaymentItem {
  _id: string;
  bookingId: string;
  providerId?: string;
  customerId?: string;
  gateway: 'STRIPE' | 'RAZORPAY';
  attemptNumber?: number;
  amountMinor: number;
  refundedAmountMinor: number;
  currency: string;
  status: string;
  reconciliationStatus: string;
  gatewayOrderId?: string;
  gatewayPaymentIntentId?: string;
  gatewayPaymentId?: string;
  gatewayRefundId?: string;
  failureCode?: string;
  failureReason?: string;
  authorizedAt?: string;
  capturedAt?: string;
  refundInitiatedAt?: string;
  refundedAt?: string;
  createdAt: string;
}

export interface AuditLogItem {
  _id: string;
  tenantId: string | null;
  actorUserId: string | null;
  actorRole: string;
  action: string;
  resourceType: string;
  resourceId: string;
  correlationId?: string;
  metadata?: Record<string, unknown>;
  createdAt: string;
}

export interface ReconciliationAlertEvent {
  tenantId: string;
  bookingId: string;
  paymentId?: string;
  reconciliationStatus: string;
  message: string;
  detectedAt: string;
}

export const TENANT_CATEGORIES = [
  { value: 'CLINIC', label: 'Clinic & Healthcare' },
  { value: 'MENTOR', label: 'Mentorship' },
  { value: 'COACHING', label: 'Coaching' },
  { value: 'FITNESS', label: 'Fitness & Training' },
  { value: 'BEAUTY_WELLNESS', label: 'Beauty & Wellness' },
  { value: 'OTHER', label: 'Other' },
];

export const BOOKING_STATUS_OPTIONS = [
  { value: '', label: 'All Statuses' },
  { value: 'PENDING_PAYMENT', label: 'Pending Payment' },
  { value: 'CONFIRMED', label: 'Confirmed' },
  { value: 'CANCELLED', label: 'Cancelled' },
  { value: 'EXPIRED', label: 'Expired' },
  { value: 'PAYMENT_FAILED', label: 'Payment Failed' },
  { value: 'REFUND_PENDING', label: 'Refund Pending' },
  { value: 'REFUNDED', label: 'Refunded' },
];

export const PAYMENT_STATUS_OPTIONS = [
  { value: '', label: 'All Statuses' },
  { value: 'CREATED', label: 'Created' },
  { value: 'PENDING', label: 'Pending' },
  { value: 'AUTHORIZED', label: 'Authorized' },
  { value: 'CAPTURED', label: 'Captured' },
  { value: 'FAILED', label: 'Failed' },
  { value: 'REFUND_PENDING', label: 'Refund Pending' },
  { value: 'REFUNDED', label: 'Refunded' },
];

export const AUDIT_RESOURCE_TYPE_OPTIONS = [
  { value: '', label: 'All Resource Types' },
  { value: 'Tenant', label: 'Tenant' },
  { value: 'TenantMembership', label: 'TenantMembership' },
  { value: 'Service', label: 'Service' },
  { value: 'ProviderProfile', label: 'ProviderProfile' },
  { value: 'AvailabilityRule', label: 'AvailabilityRule' },
  { value: 'AvailabilityException', label: 'AvailabilityException' },
  { value: 'Booking', label: 'Booking' },
  { value: 'Payment', label: 'Payment' },
  { value: 'WebhookEvent', label: 'WebhookEvent' },
];
