import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil, Plus, UserCog, UserPlus, Users } from 'lucide-react';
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
} from '../../../components/Ui';
import { apiFetch, apiFetchPaginated } from '../../../lib/api';
import type { ProviderItem, ServiceItem, TenantMemberItem } from './types';
import { COMMON_TIMEZONES, getErrorMessage, slugify, statusBadgeVariant } from './utils';

interface ProvidersTeamTabProps {
  tenantId: string;
  tenantTimezone: string;
  providers: ProviderItem[];
  providersLoading: boolean;
  services: ServiceItem[];
}

interface ProviderFormState {
  userId: string;
  displayName: string;
  slug: string;
  slugTouched: boolean;
  bio: string;
  specialty: string;
  timezone: string;
  serviceIds: string[];
  isActive: boolean;
}

function buildProviderForm(
  tenantTimezone: string,
  existing?: ProviderItem | null,
): ProviderFormState {
  if (existing) {
    return {
      userId: existing.userId,
      displayName: existing.displayName,
      slug: existing.slug,
      slugTouched: true,
      bio: existing.bio ?? '',
      specialty: existing.specialty ?? '',
      timezone: existing.timezone || tenantTimezone,
      serviceIds: [...existing.serviceIds],
      isActive: existing.isActive,
    };
  }
  return {
    userId: '',
    displayName: '',
    slug: '',
    slugTouched: false,
    bio: '',
    specialty: '',
    timezone: tenantTimezone || 'UTC',
    serviceIds: [],
    isActive: true,
  };
}

