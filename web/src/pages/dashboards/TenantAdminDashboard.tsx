import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  BarChart3,
  CalendarCheck2,
  CalendarClock,
  Check,
  Copy,
  CreditCard,
  ExternalLink,
  Plus,
  Scissors,
  Settings,
  Shield,
  Users,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { AvailabilityEditor } from '../../components/AvailabilityEditor';
import { useToast } from '../../components/Toast';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardContent,
  Select,
  Tabs,
  buttonClassName,
  type TabItem,
} from '../../components/Ui';
import { apiFetch, apiFetchPaginated } from '../../lib/api';
import { useAuth } from '../../lib/auth-context';
import { bindSocketReconnectInvalidation, getOrCreateSocket } from '../../lib/socket';
import { AuditLogsTab } from './admin/AuditLogsTab';
import { BookingsTab } from './admin/BookingsTab';
import { CreateTenantForm } from './admin/CreateTenantForm';
import { OverviewTab } from './admin/OverviewTab';
import { PaymentsTab } from './admin/PaymentsTab';
import { ProvidersTeamTab } from './admin/ProvidersTeamTab';
import { ServicesTab } from './admin/ServicesTab';
import { SettingsTab } from './admin/SettingsTab';
import type {
  AdminTab,
  ProviderItem,
  ReconciliationAlertEvent,
  ServiceItem,
  TenantAdminView,
} from './admin/types';

