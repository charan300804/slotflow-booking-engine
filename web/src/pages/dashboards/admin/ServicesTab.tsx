import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Pencil, Plus, Scissors } from 'lucide-react';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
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
  Input,
  ResponsiveTableWrapper,
  Select,
  Skeleton,
  Textarea,
  formatMoney,
} from '../../../components/Ui';
import { apiFetch } from '../../../lib/api';
import type { ServiceItem } from './types';
import {
  decimalInputToMinor,
  getErrorMessage,
  isZeroDecimalCurrency,
  minorToDecimalInput,
  slugify,
} from './utils';

interface ServicesTabProps {
  tenantId: string;
  currency: string;
  services: ServiceItem[];
  isLoading: boolean;
}

interface ServiceFormState {
  name: string;
  slug: string;
  slugTouched: boolean;
  description: string;
  category: string;
  durationMinutes: string;
  beforeBufferMinutes: string;
  afterBufferMinutes: string;
  priceDecimal: string;
  minNoticeMinutes: string;
  maxAdvanceBookingDays: string;
  displayOrder: string;
  isActive: boolean;
}

function buildInitialForm(currency: string, existing?: ServiceItem | null): ServiceFormState {
  if (existing) {
    return {
      name: existing.name,
      slug: existing.slug,
      slugTouched: true,
      description: existing.description ?? '',
      category: existing.category ?? '',
      durationMinutes: String(existing.durationMinutes),
      beforeBufferMinutes: String(existing.beforeBufferMinutes),
      afterBufferMinutes: String(existing.afterBufferMinutes),
      priceDecimal: minorToDecimalInput(existing.priceMinor, existing.currency),
      minNoticeMinutes:
        existing.minNoticeMinutes !== undefined ? String(existing.minNoticeMinutes) : '',
      maxAdvanceBookingDays:
        existing.maxAdvanceBookingDays !== undefined
          ? String(existing.maxAdvanceBookingDays)
          : '',
      displayOrder: String(existing.displayOrder ?? 0),
      isActive: existing.isActive,
    };
  }
  return {
    name: '',
    slug: '',
    slugTouched: false,
    description: '',
    category: '',
    durationMinutes: '30',
    beforeBufferMinutes: '0',
    afterBufferMinutes: '0',
    priceDecimal: isZeroDecimalCurrency(currency) ? '5000' : '50.00',
    minNoticeMinutes: '',
    maxAdvanceBookingDays: '',
    displayOrder: '0',
    isActive: true,
  };
}

