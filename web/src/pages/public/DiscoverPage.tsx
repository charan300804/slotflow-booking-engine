import { useQuery } from '@tanstack/react-query';
import {
  ArrowRight,
  Building2,
  ChevronLeft,
  ChevronRight,
  Clock,
  CreditCard,
  MapPin,
  Search,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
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
} from '../../components/Ui';
import { ApiError, apiFetchPaginated } from '../../lib/api';
import {
  formatGatewayLabel,
  getMonogram,
  resolveBrandColor,
} from './publicUtils';
import {
  type PublicTenantDto,
  TENANT_CATEGORY_LABELS,
  type TenantCategory,
} from './types';

const CATEGORY_CHIPS: Array<{ value: '' | TenantCategory; label: string }> = [
  { value: '', label: 'All Categories' },
  { value: 'CLINIC', label: 'Clinic' },
  { value: 'MENTOR', label: 'Mentor' },
  { value: 'COACHING', label: 'Coaching' },
  { value: 'FITNESS', label: 'Fitness' },
  { value: 'BEAUTY_WELLNESS', label: 'Beauty & Wellness' },
  { value: 'OTHER', label: 'Other' },
];

function TenantLogoAvatar({
  name,
  logoUrl,
  primaryColor,
}: {
  name: string;
  logoUrl?: string;
  primaryColor: string;
}) {
  const [imgFailed, setImgFailed] = useState(false);

  if (logoUrl && !imgFailed) {
    return (
      <img
        src={logoUrl}
        alt={`${name} logo`}
        onError={() => setImgFailed(true)}
        className="h-11 w-11 shrink-0 rounded-xl border border-slate-200 bg-white object-cover"
      />
    );
  }

  return (
    <div
      aria-hidden="true"
      className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-sm font-bold text-white shadow-xs"
      style={{ backgroundColor: primaryColor }}
    >
      {getMonogram(name)}
    </div>
  );
}

