import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Save } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { useToast } from '../../../components/Toast';
import {
  Alert,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Input,
  Select,
  Textarea,
} from '../../../components/Ui';
import { apiFetch } from '../../../lib/api';
import { TENANT_CATEGORIES, type TenantAdminView } from './types';
import { COMMON_TIMEZONES, getErrorMessage } from './utils';

interface SettingsTabProps {
  tenant: TenantAdminView;
}

export function SettingsTab({ tenant }: SettingsTabProps) {
  const queryClient = useQueryClient();
  const toast = useToast();

  const [name, setName] = useState(tenant.name);
  const [category, setCategory] = useState(tenant.category);
  const [description, setDescription] = useState(tenant.description ?? '');
  const [logoUrl, setLogoUrl] = useState(tenant.logoUrl ?? '');
  const [timezone, setTimezone] = useState(tenant.timezone);

  const [contactEmail, setContactEmail] = useState(tenant.contact?.email ?? '');
  const [contactPhone, setContactPhone] = useState(tenant.contact?.phone ?? '');

  const [line1, setLine1] = useState(tenant.address?.line1 ?? '');
  const [city, setCity] = useState(tenant.address?.city ?? '');
  const [stateVal, setStateVal] = useState(tenant.address?.state ?? '');
  const [country, setCountry] = useState(tenant.address?.country ?? '');
  const [postalCode, setPostalCode] = useState(tenant.address?.postalCode ?? '');

  const [defaultHoldMinutes, setDefaultHoldMinutes] = useState(
    String(tenant.bookingSettings.defaultHoldMinutes),
  );
  const [minNoticeMinutes, setMinNoticeMinutes] = useState(
    String(tenant.bookingSettings.minNoticeMinutes),
  );
  const [maxAdvanceBookingDays, setMaxAdvanceBookingDays] = useState(
    String(tenant.bookingSettings.maxAdvanceBookingDays),
  );
  const [cancellationWindowMinutes, setCancellationWindowMinutes] = useState(
    String(tenant.bookingSettings.cancellationWindowMinutes),
  );

  const [enabledGateways, setEnabledGateways] = useState<Array<'STRIPE' | 'RAZORPAY'>>(
    tenant.paymentConfig.enabledGateways,
  );
  const [defaultGateway, setDefaultGateway] = useState<'STRIPE' | 'RAZORPAY'>(
    tenant.paymentConfig.defaultGateway,
  );

  const [supportEmail, setSupportEmail] = useState(tenant.branding?.supportEmail ?? '');
  const [primaryColor, setPrimaryColor] = useState(tenant.branding?.primaryColor ?? '#0F766E');

  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    setName(tenant.name);
    setCategory(tenant.category);
    setDescription(tenant.description ?? '');
    setLogoUrl(tenant.logoUrl ?? '');
    setTimezone(tenant.timezone);
    setContactEmail(tenant.contact?.email ?? '');
    setContactPhone(tenant.contact?.phone ?? '');
    setLine1(tenant.address?.line1 ?? '');
    setCity(tenant.address?.city ?? '');
    setStateVal(tenant.address?.state ?? '');
    setCountry(tenant.address?.country ?? '');
    setPostalCode(tenant.address?.postalCode ?? '');
    setDefaultHoldMinutes(String(tenant.bookingSettings.defaultHoldMinutes));
    setMinNoticeMinutes(String(tenant.bookingSettings.minNoticeMinutes));
    setMaxAdvanceBookingDays(String(tenant.bookingSettings.maxAdvanceBookingDays));
    setCancellationWindowMinutes(String(tenant.bookingSettings.cancellationWindowMinutes));
    setEnabledGateways(tenant.paymentConfig.enabledGateways);
    setDefaultGateway(tenant.paymentConfig.defaultGateway);
    setSupportEmail(tenant.branding?.supportEmail ?? '');
    setPrimaryColor(tenant.branding?.primaryColor ?? '#0F766E');
    setFormError(null);
  }, [tenant]);

  const toggleGateway = (gw: 'STRIPE' | 'RAZORPAY') => {
    setEnabledGateways((prev) => {
      const exists = prev.includes(gw);
      if (exists && prev.length === 1) {
        return prev; // Keep at least one gateway enabled
      }
      const next = exists ? prev.filter((g) => g !== gw) : [...prev, gw];
      if (!next.includes(defaultGateway)) {
        setDefaultGateway(next[0]);
      }
      return next;
    });
  };

  const updateMutation = useMutation({
    mutationFn: () => {
      const payload: Record<string, unknown> = {
        name: name.trim(),
        category,
        timezone: timezone.trim(),
        bookingSettings: {
          defaultHoldMinutes: Number(defaultHoldMinutes),
          minNoticeMinutes: Number(minNoticeMinutes),
          maxAdvanceBookingDays: Number(maxAdvanceBookingDays),
          cancellationWindowMinutes: Number(cancellationWindowMinutes),
        },
        paymentConfig: {
          enabledGateways,
          defaultGateway,
        },
      };

      if (description.trim()) {
        payload.description = description.trim();
      }
      if (logoUrl.trim()) {
        payload.logoUrl = logoUrl.trim();
      }

      const contact: Record<string, string> = {};
      if (contactEmail.trim()) contact.email = contactEmail.trim();
      if (contactPhone.trim()) contact.phone = contactPhone.trim();
      if (Object.keys(contact).length > 0) {
        payload.contact = contact;
      }

      const address: Record<string, string> = {};
      if (line1.trim()) address.line1 = line1.trim();
      if (city.trim()) address.city = city.trim();
      if (stateVal.trim()) address.state = stateVal.trim();
      if (country.trim()) address.country = country.trim();
      if (postalCode.trim()) address.postalCode = postalCode.trim();
      if (Object.keys(address).length > 0) {
        payload.address = address;
      }

      const branding: Record<string, string> = {};
      if (supportEmail.trim()) branding.supportEmail = supportEmail.trim();
      if (primaryColor.trim()) branding.primaryColor = primaryColor.trim();
      if (Object.keys(branding).length > 0) {
        payload.branding = branding;
      }

      return apiFetch<TenantAdminView>(`/api/v1/tenants/${tenant._id}`, {
        method: 'PATCH',
        body: payload,
      });
    },
    onSuccess: () => {
      setFormError(null);
      toast.success('Business settings saved.');
      void queryClient.invalidateQueries({ queryKey: ['admin', tenant._id, 'tenant'] });
    },
    onError: (err) => {
      const msg = getErrorMessage(err);
      setFormError(msg);
      toast.error(msg, 'Failed to save business settings');
    },
  });

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    updateMutation.mutate();
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      {formError ? <Alert variant="error">{formError}</Alert> : null}

      <div className="grid gap-6 lg:grid-cols-2">
        {/* General Profile */}
        <Card>
          <CardHeader>
            <CardTitle>Business Profile</CardTitle>
            <CardDescription>
              Public identity shown on your storefront (`/t/{tenant.slug}`).
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <Input
              label="Business Name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
            />
            <div className="grid gap-4 sm:grid-cols-2">
              <Select
                label="Category"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                options={TENANT_CATEGORIES}
              />
              <div>
                <Input
                  label="IANA Timezone"
                  list="admin-settings-tz-list"
                  value={timezone}
                  onChange={(e) => setTimezone(e.target.value)}
                  required
                />
                <datalist id="admin-settings-tz-list">
                  {COMMON_TIMEZONES.map((tz) => (
                    <option key={tz} value={tz} />
                  ))}
                </datalist>
              </div>
            </div>
            <Textarea
              label="Description"
              placeholder="Share what makes your practice or studio special..."
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={3}
            />
            <Input
              label="Logo URL (https://)"
              type="url"
              placeholder="https://cdn.example.com/logo.png"
              value={logoUrl}
              onChange={(e) => setLogoUrl(e.target.value)}
            />
          </CardContent>
        </Card>

        {/* Contact & Address */}
        <Card>
          <CardHeader>
            <CardTitle>Contact &amp; Location</CardTitle>
            <CardDescription>Displayed on storefront headers and booking receipts.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <Input
                label="Contact Email"
                type="email"
                placeholder="hello@business.com"
                value={contactEmail}
                onChange={(e) => setContactEmail(e.target.value)}
              />
              <Input
                label="Contact Phone"
                placeholder="+1 555-0199"
                value={contactPhone}
                onChange={(e) => setContactPhone(e.target.value)}
              />
            </div>
            <Input
              label="Street Address"
              placeholder="123 Main St, Suite 200"
              value={line1}
              onChange={(e) => setLine1(e.target.value)}
            />
            <div className="grid gap-4 sm:grid-cols-2">
              <Input
                label="City"
                value={city}
                onChange={(e) => setCity(e.target.value)}
              />
              <Input
                label="State / Region"
                value={stateVal}
                onChange={(e) => setStateVal(e.target.value)}
              />
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <Input
                label="Country"
                value={country}
                onChange={(e) => setCountry(e.target.value)}
              />
              <Input
                label="Postal Code"
                value={postalCode}
                onChange={(e) => setPostalCode(e.target.value)}
              />
            </div>
          </CardContent>
        </Card>

        {/* Booking Rules */}
        <Card>
          <CardHeader>
            <CardTitle>Booking Rules &amp; Policies</CardTitle>
            <CardDescription>
              Default hold timeout, lead-time notice, and customer cancellation policy.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <Input
              label="Default Hold (minutes)"
              type="number"
              min={5}
              max={30}
              hint="5 to 30 minutes"
              value={defaultHoldMinutes}
              onChange={(e) => setDefaultHoldMinutes(e.target.value)}
              required
            />
            <Input
              label="Min Notice (minutes)"
              type="number"
              min={0}
              max={43200}
              hint="Minimum advance notice"
              value={minNoticeMinutes}
              onChange={(e) => setMinNoticeMinutes(e.target.value)}
              required
            />
            <Input
              label="Max Advance (days)"
              type="number"
              min={1}
              max={365}
              hint="1 to 365 days"
              value={maxAdvanceBookingDays}
              onChange={(e) => setMaxAdvanceBookingDays(e.target.value)}
              required
            />
            <Input
              label="Cancellation Window (m)"
              type="number"
              min={0}
              max={43200}
              hint="Minutes before start for self-cancel/refund"
              value={cancellationWindowMinutes}
              onChange={(e) => setCancellationWindowMinutes(e.target.value)}
              required
            />
          </CardContent>
        </Card>

        {/* Payment Gateways & Branding */}
        <Card>
          <CardHeader>
            <CardTitle>Payments &amp; Branding</CardTitle>
            <CardDescription>
              Active currency: <span className="font-mono font-semibold">{tenant.currency}</span>.
              Configure checkout gateways and brand accent.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div>
              <p className="mb-2 text-sm font-medium text-slate-800">Enabled Gateways</p>
              <div className="flex flex-wrap gap-3">
                {(['STRIPE', 'RAZORPAY'] as const).map((gw) => {
                  const checked = enabledGateways.includes(gw);
                  return (
                    <label
                      key={gw}
                      className={`inline-flex cursor-pointer items-center gap-2 rounded-lg border px-3.5 py-2 text-sm font-medium ${
                        checked
                          ? 'border-[#0F766E] bg-teal-50 text-[#0F766E]'
                          : 'border-slate-200 bg-white text-slate-700'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleGateway(gw)}
                        className="h-4 w-4 rounded border-slate-300 text-[#0F766E] focus:ring-[#0F766E]"
                      />
                      <span>{gw}</span>
                    </label>
                  );
                })}
              </div>
            </div>

            <Select
              label="Default Checkout Gateway"
              value={defaultGateway}
              onChange={(e) => setDefaultGateway(e.target.value as 'STRIPE' | 'RAZORPAY')}
              options={enabledGateways.map((gw) => ({ value: gw, label: gw }))}
            />

            <div className="grid gap-4 sm:grid-cols-2">
              <Input
                label="Support Email"
                type="email"
                placeholder="support@business.com"
                value={supportEmail}
                onChange={(e) => setSupportEmail(e.target.value)}
              />
              <div>
                <label
                  htmlFor="settings-primary-color"
                  className="mb-1.5 block text-sm font-medium text-slate-800"
                >
                  Brand Accent Color
                </label>
                <div className="flex items-center gap-2">
                  <input
                    id="settings-primary-color"
                    type="color"
                    value={/^#[0-9A-Fa-f]{6}$/.test(primaryColor) ? primaryColor : '#0F766E'}
                    onChange={(e) => setPrimaryColor(e.target.value.toUpperCase())}
                    className="h-10 w-12 cursor-pointer rounded-lg border border-slate-300 bg-white p-1"
                  />
                  <Input
                    aria-label="Brand hex color"
                    placeholder="#0F766E"
                    maxLength={7}
                    value={primaryColor}
                    onChange={(e) => setPrimaryColor(e.target.value)}
                  />
                </div>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      <div className="flex justify-end">
        <Button type="submit" loading={updateMutation.isPending}>
          <Save className="h-4 w-4" aria-hidden="true" />
          Save Business Settings
        </Button>
      </div>
    </form>
  );
}
