import { useQuery } from '@tanstack/react-query';
import { Download, Eye, Shield } from 'lucide-react';
import { useState } from 'react';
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
} from '../../../components/Ui';
import { apiFetchPaginated } from '../../../lib/api';
import { downloadCsv, formatDateTimeInZone } from '../../../lib/format';
import { AUDIT_RESOURCE_TYPE_OPTIONS, type AuditLogItem } from './types';
import { getErrorMessage } from './utils';

interface AuditLogsTabProps {
  tenantId: string;
  tenantSlug: string;
  tenantTimezone: string;
}

export function AuditLogsTab({ tenantId, tenantSlug, tenantTimezone }: AuditLogsTabProps) {
  const [resourceType, setResourceType] = useState('');
  const [actionFilter, setActionFilter] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [page, setPage] = useState(1);
  const [selectedLog, setSelectedLog] = useState<AuditLogItem | null>(null);

  const logsQuery = useQuery({
    queryKey: [
      'admin',
      tenantId,
      'audit-logs',
      resourceType,
      actionFilter,
      fromDate,
      toDate,
      page,
    ],
    enabled: Boolean(tenantId),
    queryFn: () => {
      const params = new URLSearchParams({ page: String(page), limit: '20' });
      if (resourceType) params.set('resourceType', resourceType);
      if (actionFilter.trim()) params.set('action', actionFilter.trim().toUpperCase());
      if (fromDate) params.set('fromUtc', new Date(`${fromDate}T00:00:00.000Z`).toISOString());
      if (toDate) params.set('toUtc', new Date(`${toDate}T23:59:59.999Z`).toISOString());
      return apiFetchPaginated<AuditLogItem>(
        `/api/v1/tenants/${tenantId}/audit-logs?${params.toString()}`,
      );
    },
  });

  const handleExportCsv = () => {
    const items = logsQuery.data?.data ?? [];
    downloadCsv(
      `${tenantSlug}-audit-logs-page-${page}.csv`,
      [
        'Timestamp (UTC)',
        'Action',
        'Resource Type',
        'Resource ID',
        'Actor Role',
        'Actor User ID',
        'Correlation ID',
        'Metadata',
      ],
      items.map((log) => [
        log.createdAt,
        log.action,
        log.resourceType,
        log.resourceId,
        log.actorRole,
        log.actorUserId ?? '',
        log.correlationId ?? '',
        log.metadata ? JSON.stringify(log.metadata) : '',
      ]),
    );
  };

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle>Audit Logs</CardTitle>
            <CardDescription>
              Immutable activity trail across bookings, payments, catalog, and team changes.
            </CardDescription>
          </div>
          <Button
            variant="secondary"
            size="sm"
            disabled={(logsQuery.data?.data.length ?? 0) === 0}
            onClick={handleExportCsv}
          >
            <Download className="h-4 w-4" aria-hidden="true" />
            Export CSV
          </Button>
        </CardHeader>

        <CardContent className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Select
              label="Resource Type"
              value={resourceType}
              onChange={(e) => {
                setResourceType(e.target.value);
                setPage(1);
              }}
              options={AUDIT_RESOURCE_TYPE_OPTIONS}
            />
            <Input
              label="Action (exact)"
              placeholder="e.g. BOOKING_CREATED"
              value={actionFilter}
              onChange={(e) => {
                setActionFilter(e.target.value);
                setPage(1);
              }}
            />
            <Input
              label="From Date (UTC)"
              type="date"
              value={fromDate}
              onChange={(e) => {
                setFromDate(e.target.value);
                setPage(1);
              }}
            />
            <Input
              label="To Date (UTC)"
              type="date"
              value={toDate}
              onChange={(e) => {
                setToDate(e.target.value);
                setPage(1);
              }}
            />
          </div>

          {logsQuery.isLoading ? (
            <div className="space-y-2.5">
              {Array.from({ length: 5 }).map((_, i) => (
                <Skeleton key={i} className="h-12 w-full rounded-lg" />
              ))}
            </div>
          ) : logsQuery.error ? (
            <Alert variant="error">{getErrorMessage(logsQuery.error)}</Alert>
          ) : (logsQuery.data?.data.length ?? 0) === 0 ? (
            <EmptyState
              icon={<Shield className="h-5 w-5" />}
              title="No audit events match your filters"
              description="Try clearing the action or date filter to inspect earlier events."
            />
          ) : (
            <>
              <ResponsiveTableWrapper ariaLabel="Audit log entries">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/70 text-xs uppercase text-slate-600">
                      <th className="px-4 py-3">Time</th>
                      <th className="px-4 py-3">Action</th>
                      <th className="px-4 py-3">Resource</th>
                      <th className="px-4 py-3">Actor Role</th>
                      <th className="px-4 py-3 text-right">Details</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {logsQuery.data?.data.map((log) => (
                      <tr key={log._id} className="hover:bg-slate-50/60">
                        <td className="px-4 py-3 text-xs text-slate-700 tabular-nums">
                          {formatDateTimeInZone(log.createdAt, tenantTimezone)}
                        </td>
                        <td className="px-4 py-3 font-mono text-xs font-semibold text-slate-900">
                          {log.action}
                        </td>
                        <td className="px-4 py-3 text-xs">
                          <Badge variant="neutral">{log.resourceType}</Badge>
                          <span className="ml-2 font-mono text-slate-600">
                            {log.resourceId.slice(-8)}
                          </span>
                        </td>
                        <td className="px-4 py-3">
                          <Badge variant="info">{log.actorRole}</Badge>
                        </td>
                        <td className="px-4 py-3 text-right">
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => setSelectedLog(log)}
                          >
                            <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                            Inspect
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </ResponsiveTableWrapper>

              {logsQuery.data && logsQuery.data.meta.totalPages > 1 ? (
                <div className="flex items-center justify-between text-xs text-slate-600">
                  <span>
                    Page {logsQuery.data.meta.page} of {logsQuery.data.meta.totalPages} (
                    {logsQuery.data.meta.total} total)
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
                      disabled={page >= logsQuery.data.meta.totalPages}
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

      <Drawer
        open={Boolean(selectedLog)}
        onClose={() => setSelectedLog(null)}
        title={selectedLog?.action ?? 'Audit Event'}
        description={
          selectedLog ? formatDateTimeInZone(selectedLog.createdAt, tenantTimezone) : undefined
        }
        size="md"
      >
        {selectedLog ? (
          <div className="space-y-4 text-sm">
            <dl className="grid grid-cols-2 gap-3 rounded-xl border border-slate-200 bg-slate-50/70 p-4 text-xs">
              <div>
                <dt className="text-slate-500">Resource Type</dt>
                <dd className="mt-0.5 font-semibold text-slate-900">{selectedLog.resourceType}</dd>
              </div>
              <div>
                <dt className="text-slate-500">Resource ID</dt>
                <dd className="mt-0.5 font-mono text-slate-900 break-all">
                  {selectedLog.resourceId}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Actor Role</dt>
                <dd className="mt-0.5 font-semibold text-slate-900">{selectedLog.actorRole}</dd>
              </div>
              <div>
                <dt className="text-slate-500">Actor User ID</dt>
                <dd className="mt-0.5 font-mono text-slate-900 break-all">
                  {selectedLog.actorUserId ?? 'System'}
                </dd>
              </div>
              {selectedLog.correlationId ? (
                <div className="col-span-2">
                  <dt className="text-slate-500">Correlation / Request ID</dt>
                  <dd className="mt-0.5 font-mono text-slate-900 break-all">
                    {selectedLog.correlationId}
                  </dd>
                </div>
              ) : null}
            </dl>

            <div>
              <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-600">
                Metadata
              </p>
              <pre className="overflow-x-auto rounded-xl border border-slate-200 bg-slate-900 p-4 font-mono text-xs text-slate-100">
                {JSON.stringify(selectedLog.metadata ?? {}, null, 2)}
              </pre>
            </div>
          </div>
        ) : null}
      </Drawer>
    </div>
  );
}