function DiscoverSkeletonGrid() {
  return (
    <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3" aria-label="Loading businesses">
      {Array.from({ length: 6 }).map((_, index) => (
        <Card key={index} className="overflow-hidden">
          <div className="h-1.5 w-full bg-slate-200" />
          <CardContent className="space-y-4 p-6">
            <div className="flex items-start gap-3">
              <Skeleton className="h-11 w-11 shrink-0 rounded-xl" />
              <div className="flex-1 space-y-2">
                <Skeleton className="h-5 w-2/3" />
                <Skeleton className="h-4 w-24 rounded-full" />
              </div>
            </div>
            <div className="space-y-2">
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-4/5" />
            </div>
            <div className="space-y-2 pt-2">
              <Skeleton className="h-3.5 w-1/2" />
              <Skeleton className="h-3.5 w-2/3" />
            </div>
            <Skeleton className="h-10 w-full rounded-lg" />
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

export function DiscoverPage() {
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [category, setCategory] = useState<'' | TenantCategory>('');
  const [page, setPage] = useState(1);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
      setPage(1);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const { data, isLoading, isError, error } = useQuery({
    queryKey: ['public-tenants', { q: debouncedQuery, category, page }],
    queryFn: async () => {
      const params = new URLSearchParams();
      params.set('page', String(page));
      params.set('limit', '12');
      if (debouncedQuery) {
        params.set('q', debouncedQuery);
      }
      if (category) {
        params.set('category', category);
      }
      return apiFetchPaginated<PublicTenantDto>(`/api/v1/t?${params.toString()}`, {
        skipAuth: true,
      });
    },
  });

  const tenants = data?.data ?? [];
  const meta = data?.meta;

  const resetFilters = () => {
    setSearchInput('');
    setDebouncedQuery('');
    setCategory('');
    setPage(1);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <span className="text-xs font-semibold uppercase tracking-wider text-[#0F766E]">
            Business Directory
          </span>
          <h1 className="mt-1 font-display text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl">
            Discover Businesses
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Browse verified clinics, coaches, mentors, and studios with live appointment slots.
          </p>
        </div>
        {meta ? (
          <p className="tabular-nums text-xs font-medium text-slate-600">
            {meta.total} {meta.total === 1 ? 'business' : 'businesses'} available
          </p>
        ) : null}
      </div>

      {/* Search & Category Chips */}
      <Card>
        <CardContent className="space-y-4 p-4 sm:p-5">
          <div className="relative">
            <label htmlFor="discover-search" className="sr-only">
              Search businesses
            </label>
            <Search
              className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500"
              aria-hidden="true"
            />
            <input
              id="discover-search"
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search by business name, specialty, or city..."
              className="block w-full rounded-lg border border-slate-300 bg-white py-2.5 pl-10 pr-10 text-sm text-slate-900 placeholder:text-slate-500 transition-colors focus:border-[#0F766E] focus:outline-none focus:ring-2 focus:ring-teal-600/20"
            />
            {searchInput ? (
              <button
                type="button"
                onClick={() => {
                  setSearchInput('');
                  setDebouncedQuery('');
                  setPage(1);
                }}
                aria-label="Clear search"
                className="absolute right-2.5 top-1/2 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            ) : null}
          </div>

          <div
            role="group"
            aria-label="Filter by business category"
            className="flex flex-wrap gap-2"
          >
            {CATEGORY_CHIPS.map((chip) => {
              const isSelected = category === chip.value;
              return (
                <button
                  key={chip.value || 'all'}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => {
                    setCategory(chip.value);
                    setPage(1);
                  }}
                  className={cn(
                    'rounded-full border px-3.5 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0F766E]',
                    isSelected
                      ? 'border-[#0F766E] bg-[#0F766E] text-white'
                      : 'border-slate-200 bg-slate-50 text-slate-700 hover:border-slate-300 hover:bg-slate-100 hover:text-slate-900',
                  )}
                >
                  {chip.label}
                </button>
              );
            })}
          </div>
        </CardContent>
      </Card>

      {isLoading ? (
        <DiscoverSkeletonGrid />
      ) : isError ? (
        <Alert variant="error" title="Failed to load businesses">
          {error instanceof ApiError ? error.message : 'Unable to reach directory service.'}
        </Alert>
      ) : tenants.length === 0 ? (
        <EmptyState
          icon={<Building2 className="h-5 w-5" aria-hidden="true" />}
          title="No businesses match your filters"
          description="Try clearing your search terms or selecting a different category."
          action={
            debouncedQuery || category ? (
              <Button variant="secondary" size="sm" onClick={resetFilters}>
                Reset Filters
              </Button>
            ) : undefined
          }
        />
      ) : (
        <>
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {tenants.map((tenant) => {
              const brandColor = resolveBrandColor(tenant.branding?.primaryColor);
              const location = [tenant.address?.city, tenant.address?.country]
                .filter(Boolean)
                .join(', ');

              return (
                <Card
                  key={tenant._id}
                  className="flex h-full flex-col overflow-hidden transition-shadow hover:shadow-md"
                >
                  <div
                    className="h-1.5 w-full"
                    style={{ backgroundColor: brandColor }}
                    aria-hidden="true"
                  />
                  <CardContent className="flex h-full flex-col justify-between gap-5 p-6">
                    <div className="space-y-3.5">
                      <div className="flex items-start gap-3">
                        <TenantLogoAvatar
                          name={tenant.name}
                          logoUrl={tenant.logoUrl}
                          primaryColor={brandColor}
                        />
                        <div className="min-w-0 flex-1">
                          <h2 className="truncate font-display text-lg font-semibold text-slate-900">
                            {tenant.name}
                          </h2>
                          <div className="mt-1 flex flex-wrap items-center gap-1.5">
                            <Badge variant="info">
                              {TENANT_CATEGORY_LABELS[tenant.category] ?? tenant.category}
                            </Badge>
                            <Badge variant="neutral">{tenant.currency}</Badge>
                          </div>
                        </div>
                      </div>

                      {tenant.description ? (
                        <p className="line-clamp-2 text-sm leading-relaxed text-slate-600">
                          {tenant.description}
                        </p>
                      ) : (
                        <p className="text-sm text-slate-500">
                          Online appointments &amp; instant booking available.
                        </p>
                      )}

                      <div className="space-y-1.5 border-t border-slate-100 pt-3 text-xs text-slate-600">
                        {location ? (
                          <div className="flex items-center gap-1.5">
                            <MapPin
                              className="h-3.5 w-3.5 shrink-0 text-slate-500"
                              aria-hidden="true"
                            />
                            <span className="truncate">{location}</span>
                          </div>
                        ) : null}
                        <div className="flex items-center gap-1.5">
                          <Clock
                            className="h-3.5 w-3.5 shrink-0 text-slate-500"
                            aria-hidden="true"
                          />
                          <span className="truncate">{tenant.timezone}</span>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                          <CreditCard
                            className="h-3.5 w-3.5 shrink-0 text-slate-500"
                            aria-hidden="true"
                          />
                          <div className="flex flex-wrap gap-1">
                            {tenant.enabledGateways.map((gw) => (
                              <span
                                key={gw}
                                className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-700"
                              >
                                {formatGatewayLabel(gw)}
                              </span>
                            ))}
                          </div>
                        </div>
                      </div>
                    </div>

                    <Link
                      to={`/t/${tenant.slug}`}
                      className={buttonClassName({
                        variant: 'secondary',
                        className: 'w-full justify-between',
                      })}
                    >
                      <span>View Services &amp; Book</span>
                      <ArrowRight className="h-4 w-4" aria-hidden="true" />
                    </Link>
                  </CardContent>
                </Card>
              );
            })}
          </div>

          {meta && meta.totalPages > 1 ? (
            <div className="flex flex-col items-center justify-between gap-3 border-t border-slate-200 pt-4 sm:flex-row">
              <p className="tabular-nums text-xs font-medium text-slate-600">
                Page {meta.page} of {meta.totalPages} ({meta.total} total)
              </p>
              <div className="flex items-center gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={meta.page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                  <span>Previous</span>
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={meta.page >= meta.totalPages}
                  onClick={() => setPage((p) => p + 1)}
                >
                  <span>Next</span>
                  <ChevronRight className="h-4 w-4" aria-hidden="true" />
                </Button>
              </div>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