export function ServicesTab({ tenantId, currency, services, isLoading }: ServicesTabProps) {
  const queryClient = useQueryClient();
  const toast = useToast();

  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive'>('all');
  const [searchTerm, setSearchTerm] = useState('');
  const [drawerMode, setDrawerMode] = useState<'create' | 'edit' | null>(null);
  const [editingService, setEditingService] = useState<ServiceItem | null>(null);
  const [form, setForm] = useState<ServiceFormState>(() => buildInitialForm(currency));
  const [formError, setFormError] = useState<string | null>(null);
  const [deactivatingService, setDeactivatingService] = useState<ServiceItem | null>(null);
  const [mutatingId, setMutatingId] = useState<string | null>(null);

  useEffect(() => {
    if (drawerMode === 'create') {
      setForm(buildInitialForm(currency, null));
      setFormError(null);
    } else if (drawerMode === 'edit' && editingService) {
      setForm(buildInitialForm(editingService.currency, editingService));
      setFormError(null);
    }
  }, [drawerMode, editingService, currency]);

  const filteredServices = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return services.filter((svc) => {
      if (statusFilter === 'active' && !svc.isActive) return false;
      if (statusFilter === 'inactive' && svc.isActive) return false;
      if (q) {
        return (
          svc.name.toLowerCase().includes(q) ||
          svc.slug.toLowerCase().includes(q) ||
          (svc.category ?? '').toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [services, statusFilter, searchTerm]);

  const saveMutation = useMutation({
    mutationFn: async () => {
      const targetCurrency = editingService?.currency ?? currency;
      const priceMinor = decimalInputToMinor(form.priceDecimal, targetCurrency);
      if (priceMinor === null || priceMinor < 100) {
        throw new Error(
          isZeroDecimalCurrency(targetCurrency)
            ? `Price must be at least 100 ${targetCurrency}.`
            : `Price must be at least 1.00 ${targetCurrency} (100 minor units).`,
        );
      }

      const duration = Number(form.durationMinutes);
      const beforeBuf = Number(form.beforeBufferMinutes);
      const afterBuf = Number(form.afterBufferMinutes);
      if (duration % 15 !== 0 || beforeBuf % 15 !== 0 || afterBuf % 15 !== 0) {
        throw new Error('Duration and buffer minutes must be multiples of 15.');
      }

      const payload: Record<string, unknown> = {
        name: form.name.trim(),
        slug: form.slug.trim().toLowerCase(),
        durationMinutes: duration,
        beforeBufferMinutes: beforeBuf,
        afterBufferMinutes: afterBuf,
        priceMinor,
        displayOrder: Number(form.displayOrder) || 0,
      };

      if (form.description.trim()) payload.description = form.description.trim();
      if (form.category.trim()) payload.category = form.category.trim();
      if (form.minNoticeMinutes.trim() !== '') {
        payload.minNoticeMinutes = Number(form.minNoticeMinutes);
      }
      if (form.maxAdvanceBookingDays.trim() !== '') {
        payload.maxAdvanceBookingDays = Number(form.maxAdvanceBookingDays);
      }

      if (drawerMode === 'edit' && editingService) {
        payload.isActive = form.isActive;
        return apiFetch<ServiceItem>(
          `/api/v1/tenants/${tenantId}/services/${editingService._id}`,
          {
            method: 'PATCH',
            body: payload,
          },
        );
      }

      payload.currency = targetCurrency;
      return apiFetch<ServiceItem>(`/api/v1/tenants/${tenantId}/services`, {
        method: 'POST',
        body: payload,
      });
    },
    onSuccess: () => {
      toast.success(
        drawerMode === 'edit' ? 'Service updated.' : 'Service created.',
      );
      setDrawerMode(null);
      setEditingService(null);
      void queryClient.invalidateQueries({ queryKey: ['admin', tenantId, 'services'] });
    },
    onError: (err) => {
      const msg = getErrorMessage(err);
      setFormError(msg);
      toast.error(msg, 'Unable to save service');
    },
  });

  const deactivateMutation = useMutation({
    mutationFn: (serviceId: string) => {
      setMutatingId(serviceId);
      return apiFetch(`/api/v1/tenants/${tenantId}/services/${serviceId}`, {
        method: 'DELETE',
      });
    },
    onSuccess: () => {
      setDeactivatingService(null);
      toast.success('Service deactivated.');
      void queryClient.invalidateQueries({ queryKey: ['admin', tenantId, 'services'] });
    },
    onError: (err) => {
      toast.error(getErrorMessage(err), 'Failed to deactivate service');
    },
    onSettled: () => setMutatingId(null),
  });

  const reactivateMutation = useMutation({
    mutationFn: (serviceId: string) => {
      setMutatingId(serviceId);
      return apiFetch(`/api/v1/tenants/${tenantId}/services/${serviceId}`, {
        method: 'PATCH',
        body: { isActive: true },
      });
    },
    onSuccess: () => {
      toast.success('Service activated.');
      void queryClient.invalidateQueries({ queryKey: ['admin', tenantId, 'services'] });
    },
    onError: (err) => {
      toast.error(getErrorMessage(err), 'Failed to activate service');
    },
    onSettled: () => setMutatingId(null),
  });

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    saveMutation.mutate();
  };

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle>Services Catalog</CardTitle>
            <CardDescription>
              Configure bookable offerings, 15-minute slot durations, buffers, and notice rules.
            </CardDescription>
          </div>
          <Button
            size="sm"
            onClick={() => {
              setEditingService(null);
              setDrawerMode('create');
            }}
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            New Service
          </Button>
        </CardHeader>

        <CardContent className="space-y-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="w-full sm:max-w-xs">
              <Input
                aria-label="Search services"
                placeholder="Search by name, slug, or category..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
              />
            </div>
            <div className="w-full sm:w-44">
              <Select
                aria-label="Filter service status"
                value={statusFilter}
                onChange={(e) =>
                  setStatusFilter(e.target.value as 'all' | 'active' | 'inactive')
                }
                options={[
                  { value: 'all', label: 'All Services' },
                  { value: 'active', label: 'Active Only' },
                  { value: 'inactive', label: 'Inactive Only' },
                ]}
              />
            </div>
          </div>

          {isLoading ? (
            <div className="space-y-2.5">
              {Array.from({ length: 4 }).map((_, i) => (
                <Skeleton key={i} className="h-16 w-full rounded-lg" />
              ))}
            </div>
          ) : filteredServices.length === 0 ? (
            <EmptyState
              icon={<Scissors className="h-5 w-5" />}
              title="No services match your filters"
              description="Create your first service so customers can book appointments on your storefront."
              action={
                <Button
                  size="sm"
                  onClick={() => {
                    setEditingService(null);
                    setDrawerMode('create');
                  }}
                >
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  Create Service
                </Button>
              }
            />
          ) : (
            <ResponsiveTableWrapper ariaLabel="Services catalog">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs uppercase text-slate-600">
                    <th className="px-4 py-3">Service</th>
                    <th className="px-4 py-3">Duration &amp; Buffers</th>
                    <th className="px-4 py-3 text-right">Price</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredServices.map((svc) => {
                    const rowBusy = mutatingId === svc._id;
                    return (
                      <tr key={svc._id} className="hover:bg-slate-50/60">
                        <td className="px-4 py-3">
                          <p className="font-semibold text-slate-900">{svc.name}</p>
                          <p className="font-mono text-xs text-slate-500">
                            /{svc.slug}
                            {svc.category ? ` · ${svc.category}` : ''}
                          </p>
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-700 tabular-nums">
                          {svc.durationMinutes} min
                          {svc.beforeBufferMinutes > 0 || svc.afterBufferMinutes > 0
                            ? ` (+${svc.beforeBufferMinutes}m / +${svc.afterBufferMinutes}m buffer)`
                            : ''}
                        </td>
                        <td className="px-4 py-3 text-right font-semibold text-slate-900 tabular-nums">
                          {formatMoney(svc.priceMinor, svc.currency)}
                        </td>
                        <td className="px-4 py-3">
                          <Badge variant={svc.isActive ? 'success' : 'neutral'}>
                            {svc.isActive ? 'Active' : 'Inactive'}
                          </Badge>
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex justify-end gap-2">
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => {
                                setEditingService(svc);
                                setDrawerMode('edit');
                              }}
                            >
                              <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                              Edit
                            </Button>
                            {svc.isActive ? (
                              <Button
                                variant="secondary"
                                size="sm"
                                loading={rowBusy && deactivateMutation.isPending}
                                disabled={rowBusy}
                                onClick={() => setDeactivatingService(svc)}
                              >
                                Deactivate
                              </Button>
                            ) : (
                              <Button
                                variant="secondary"
                                size="sm"
                                loading={rowBusy && reactivateMutation.isPending}
                                disabled={rowBusy}
                                onClick={() => reactivateMutation.mutate(svc._id)}
                              >
                                Activate
                              </Button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </ResponsiveTableWrapper>
          )}
        </CardContent>
      </Card>

      {/* Create / Edit Drawer */}
      <Drawer
        open={drawerMode !== null}
        onClose={() => {
          setDrawerMode(null);
          setEditingService(null);
        }}
        title={drawerMode === 'edit' ? `Edit Service: ${editingService?.name ?? ''}` : 'New Service'}
        description="Durations and buffers must be multiples of 15 minutes."
        size="md"
      >
        <form id="service-drawer-form" onSubmit={handleSubmit} className="space-y-4">
          {formError ? <Alert variant="error">{formError}</Alert> : null}

          <div className="grid gap-4 sm:grid-cols-2">
            <Input
              label="Service Name"
              placeholder="Initial Consultation"
              value={form.name}
              onChange={(e) => {
                const next = e.target.value;
                setForm((prev) => ({
                  ...prev,
                  name: next,
                  slug:
                    drawerMode === 'create' && !prev.slugTouched
                      ? slugify(next, 60)
                      : prev.slug,
                }));
              }}
              required
            />
            <Input
              label="URL Slug"
              placeholder="initial-consultation"
              value={form.slug}
              onChange={(e) =>
                setForm((prev) => ({
                  ...prev,
                  slug: e.target.value,
                  slugTouched: true,
                }))
              }
              required
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <Input
              label="Category (optional)"
              placeholder="Consultation"
              value={form.category}
              onChange={(e) => setForm((prev) => ({ ...prev, category: e.target.value }))}
            />
            <Input
              label={`Price (${editingService?.currency ?? currency})`}
              type="text"
              inputMode="decimal"
              placeholder={isZeroDecimalCurrency(currency) ? '5000' : '120.00'}
              hint={
                isZeroDecimalCurrency(currency)
                  ? 'Minimum 100 minor units'
                  : 'Enter decimal amount (e.g. 120.00 = $120.00, min 1.00)'
              }
              value={form.priceDecimal}
              onChange={(e) => setForm((prev) => ({ ...prev, priceDecimal: e.target.value }))}
              required
            />
          </div>

          <Textarea
            label="Description (optional)"
            placeholder="Describe what is included in this appointment..."
            value={form.description}
            onChange={(e) => setForm((prev) => ({ ...prev, description: e.target.value }))}
            rows={3}
          />

          <div className="grid grid-cols-3 gap-3">
            <Input
              label="Duration (m)"
              type="number"
              min={15}
              max={480}
              step={15}
              value={form.durationMinutes}
              onChange={(e) => setForm((prev) => ({ ...prev, durationMinutes: e.target.value }))}
              required
            />
            <Input
              label="Before Buf (m)"
              type="number"
              min={0}
              max={120}
              step={15}
              value={form.beforeBufferMinutes}
              onChange={(e) =>
                setForm((prev) => ({ ...prev, beforeBufferMinutes: e.target.value }))
              }
              required
            />
            <Input
              label="After Buf (m)"
              type="number"
              min={0}
              max={120}
              step={15}
              value={form.afterBufferMinutes}
              onChange={(e) =>
                setForm((prev) => ({ ...prev, afterBufferMinutes: e.target.value }))
              }
              required
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <Input
              label="Min Notice (m)"
              type="number"
              min={0}
              max={43200}
              placeholder="Default"
              value={form.minNoticeMinutes}
              onChange={(e) => setForm((prev) => ({ ...prev, minNoticeMinutes: e.target.value }))}
            />
            <Input
              label="Max Advance (d)"
              type="number"
              min={1}
              max={365}
              placeholder="Default"
              value={form.maxAdvanceBookingDays}
              onChange={(e) =>
                setForm((prev) => ({ ...prev, maxAdvanceBookingDays: e.target.value }))
              }
            />
            <Input
              label="Display Order"
              type="number"
              value={form.displayOrder}
              onChange={(e) => setForm((prev) => ({ ...prev, displayOrder: e.target.value }))}
            />
          </div>

          {drawerMode === 'edit' ? (
            <label className="flex cursor-pointer items-center gap-2.5 rounded-lg border border-slate-200 bg-slate-50/70 p-3 text-sm font-medium text-slate-900">
              <input
                type="checkbox"
                checked={form.isActive}
                onChange={(e) => setForm((prev) => ({ ...prev, isActive: e.target.checked }))}
                className="h-4 w-4 rounded border-slate-300 text-[#0F766E] focus:ring-[#0F766E]"
              />
              <span>Service is active and bookable on public storefront</span>
            </label>
          ) : null}

          <div className="flex justify-end gap-2 pt-2">
            <Button
              variant="secondary"
              onClick={() => {
                setDrawerMode(null);
                setEditingService(null);
              }}
            >
              Cancel
            </Button>
            <Button type="submit" loading={saveMutation.isPending}>
              {drawerMode === 'edit' ? 'Save Changes' : 'Create Service'}
            </Button>
          </div>
        </form>
      </Drawer>

      {/* Deactivate Confirmation */}
      <ConfirmDialog
        open={Boolean(deactivatingService)}
        onClose={() => setDeactivatingService(null)}
        onConfirm={() => {
          if (deactivatingService) {
            deactivateMutation.mutate(deactivatingService._id);
          }
        }}
        loading={deactivateMutation.isPending}
        title="Deactivate service?"
        description={
          deactivatingService
            ? `"${deactivatingService.name}" will be hidden from public booking and unavailable for new appointments. Existing bookings are unaffected.`
            : undefined
        }
        confirmLabel="Deactivate"
        variant="danger"
      />
    </div>
  );
}
