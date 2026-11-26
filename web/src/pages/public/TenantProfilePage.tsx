import { useQuery } from '@tanstack/react-query';
import {
  ArrowLeft,
  CalendarPlus,
  Clock,
  CreditCard,
  Mail,
  MapPin,
  Phone,
  ShieldCheck,
  UserCheck,
} from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Spinner,
  formatMoney,
} from '../../components/Ui';
import { ApiError, apiFetch, apiFetchPaginated } from '../../lib/api';
import { useAuth } from '../../lib/auth-context';
import {
  type PublicProviderDto,
  type PublicServiceDto,
  type PublicTenantDto,
  TENANT_CATEGORY_LABELS,
} from './types';

export function TenantProfilePage() {
  const { tenantSlug } = useParams<{ tenantSlug: string }>();
  const navigate = useNavigate();
  const { isAuthenticated, memberships, joinTenant } = useAuth();
  const [joiningTarget, setJoiningTarget] = useState<string | null>(null);
  const [joinError, setJoinError] = useState<string | null>(null);

  const tenantQuery = useQuery({
    queryKey: ['public-tenant', tenantSlug],
    enabled: Boolean(tenantSlug),
    queryFn: () =>
      apiFetch<PublicTenantDto>(`/api/v1/t/${encodeURIComponent(tenantSlug!)}`, {
        skipAuth: true,
      }),
  });

  const servicesQuery = useQuery({
    queryKey: ['public-services', tenantSlug],
    enabled: Boolean(tenantSlug),
    queryFn: () =>
      apiFetchPaginated<PublicServiceDto>(
        `/api/v1/t/${encodeURIComponent(tenantSlug!)}/services?limit=100`,
        { skipAuth: true },
      ),
  });

  const providersQuery = useQuery({
    queryKey: ['public-providers', tenantSlug],
    enabled: Boolean(tenantSlug),
    queryFn: () =>
      apiFetchPaginated<PublicProviderDto>(
        `/api/v1/t/${encodeURIComponent(tenantSlug!)}/providers?limit=100`,
        { skipAuth: true },
      ),
  });

  const handleBookNow = async (opts?: { serviceId?: string; providerId?: string }) => {
    if (!tenantQuery.data) return;
    setJoinError(null);

    const search = new URLSearchParams();
    if (opts?.serviceId) search.set('serviceId', opts.serviceId);
    if (opts?.providerId) search.set('providerId', opts.providerId);
    const targetUrl = `/t/${tenantQuery.data.slug}/book${
      search.toString() ? `?${search.toString()}` : ''
    }`;

    if (isAuthenticated) {
      const alreadyMember = memberships.some(
        (m) => m.tenantId === tenantQuery.data!._id,
      );
      if (!alreadyMember) {
        setJoiningTarget(opts?.serviceId ?? opts?.providerId ?? 'main');
        try {
          await joinTenant(tenantQuery.data.slug);
        } catch (err) {
          setJoinError(
            err instanceof ApiError
              ? err.message
              : 'Unable to join this workspace as a customer.',
          );
          setJoiningTarget(null);
          return;
        }
        setJoiningTarget(null);
      }
    }

    navigate(targetUrl);
  };

  if (tenantQuery.isLoading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Spinner size="lg" />
      </div>
    );
  }

  if (tenantQuery.isError || !tenantQuery.data) {
    return (
      <div className="space-y-4">
        <Link to="/discover" className="inline-flex items-center gap-1.5 text-sm font-medium text-blue-700 hover:underline">
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          <span>Back to Discover</span>
        </Link>
        <Alert variant="error" title="Business not found">
          {tenantQuery.error instanceof ApiError
            ? tenantQuery.error.message
            : 'This workspace is unavailable or does not exist.'}
        </Alert>
      </div>
    );
  }

  const tenant = tenantQuery.data;
  const services = servicesQuery.data?.data ?? [];
  const providers = providersQuery.data?.data ?? [];

  const addressParts = [
    tenant.address?.line1,
    tenant.address?.city,
    tenant.address?.state,
    tenant.address?.country,
    tenant.address?.postalCode,
  ].filter(Boolean);

  return (
    <div className="space-y-8">
      <div>
        <Link
          to="/discover"
          className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          <span>All Businesses</span>
        </Link>
      </div>

      {joinError ? (
        <Alert variant="error" title="Cannot start booking">
          {joinError}
        </Alert>
      ) : null}

      <Card>
        <CardContent className="flex flex-col justify-between gap-6 p-6 sm:flex-row sm:items-start sm:p-8">
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-2xl font-bold text-slate-900 sm:text-3xl">{tenant.name}</h1>
              <Badge variant="info">
                {TENANT_CATEGORY_LABELS[tenant.category] ?? tenant.category}
              </Badge>
            </div>

            {tenant.description ? (
              <p className="max-w-2xl text-sm leading-relaxed text-slate-600">
                {tenant.description}
              </p>
            ) : null}

            <div className="flex flex-wrap gap-x-5 gap-y-2 pt-1 text-xs text-slate-600">
              <span className="inline-flex items-center gap-1.5">
                <Clock className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                Timezone: {tenant.timezone}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <CreditCard className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                {tenant.currency} · {tenant.enabledGateways.join(' / ')}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <ShieldCheck className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                {tenant.bookingSettings.defaultHoldMinutes}m checkout hold ·{' '}
                {tenant.bookingSettings.cancellationWindowMinutes}m cancel window
              </span>
              {tenant.contact?.email ? (
                <span className="inline-flex items-center gap-1.5">
                  <Mail className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                  {tenant.contact.email}
                </span>
              ) : null}
              {tenant.contact?.phone ? (
                <span className="inline-flex items-center gap-1.5">
                  <Phone className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                  {tenant.contact.phone}
                </span>
              ) : null}
              {addressParts.length > 0 ? (
                <span className="inline-flex items-center gap-1.5">
                  <MapPin className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                  {addressParts.join(', ')}
                </span>
              ) : null}
            </div>
          </div>

          <div className="shrink-0">
            <Button
              size="lg"
              loading={joiningTarget === 'main'}
              onClick={() => void handleBookNow()}
            >
              <CalendarPlus className="h-4 w-4" aria-hidden="true" />
              <span>Book Now</span>
            </Button>
          </div>
        </CardContent>
      </Card>

      <div className="grid gap-6 lg:grid-cols-3">
        <section className="space-y-4 lg:col-span-2">
          <h2 className="text-lg font-semibold text-slate-900">Active Services</h2>
          {servicesQuery.isLoading ? (
            <div className="flex justify-center py-10">
              <Spinner />
            </div>
          ) : services.length === 0 ? (
            <Card>
              <CardContent className="py-10 text-center text-sm text-slate-500">
                No active services published yet.
              </CardContent>
            </Card>
          ) : (
            <div className="space-y-3">
              {services.map((service) => (
                <Card key={service._id}>
                  <CardContent className="flex flex-col justify-between gap-4 p-5 sm:flex-row sm:items-center">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-base font-semibold text-slate-900">{service.name}</h3>
                        {service.category ? (
                          <Badge variant="neutral">{service.category}</Badge>
                        ) : null}
                      </div>
                      {service.description ? (
                        <p className="text-sm text-slate-600">{service.description}</p>
                      ) : null}
                      <p className="text-xs text-slate-500">
                        Duration: {service.durationMinutes} min
                        {service.beforeBufferMinutes > 0 || service.afterBufferMinutes > 0
                          ? ` (buffers: ${service.beforeBufferMinutes}m before / ${service.afterBufferMinutes}m after)`
                          : ''}
                      </p>
                    </div>

                    <div className="flex items-center justify-between gap-4 sm:flex-col sm:items-end">
                      <span className="text-base font-bold text-slate-900">
                        {formatMoney(service.priceMinor, service.currency)}
                      </span>
                      <Button
                        size="sm"
                        loading={joiningTarget === service._id}
                        onClick={() => void handleBookNow({ serviceId: service._id })}
                      >
                        <span>Book Service</span>
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}
        </section>

        <section className="space-y-4">
          <h2 className="text-lg font-semibold text-slate-900">Providers</h2>
          {providersQuery.isLoading ? (
            <div className="flex justify-center py-10">
              <Spinner />
            </div>
          ) : providers.length === 0 ? (
            <Card>
              <CardContent className="py-10 text-center text-sm text-slate-500">
                No active providers available yet.
              </CardContent>
            </Card>
          ) : (
            <div className="space-y-3">
              {providers.map((provider) => (
                <Card key={provider._id}>
                  <CardHeader className="pb-3">
                    <div className="flex items-center justify-between gap-2">
                      <CardTitle className="flex items-center gap-2 text-base">
                        <UserCheck className="h-4 w-4 text-blue-700" aria-hidden="true" />
                        <span>{provider.displayName}</span>
                      </CardTitle>
                      {provider.specialty ? (
                        <Badge variant="neutral">{provider.specialty}</Badge>
                      ) : null}
                    </div>
                  </CardHeader>
                  <CardContent className="space-y-3 pt-3">
                    {provider.bio ? (
                      <p className="text-sm text-slate-600">{provider.bio}</p>
                    ) : null}
                    <p className="text-xs text-slate-500">Timezone: {provider.timezone}</p>
                    <Button
                      variant="secondary"
                      size="sm"
                      className="w-full"
                      loading={joiningTarget === provider._id}
                      onClick={() => void handleBookNow({ providerId: provider._id })}
                    >
                      <span>Book with {provider.displayName}</span>
                    </Button>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