export function ProvidersTeamTab({
  tenantId,
  tenantTimezone,
  providers,
  providersLoading,
  services,
}: ProvidersTeamTabProps) {
  const queryClient = useQueryClient();
  const toast = useToast();

  // Team members query with filters & pagination
  const [memberRoleFilter, setMemberRoleFilter] = useState('');
  const [memberStatusFilter, setMemberStatusFilter] = useState('');
  const [memberPage, setMemberPage] = useState(1);

  const membersQuery = useQuery({
    queryKey: [
      'admin',
      tenantId,
      'members',
      memberRoleFilter,
      memberStatusFilter,
      memberPage,
    ],
    enabled: Boolean(tenantId),
    queryFn: () => {
      const params = new URLSearchParams({ page: String(memberPage), limit: '20' });
      if (memberRoleFilter) params.set('role', memberRoleFilter);
      if (memberStatusFilter) params.set('status', memberStatusFilter);
      return apiFetchPaginated<TenantMemberItem>(
        `/api/v1/tenants/${tenantId}/members?${params.toString()}`,
      );
    },
  });

  // Active staff members for provider creation dropdown
  const eligibleStaffQuery = useQuery({
    queryKey: ['admin', tenantId, 'members', 'eligible-staff'],
    enabled: Boolean(tenantId),
    queryFn: () =>
      apiFetchPaginated<TenantMemberItem>(
        `/api/v1/tenants/${tenantId}/members?status=ACTIVE&limit=100`,
      ),
  });

  const activeServices = useMemo(() => services.filter((s) => s.isActive), [services]);
  const existingProviderUserIds = useMemo(
    () => new Set(providers.map((p) => p.userId)),
    [providers],
  );

  // Invite form state
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<'PROVIDER' | 'TENANT_ADMIN'>('PROVIDER');
  const [inviteFullName, setInviteFullName] = useState('');

  const inviteMemberMutation = useMutation({
    mutationFn: () =>
      apiFetch(`/api/v1/tenants/${tenantId}/members/invite`, {
        method: 'POST',
        body: {
          email: inviteEmail.trim(),
          role: inviteRole,
          ...(inviteFullName.trim() ? { fullName: inviteFullName.trim() } : {}),
        },
      }),
    onSuccess: () => {
      setInviteEmail('');
      setInviteFullName('');
      toast.success('Invitation email queued.');
      void queryClient.invalidateQueries({ queryKey: ['admin', tenantId, 'members'] });
    },
    onError: (err) => toast.error(getErrorMessage(err), 'Invitation failed'),
  });

  // Provider Create / Edit Drawer
  const [drawerMode, setDrawerMode] = useState<'create' | 'edit' | null>(null);
  const [editingProvider, setEditingProvider] = useState<ProviderItem | null>(null);
  const [provForm, setProvForm] = useState<ProviderFormState>(() =>
    buildProviderForm(tenantTimezone),
  );
  const [provError, setProvError] = useState<string | null>(null);
  const [togglingProvider, setTogglingProvider] = useState<ProviderItem | null>(null);
  const [mutatingProviderId, setMutatingProviderId] = useState<string | null>(null);

  useEffect(() => {
    if (drawerMode === 'create') {
      setProvForm(buildProviderForm(tenantTimezone, null));
      setProvError(null);
    } else if (drawerMode === 'edit' && editingProvider) {
      setProvForm(buildProviderForm(tenantTimezone, editingProvider));
      setProvError(null);
    }
  }, [drawerMode, editingProvider, tenantTimezone]);

  const saveProviderMutation = useMutation({
    mutationFn: () => {
      if (drawerMode === 'edit' && editingProvider) {
        const payload: Record<string, unknown> = {
          displayName: provForm.displayName.trim(),
          slug: provForm.slug.trim().toLowerCase(),
          timezone: provForm.timezone.trim(),
          serviceIds: provForm.serviceIds,
          isActive: provForm.isActive,
        };
        if (provForm.bio.trim()) payload.bio = provForm.bio.trim();
        if (provForm.specialty.trim()) payload.specialty = provForm.specialty.trim();

        return apiFetch<ProviderItem>(
          `/api/v1/tenants/${tenantId}/providers/${editingProvider._id}`,
          {
            method: 'PATCH',
            body: payload,
          },
        );
      }

      const payload: Record<string, unknown> = {
        userId: provForm.userId,
        displayName: provForm.displayName.trim(),
        slug: provForm.slug.trim().toLowerCase(),
        timezone: provForm.timezone.trim(),
        serviceIds: provForm.serviceIds,
      };
      if (provForm.bio.trim()) payload.bio = provForm.bio.trim();
      if (provForm.specialty.trim()) payload.specialty = provForm.specialty.trim();

      return apiFetch<ProviderItem>(`/api/v1/tenants/${tenantId}/providers`, {
        method: 'POST',
        body: payload,
      });
    },
    onSuccess: () => {
      toast.success(
        drawerMode === 'edit' ? 'Provider profile updated.' : 'Provider profile created.',
      );
      setDrawerMode(null);
      setEditingProvider(null);
      void queryClient.invalidateQueries({ queryKey: ['admin', tenantId, 'providers'] });
    },
    onError: (err) => {
      const msg = getErrorMessage(err);
      setProvError(msg);
      toast.error(msg, 'Unable to save provider');
    },
  });

  const toggleProviderMutation = useMutation({
    mutationFn: (prov: ProviderItem) => {
      setMutatingProviderId(prov._id);
      return apiFetch(`/api/v1/tenants/${tenantId}/providers/${prov._id}`, {
        method: 'PATCH',
        body: { isActive: !prov.isActive },
      });
    },
    onSuccess: (_data, prov) => {
      setTogglingProvider(null);
      toast.success(
        prov.isActive ? `${prov.displayName} disabled.` : `${prov.displayName} enabled.`,
      );
      void queryClient.invalidateQueries({ queryKey: ['admin', tenantId, 'providers'] });
    },
    onError: (err) => toast.error(getErrorMessage(err), 'Failed to update provider'),
    onSettled: () => setMutatingProviderId(null),
  });

  // Member Role / Status Editor Drawer
  const [editingMember, setEditingMember] = useState<TenantMemberItem | null>(null);
  const [editMemberRole, setEditMemberRole] = useState<'TENANT_ADMIN' | 'PROVIDER' | 'CUSTOMER'>(
    'PROVIDER',
  );
  const [editMemberStatus, setEditMemberStatus] = useState<'ACTIVE' | 'SUSPENDED'>('ACTIVE');
  const [memberError, setMemberError] = useState<string | null>(null);

  useEffect(() => {
    if (editingMember) {
      setEditMemberRole(editingMember.role);
      setEditMemberStatus(editingMember.status === 'SUSPENDED' ? 'SUSPENDED' : 'ACTIVE');
      setMemberError(null);
    }
  }, [editingMember]);

  const updateMemberMutation = useMutation({
    mutationFn: () => {
      const body: Record<string, string> = { role: editMemberRole };
      if (editingMember && editingMember.status !== 'INVITED') {
        body.status = editMemberStatus;
      }
      return apiFetch(
        `/api/v1/tenants/${tenantId}/members/${editingMember!._id}`,
        {
          method: 'PATCH',
          body,
        },
      );
    },
    onSuccess: () => {
      setEditingMember(null);
      toast.success('Team member updated.');
      void queryClient.invalidateQueries({ queryKey: ['admin', tenantId, 'members'] });
    },
    onError: (err) => {
      const msg = getErrorMessage(err);
      setMemberError(msg);
      toast.error(msg, 'Unable to update member');
    },
  });

  const handleSaveProvider = (e: FormEvent) => {
    e.preventDefault();
    setProvError(null);
    saveProviderMutation.mutate();
  };

  const eligibleStaff = useMemo(
    () =>
      (eligibleStaffQuery.data?.data ?? []).filter(
        (m) =>
          m.status === 'ACTIVE' &&
          (m.role === 'PROVIDER' || m.role === 'TENANT_ADMIN') &&
          !existingProviderUserIds.has(m.userId),
      ),
    [eligibleStaffQuery.data, existingProviderUserIds],
  );

  return (
    <div className="space-y-6">
      {/* Providers Card */}
      <Card>
        <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle>Bookable Providers</CardTitle>
            <CardDescription>
              Link active staff members to public provider profiles and assign active services.
            </CardDescription>
          </div>
          <Button
            size="sm"
            onClick={() => {
              setEditingProvider(null);
              setDrawerMode('create');
            }}
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            New Provider Profile
          </Button>
        </CardHeader>
        <CardContent>
          {providersLoading ? (
            <div className="space-y-2.5">
              {Array.from({ length: 3 }).map((_, i) => (
                <Skeleton key={i} className="h-14 w-full rounded-lg" />
              ))}
            </div>
          ) : providers.length === 0 ? (
            <EmptyState
              icon={<Users className="h-5 w-5" />}
              title="No provider profiles yet"
              description="Create a provider profile for yourself or an active staff member to start accepting bookings."
              action={
                <Button
                  size="sm"
                  onClick={() => {
                    setEditingProvider(null);
                    setDrawerMode('create');
                  }}
                >
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  Create Provider Profile
                </Button>
              }
            />
          ) : (
            <ResponsiveTableWrapper ariaLabel="Providers list">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs uppercase text-slate-600">
                    <th className="px-4 py-3">Provider</th>
                    <th className="px-4 py-3">Timezone</th>
                    <th className="px-4 py-3">Services</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {providers.map((prov) => {
                    const rowBusy = mutatingProviderId === prov._id;
                    return (
                      <tr key={prov._id} className="hover:bg-slate-50/60">
                        <td className="px-4 py-3">
                          <p className="font-semibold text-slate-900">{prov.displayName}</p>
                          <p className="text-xs text-slate-600">
                            <span className="font-mono">/{prov.slug}</span>
                            {prov.specialty ? ` · ${prov.specialty}` : ''}
                          </p>
                        </td>
                        <td className="px-4 py-3 font-mono text-xs text-slate-700">
                          {prov.timezone}
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-700 tabular-nums">
                          {prov.serviceIds.length} assigned
                        </td>
                        <td className="px-4 py-3">
                          <Badge variant={prov.isActive ? 'success' : 'neutral'}>
                            {prov.isActive ? 'Active' : 'Inactive'}
                          </Badge>
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex justify-end gap-2">
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => {
                                setEditingProvider(prov);
                                setDrawerMode('edit');
                              }}
                            >
                              <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                              Edit
                            </Button>
                            <Button
                              variant="secondary"
                              size="sm"
                              loading={rowBusy && toggleProviderMutation.isPending}
                              disabled={rowBusy}
                              onClick={() =>
                                prov.isActive
                                  ? setTogglingProvider(prov)
                                  : toggleProviderMutation.mutate(prov)
                              }
                            >
                              {prov.isActive ? 'Disable' : 'Enable'}
                            </Button>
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

      {/* Invite & Team Memberships */}
      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-1">
          <CardHeader>
            <CardTitle>Invite Team Member</CardTitle>
            <CardDescription>
              Send an email invitation to add a Provider or Tenant Admin.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                inviteMemberMutation.mutate();
              }}
              className="space-y-3"
            >
              <Input
                label="Email"
                type="email"
                placeholder="doctor@acme.com"
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                required
              />
              <Select
                label="Role"
                value={inviteRole}
                onChange={(e) => setInviteRole(e.target.value as 'PROVIDER' | 'TENANT_ADMIN')}
                options={[
                  { value: 'PROVIDER', label: 'Provider' },
                  { value: 'TENANT_ADMIN', label: 'Tenant Admin' },
                ]}
              />
              <Input
                label="Full Name (optional)"
                placeholder="Dr. Jane Smith"
                value={inviteFullName}
                onChange={(e) => setInviteFullName(e.target.value)}
              />
              <Button
                type="submit"
                className="w-full"
                loading={inviteMemberMutation.isPending}
              >
                <UserPlus className="h-4 w-4" aria-hidden="true" />
                Send Invitation
              </Button>
            </form>
          </CardContent>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <CardTitle>Team Memberships</CardTitle>
              <CardDescription>Manage roles and workspace access status.</CardDescription>
            </div>
            <div className="flex flex-wrap gap-2">
              <div className="w-36">
                <Select
                  aria-label="Filter member role"
                  value={memberRoleFilter}
                  onChange={(e) => {
                    setMemberRoleFilter(e.target.value);
                    setMemberPage(1);
                  }}
                  options={[
                    { value: '', label: 'All Roles' },
                    { value: 'TENANT_ADMIN', label: 'Tenant Admin' },
                    { value: 'PROVIDER', label: 'Provider' },
                    { value: 'CUSTOMER', label: 'Customer' },
                  ]}
                />
              </div>
              <div className="w-36">
                <Select
                  aria-label="Filter member status"
                  value={memberStatusFilter}
                  onChange={(e) => {
                    setMemberStatusFilter(e.target.value);
                    setMemberPage(1);
                  }}
                  options={[
                    { value: '', label: 'All Statuses' },
                    { value: 'ACTIVE', label: 'Active' },
                    { value: 'INVITED', label: 'Invited' },
                    { value: 'SUSPENDED', label: 'Suspended' },
                  ]}
                />
              </div>
            </div>
          </CardHeader>

          <CardContent className="space-y-4">
            {membersQuery.isLoading ? (
              <div className="space-y-2.5">
                {Array.from({ length: 4 }).map((_, i) => (
                  <Skeleton key={i} className="h-12 w-full rounded-lg" />
                ))}
              </div>
            ) : (membersQuery.data?.data.length ?? 0) === 0 ? (
              <p className="text-sm text-slate-500">No members match the selected filters.</p>
            ) : (
              <>
                <ResponsiveTableWrapper ariaLabel="Team memberships">
                  <table className="w-full text-left text-sm">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50/70 text-xs uppercase text-slate-600">
                        <th className="px-4 py-2.5">Member</th>
                        <th className="px-4 py-2.5">Role</th>
                        <th className="px-4 py-2.5">Status</th>
                        <th className="px-4 py-2.5 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {membersQuery.data?.data.map((m) => (
                        <tr key={m._id} className="hover:bg-slate-50/60">
                          <td className="px-4 py-2.5">
                            <p className="font-medium text-slate-900">
                              {m.user?.fullName ?? m.userId}
                            </p>
                            <p className="text-xs text-slate-600">{m.user?.email ?? '—'}</p>
                          </td>
                          <td className="px-4 py-2.5">
                            <Badge variant="info">{m.role}</Badge>
                          </td>
                          <td className="px-4 py-2.5">
                            <Badge variant={statusBadgeVariant(m.status)}>{m.status}</Badge>
                          </td>
                          <td className="px-4 py-2.5 text-right">
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => setEditingMember(m)}
                            >
                              <UserCog className="h-3.5 w-3.5" aria-hidden="true" />
                              Manage
                            </Button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </ResponsiveTableWrapper>

                {membersQuery.data && membersQuery.data.meta.totalPages > 1 ? (
                  <div className="flex items-center justify-between text-xs text-slate-600">
                    <span>
                      Page {membersQuery.data.meta.page} of {membersQuery.data.meta.totalPages} (
                      {membersQuery.data.meta.total} total)
                    </span>
                    <div className="flex gap-2">
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={memberPage <= 1}
                        onClick={() => setMemberPage((p) => Math.max(1, p - 1))}
                      >
                        Previous
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={memberPage >= membersQuery.data.meta.totalPages}
                        onClick={() => setMemberPage((p) => p + 1)}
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
      </div>

      {/* Create / Edit Provider Drawer */}
      <Drawer
        open={drawerMode !== null}
        onClose={() => {
          setDrawerMode(null);
          setEditingProvider(null);
        }}
        title={
          drawerMode === 'edit'
            ? `Edit Provider: ${editingProvider?.displayName ?? ''}`
            : 'New Provider Profile'
        }
        description="Configure public provider details, timezone, and assigned active services."
        size="md"
      >
        <form onSubmit={handleSaveProvider} className="space-y-4">
          {provError ? <Alert variant="error">{provError}</Alert> : null}

          {drawerMode === 'create' ? (
            <Select
              label="Active Staff Member"
              value={provForm.userId}
              onChange={(e) => {
                const uid = e.target.value;
                const staff = eligibleStaff.find((m) => m.userId === uid);
                const fullName = staff?.user?.fullName ?? '';
                setProvForm((prev) => ({
                  ...prev,
                  userId: uid,
                  displayName: prev.displayName || fullName,
                  slug:
                    !prev.slugTouched && fullName
                      ? slugify(fullName, 60)
                      : prev.slug,
                }));
              }}
              required
            >
              <option value="">Select active staff member...</option>
              {eligibleStaff.map((m) => (
                <option key={m._id} value={m.userId}>
                  {m.user?.fullName ?? m.userId} ({m.role})
                </option>
              ))}
            </Select>
          ) : null}

          <div className="grid gap-4 sm:grid-cols-2">
            <Input
              label="Display Name"
              placeholder="Dr. Jane Smith"
              value={provForm.displayName}
              onChange={(e) => {
                const next = e.target.value;
                setProvForm((prev) => ({
                  ...prev,
                  displayName: next,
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
              placeholder="dr-jane-smith"
              value={provForm.slug}
              onChange={(e) =>
                setProvForm((prev) => ({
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
              label="Specialty (optional)"
              placeholder="Physiotherapy"
              value={provForm.specialty}
              onChange={(e) => setProvForm((prev) => ({ ...prev, specialty: e.target.value }))}
            />
            <div>
              <Input
                label="IANA Timezone"
                list="admin-provider-tz-list"
                placeholder="America/New_York"
                value={provForm.timezone}
                onChange={(e) => setProvForm((prev) => ({ ...prev, timezone: e.target.value }))}
                required
              />
              <datalist id="admin-provider-tz-list">
                {COMMON_TIMEZONES.map((tz) => (
                  <option key={tz} value={tz} />
                ))}
              </datalist>
            </div>
          </div>

          <Textarea
            label="Bio (optional)"
            placeholder="Share credentials, background, and session approach..."
            value={provForm.bio}
            onChange={(e) => setProvForm((prev) => ({ ...prev, bio: e.target.value }))}
            rows={3}
          />

          <div>
            <p className="mb-2 text-sm font-medium text-slate-800">
              Assigned Active Services
            </p>
            {activeServices.length === 0 ? (
              <p className="text-xs text-slate-500">
                No active services available. Create or activate a service first.
              </p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {activeServices.map((svc) => {
                  const checked = provForm.serviceIds.includes(svc._id);
                  return (
                    <label
                      key={svc._id}
                      className={`inline-flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                        checked
                          ? 'border-[#0F766E] bg-teal-50 text-[#0F766E]'
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setProvForm((prev) => ({
                            ...prev,
                            serviceIds: checked
                              ? prev.serviceIds.filter((id) => id !== svc._id)
                              : [...prev.serviceIds, svc._id],
                          }))
                        }
                        className="h-3.5 w-3.5 rounded border-slate-300 text-[#0F766E] focus:ring-[#0F766E]"
                      />
                      <span>{svc.name}</span>
                    </label>
                  );
                })}
              </div>
            )}
          </div>

          {drawerMode === 'edit' ? (
            <label className="flex cursor-pointer items-center gap-2.5 rounded-lg border border-slate-200 bg-slate-50/70 p-3 text-sm font-medium text-slate-900">
              <input
                type="checkbox"
                checked={provForm.isActive}
                onChange={(e) =>
                  setProvForm((prev) => ({ ...prev, isActive: e.target.checked }))
                }
                className="h-4 w-4 rounded border-slate-300 text-[#0F766E] focus:ring-[#0F766E]"
              />
              <span>Provider profile is active for bookings</span>
            </label>
          ) : null}

          <div className="flex justify-end gap-2 pt-2">
            <Button
              variant="secondary"
              onClick={() => {
                setDrawerMode(null);
                setEditingProvider(null);
              }}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              loading={saveProviderMutation.isPending}
              disabled={drawerMode === 'create' && !provForm.userId}
            >
              {drawerMode === 'edit' ? 'Save Changes' : 'Create Provider'}
            </Button>
          </div>
        </form>
      </Drawer>

      {/* Disable Provider Confirmation */}
      <ConfirmDialog
        open={Boolean(togglingProvider)}
        onClose={() => setTogglingProvider(null)}
        onConfirm={() => {
          if (togglingProvider) {
            toggleProviderMutation.mutate(togglingProvider);
          }
        }}
        loading={toggleProviderMutation.isPending}
        title="Disable provider profile?"
        description={
          togglingProvider
            ? `"${togglingProvider.displayName}" will no longer appear for new bookings. Existing appointments remain scheduled.`
            : undefined
        }
        confirmLabel="Disable Provider"
        variant="danger"
      />

      {/* Team Member Role / Status Drawer */}
      <Drawer
        open={Boolean(editingMember)}
        onClose={() => setEditingMember(null)}
        title="Manage Team Member"
        description={editingMember?.user?.email ?? editingMember?.userId}
        size="sm"
      >
        {editingMember ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setMemberError(null);
              updateMemberMutation.mutate();
            }}
            className="space-y-4"
          >
            {memberError ? <Alert variant="error">{memberError}</Alert> : null}

            <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 text-sm">
              <p className="font-semibold text-slate-900">
                {editingMember.user?.fullName ?? editingMember.userId}
              </p>
              <p className="text-xs text-slate-600">{editingMember.user?.email}</p>
            </div>

            <Select
              label="Workspace Role"
              value={editMemberRole}
              onChange={(e) =>
                setEditMemberRole(
                  e.target.value as 'TENANT_ADMIN' | 'PROVIDER' | 'CUSTOMER',
                )
              }
              options={[
                { value: 'TENANT_ADMIN', label: 'Tenant Admin' },
                { value: 'PROVIDER', label: 'Provider' },
                { value: 'CUSTOMER', label: 'Customer' },
              ]}
            />

            {editingMember.status === 'INVITED' ? (
              <Alert variant="info">
                This member has not accepted their invitation yet. Status remains INVITED until they
                complete onboarding.
              </Alert>
            ) : (
              <Select
                label="Membership Status"
                value={editMemberStatus}
                onChange={(e) =>
                  setEditMemberStatus(e.target.value as 'ACTIVE' | 'SUSPENDED')
                }
                options={[
                  { value: 'ACTIVE', label: 'Active' },
                  { value: 'SUSPENDED', label: 'Suspended' },
                ]}
              />
            )}

            <div className="flex justify-end gap-2 pt-2">
              <Button variant="secondary" onClick={() => setEditingMember(null)}>
                Cancel
              </Button>
              <Button type="submit" loading={updateMemberMutation.isPending}>
                Save Member
              </Button>
            </div>
          </form>
        ) : null}
      </Drawer>
    </div>
  );
}
