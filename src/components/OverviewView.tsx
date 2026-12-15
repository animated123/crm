import React from 'react';
import { ArrowRight, AlertTriangle, Clock, Mail, PackageCheck, ShieldCheck } from 'lucide-react';
import { formatCurrency, formatDateOnly, formatTimestamp, getSlaCountdown } from '../lib/api.ts';
import type {
  AmcContractRecord,
  DashboardSummary,
  NotificationLogRecord,
  StockItemRecord,
  TicketRecord,
  UserAccount,
} from '../../shared/types.ts';

interface OverviewViewProps {
  user: UserAccount;
  summary: DashboardSummary | null;
  tickets: TicketRecord[];
  stockItems: StockItemRecord[];
  amcs: AmcContractRecord[];
  notifications: NotificationLogRecord[];
  nowMs: number;
  onNavigateTab: (tab: string) => void;
  onOpenTicket: (ticketId: number) => void;
  onGenerateRestock: () => void;
}

export const OverviewView: React.FC<OverviewViewProps> = ({
  user,
  summary,
  tickets,
  stockItems,
  amcs,
  notifications,
  nowMs,
  onNavigateTab,
  onOpenTicket,
  onGenerateRestock,
}) => {
  const isClient = user.role === 'Client';
  const isTech = user.role === 'Technician';

  const urgentTickets = tickets
    .filter((t) => t.status !== 'Completed' && t.status !== 'Closed')
    .sort((a, b) => new Date(a.sla_cutoff_at).getTime() - new Date(b.sla_cutoff_at).getTime())
    .slice(0, 6);

  const lowStockItems = stockItems.filter(
    (item) => item.qty_on_hand - item.qty_reserved <= item.reorder_level,
  );

  return (
    <div className="space-y-6">
      {/* Top 4-column hairline KPI strip */}
      <div className="grid grid-cols-1 divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white sm:grid-cols-2 sm:divide-x sm:divide-y-0 lg:grid-cols-4">
        <div className="p-5">
          <div className="text-xs font-medium text-slate-500">
            {isTech ? 'Active Field Queue' : 'Open Service Tickets'}
          </div>
          <div className="mt-2 flex items-baseline gap-3">
            <span className="font-mono text-2xl font-semibold text-slate-900 tabular-nums">
              {summary?.open_tickets ?? 0}
            </span>
            <span className="text-xs text-slate-500 tabular-nums">
              {summary?.active_jobcards ?? 0} active jobcards
            </span>
          </div>
        </div>

        <div className="p-5">
          <div className="text-xs font-medium text-slate-500">SLA Cutoff Pressure</div>
          <div className="mt-2 flex items-baseline gap-3">
            <span
              className={`font-mono text-2xl font-semibold tabular-nums ${
                (summary?.overdue_tickets ?? 0) > 0 ? 'text-red-600' : 'text-slate-900'
              }`}
            >
              {summary?.overdue_tickets ?? 0} overdue
            </span>
            <span className="text-xs text-amber-700 tabular-nums">
              {summary?.approaching_cutoff ?? 0} due &lt; 90m
            </span>
          </div>
        </div>

        {!isClient ? (
          <div className="p-5">
            <div className="text-xs font-medium text-slate-500">Low-Stock SKUs</div>
            <div className="mt-2 flex items-baseline gap-3">
              <span
                className={`font-mono text-2xl font-semibold tabular-nums ${
                  (summary?.low_stock_count ?? 0) > 0 ? 'text-amber-700' : 'text-slate-900'
                }`}
              >
                {summary?.low_stock_count ?? 0}
              </span>
              <span className="text-xs text-slate-500">Below reorder level</span>
            </div>
          </div>
        ) : (
          <div className="p-5">
            <div className="text-xs font-medium text-slate-500">Active AMC Contracts</div>
            <div className="mt-2 flex items-baseline gap-3">
              <span className="font-mono text-2xl font-semibold text-slate-900 tabular-nums">
                {amcs.length}
              </span>
              <span className="text-xs text-slate-500">
                {amcs[0] ? `${amcs[0].included_hours - amcs[0].used_hours}h remaining` : 'No active SLA'}
              </span>
            </div>
          </div>
        )}

        <div className="p-5">
          <div className="text-xs font-medium text-slate-500">
            {isClient ? 'Account Balance Due' : 'Receivables & Collected'}
          </div>
          <div className="mt-2 flex items-baseline gap-3">
            <span className="font-mono text-2xl font-semibold text-slate-900 tabular-nums">
              {formatCurrency(summary?.outstanding_balance ?? 0)}
            </span>
            <span className="text-xs text-emerald-700 tabular-nums">
              {formatCurrency(summary?.monthly_collected ?? 0)} paid
            </span>
          </div>
        </div>
      </div>

      {/* Main Split: Live SLA Cutoff Radar + Operational Alerts */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        <section className="rounded-xl border border-slate-200 bg-white xl:col-span-8">
          <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
            <div>
              <h2 className="font-display text-sm font-semibold text-slate-900">
                Live SLA Cutoff &amp; Dispatch Radar
              </h2>
              <p className="text-xs text-slate-500">
                Ordered by nearest cutoff deadline · Real-time countdowns
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigateTab('tickets')}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-700 hover:text-blue-800 whitespace-nowrap shrink-0"
            >
              Open Full Queue
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="px-5 py-2.5">Ticket</th>
                  <th className="px-4 py-2.5">Client &amp; Site</th>
                  <th className="px-4 py-2.5">Technician</th>
                  <th className="px-4 py-2.5">Stage</th>
                  <th className="px-5 py-2.5 text-right">Cutoff Timer</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {urgentTickets.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-5 py-10 text-center text-xs text-slate-500">
                      All active service tickets are currently completed or closed.
                    </td>
                  </tr>
                ) : (
                  urgentTickets.map((t) => {
                    const sla = getSlaCountdown(t.sla_cutoff_at, t.status, nowMs);
                    return (
                      <tr
                        key={t.id}
                        onClick={() => onOpenTicket(t.id)}
                        className="cursor-pointer transition-colors hover:bg-slate-50"
                      >
                        <td className="px-5 py-3 align-top">
                          <div className="font-mono text-xs font-medium text-slate-900">
                            {t.ticket_number}
                          </div>
                          <div className="mt-0.5 max-w-[240px] truncate text-xs font-medium text-slate-800">
                            {t.title}
                          </div>
                        </td>
                        <td className="px-4 py-3 align-top">
                          <div className="text-xs font-medium text-slate-800">{t.client_name}</div>
                          <div className="text-xs text-slate-500">{t.site_name}</div>
                        </td>
                        <td className="px-4 py-3 align-top text-xs text-slate-700">
                          {t.assigned_tech_name || 'Unassigned'}
                        </td>
                        <td className="px-4 py-3 align-top text-xs text-slate-700">
                          <div>{t.status}</div>
                          <div className="text-[11px] text-slate-500">Priority: {t.priority}</div>
                        </td>
                        <td className="px-5 py-3 text-right align-top">
                          <span
                            className={`inline-flex items-center gap-1 font-mono text-xs font-medium tabular-nums ${
                              sla.state === 'overdue'
                                ? 'text-red-600'
                                : sla.state === 'warning'
                                  ? 'text-amber-700'
                                  : 'text-emerald-700'
                            }`}
                          >
                            <Clock className="h-3.5 w-3.5" />
                            {sla.label}
                          </span>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>

        {/* Right rail: Low Stock & AMC Alerts */}
        <div className="space-y-6 xl:col-span-4">
          {!isClient && (
            <section className="rounded-xl border border-slate-200 bg-white">
              <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
                <div className="flex items-center gap-2">
                  <PackageCheck className="h-4 w-4 text-slate-600" />
                  <h2 className="font-display text-sm font-semibold text-slate-900">
                    Low-Stock Reorder Alerts
                  </h2>
                </div>
                {(user.role === 'Admin' || user.role === 'Dispatcher') && lowStockItems.length > 0 && (
                  <button
                    type="button"
                    onClick={onGenerateRestock}
                    className="text-xs font-medium text-blue-700 hover:text-blue-800 whitespace-nowrap shrink-0"
                  >
                    Draft PO
                  </button>
                )}
              </div>
              <div className="divide-y divide-slate-100">
                {lowStockItems.length === 0 ? (
                  <div className="px-5 py-6 text-xs text-slate-500">
                    All hardware and cabling SKUs are above reorder thresholds.
                  </div>
                ) : (
                  lowStockItems.map((item) => {
                    const avail = item.qty_on_hand - item.qty_reserved;
                    return (
                      <div key={item.id} className="flex items-center justify-between px-5 py-3">
                        <div className="min-w-0 pr-3">
                          <div className="truncate text-xs font-medium text-slate-900">
                            {item.name}
                          </div>
                          <div className="font-mono text-[11px] text-slate-500">
                            {item.sku} · {item.supplier_name}
                          </div>
                        </div>
                        <div className="text-right shrink-0">
                          <div className="font-mono text-xs font-semibold text-amber-700 tabular-nums">
                            {avail} avail
                          </div>
                          <div className="font-mono text-[11px] text-slate-500 tabular-nums">
                            Min {item.reorder_level}
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </section>
          )}

          <section className="rounded-xl border border-slate-200 bg-white">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-slate-600" />
                <h2 className="font-display text-sm font-semibold text-slate-900">
                  AMC Contract Coverage
                </h2>
              </div>
              <button
                type="button"
                onClick={() => onNavigateTab('amc')}
                className="text-xs font-medium text-blue-700 hover:text-blue-800 whitespace-nowrap shrink-0"
              >
                View All
              </button>
            </div>
            <div className="divide-y divide-slate-100">
              {amcs.slice(0, 3).map((m) => {
                const remHours = Math.max(0, m.included_hours - m.used_hours);
                const remVisits = Math.max(0, m.included_visits - m.used_visits);
                return (
                  <div key={m.id} className="px-5 py-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-xs font-medium text-slate-900">
                        {m.client_name}
                      </span>
                      <span
                        className={`text-[11px] font-medium whitespace-nowrap shrink-0 ${
                          m.status === 'Expiring Soon' ? 'text-amber-700' : 'text-emerald-700'
                        }`}
                      >
                        {m.status}
                      </span>
                    </div>
                    <div className="mt-0.5 text-[11px] text-slate-500">
                      {m.tier} · Ends {formatDateOnly(m.end_date)}
                    </div>
                    <div className="mt-1.5 flex items-center gap-3 font-mono text-[11px] text-slate-700 tabular-nums">
                      <span>{remHours.toFixed(1)}h left</span>
                      <span aria-hidden="true">·</span>
                      <span>{remVisits} visits left</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        </div>
      </div>

      {/* Automated Ticket Email Notification Log Strip */}
      <section className="rounded-xl border border-slate-200 bg-white">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <div className="flex items-center gap-2">
            <Mail className="h-4 w-4 text-slate-600" />
            <h2 className="font-display text-sm font-semibold text-slate-900">
              Automated Ticket &amp; SLA Notification Dispatches
            </h2>
          </div>
          {!isClient && (
            <button
              type="button"
              onClick={() => onNavigateTab('amc')}
              className="text-xs font-medium text-blue-700 hover:text-blue-800 whitespace-nowrap shrink-0"
            >
              Audit Logs
            </button>
          )}
        </div>
        <div className="divide-y divide-slate-100">
          {notifications.slice(0, 4).map((n) => (
            <div
              key={n.id}
              className="flex flex-col justify-between gap-2 px-5 py-3 sm:flex-row sm:items-center"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-xs">
                  <span className="font-mono font-medium text-slate-900">
                    {n.ticket_number || 'SYSTEM'}
                  </span>
                  <span aria-hidden="true" className="text-slate-300">
                    ·
                  </span>
                  <span className="font-medium text-slate-800 truncate">{n.subject}</span>
                </div>
                <div className="mt-0.5 text-xs text-slate-500">
                  To {n.recipient_name} ({n.recipient_email}) · {n.event_type}
                </div>
              </div>
              <div className="flex items-center gap-3 shrink-0 font-mono text-xs tabular-nums">
                <span
                  className={
                    n.delivery_status === 'Failed'
                      ? 'text-red-600'
                      : n.delivery_status === 'Delivered'
                        ? 'text-emerald-700'
                        : 'text-slate-600'
                  }
                >
                  {n.delivery_status}
                </span>
                <span className="text-slate-400">{formatTimestamp(n.created_at)}</span>
              </div>
            </div>
          ))}
        </div>
      </section>

      {summary && summary.overdue_tickets > 0 && (
        <div className="flex items-center justify-between rounded-xl border border-red-200 bg-red-50/70 px-5 py-3 text-xs text-red-800">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0 text-red-600" />
            <span>
              {summary.overdue_tickets} active ticket(s) have exceeded their SLA cutoff deadline and triggered automated escalation notices.
            </span>
          </div>
          <button
            type="button"
            onClick={() => onNavigateTab('tickets')}
            className="font-semibold text-red-700 hover:underline whitespace-nowrap shrink-0"
          >
            Inspect Overdue
          </button>
        </div>
      )}
    </div>
  );
};
