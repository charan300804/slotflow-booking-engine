import { useQuery } from '@tanstack/react-query';
import {
  ArrowLeft,
  CalendarPlus,
  Clock,
  Copy,
  CreditCard,
  Mail,
  MapPin,
  Phone,
  ShieldCheck,
  Sparkles,
  UserCheck,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useToast } from '../../components/Toast';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardContent,
  EmptyState,
  Skeleton,
  buttonClassName,
  cn,
  formatMoney,
} from '../../components/Ui';
import { ApiError, apiFetch, apiFetchPaginated } from '../../lib/api';
import { useAuth } from '../../lib/auth-context';
import {
  formatGatewayLabel,
  formatMinutesLabel,
  getMonogram,
  resolveBrandColor,
} from './publicUtils';
import {
  type PublicProviderDto,
  type PublicServiceDto,
  type PublicTenantDto,
  TENANT_CATEGORY_LABELS,
} from './types';

function StorefrontSkeleton() {
  return (
    <div className="space-y-8" aria-label="Loading storefront">
      <Skeleton className="h-5 w-28" />
      <Card className="overflow-hidden">
        <div className="h-2 w-full bg-slate-200" />
        <CardContent className="space-y-4 p-6 sm:p-8">
          <div className="flex items-start gap-4">
            <Skeleton className="h-16 w-16 rounded-2xl" />
            <div className="flex-1 space-y-2.5">
              <Skeleton className="h-7 w-1/3" />
              <Skeleton className="h-4 w-2/3" />
              <Skeleton className="h-4 w-1/2" />
            </div>
          </div>
        </CardContent>
      </Card>
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-3 lg:col-span-2">
          <Skeleton className="h-28 w-full rounded-xl" />
          <Skeleton className="h-28 w-full rounded-xl" />
        </div>
        <div className="space-y-3">
          <Skeleton className="h-36 w-full rounded-xl" />
        </div>
      </div>
    </div>
  );
}