export function TenantAdminDashboard() {
  const { memberships, activeTenantId, setActiveTenantId } = useAuth();
  const queryClient = useQueryClient();
  const toast = useToast();

  const adminMemberships = useMemo(
    () => memberships.filter((m) => m.role === 'TENANT_ADMIN' && m.status === 'ACTIVE'),
    [memberships],
  );

  const selectedTenantId = useMemo(() => {
    if (activeTenantId && adminMemberships.some((m) => m.tenantId === activeTenantId)) {
      return activeTenantId;
    }
    return adminMemberships[0]?.tenantId ?? null;
  }, [activeTenantId, adminMemberships]);

  const [showCreateForm, setShowCreateForm] = useState(false);
  const [activeTab, setActiveTab] = useState<AdminTab>('overview');
  const [liveAlerts, setLiveAlerts] = useState<ReconciliationAlertEvent[]>([]);
  const [copiedLink, setCopiedLink] = useState(false);
  const [selectedAvailabilityProviderId, setSelectedAvailabilityProviderId] = useState('');

  // Socket.IO admin room subscription
  useEffect(() => {
    if (!selectedTenantId) return;
    const socket = getOrCreateSocket();
    if (!socket) return;

    const subscribe = () => {
      socket.emit('subscribe:admin', { tenantId: selectedTenantId });
    };
    subscribe();

    const unbindReconnect = bindSocketReconnectInvalidation(socket, queryClient);

    const invalidateAdminData = () => {
      void queryClient.invalidateQueries({ queryKey: ['admin', selectedTenantId] });
      void queryClient.invalidateQueries({ queryKey: ['bookings', selectedTenantId] });
    };

    const handleReconciliationAlert = (payload: ReconciliationAlertEvent) => {
      if (payload.tenantId === selectedTenantId) {
        setLiveAlerts((prev) => [payload, ...prev.slice(0, 4)]);
        toast.info(payload.message, 'Reconciliation Alert');
        invalidateAdminData();
      }
    };

    socket.on('booking:created', invalidateAdminData);
    socket.on('booking:confirmed', invalidateAdminData);
    socket.on('booking:cancelled', invalidateAdminData);
    socket.on('booking:expired', invalidateAdminData);
    socket.on('payment:updated', invalidateAdminData);
    socket.on('reconciliation:alert', handleReconciliationAlert);

    return () => {
      socket.emit('unsubscribe:admin', { tenantId: selectedTenantId });
      socket.off('booking:created', invalidateAdminData);
      socket.off('booking:confirmed', invalidateAdminData);
      socket.off('booking:cancelled', invalidateAdminData);
      socket.off('booking:expired', invalidateAdminData);
      socket.off('payment:updated', invalidateAdminData);
      socket.off('reconciliation:alert', handleReconciliationAlert);
      unbindReconnect();
    };
  }, [selectedTenantId, queryClient, toast]);

  const tenantQuery = useQuery({
    queryKey: ['admin', selectedTenantId, 'tenant'],
    enabled: Boolean(selectedTenantId),
    queryFn: () => apiFetch<TenantAdminView>(`/api/v1/tenants/${selectedTenantId}`),
  });

  const servicesQuery = useQuery({
    queryKey: ['admin', selectedTenantId, 'services'],
    enabled: Boolean(selectedTenantId),
    queryFn: () =>
      apiFetchPaginated<ServiceItem>(`/api/v1/tenants/${selectedTenantId}/services?limit=100`),
  });

  const providersQuery = useQuery({
    queryKey: ['admin', selectedTenantId, 'providers'],
    enabled: Boolean(selectedTenantId),
    queryFn: () =>
      apiFetchPaginated<ProviderItem>(`/api/v1/tenants/${selectedTenantId}/providers?limit=100`),
  });

  const services = servicesQuery.data?.data ?? [];
  const providers = providersQuery.data?.data ?? [];
  const tenant = tenantQuery.data;

  const effectiveAvailabilityProvider = useMemo(() => {
    if (providers.length === 0) return null;
    return (
      providers.find((p) => p._id === selectedAvailabilityProviderId) ?? providers[0]
    );
  }, [providers, selectedAvailabilityProviderId]);

  const handleCopyStorefrontLink = async () => {
    if (!tenant?.slug) return;
    const url = `${window.location.origin}/t/${tenant.slug}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedLink(true);
      toast.success(`Copied ${url}`);
      window.setTimeout(() => setCopiedLink(false), 2000);
    } catch {
      toast.info(url, 'Storefront URL');
    }
  };

  if (adminMemberships.length === 0 || showCreateForm) {
    return (
      <div className="space-y-6">
        {adminMemberships.length > 0 ? (
          <div className="flex justify-end">
            <Button variant="secondary" size="sm" onClick={() => setShowCreateForm(false)}>
              Back to Admin Dashboard
            </Button>
          </div>
        ) : null}
        <CreateTenantForm
          onCreated={() => {
            setShowCreateForm(false);
          }}
        />
      </div>
    );
  }

  const tabItems: TabItem[] = [
    {
      id: 'overview',
      label: 'Overview',
      icon: <BarChart3 className="h-4 w-4" />,
      panelId: 'admin-panel-overview',
    },
    {
      id: 'bookings',
      label: 'Bookings',
      icon: <CalendarCheck2 className="h-4 w-4" />,
      panelId: 'admin-panel-bookings',
    },
    {
      id: 'services',
      label: 'Services',
      count: services.length,
      icon: <Scissors className="h-4 w-4" />,
      panelId: 'admin-panel-services',
    },
    {
      id: 'team',
      label: 'Providers & Team',
      count: providers.length,
      icon: <Users className="h-4 w-4" />,
      panelId: 'admin-panel-team',
    },
    {
      id: 'availability',
      label: 'Availability',
      icon: <CalendarClock className="h-4 w-4" />,
      panelId: 'admin-panel-availability',
    },
    {
      id: 'payments',
      label: 'Payments',
      icon: <CreditCard className="h-4 w-4" />,
      panelId: 'admin-panel-payments',
    },
    {
      id: 'settings',
      label: 'Business Settings',
      icon: <Settings className="h-4 w-4" />,
      panelId: 'admin-panel-settings',
    },
    {
      id: 'audit',
      label: 'Audit Logs',
      icon: <Shield className="h-4 w-4" />,
      panelId: 'admin-panel-audit',
    },
  ];

  return (
    <div className="space-y-6">
      {/* Workspace Header */}
      <div className="flex flex-col gap-4 rounded-2xl border border-slate-200/90 bg-white p-5 shadow-xs lg:flex-row lg:items-center lg:justify-between">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900">
              {tenant?.name ?? 'Business Admin'}
            </h1>
            {tenant ? (
              <Badge variant={tenant.status === 'ACTIVE' ? 'success' : 'danger'}>
                {tenant.status}
              </Badge>
            ) : null}
          </div>
          <p className="text-sm text-slate-600">
            {tenant ? (
              <>
                <span className="font-mono text-xs">/t/{tenant.slug}</span> · {tenant.timezone} ·{' '}
                {tenant.currency}
              </>
            ) : (
              'Manage services, team, availability, bookings, and payments'
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {adminMemberships.length > 1 ? (
            <div className="w-48">
              <Select
                aria-label="Select admin workspace"
                value={selectedTenantId ?? ''}
                onChange={(e) => setActiveTenantId(e.target.value)}
                options={adminMemberships.map((m) => ({
                  value: m.tenantId,
                  label: m.tenantName,
                }))}
              />
            </div>
          ) : null}

          {tenant?.slug ? (
            <>
              <Button variant="secondary" size="sm" onClick={handleCopyStorefrontLink}>
                {copiedLink ? (
                  <Check className="h-4 w-4 text-emerald-700" aria-hidden="true" />
                ) : (
                  <Copy className="h-4 w-4" aria-hidden="true" />
                )}
                <span>{copiedLink ? 'Copied' : 'Copy Storefront Link'}</span>
              </Button>
              <Link
                to={`/t/${tenant.slug}`}
                className={buttonClassName({ variant: 'secondary', size: 'sm' })}
              >
                <span>Open Storefront</span>
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
            </>
          ) : null}

          <Button variant="primary" size="sm" onClick={() => setShowCreateForm(true)}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            New Business
          </Button>
        </div>
      </div>

      {/* Live Reconciliation Alerts */}
      {liveAlerts.map((alert, idx) => (
        <Alert key={`${alert.bookingId}-${idx}`} variant="warning" title="Live Reconciliation Alert">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              {alert.message} (Booking {alert.bookingId})
            </span>
          </div>
        </Alert>
      ))}

      {/* ARIA Tabs */}
      <Tabs
        items={tabItems}
        activeTab={activeTab}
        onChange={(id) => setActiveTab(id as AdminTab)}
        ariaLabel="Business admin sections"
        idPrefix="admin"
      />

      {/* Active Tab Panel */}
      {selectedTenantId ? (
        <div
          id={`admin-panel-${activeTab}`}
          role="tabpanel"
          aria-labelledby={`admin-tab-${activeTab}`}
        >
          {activeTab === 'overview' ? (
            <OverviewTab
              tenantId={selectedTenantId}
              tenantSlug={tenant?.slug ?? 'workspace'}
              defaultCurrency={tenant?.currency ?? 'USD'}
              providers={providers}
            />
          ) : null}

          {activeTab === 'bookings' ? (
            <BookingsTab
              tenantId={selectedTenantId}
              tenantSlug={tenant?.slug ?? ''}
              tenantTimezone={tenant?.timezone ?? 'UTC'}
              services={services}
              providers={providers}
            />
          ) : null}

          {activeTab === 'services' ? (
            <ServicesTab
              tenantId={selectedTenantId}
              currency={tenant?.currency ?? 'USD'}
              services={services}
              isLoading={servicesQuery.isLoading}
            />
          ) : null}

          {activeTab === 'team' ? (
            <ProvidersTeamTab
              tenantId={selectedTenantId}
              tenantTimezone={tenant?.timezone ?? 'UTC'}
              providers={providers}
              providersLoading={providersQuery.isLoading}
              services={services}
            />
          ) : null}

          {activeTab === 'availability' ? (
            <div className="space-y-6">
              {providers.length > 0 ? (
                <>
                  <Card>
                    <CardContent className="flex flex-col gap-3 py-4 sm:flex-row sm:items-end sm:justify-between">
                      <div className="max-w-xs flex-1">
                        <Select
                          label="Managing Schedule For Provider"
                          value={effectiveAvailabilityProvider?._id ?? ''}
                          onChange={(e) => setSelectedAvailabilityProviderId(e.target.value)}
                          options={providers.map((p) => ({
                            value: p._id,
                            label: `${p.displayName} (${p.timezone})`,
                          }))}
                        />
                      </div>
                      <p className="text-xs text-slate-600">
                        Split shifts, breaks, and date overrides apply in the provider&apos;s
                        timezone.
                      </p>
                    </CardContent>
                  </Card>

                  {effectiveAvailabilityProvider ? (
                    <AvailabilityEditor
                      tenantId={selectedTenantId}
                      providerId={effectiveAvailabilityProvider._id}
                      providerTimezone={effectiveAvailabilityProvider.timezone}
                      providerName={effectiveAvailabilityProvider.displayName}
                      queryKeyPrefix={['admin']}
                    />
                  ) : null}
                </>
              ) : (
                <Alert variant="info">
                  Create a provider profile under Providers &amp; Team first to manage availability.
                </Alert>
              )}
            </div>
          ) : null}

          {activeTab === 'payments' ? (
            <PaymentsTab
              tenantId={selectedTenantId}
              tenantSlug={tenant?.slug ?? 'workspace'}
              tenantTimezone={tenant?.timezone ?? 'UTC'}
            />
          ) : null}

          {activeTab === 'settings' && tenant ? <SettingsTab tenant={tenant} /> : null}

          {activeTab === 'audit' ? (
            <AuditLogsTab
              tenantId={selectedTenantId}
              tenantSlug={tenant?.slug ?? 'workspace'}
              tenantTimezone={tenant?.timezone ?? 'UTC'}
            />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
