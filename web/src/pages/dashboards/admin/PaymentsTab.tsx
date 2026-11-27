import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CreditCard, Download, Eye, RotateCcw } from 'lucide-react';
import { useState } from 'react';
import { ConfirmDialog, type ConfirmDialogPayload } from '../../../components/ConfirmDialog';
import { useToast } from '../../../components/Toast';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Drawer,
  EmptyState,
  ResponsiveTableWrapper,
  Select,
  Skeleton,
  formatMoney,
} from '../../../components/Ui';
import { apiFetch, apiFetchPaginated } from '../../../lib/api';
import { downloadCsv, formatDateTimeInZone } from '../../../lib/format';
import {
  PAYMENT_STATUS_OPTIONS,
  type BookingItem,
  type PaymentItem,
} from './types';
import { getErrorMessage, newIdempotencyKey, statusBadgeVariant } from './utils';

interface PaymentsTabProps {
  tenantId: string;
  tenantSlug: string;
  tenantTimezone: string;
}

export function PaymentsTab({ tenantId, tenantSlug, tenantTimezone }: PaymentsTabProps) {
  const queryClient = useQueryClient();
  const toast = useToast();

  const [statusFilter, setStatusFilter] = useState('');
  const [gatewayFilter, setGatewayFilter] = useState('');
  const [reconFilter, setReconFilter] = useState('');
  const [page, setPage] = useState(1);

  const [detailPayment, setDetailPayment] = useState<PaymentItem | null>(null);
  const [refundingPayment, setRefundingPayment] = useState<PaymentItem | null>(null);
  const [resolvingBooking, setResolvingBooking] = useState<BookingItem | null>(null);
  const [mutatingId, setMutatingId] = useState<string | null>(null);

  const paymentsQuery = useQuery({
    queryKey: [
      'admin',
      tenantId,
      'payments',
      statusFilter,
      gatewayFilter,
      reconFilter,
      page,
    ],
    enabled: Boolean(tenantId),
    queryFn: () => {
      const params = new URLSearchParams({ page: String(page), limit: '20' });
      if (statusFilter) params.set('status', statusFilter);
      if (gatewayFilter) params.set('gateway', gatewayFilter);
      if (reconFilter) params.set('reconciliationStatus', reconFilter);
      return apiFetchPaginated<PaymentItem>(
        `/api/v1/tenants/${tenantId}/payments?${params.toString()}`,
      );
    },
  });

  const reconciliationsQuery = useQuery({
    queryKey: ['admin', tenantId, 'reconciliations'],
    enabled: Boolean(tenantId),
    queryFn: () =>
      apiFetchPaginated<BookingItem>(`/api/v1/tenants/${tenantId}/reconciliations?limit=50`),
  });

  const refundMutation = useMutation({
    mutationFn: ({ paymentId, reason }: { paymentId: string; reason: string }) => {
      setMutatingId(paymentId);
      return apiFetch(`/api/v1/tenants/${tenantId}/payments/${paymentId}/refund`, {
        method: 'POST',
        idempotencyKey: newIdempotencyKey('refund'),
        body: { reason },
      });
    },
    onSuccess: () => {
      setRefundingPayment(null);
      toast.success('Full refund initiated.');
      void queryClient.invalidateQueries({ queryKey: ['admin', tenantId] });
    },
    onError: (err) => toast.error(getErrorMessage(err), 'Refund failed'),
    onSettled: () => setMutatingId(null),
  });

  const resolveReconMutation = useMutation({
    mutationFn: ({
      bookingId,
      resolutionNotes,
    }: {
      bookingId: string;
      resolutionNotes: string;
    }) => {
      setMutatingId(bookingId);
      return apiFetch(`/api/v1/tenants/${tenantId}/reconciliations/${bookingId}/resolve`, {
        method: 'POST',
        body: { resolutionNotes },
      });
    },
    onSuccess: () => {
      setResolvingBooking(null);
      toast.success('Reconciliation incident marked resolved.');
      void queryClient.invalidateQueries({ queryKey: ['admin', tenantId] });
    },
    onError: (err) => toast.error(getErrorMessage(err), 'Failed to resolve reconciliation'),
    onSettled: () => setMutatingId(null),
  });

  const handleExportCsv = () => {
    const items = paymentsQuery.data?.data ?? [];
    downloadCsv(
      `${tenantSlug}-payments-page-${page}.csv`,
      [
        'Payment ID',
        'Booking ID',
        'Gateway',
        'Status',
        'Amount',
        'Refunded',
        'Currency',
        'Reconciliation',
        'Created At',
      ],
      items.map((p) => [
        p._id,
        p.bookingId,
        p.gateway,
        p.status,
        formatMoney(p.amountMinor, p.currency),
        formatMoney(p.refundedAmountMinor, p.currency),
        p.currency,
        p.reconciliationStatus,
        formatDateTimeInZone(p.createdAt, tenantTimezone),
      ]),
    );
  };

  const reconItems = reconciliationsQuery.data?.data ?? [];

  return (
    <div className="space-y-6">
      {/* Reconciliation Incidents */}
      {reconItems.length > 0 ? (
        <Card className="border-amber-200 bg-amber-50/20">
          <CardHeader>
            <div className="flex items-center gap-2 text-amber-900">
              <AlertTriangle className="h-5 w-5" aria-hidden="true" />
              <CardTitle>Reconciliation Incidents ({reconItems.length})</CardTitle>
            </div>
            <CardDescription>
              Late captures or expired-hold payments flagged for automated or manual review.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ResponsiveTableWrapper ariaLabel="Reconciliation incidents">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs uppercase text-slate-600">
                    <th className="px-4 py-2.5">Booking</th>
                    <th className="px-4 py-2.5">Customer</th>
                    <th className="px-4 py-2.5">Reconciliation</th>
                    <th className="px-4 py-2.5">Notes</th>
                    <th className="px-4 py-2.5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {reconItems.map((b) => {
                    const rowBusy = mutatingId === b._id;
                    return (
                      <tr key={b._id}>
                        <td className="px-4 py-2.5 font-mono text-xs font-semibold text-slate-900">
                          {b.bookingCode}
                        </td>
                        <td className="px-4 py-2.5 text-xs">
                          <p className="font-medium text-slate-900">
                            {b.customerSnapshot.fullName}
                          </p>
                          <p className="text-slate-600">{b.customerSnapshot.email}</p>
                        </td>
                        <td className="px-4 py-2.5">
                          <Badge
                            variant={statusBadgeVariant(b.reconciliation?.status ?? 'NONE')}
                          >
                            {b.reconciliation?.status}
                          </Badge>
                        </td>
                        <td className="px-4 py-2.5 text-xs text-slate-600">
                          {b.reconciliation?.notes ?? '—'}
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          {b.reconciliation?.status === 'MANUAL_ACTION_REQUIRED' ? (
                            <Button
                              size="sm"
                              variant="secondary"
                              loading={rowBusy && resolveReconMutation.isPending}
                              disabled={rowBusy}
                              onClick={() => setResolvingBooking(b)}
                            >
                              Resolve
                            </Button>
                          ) : (
                            <span className="text-xs text-slate-500">—</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </ResponsiveTableWrapper>
          </CardContent>
        </Card>
      ) : null}

      {/* Payments Ledger */}
      <Card>
        <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle>Payments Ledger</CardTitle>
            <CardDescription>
              Inspect payment attempts, gateway references, and issue full idempotent refunds.
            </CardDescription>
          </div>
          <Button
            variant="secondary"
            size="sm"
            disabled={(paymentsQuery.data?.data.length ?? 0) === 0}
            onClick={handleExportCsv}
          >
            <Download className="h-4 w-4" aria-hidden="true" />
            Export CSV
          </Button>
        </CardHeader>

        <CardContent className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <Select
              label="Payment Status"
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                setPage(1);
              }}
              options={PAYMENT_STATUS_OPTIONS}
            />
            <Select
              label="Gateway"
              value={gatewayFilter}
              onChange={(e) => {
                setGatewayFilter(e.target.value);
                setPage(1);
              }}
              options={[
                { value: '', label: 'All Gateways' },
                { value: 'STRIPE', label: 'Stripe' },
                { value: 'RAZORPAY', label: 'Razorpay' },
              ]}
            />
            <Select
              label="Reconciliation"
              value={reconFilter}
              onChange={(e) => {
                setReconFilter(e.target.value);
                setPage(1);
              }}
              options={[
                { value: '', label: 'All Reconciliation States' },
                { value: 'NONE', label: 'None' },
                { value: 'LATE_CAPTURE_REFUND_PENDING', label: 'Late Capture Refund Pending' },
                { value: 'LATE_CAPTURE_REFUNDED', label: 'Late Capture Refunded' },
                { value: 'MANUAL_REVIEW_REQUIRED', label: 'Manual Review Required' },
              ]}
            />
          </div>

          {paymentsQuery.isLoading ? (
            <div className="space-y-2.5">
              {Array.from({ length: 5 }).map((_, i) => (
                <Skeleton key={i} className="h-14 w-full rounded-lg" />
              ))}
            </div>
          ) : paymentsQuery.error ? (
            <Alert variant="error">{getErrorMessage(paymentsQuery.error)}</Alert>
          ) : (paymentsQuery.data?.data.length ?? 0) === 0 ? (
            <EmptyState
              icon={<CreditCard className="h-5 w-5" />}
              title="No payments found"
              description="Payments appear here once customers begin checkout."
            />
          ) : (
            <>
              <ResponsiveTableWrapper ariaLabel="Payments ledger">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/70 text-xs uppercase text-slate-600">
                      <th className="px-4 py-3">Date</th>
                      <th className="px-4 py-3">Gateway</th>
                      <th className="px-4 py-3 text-right">Amount</th>
                      <th className="px-4 py-3 text-right">Refunded</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {paymentsQuery.data?.data.map((p) => {
                      const rowBusy = mutatingId === p._id;
                      return (
                        <tr key={p._id} className="hover:bg-slate-50/60">
                          <td className="px-4 py-3 text-xs text-slate-700 tabular-nums">
                            {formatDateTimeInZone(p.createdAt, tenantTimezone)}
                          </td>
                          <td className="px-4 py-3">
                            <Badge variant="neutral">{p.gateway}</Badge>
                          </td>
                          <td className="px-4 py-3 text-right font-semibold text-slate-900 tabular-nums">
                            {formatMoney(p.amountMinor, p.currency)}
                          </td>
                          <td className="px-4 py-3 text-right text-xs text-slate-600 tabular-nums">
                            {p.refundedAmountMinor > 0
                              ? formatMoney(p.refundedAmountMinor, p.currency)
                              : '—'}
                          </td>
                          <td className="px-4 py-3">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Badge variant={statusBadgeVariant(p.status)}>{p.status}</Badge>
                              {p.reconciliationStatus !== 'NONE' ? (
                                <Badge variant={statusBadgeVariant(p.reconciliationStatus)}>
                                  {p.reconciliationStatus}
                                </Badge>
                              ) : null}
                            </div>
                          </td>
                          <td className="px-4 py-3">
                            <div className="flex justify-end gap-1.5">
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => setDetailPayment(p)}
                              >
                                <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                                Details
                              </Button>
                              {p.status === 'CAPTURED' ? (
                                <Button
                                  variant="secondary"
                                  size="sm"
                                  loading={rowBusy && refundMutation.isPending}
                                  disabled={rowBusy}
                                  onClick={() => setRefundingPayment(p)}
                                >
                                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                                  Full Refund
                                </Button>
                              ) : null}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </ResponsiveTableWrapper>

              {paymentsQuery.data && paymentsQuery.data.meta.totalPages > 1 ? (
                <div className="flex items-center justify-between text-xs text-slate-600">
                  <span>
                    Page {paymentsQuery.data.meta.page} of {paymentsQuery.data.meta.totalPages} (
                    {paymentsQuery.data.meta.total} total)
                  </span>
                  <div className="flex gap-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={page <= 1}
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                    >
                      Previous
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={page >= paymentsQuery.data.meta.totalPages}
                      onClick={() => setPage((p) => p + 1)}
                    >
                      Next
                    </Button>
                  </div>
                </div>
              ) : null}
            </>
          )}
        </CardContent>
      </Card>

      {/* Payment Detail Drawer */}
      <Drawer
        open={Boolean(detailPayment)}
        onClose={() => setDetailPayment(null)}
        title="Payment Details"
        description={detailPayment ? `Payment ${detailPayment._id}` : undefined}
        size="md"
      >
        {detailPayment ? (
          <div className="space-y-4 text-sm">
            <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-slate-50/70 p-4">
              <div>
                <p className="text-xs text-slate-500">Captured / Order Amount</p>
                <p className="font-display text-xl font-bold text-slate-900 tabular-nums">
                  {formatMoney(detailPayment.amountMinor, detailPayment.currency)}
                </p>
              </div>
              <div className="flex gap-1.5">
                <Badge variant={statusBadgeVariant(detailPayment.status)}>
                  {detailPayment.status}
                </Badge>
                <Badge variant="neutral">{detailPayment.gateway}</Badge>
              </div>
            </div>

            <dl className="grid grid-cols-2 gap-3 rounded-xl border border-slate-200 p-4 text-xs">
              <div>
                <dt className="text-slate-500">Booking ID</dt>
                <dd className="mt-0.5 font-mono text-slate-900 break-all">
                  {detailPayment.bookingId}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Attempt #</dt>
                <dd className="mt-0.5 font-medium text-slate-900 tabular-nums">
                  {detailPayment.attemptNumber ?? 1}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Refunded Amount</dt>
                <dd className="mt-0.5 font-medium text-slate-900 tabular-nums">
                  {formatMoney(detailPayment.refundedAmountMinor, detailPayment.currency)}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Reconciliation Status</dt>
                <dd className="mt-0.5 font-medium text-slate-900">
                  {detailPayment.reconciliationStatus}
                </dd>
              </div>
              {detailPayment.gatewayPaymentIntentId ? (
                <div className="col-span-2">
                  <dt className="text-slate-500">Gateway Payment Intent ID</dt>
                  <dd className="mt-0.5 font-mono text-slate-900 break-all">
                    {detailPayment.gatewayPaymentIntentId}
                  </dd>
                </div>
              ) : null}
              {detailPayment.gatewayOrderId ? (
                <div className="col-span-2">
                  <dt className="text-slate-500">Gateway Order ID</dt>
                  <dd className="mt-0.5 font-mono text-slate-900 break-all">
                    {detailPayment.gatewayOrderId}
                  </dd>
                </div>
              ) : null}
              {detailPayment.gatewayPaymentId ? (
                <div className="col-span-2">
                  <dt className="text-slate-500">Gateway Payment ID</dt>
                  <dd className="mt-0.5 font-mono text-slate-900 break-all">
                    {detailPayment.gatewayPaymentId}
                  </dd>
                </div>
              ) : null}
              {detailPayment.gatewayRefundId ? (
                <div className="col-span-2">
                  <dt className="text-slate-500">Gateway Refund ID</dt>
                  <dd className="mt-0.5 font-mono text-slate-900 break-all">
                    {detailPayment.gatewayRefundId}
                  </dd>
                </div>
              ) : null}
              {detailPayment.failureReason ? (
                <div className="col-span-2">
                  <dt className="text-rose-700">Failure Reason</dt>
                  <dd className="mt-0.5 text-rose-800">
                    {detailPayment.failureCode ? `[${detailPayment.failureCode}] ` : ''}
                    {detailPayment.failureReason}
                  </dd>
                </div>
              ) : null}
            </dl>

            {detailPayment.status === 'CAPTURED' ? (
              <div className="flex justify-end">
                <Button
                  variant="danger"
                  size="sm"
                  onClick={() => {
                    const target = detailPayment;
                    setDetailPayment(null);
                    setRefundingPayment(target);
                  }}
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  Initiate Full Refund
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}
      </Drawer>

      {/* Manual Full Refund ConfirmDialog */}
      <ConfirmDialog
        open={Boolean(refundingPayment)}
        onClose={() => setRefundingPayment(null)}
        onConfirm={(payload: ConfirmDialogPayload) => {
          if (refundingPayment) {
            refundMutation.mutate({
              paymentId: refundingPayment._id,
              reason: payload.reason,
            });
          }
        }}
        loading={refundMutation.isPending}
        title="Initiate full refund?"
        description={
          refundingPayment
            ? `Refund ${formatMoney(
                refundingPayment.amountMinor,
                refundingPayment.currency,
              )} back to the customer via ${refundingPayment.gateway}?`
            : undefined
        }
        confirmLabel="Issue Full Refund"
        variant="danger"
        showReason
        reasonLabel="Refund Reason"
        reasonPlaceholder="e.g. Service unable to proceed, customer requested refund"
        reasonRequired
      />

      {/* Resolve Reconciliation ConfirmDialog */}
      <ConfirmDialog
        open={Boolean(resolvingBooking)}
        onClose={() => setResolvingBooking(null)}
        onConfirm={(payload: ConfirmDialogPayload) => {
          if (resolvingBooking) {
            resolveReconMutation.mutate({
              bookingId: resolvingBooking._id,
              resolutionNotes: payload.reason,
            });
          }
        }}
        loading={resolveReconMutation.isPending}
        title={
          resolvingBooking
            ? `Resolve reconciliation for ${resolvingBooking.bookingCode}?`
            : 'Resolve reconciliation?'
        }
        description="Record resolution notes after verifying the payment/refund state in your payment gateway dashboard."
        confirmLabel="Mark Resolved"
        variant="primary"
        showReason
        reasonLabel="Resolution Notes"
        reasonPlaceholder="Verified refund completed in Stripe dashboard..."
        reasonRequired
      />
    </div>
  );
}