export function TenantProfilePage() {
  const { tenantSlug } = useParams<{ tenantSlug: string }>();
  const navigate = useNavigate();
  const toast = useToast();
  const { isAuthenticated, memberships, joinTenant } = useAuth();

  const [joiningTarget, setJoiningTarget] = useState<string | null>(null);
  const [joinError, setJoinError] = useState<string | null>(null);
  const [selectedCategory, setSelectedCategory] = useState<string>('ALL');
  const [logoFailed, setLogoFailed] = useState(false);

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

  const services = servicesQuery.data?.data ?? [];
  const providers = providersQuery.data?.data ?? [];

  const serviceCategories = useMemo(() => {
    const unique = new Set<string>();
    for (const service of services) {
      if (service.category && service.category.trim().length > 0) {
        unique.add(service.category.trim());
      }
    }
    return Array.from(unique);
  }, [services]);

  const filteredServices = useMemo(() => {
    if (selectedCategory === 'ALL') {
      return services;
    }
    return services.filter((s) => (s.category?.trim() ?? '') === selectedCategory);
  }, [services, selectedCategory]);

  const handleCopyShareLink = async () => {
    if (typeof window === 'undefined') {
      return;
    }
    const shareUrl = window.location.href;
    try {
      await navigator.clipboard.writeText(shareUrl);
      toast.success('Storefront booking link copied to clipboard.');
    } catch {
      try {
        const input = document.createElement('input');
        input.value = shareUrl;
        document.body.appendChild(input);
        input.select();
        document.execCommand('copy');
        document.body.removeChild(input);
        toast.success('Storefront booking link copied to clipboard.');
      } catch {
        toast.error('Could not copy link. Please copy the URL from your address bar.');
      }
    }
  };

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
              : 'Unable to connect to this business workspace.',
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
    return <StorefrontSkeleton />;
  }

  if (tenantQuery.isError || !tenantQuery.data) {
    return (
      <div className="space-y-4">
        <Link
          to="/discover"
          className="inline-flex items-center gap-1.5 text-sm font-medium text-[#0F766E] hover:underline"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          <span>Back to Discover</span>
        </Link>
        <Alert variant="error" title="Business not found">
          {tenantQuery.error instanceof ApiError
            ? tenantQuery.error.message
            : 'This storefront is unavailable or does not exist.'}
        </Alert>
      </div>
    );
  }

  const tenant = tenantQuery.data;
  const brandColor = resolveBrandColor(tenant.branding?.primaryColor);
  const supportEmail = tenant.branding?.supportEmail || tenant.contact?.email;

  const addressParts = [
    tenant.address?.line1,
    tenant.address?.city,
    tenant.address?.state,
    tenant.address?.country,
    tenant.address?.postalCode,
  ].filter(Boolean);

  return (
    <div className="space-y-8">
      <div className="flex items-center justify-between gap-3">
        <Link
          to="/discover"
          className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 transition-colors hover:text-slate-900"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          <span>All Businesses</span>
        </Link>

        <Button variant="secondary" size="sm" onClick={() => void handleCopyShareLink()}>
          <Copy className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Copy Share Link</span>
        </Button>
      </div>

      {joinError ? (
        <Alert variant="error" title="Cannot start booking">
          {joinError}
        </Alert>
      ) : null}

      {/* Branded Storefront Hero */}
      <Card className="overflow-hidden">
        <div
          className="h-2 w-full"
          style={{ backgroundColor: brandColor }}
          aria-hidden="true"
        />
        <CardContent className="flex flex-col justify-between gap-6 p-6 sm:flex-row sm:items-start sm:p-8">
          <div className="flex items-start gap-4">
            {tenant.logoUrl && !logoFailed ? (
              <img
                src={tenant.logoUrl}
                alt={`${tenant.name} logo`}
                onError={() => setLogoFailed(true)}
                className="h-16 w-16 shrink-0 rounded-2xl border border-slate-200 bg-white object-cover shadow-xs"
              />
            ) : (
              <div
                aria-hidden="true"
                className="flex h-16 w-16 shrink-0 items-center justify-center rounded-2xl text-xl font-bold text-white shadow-xs"
                style={{ backgroundColor: brandColor }}
              >
                {getMonogram(tenant.name)}
              </div>
            )}

            <div className="min-w-0 space-y-3">
              <div className="flex flex-wrap items-center gap-2.5">
                <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl">
                  {tenant.name}
                </h1>
                <Badge variant="info">
                  {TENANT_CATEGORY_LABELS[tenant.category] ?? tenant.category}
                </Badge>
              </div>

              {tenant.description ? (
                <p className="max-w-2xl text-sm leading-relaxed text-slate-600">
                  {tenant.description}
                </p>
              ) : null}

              {/* Booking & Cancellation Policy Pill */}
              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                <span className="inline-flex items-center gap-1.5 rounded-full border border-teal-200 bg-teal-50 px-3 py-1 text-xs font-medium text-teal-900">
                  <ShieldCheck className="h-3.5 w-3.5 text-[#0F766E]" aria-hidden="true" />
                  <span>
                    Free cancellation up to{' '}
                    {formatMinutesLabel(tenant.bookingSettings.cancellationWindowMinutes)}{' '}
                    before · {formatMinutesLabel(tenant.bookingSettings.minNoticeMinutes)}{' '}
                    min notice · {tenant.bookingSettings.defaultHoldMinutes}m checkout hold
                  </span>
                </span>
              </div>

              <div className="flex flex-wrap gap-x-5 gap-y-2 pt-1 text-xs text-slate-600">
                <span className="inline-flex items-center gap-1.5">
                  <Clock className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
                  <span>{tenant.timezone}</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <CreditCard className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
                  <span>
                    {tenant.currency} ·{' '}
                    {tenant.enabledGateways.map(formatGatewayLabel).join(' / ')}
                  </span>
                </span>
                {supportEmail ? (
                  <a
                    href={`mailto:${supportEmail}`}
                    className="inline-flex items-center gap-1.5 hover:text-[#0F766E] hover:underline"
                  >
                    <Mail className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
                    <span>{supportEmail}</span>
                  </a>
                ) : null}
                {tenant.contact?.phone ? (
                  <span className="inline-flex items-center gap-1.5">
                    <Phone className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
                    <span>{tenant.contact.phone}</span>
                  </span>
                ) : null}
                {addressParts.length > 0 ? (
                  <span className="inline-flex items-center gap-1.5">
                    <MapPin className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
                    <span>{addressParts.join(', ')}</span>
                  </span>
                ) : null}
              </div>
            </div>
          </div>

          <div className="flex shrink-0 flex-col gap-2 sm:items-end">
            <Button
              size="lg"
              loading={joiningTarget === 'main'}
              onClick={() => void handleBookNow()}
              className="w-full sm:w-auto"
            >
              <CalendarPlus className="h-4 w-4" aria-hidden="true" />
              <span>Book Appointment</span>
            </Button>
          </div>
        </CardContent>
      </Card>

      <div className="grid gap-8 lg:grid-cols-12">
        {/* Services Catalog */}
        <section className="space-y-4 lg:col-span-8" aria-labelledby="services-heading">
          <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
            <div>
              <h2
                id="services-heading"
                className="font-display text-lg font-semibold text-slate-900"
              >
                Services
              </h2>
              <p className="text-xs text-slate-600">
                Select a service to see live provider availability.
              </p>
            </div>

            {serviceCategories.length > 0 ? (
              <div
                role="group"
                aria-label="Filter services by category"
                className="flex flex-wrap gap-1.5"
              >
                <button
                  type="button"
                  aria-pressed={selectedCategory === 'ALL'}
                  onClick={() => setSelectedCategory('ALL')}
                  className={cn(
                    'rounded-full border px-3 py-1 text-xs font-medium transition-colors',
                    selectedCategory === 'ALL'
                      ? 'border-[#0F766E] bg-[#0F766E] text-white'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50',
                  )}
                >
                  All ({services.length})
                </button>
                {serviceCategories.map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    aria-pressed={selectedCategory === cat}
                    onClick={() => setSelectedCategory(cat)}
                    className={cn(
                      'rounded-full border px-3 py-1 text-xs font-medium transition-colors',
                      selectedCategory === cat
                        ? 'border-[#0F766E] bg-[#0F766E] text-white'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50',
                    )}
                  >
                    {cat}
                  </button>
                ))}
              </div>
            ) : null}
          </div>

          {servicesQuery.isLoading ? (
            <div className="space-y-3">
              <Skeleton className="h-28 w-full rounded-xl" />
              <Skeleton className="h-28 w-full rounded-xl" />
            </div>
          ) : filteredServices.length === 0 ? (
            <EmptyState
              icon={<Sparkles className="h-5 w-5" aria-hidden="true" />}
              title="No services available"
              description={
                selectedCategory !== 'ALL'
                  ? 'Try selecting a different service category.'
                  : 'This business has not published active services yet.'
              }
              action={
                selectedCategory !== 'ALL' ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => setSelectedCategory('ALL')}
                  >
                    Show all services
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <div className="space-y-3">
              {filteredServices.map((service) => (
                <Card
                  key={service._id}
                  className="transition-shadow hover:shadow-sm"
                >
                  <CardContent className="flex flex-col justify-between gap-4 p-5 sm:flex-row sm:items-center">
                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="font-display text-base font-semibold text-slate-900">
                          {service.name}
                        </h3>
                        {service.category ? (
                          <Badge variant="neutral">{service.category}</Badge>
                        ) : null}
                      </div>
                      {service.description ? (
                        <p className="text-sm leading-relaxed text-slate-600">
                          {service.description}
                        </p>
                      ) : null}
                      <div className="flex flex-wrap items-center gap-3 pt-0.5 text-xs text-slate-600">
                        <span className="inline-flex items-center gap-1 tabular-nums">
                          <Clock className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
                          {formatMinutesLabel(service.durationMinutes)}
                        </span>
                        {service.minNoticeMinutes && service.minNoticeMinutes > 0 ? (
                          <span>
                            · Book at least {formatMinutesLabel(service.minNoticeMinutes)} ahead
                          </span>
                        ) : null}
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-4 border-t border-slate-100 pt-3 sm:flex-col sm:items-end sm:border-t-0 sm:pt-0">
                      <span className="tabular-nums font-display text-lg font-bold text-slate-900">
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

        {/* Providers Sidebar */}
        <section className="space-y-4 lg:col-span-4" aria-labelledby="providers-heading">
          <div>
            <h2
              id="providers-heading"
              className="font-display text-lg font-semibold text-slate-900"
            >
              Specialists &amp; Providers
            </h2>
            <p className="text-xs text-slate-600">
              Choose a specialist to view their open schedule.
            </p>
          </div>

          {providersQuery.isLoading ? (
            <div className="space-y-3">
              <Skeleton className="h-36 w-full rounded-xl" />
              <Skeleton className="h-36 w-full rounded-xl" />
            </div>
          ) : providers.length === 0 ? (
            <EmptyState
              icon={<UserCheck className="h-5 w-5" aria-hidden="true" />}
              title="No active providers"
              description="Check back soon for specialist availability."
            />
          ) : (
            <div className="space-y-3">
              {providers.map((provider) => (
                <Card key={provider._id}>
                  <CardContent className="space-y-3.5 p-5">
                    <div className="flex items-start gap-3">
                      <div
                        aria-hidden="true"
                        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-teal-50 text-xs font-bold text-[#0F766E] ring-1 ring-teal-200"
                      >
                        {getMonogram(provider.displayName)}
                      </div>
                      <div className="min-w-0 flex-1">
                        <h3 className="truncate font-display text-base font-semibold text-slate-900">
                          {provider.displayName}
                        </h3>
                        {provider.specialty ? (
                          <Badge variant="info" className="mt-1">
                            {provider.specialty}
                          </Badge>
                        ) : null}
                      </div>
                    </div>

                    {provider.bio ? (
                      <p className="text-sm leading-relaxed text-slate-600">
                        {provider.bio}
                      </p>
                    ) : null}

                    <p className="flex items-center gap-1.5 text-xs text-slate-600">
                      <Clock className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
                      <span>Schedule timezone: {provider.timezone}</span>
                    </p>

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

      <div className="flex justify-center border-t border-slate-200 pt-4">
        <Link
          to="/discover"
          className={buttonClassName({ variant: 'ghost', size: 'sm' })}
        >
          Explore more businesses on SlotFlow
        </Link>
      </div>
    </div>
  );
}
