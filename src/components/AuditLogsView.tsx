import React, { useCallback, useEffect, useState } from 'react';
import { Download, RefreshCw, Search, ShieldAlert } from 'lucide-react';
import { apiFetch, downloadAuthenticatedFile, formatTimestamp } from '../lib/api.ts';
import type { AuditLogRecord } from '../../shared/types.ts';

const ENTITY_OPTIONS = [
  { value: 'all', label: 'All Entities' },
  { value: 'user', label: 'Users & Auth' },
  { value: 'settings', label: 'Settings' },
  { value: 'invoices', label: 'Invoices' },
  { value: 'quotes', label: 'Quotes' },
  { value: 'payments', label: 'Payments' },
  { value: 'tickets', label: 'Tickets' },
  { value: 'jobcards', label: 'Jobcards' },
  { value: 'projects', label: 'Projects' },
  { value: 'expenses', label: 'Expenses' },
  { value: 'stock', label: 'Stock & Inventory' },
  { value: 'supplier', label: 'Suppliers' },
  { value: 'purchase_order', label: 'Purchase Orders' },
  { value: 'rma', label: 'RMA Claims' },
];

export const AuditLogsView: React.FC = () => {
  const [items, setItems] = useState<AuditLogRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [entityType, setEntityType] = useState('all');
  const [expandedId, setExpandedId] = useState<number | null>(null);

  const loadLogs = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (search.trim()) qs.set('search', search.trim());
      if (entityType !== 'all') qs.set('entity_type', entityType);
      qs.set('limit', '150');
      const res = await apiFetch<{ items: AuditLogRecord[]; total: number }>(
        `/audit-logs?${qs.toString()}`,
      );
      setItems(res.items);
      setTotal(res.total);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load audit log');
    } finally {
      setLoading(false);
    }
  }, [entityType, search]);

  useEffect(() => {
    void loadLogs();
  }, [loadLogs]);

  function badgeClass(action: string): string {
    if (action.includes('DELETE') || action.includes('LOCKED') || action.includes('RESET')) {
      return 'bg-red-50 text-red-700 border-red-200';
    }
    if (action.includes('FAILED') || action.includes('RMA')) {
      return 'bg-amber-50 text-amber-800 border-amber-200';
    }
    if (action.includes('LOGIN') || action.includes('UNLOCK') || action.includes('GRN')) {
      return 'bg-emerald-50 text-emerald-700 border-emerald-200';
    }
    return 'bg-slate-100 text-slate-700 border-slate-200';
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4">
        <div className="flex items-start gap-2.5">
          <div className="rounded-lg bg-slate-100 p-2 text-slate-700">
            <ShieldAlert className="h-4 w-4" />
          </div>
          <div>
            <h3 className="font-display text-sm font-semibold text-slate-900">
              System-Wide Audit Trail
            </h3>
            <p className="text-xs text-slate-500">
              Immutable ledger of sign-ins, lockouts, role changes, settings edits, billing, tickets, projects, POs, and RMAs ({total} records).
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void loadLogs()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => {
              const qs = new URLSearchParams();
              if (search.trim()) qs.set('search', search.trim());
              if (entityType !== 'all') qs.set('entity_type', entityType);
              void downloadAuthenticatedFile(
                `/audit-logs/export?${qs.toString()}`,
                `ismp-audit-log-${new Date().toISOString().slice(0, 10)}.csv`,
              ).catch((err) => setError(err instanceof Error ? err.message : 'Export failed'));
            }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800"
          >
            <Download className="h-3.5 w-3.5" />
            Export CSV
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2.5">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search actor, action, invoice, ticket, or summary..."
            className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
          />
        </div>
        <select
          value={entityType}
          onChange={(e) => setEntityType(e.target.value)}
          className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-800 focus:border-blue-600 focus:outline-none"
        >
          {ENTITY_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
      </div>

      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700">
          {error}
        </div>
      )}

      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-2.5 whitespace-nowrap">Timestamp</th>
                <th className="px-4 py-2.5 whitespace-nowrap">Actor</th>
                <th className="px-4 py-2.5 whitespace-nowrap">Action</th>
                <th className="px-4 py-2.5 whitespace-nowrap">Entity</th>
                <th className="px-4 py-2.5">Summary</th>
                <th className="px-4 py-2.5 whitespace-nowrap">IP</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading && (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                    Loading audit log...
                  </td>
                </tr>
              )}
              {!loading && items.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                    No audit records match your filter.
                  </td>
                </tr>
              )}
              {!loading &&
                items.map((log) => {
                  const isOpen = expandedId === log.id;
                  return (
                    <React.Fragment key={log.id}>
                      <tr
                        onClick={() => setExpandedId(isOpen ? null : log.id)}
                        className="cursor-pointer hover:bg-slate-50"
                      >
                        <td className="px-4 py-2.5 font-mono text-[11px] text-slate-600 whitespace-nowrap tabular-nums">
                          {formatTimestamp(log.created_at)}
                        </td>
                        <td className="px-4 py-2.5 whitespace-nowrap">
                          <div className="font-medium text-slate-900">{log.actor_name}</div>
                          <div className="text-[11px] text-slate-500">
                            {log.actor_role}
                            {log.actor_email ? ` · ${log.actor_email}` : ''}
                          </div>
                        </td>
                        <td className="px-4 py-2.5 whitespace-nowrap">
                          <span
                            className={`inline-flex rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold ${badgeClass(log.action)}`}
                          >
                            {log.action}
                          </span>
                        </td>
                        <td className="px-4 py-2.5 whitespace-nowrap text-slate-700">
                          <div className="font-medium">{log.entity_type}</div>
                          {log.entity_label && (
                            <div className="font-mono text-[10px] text-slate-500">
                              {log.entity_label}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-2.5 text-slate-700">{log.summary}</td>
                        <td className="px-4 py-2.5 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                          {log.ip_address || '—'}
                        </td>
                      </tr>
                      {isOpen && log.metadata_json && log.metadata_json !== '{}' && (
                        <tr className="bg-slate-50/70">
                          <td colSpan={6} className="px-4 py-2.5">
                            <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500 mb-1">
                              Event Metadata (Secrets Redacted)
                            </div>
                            <pre className="max-h-44 overflow-auto rounded-lg border border-slate-200 bg-white p-2.5 font-mono text-[11px] text-slate-700">
                              {(() => {
                                try {
                                  return JSON.stringify(JSON.parse(log.metadata_json), null, 2);
                                } catch {
                                  return log.metadata_json;
                                }
                              })()}
                            </pre>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
