import { useMutation } from '@tanstack/react-query';
import { Building2, Plus } from 'lucide-react';
import { useState, type FormEvent } from 'react';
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
import { useAuth } from '../../../lib/auth-context';
import { TENANT_CATEGORIES, type TenantAdminView } from './types';
import { COMMON_TIMEZONES, getErrorMessage, slugify } from './utils';

export function CreateTenantForm({ onCreated }: { onCreated: (tenantId: string) => void }) {
  const { refreshSession, setActiveTenantId } = useAuth();
  const toast = useToast();

  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugTouched, setSlugTouched] = useState(false);
  const [category, setCategory] = useState('CLINIC');
  const [timezone, setTimezone] = useState(
    Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
  );
  const [currency, setCurrency] = useState('USD');
  const [description, setDescription] = useState('');
  const [error, setError] = useState<string | null>(null);

  const createMutation = useMutation({
    mutationFn: async () => {
      return apiFetch<{ tenant: TenantAdminView; membership: { tenantId: string } }>(
        '/api/v1/tenants',
        {
          method: 'POST',
          body: {
            name: name.trim(),
            slug: slug.trim().toLowerCase(),
            category,
            timezone: timezone.trim(),
            currency: currency.trim().toUpperCase(),
            ...(description.trim() ? { description: description.trim() } : {}),
          },
        },
      );
    },
    onSuccess: async (res) => {
      await refreshSession();
      setActiveTenantId(res.tenant._id);
      toast.success(`Workspace "${res.tenant.name}" created.`);
      onCreated(res.tenant._id);
    },
    onError: (err) => {
      const msg = getErrorMessage(err);
      setError(msg);
      toast.error(msg, 'Workspace creation failed');
    },
  });

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    createMutation.mutate();
  };

  return (
    <Card className="mx-auto max-w-2xl">
      <CardHeader>
        <div className="flex items-center gap-2.5">
          <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-teal-50 text-[#0F766E]">
            <Building2 className="h-5 w-5" aria-hidden="true" />
          </span>
          <div>
            <CardTitle>Register a Business Workspace</CardTitle>
            <CardDescription>
              Launch your booking storefront, configure services, and connect Stripe or Razorpay.
            </CardDescription>
          </div>
        </div>
      </CardHeader>
      <CardContent>
        <form onSubmit={handleSubmit} className="space-y-4">
          {error ? <Alert variant="error">{error}</Alert> : null}

          <div className="grid gap-4 sm:grid-cols-2">
            <Input
              label="Business Name"
              placeholder="Acme Wellness Clinic"
              value={name}
              onChange={(e) => {
                const next = e.target.value;
                setName(next);
                if (!slugTouched) {
                  setSlug(slugify(next, 50));
                }
              }}
              required
            />
            <Input
              label="Workspace Slug"
              placeholder="acme-wellness"
              hint="3-50 lowercase letters, numbers, or hyphens"
              value={slug}
              onChange={(e) => {
                setSlug(e.target.value);
                setSlugTouched(true);
              }}
              required
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <Select
              label="Category"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              options={TENANT_CATEGORIES}
            />
            <div>
              <Input
                label="IANA Timezone"
                list="create-tenant-tz-list"
                placeholder="America/New_York"
                value={timezone}
                onChange={(e) => setTimezone(e.target.value)}
                required
              />
              <datalist id="create-tenant-tz-list">
                {COMMON_TIMEZONES.map((tz) => (
                  <option key={tz} value={tz} />
                ))}
              </datalist>
            </div>
            <Input
              label="Currency (ISO 4217)"
              placeholder="USD"
              maxLength={3}
              value={currency}
              onChange={(e) => setCurrency(e.target.value.toUpperCase())}
              required
            />
          </div>

          <Textarea
            label="Description (optional)"
            placeholder="Comprehensive appointments and consultations"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            rows={3}
          />

          <div className="flex justify-end">
            <Button type="submit" loading={createMutation.isPending}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              Create Business
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
