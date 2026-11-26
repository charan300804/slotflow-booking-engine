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
} from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardContent,
  Input,
  Select,
  Spinner,
} from '../../components/Ui';
import { ApiError, apiFetchPaginated } from '../../lib/api';
import {
  type PublicTenantDto,
  TENANT_CATEGORY_LABELS,
  type TenantCategory,
} from './types';

const CATEGORY_OPTIONS: Array<{ value: '' | TenantCategory; label: string }> = [
  { value: '', label: 'All Categories' },
  { value: 'CLINIC', label: 'Clinic' },
  { value: 'MENTOR', label: 'Mentor' },
  { value: 'COACHING', label: 'Coaching' },
  { value: 'FITNESS', label: 'Fitness' },
  { value: 'BEAUTY_WELLNESS', label: 'Beauty & Wellness' },
  { value: 'OTHER', label: 'Other' },
];

export function DiscoverPage() {
  const [searchInput, setSearchInput] = useState('');
  const [appliedQuery, setAppliedQuery] = useState('');
  const [category, setCategory] = useState<'' | TenantCategory>('');
  const [page, setPage] = useState(1);

  const { data, isLoading, isError, error } = useQuery({
    queryKey: ['public-tenants', { q: appliedQuery, category, page }],
    queryFn: async () => {
      const params = new URLSearchParams();
      params.set('page', String(page));
      params.set('limit', '12');
      if (appliedQuery.trim()) {
        params.set('q', appliedQuery.trim());
      }
      if (category) {
        params.set('category', category);
      }
      return apiFetchPaginated<PublicTenantDto>(`/api/v1/t?${params.toString()}`, {
        skipAuth: true,
      });
    },
  });

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setPage(1);
    setAppliedQuery(searchInput);
  };

  const tenants = data?.data ?? [];
  const meta = data?.meta;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Discover Businesses</h1>
          <p className="mt-1 text-sm text-slate-600">
            Browse active workspaces, inspect available services, and book a live slot.
          </p>
        </div>
      </div>

      <Card>
        <CardContent className="p-4 sm:p-5">
          <form
            onSubmit={handleSearchSubmit}
            className="flex flex-col gap-3 sm:flex-row sm:items-end"
          >
            <div className="flex-1">
              <Input
                label="Search"
                placeholder="Search by business name or keyword..."
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
              />
            </div>
            <div className="w-full sm:w-56">
              <Select
                label="Category"
                value={category}
                onChange={(e) => {
                  setCategory(e.target.value as '' | TenantCategory);
                  setPage(1);
                }}
                options={CATEGORY_OPTIONS}
              />
            </div>
            <Button type="submit" className="sm:mb-0">
              <Search className="h-4 w-4" aria-hidden="true" />
              <span>Search</span>
            </Button>
          </form>
        </CardContent>
      </Card>

      {isLoading ? (
        <div className="flex items-center justify-center py-16">
          <Spinner size="lg" />
        </div>
      ) : isError ? (
        <Alert variant="error" title="Failed to load businesses">
          {error instanceof ApiError ? error.message : 'Unable to reach directory service.'}
        </Alert>
      ) : tenants.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center gap-3 py-14 text-center">
            <Building2 className="h-10 w-10 text-slate-400" aria-hidden="true" />
            <h2 className="text-base font-semibold text-slate-900">No businesses found</h2>
            <p className="max-w-md text-sm text-slate-600">
              Try clearing your search filter or choosing a different category.
            </p>
            {(appliedQuery || category) && (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  setSearchInput('');
                  setAppliedQuery('');
                  setCategory('');
                  setPage(1);
                }}
              >
                Reset Filters
              </Button>
            )}
          </CardContent>
        </Card>
      ) : (
        <>
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {tenants.map((tenant) => {
              const location = [tenant.address?.city, tenant.address?.country]
                .filter(Boolean)
                .join(', ');
              return (
                <Card key={tenant._id} className="flex h-full flex-col justify-between">
                  <CardContent className="flex h-full flex-col justify-between gap-4 p-6">
                    <div className="space-y-3">
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <h2 className="text-lg font-semibold text-slate-900">{tenant.name}</h2>
                          <p className="text-xs text-slate-500">/t/{tenant.slug}</p>
                        </div>
                        <Badge variant="info">
                          {TENANT_CATEGORY_LABELS[tenant.category] ?? tenant.category}
                        </Badge>
                      </div>

                      {tenant.description ? (
                        <p className="line-clamp-2 text-sm text-slate-600">
                          {tenant.description}
                        </p>
                      ) : (
                        <p className="text-sm italic text-slate-400">
                          No description provided.
                        </p>
                      )}

                      <div className="space-y-1.5 pt-1 text-xs text-slate-600">
                        <div className="flex items-center gap-1.5">
                          <Clock className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                          <span>Timezone: {tenant.timezone}</span>
                        </div>
                        {location ? (
                          <div className="flex items-center gap-1.5">
                            <MapPin className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                            <span>{location}</span>
                          </div>
                        ) : null}
                        <div className="flex items-center gap-1.5">
                          <CreditCard className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                          <span>
                            {tenant.currency} · {tenant.enabledGateways.join(', ')}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="pt-2">
                      <Link to={`/t/${tenant.slug}`} className="block">
                        <Button className="w-full" variant="secondary">
                          <span>View Storefront</span>
                          <ArrowRight className="h-4 w-4" aria-hidden="true" />
                        </Button>
                      </Link>
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>

          {meta && meta.totalPages > 1 ? (
            <div className="flex items-center justify-between border-t border-slate-200 pt-4">
              <p className="text-xs text-slate-600">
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
