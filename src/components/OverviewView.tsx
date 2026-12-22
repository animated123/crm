import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BarChart3,
  Clock,
  Mail,
  PackageCheck,
  PieChart,
  Plus,
  ShieldCheck,
  Wallet,
} from 'lucide-react';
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

const STAGE_COLORS: Record<string, string> = {
  New: '#1D4ED8',
  Assigned: '#0284C7',
  'En Route / In Progress': '#D97706',
  'Awaiting Parts / On Hold': '#7C3AED',
  Completed: '#059669',
  Closed: '#64748B',
};

const INVOICE_COLORS: Record<string, string> = {
  Paid: '#059669',
  'Partially Paid': '#0284C7',
  Sent: '#1D4ED8',
  Draft: '#94A3B8',
  Overdue: '#DC2626',
};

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

  const [hoveredStage, setHoveredStage] = useState<string | null>(null);
  const [hoveredInvoiceStatus, setHoveredInvoiceStatus] = useState<string | null>(null);

  const urgentTickets = useMemo(
    () =>
      tickets
        .filter((t) => t.status !== 'Completed' && t.status !== 'Closed')
        .sort((a, b) => new Date(a.sla_cutoff_at).getTime() - new Date(b.sla_cutoff_at).getTime())
        .slice(0, 6),
    [tickets],
  );

  const lowStockItems = useMemo(
    () =>
      stockItems.filter((item) => item.qty_on_hand - item.qty_reserved <= item.reorder_level),
    [stockItems],
  );

  // Build Ticket Stage Donut segments
  const ticketStageData = useMemo(() => {
    const stages = summary?.ticket_stages || [];
    const total = stages.reduce((acc, s) => acc + s.count, 0);
    const radius = 56;
    const circumference = 2 * Math.PI * radius;
    let offsetAcc = 0;

    const segments = stages
      .filter((s) => s.count > 0)
      .map((s) => {
        const fraction = total > 0 ? s.count / total : 0;
        const dash = fraction * circumference;
        const seg = {
          stage: s.stage,
          count: s.count,
          pct: total > 0 ? Math.round((s.count / total) * 100) : 0,
          color: STAGE_COLORS[s.stage] || '#475569',
          dashArray: `${dash} ${circumference}`,
          dashOffset: -offsetAcc,
        };
        offsetAcc += dash;
        return seg;
      });

    return { total, radius, circumference, stages, segments };
  }, [summary]);

  // Build Financial / Receivables SVG Column Chart data
  const financialChartData = useMemo(() => {
    const order = ['Paid', 'Partially Paid', 'Sent', 'Overdue', 'Draft'];
    const map = new Map<string, { status: string; amount: number; count: number }>();
    for (const s of order) {
      map.set(s, { status: s, amount: 0, count: 0 });
    }
    for (const row of summary?.invoice_breakdown || []) {
      map.set(row.status, {
        status: row.status,
        amount: Number(row.amount || 0),
        count: Number(row.count || 0),
      });
    }
    const bars = order.map((k) => map.get(k)!);
    const totalAmount = bars.reduce((sum, b) => sum + b.amount, 0);
    const maxAmount = Math.max(...bars.map((b) => b.amount), 1);
    const collectionRate =
      totalAmount > 0
        ? Math.round(((summary?.monthly_collected ?? 0) / totalAmount) * 100)
        : 0;
    return { bars, totalAmount, maxAmount, collectionRate };
  }, [summary]);

  // Build Technician Ticket Priority Breakdown (when logged in as Technician)
  const priorityChartData = useMemo(() => {
    const priorities: Array<'Critical' | 'High' | 'Medium' | 'Low'> = [
      'Critical',
      'High',
      'Medium',
      'Low',
    ];
    const counts = priorities.map((p) => ({
      priority: p,
      count: tickets.filter((t) => t.priority === p).length,
      openCount: tickets.filter(
        (t) => t.priority === p && t.status !== 'Completed' && t.status !== 'Closed',
      ).length,
    }));
    const maxCount = Math.max(...counts.map((c) => c.count), 1);
    return { counts, maxCount };
  }, [tickets]);

  // Build Project Budget vs Actual comparison
  const projectSeries = useMemo(() => {
    const rows = summary?.project_comparison || [];
    const maxVal = Math.max(
      ...rows.map((r) => Math.max(r.budget_amount, r.actual_cost, r.contract_value)),
      1,
    );
    return { rows, maxVal };
  }, [summary]);

  // Build Inventory Valuation by Category
  const inventorySeries = useMemo(() => {
    const rows = summary?.inventory_categories || [];
    const maxVal = Math.max(...rows.map((r) => r.stock_value), 1);
    return { rows, maxVal };
  }, [summary]);

  const activeStageTooltip = hoveredStage
    ? ticketStageData.segments.find((s) => s.stage === hoveredStage) || null
    : null;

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
            <div className="text-xs font-medium text-slate-500">
              Warehouse Stock &amp; Reorder
            </div>
            <div className="mt-2 flex items-baseline gap-3">
              <span className="font-mono text-xl font-semibold text-slate-900 tabular-nums">
                {formatCurrency(summary?.total_inventory_cost_value ?? 0)}
              </span>
              <span
                className={`text-xs font-medium tabular-nums ${
                  (summary?.low_stock_count ?? 0) > 0 ? 'text-amber-700' : 'text-slate-500'
                }`}
              >
                {summary?.low_stock_count ?? 0} low SKUs
              </span>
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
            <span className="font-mono text-xl font-semibold text-slate-900 tabular-nums">
              {formatCurrency(summary?.outstanding_balance ?? 0)}
            </span>
            <span className="text-xs text-emerald-700 tabular-nums">
              {formatCurrency(summary?.monthly_collected ?? 0)} paid
            </span>
          </div>
        </div>
      </div>

      {/* Monthly Profit & Expenses Strip (Admin / Dispatcher only) */}
      {(user.role === 'Admin' || user.role === 'Dispatcher') && summary?.profit_summary && (
        <div className="rounded-xl border border-slate-200 bg-white">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-5 py-3">
            <div className="text-xs font-semibold text-slate-900">
              Profit &amp; Expenses — {summary.profit_summary.period_label}
            </div>
            <button
              type="button"
              onClick={() => onNavigateTab('expenses')}
              className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:text-blue-800 whitespace-nowrap"
            >
              Open Expense Manager
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="grid grid-cols-2 divide-y divide-slate-100 sm:grid-cols-4 sm:divide-x sm:divide-y-0">
            <div className="px-5 py-3.5">
              <div className="text-[11px] font-medium text-slate-500">Paid In</div>
              <div className="mt-1 font-mono text-base font-semibold text-emerald-700 tabular-nums">
                {formatCurrency(summary.profit_summary.paid_in)}
              </div>
            </div>
            <div className="px-5 py-3.5">
              <div className="text-[11px] font-medium text-slate-500">Project Spend</div>
              <div className="mt-1 font-mono text-base font-semibold text-slate-900 tabular-nums">
                {formatCurrency(summary.profit_summary.project_expenses)}
              </div>
            </div>
            <div className="px-5 py-3.5">
              <div className="text-[11px] font-medium text-slate-500">Office Overhead</div>
              <div className="mt-1 font-mono text-base font-semibold text-slate-900 tabular-nums">
                {formatCurrency(summary.profit_summary.office_expenses)}
              </div>
            </div>
            <div className="px-5 py-3.5">
              <div className="text-[11px] font-medium text-slate-500">
                Net Profit ({summary.profit_summary.profit_margin_pct}%)
              </div>
              <div
                className={`mt-1 font-mono text-base font-semibold tabular-nums ${
                  summary.profit_summary.net_profit >= 0 ? 'text-emerald-700' : 'text-red-600'
                }`}
              >
                {formatCurrency(summary.profit_summary.net_profit)}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Graphical Analytics Row 1: Ticket Pipeline Donut + Financial/Workload Column Chart */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        {/* Ticket Stage Distribution Donut Chart */}
        <section className="rounded-xl border border-slate-200 bg-white xl:col-span-5">
          <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
            <div className="flex items-center gap-2">
              <PieChart className="h-4 w-4 text-blue-700" />
              <div>
                <h2 className="font-display text-sm font-semibold text-slate-900">
                  Ticket Pipeline Distribution
                </h2>
                <p className="text-xs text-slate-500">
                  Tickets grouped across operational dispatch stages
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => onNavigateTab('tickets')}
              className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:text-blue-800 whitespace-nowrap shrink-0"
            >
              Tickets
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>

          {ticketStageData.total === 0 ? (
            <div className="flex flex-col items-center justify-center px-6 py-12 text-center">
              <div className="flex h-24 w-24 items-center justify-center rounded-full border-8 border-slate-100">
                <span className="font-mono text-lg font-semibold text-slate-400 tabular-nums">
                  0
                </span>
              </div>
              <p className="mt-4 text-xs font-medium text-slate-700">No service tickets recorded yet</p>
              <p className="mt-1 max-w-xs text-xs text-slate-500">
                Log a client ticket or configure Resend inbound email to see live stage analytics.
              </p>
              <button
                type="button"
                onClick={() => onNavigateTab('tickets')}
                className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap"
              >
                <Plus className="h-3.5 w-3.5" />
                Log Ticket
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 items-center gap-6 p-5 sm:grid-cols-12">
              <div className="flex flex-col items-center justify-center sm:col-span-5">
                <div className="relative h-40 w-40">
                  <svg viewBox="0 0 150 150" className="h-full w-full -rotate-90" role="img" aria-label="Ticket stage distribution donut chart">
                    <circle
                      cx="75"
                      cy="75"
                      r={ticketStageData.radius}
                      fill="none"
                      stroke="#F1F5F9"
                      strokeWidth="18"
                    />
                    {ticketStageData.segments.map((seg) => (
                      <circle
                        key={seg.stage}
                        cx="75"
                        cy="75"
                        r={ticketStageData.radius}
                        fill="none"
                        stroke={seg.color}
                        strokeWidth={hoveredStage === seg.stage ? 22 : 18}
                        strokeDasharray={seg.dashArray}
                        strokeDashoffset={seg.dashOffset}
                        className="cursor-pointer transition-all duration-150"
                        onMouseEnter={() => setHoveredStage(seg.stage)}
                        onMouseLeave={() => setHoveredStage(null)}
                      />
                    ))}
                  </svg>
                  <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
                    <span className="font-mono text-2xl font-bold text-slate-900 tabular-nums">
                      {activeStageTooltip ? activeStageTooltip.count : ticketStageData.total}
                    </span>
                    <span className="max-w-[84px] truncate text-[10px] font-medium text-slate-500">
                      {activeStageTooltip ? activeStageTooltip.stage : 'Total Tickets'}
                    </span>
                  </div>
                </div>
              </div>

              <div className="space-y-2.5 sm:col-span-7">
                {ticketStageData.stages.map((s) => {
                  const pct =
                    ticketStageData.total > 0
                      ? Math.round((s.count / ticketStageData.total) * 100)
                      : 0;
                  const color = STAGE_COLORS[s.stage] || '#475569';
                  return (
                    <div
                      key={s.stage}
                      onMouseEnter={() => setHoveredStage(s.stage)}
                      onMouseLeave={() => setHoveredStage(null)}
                      className={`rounded-lg px-2 py-1 transition-colors ${
                        hoveredStage === s.stage ? 'bg-slate-50' : ''
                      }`}
                    >
                      <div className="flex items-center justify-between text-xs">
                        <span className="flex items-center gap-2 font-medium text-slate-700 truncate pr-2">
                          <span
                            className="h-2.5 w-2.5 shrink-0 rounded-sm"
                            style={{ backgroundColor: color }}
                          />
                          <span className="truncate">{s.stage}</span>
                        </span>
                        <span className="font-mono text-xs font-semibold text-slate-900 tabular-nums shrink-0">
                          {s.count}{' '}
                          <span className="text-[11px] font-normal text-slate-400">({pct}%)</span>
                        </span>
                      </div>
                      <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                        <div
                          className="h-full rounded-full transition-all duration-300"
                          style={{ width: `${pct}%`, backgroundColor: color }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </section>

        {/* Financial Collections & Receivables Bar Chart (or Priority Workload for Tech) */}
        <section className="rounded-xl border border-slate-200 bg-white xl:col-span-7">
          {!isTech ? (
            <>
              <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
                <div className="flex items-center gap-2">
                  <Wallet className="h-4 w-4 text-emerald-700" />
                  <div>
                    <h2 className="font-display text-sm font-semibold text-slate-900">
                      Revenue &amp; Invoice Status Breakdown (KSh)
                    </h2>
                    <p className="text-xs text-slate-500">
                      Invoiced volume across settlement stages · {financialChartData.collectionRate}% collected
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onNavigateTab('billing')}
                  className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:text-blue-800 whitespace-nowrap shrink-0"
                >
                  Billing
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>

              {financialChartData.totalAmount === 0 ? (
                <div className="flex flex-col items-center justify-center px-6 py-12 text-center">
                  <BarChart3 className="h-9 w-9 text-slate-300" />
                  <p className="mt-3 text-xs font-medium text-slate-700">
                    No invoices generated yet
                  </p>
                  <p className="mt-1 max-w-sm text-xs text-slate-500">
                    Create quotes, convert approved estimates to invoices, and record KSh payments to visualize revenue velocity.
                  </p>
                  {!isClient && (
                    <button
                      type="button"
                      onClick={() => onNavigateTab('billing')}
                      className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      Create Quote or Invoice
                    </button>
                  )}
                </div>
              ) : (
                <div className="p-5">
                  <div className="mb-4 flex flex-wrap items-center justify-between gap-3 text-xs">
                    <div className="flex items-center gap-5">
                      <div>
                        <span className="text-slate-500">Total Billed: </span>
                        <span className="font-mono font-semibold text-slate-900 tabular-nums">
                          {formatCurrency(financialChartData.totalAmount)}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500">Collected: </span>
                        <span className="font-mono font-semibold text-emerald-700 tabular-nums">
                          {formatCurrency(summary?.monthly_collected ?? 0)}
                        </span>
                      </div>
                    </div>
                    {hoveredInvoiceStatus && (
                      <div className="font-mono text-xs font-semibold text-slate-800 tabular-nums">
                        {hoveredInvoiceStatus}:{' '}
                        {formatCurrency(
                          financialChartData.bars.find((b) => b.status === hoveredInvoiceStatus)
                            ?.amount ?? 0,
                        )}
                      </div>
                    )}
                  </div>

                  {/* Interactive SVG Column Chart */}
                  <div className="w-full overflow-x-auto">
                    <svg
                      viewBox="0 0 560 190"
                      className="h-48 w-full min-w-[420px]"
                      role="img"
                      aria-label="Invoice status revenue bar chart in KSh"
                    >
                      {[0, 0.25, 0.5, 0.75, 1].map((tick) => {
                        const y = 148 - tick * 124;
                        return (
                          <g key={tick}>
                            <line
                              x1="80"
                              y1={y}
                              x2="544"
                              y2={y}
                              stroke="#E2E8F0"
                              strokeDasharray={tick === 0 ? undefined : '3 3'}
                            />
                            <text
                              x="74"
                              y={y + 3}
                              textAnchor="end"
                              fill="#64748B"
                              fontSize="9"
                              fontFamily="JetBrains Mono, monospace"
                            >
                              {Math.round(financialChartData.maxAmount * tick).toLocaleString()}
                            </text>
                          </g>
                        );
                      })}

                      {financialChartData.bars.map((bar, idx) => {
                        const barWidth = 46;
                        const slotWidth = 90;
                        const x = 96 + idx * slotWidth;
                        const h =
                          bar.amount > 0
                            ? Math.max(4, (bar.amount / financialChartData.maxAmount) * 124)
                            : 2;
                        const y = 148 - h;
                        const color = INVOICE_COLORS[bar.status] || '#1D4ED8';
                        const isHovered = hoveredInvoiceStatus === bar.status;
                        return (
                          <g
                            key={bar.status}
                            className="cursor-pointer"
                            onMouseEnter={() => setHoveredInvoiceStatus(bar.status)}
                            onMouseLeave={() => setHoveredInvoiceStatus(null)}
                          >
                            <rect
                              x={x}
                              y={y}
                              width={barWidth}
                              height={h}
                              rx="4"
                              fill={color}
                              opacity={
                                hoveredInvoiceStatus && !isHovered ? 0.45 : 0.95
                              }
                            />
                            <text
                              x={x + barWidth / 2}
                              y={y - 5}
                              textAnchor="middle"
                              fill="#0F172A"
                              fontSize="9"
                              fontFamily="JetBrains Mono, monospace"
                            >
                              {bar.count}x
                            </text>
                            <text
                              x={x + barWidth / 2}
                              y="165"
                              textAnchor="middle"
                              fill="#475569"
                              fontSize="10"
                              fontWeight="600"
                            >
                              {bar.status}
                            </text>
                            <text
                              x={x + barWidth / 2}
                              y="179"
                              textAnchor="middle"
                              fill="#64748B"
                              fontSize="9"
                              fontFamily="JetBrains Mono, monospace"
                            >
                              {formatCurrency(bar.amount)}
                            </text>
                          </g>
                        );
                      })}
                    </svg>
                  </div>
                </div>
              )}
            </>
          ) : (
            <>
              <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
                <div className="flex items-center gap-2">
                  <BarChart3 className="h-4 w-4 text-blue-700" />
                  <div>
                    <h2 className="font-display text-sm font-semibold text-slate-900">
                      Assigned Workload by Priority
                    </h2>
                    <p className="text-xs text-slate-500">
                      Open vs. total dispatched tickets assigned to your queue
                    </p>
                  </div>
                </div>
              </div>
              <div className="space-y-4 p-5">
                {priorityChartData.counts.map((row) => {
                  const pct = Math.round((row.count / priorityChartData.maxCount) * 100);
                  const barColor =
                    row.priority === 'Critical'
                      ? '#DC2626'
                      : row.priority === 'High'
                        ? '#D97706'
                        : row.priority === 'Medium'
                          ? '#1D4ED8'
                          : '#64748B';
                  return (
                    <div key={row.priority} className="space-y-1.5">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-medium text-slate-800">{row.priority} Priority</span>
                        <span className="font-mono text-slate-600 tabular-nums">
                          {row.openCount} open / {row.count} total
                        </span>
                      </div>
                      <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-100">
                        <div
                          className="h-full rounded-full"
                          style={{
                            width: `${row.count > 0 ? Math.max(4, pct) : 0}%`,
                            backgroundColor: barColor,
                          }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </section>
      </div>

      {/* Graphical Analytics Row 2 (Staff/Admin): Project Budget vs Actual + Inventory Valuation by Category */}
      {!isClient && (
        <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
          {/* Project Budget vs Actual Spend Chart */}
          <section className="rounded-xl border border-slate-200 bg-white xl:col-span-6">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <div className="flex items-center gap-2">
                <BarChart3 className="h-4 w-4 text-blue-700" />
                <div>
                  <h2 className="font-display text-sm font-semibold text-slate-900">
                    Project Budget vs. Actual Spend (KSh)
                  </h2>
                  <p className="text-xs text-slate-500">
                    Portfolio total: {formatCurrency(summary?.total_project_actual_cost ?? 0)} spent of{' '}
                    {formatCurrency(summary?.total_project_budget ?? 0)} budgeted
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => onNavigateTab('projects')}
                className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:text-blue-800 whitespace-nowrap shrink-0"
              >
                Project Costs
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>

            {projectSeries.rows.length === 0 ? (
              <div className="flex flex-col items-center justify-center px-6 py-10 text-center">
                <BarChart3 className="h-8 w-8 text-slate-300" />
                <p className="mt-2.5 text-xs font-medium text-slate-700">
                  No active project budgets tracked yet
                </p>
                <p className="mt-1 max-w-xs text-xs text-slate-500">
                  Create a project and log hardware, labor, or subcontractor expenses in KSh to monitor margin burn.
                </p>
                <button
                  type="button"
                  onClick={() => onNavigateTab('projects')}
                  className="mt-4 inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Create Project
                </button>
              </div>
            ) : (
              <div className="space-y-4 p-5">
                <div className="flex items-center gap-4 text-[11px] font-medium text-slate-500">
                  <span className="flex items-center gap-1.5">
                    <span className="h-2.5 w-2.5 rounded-sm bg-slate-300" />
                    Allocated Budget
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span className="h-2.5 w-2.5 rounded-sm bg-blue-700" />
                    Actual Spend (Under Budget)
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span className="h-2.5 w-2.5 rounded-sm bg-red-600" />
                    Over Budget
                  </span>
                </div>

                {projectSeries.rows.map((p) => {
                  const budgetPct = Math.round((p.budget_amount / projectSeries.maxVal) * 100);
                  const actualPct = Math.round((p.actual_cost / projectSeries.maxVal) * 100);
                  const overBudget = p.budget_amount > 0 && p.actual_cost > p.budget_amount;
                  const utilPct =
                    p.budget_amount > 0 ? Math.round((p.actual_cost / p.budget_amount) * 100) : 0;

                  return (
                    <div key={p.project_code} className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <div className="min-w-0 truncate">
                          <span className="font-mono font-semibold text-slate-900">
                            {p.project_code}
                          </span>{' '}
                          <span className="text-slate-600">{p.title}</span>
                        </div>
                        <div className="shrink-0 font-mono text-[11px] tabular-nums">
                          <span className={overBudget ? 'font-semibold text-red-600' : 'text-slate-900'}>
                            {formatCurrency(p.actual_cost)}
                          </span>{' '}
                          <span className="text-slate-400">
                            / {formatCurrency(p.budget_amount)} ({utilPct}%)
                          </span>
                        </div>
                      </div>
                      <div className="space-y-1">
                        <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
                          <div
                            className="h-full rounded-full bg-slate-300"
                            style={{ width: `${Math.max(2, budgetPct)}%` }}
                          />
                        </div>
                        <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
                          <div
                            className={`h-full rounded-full ${
                              overBudget ? 'bg-red-600' : 'bg-blue-700'
                            }`}
                            style={{
                              width: `${p.actual_cost > 0 ? Math.max(2, actualPct) : 0}%`,
                            }}
                          />
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Inventory Valuation by Category Chart */}
          <section className="rounded-xl border border-slate-200 bg-white xl:col-span-6">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <div className="flex items-center gap-2">
                <PackageCheck className="h-4 w-4 text-amber-700" />
                <div>
                  <h2 className="font-display text-sm font-semibold text-slate-900">
                    Inventory Valuation by Category (KSh)
                  </h2>
                  <p className="text-xs text-slate-500">
                    Stock-on-hand cost basis and reorder threshold pressure
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => onNavigateTab('inventory')}
                className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:text-blue-800 whitespace-nowrap shrink-0"
              >
                Inventory
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>

            {inventorySeries.rows.length === 0 ? (
              <div className="flex flex-col items-center justify-center px-6 py-10 text-center">
                <PackageCheck className="h-8 w-8 text-slate-300" />
                <p className="mt-2.5 text-xs font-medium text-slate-700">
                  Warehouse inventory is currently empty
                </p>
                <p className="mt-1 max-w-xs text-xs text-slate-500">
                  Add ICT hardware, cabling, or security SKUs to track stock valuation and automated jobcard parts issuance.
                </p>
                <button
                  type="button"
                  onClick={() => onNavigateTab('inventory')}
                  className="mt-4 inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add Stock Item
                </button>
              </div>
            ) : (
              <div className="space-y-4 p-5">
                {inventorySeries.rows.map((cat) => {
                  const widthPct = Math.round((cat.stock_value / inventorySeries.maxVal) * 100);
                  return (
                    <div key={cat.category} className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <div className="font-medium text-slate-800 truncate">
                          {cat.category}{' '}
                          <span className="font-mono text-[11px] font-normal text-slate-500">
                            ({cat.sku_count} SKUs)
                          </span>
                        </div>
                        <div className="flex items-center gap-3 shrink-0 font-mono text-xs tabular-nums">
                          {cat.low_stock_count > 0 && (
                            <span className="text-[11px] font-semibold text-amber-700">
                              {cat.low_stock_count} low
                            </span>
                          )}
                          <span className="font-semibold text-slate-900">
                            {formatCurrency(cat.stock_value)}
                          </span>
                        </div>
                      </div>
                      <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-100">
                        <div
                          className={`h-full rounded-full ${
                            cat.low_stock_count > 0 ? 'bg-amber-600' : 'bg-emerald-600'
                          }`}
                          style={{
                            width: `${cat.stock_value > 0 ? Math.max(3, widthPct) : 0}%`,
                          }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}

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
                      No open service tickets requiring immediate dispatch.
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
                    No SKUs below reorder threshold.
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
              {amcs.length === 0 ? (
                <div className="px-5 py-6 text-xs text-slate-500">
                  No AMC maintenance contracts registered yet.
                </div>
              ) : (
                amcs.slice(0, 3).map((m) => {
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
                })
              )}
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
          {notifications.length === 0 ? (
            <div className="px-5 py-6 text-xs text-slate-500">
              No outbound ticket or SLA email dispatches recorded yet.
            </div>
          ) : (
            notifications.slice(0, 4).map((n) => (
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
            ))
          )}
        </div>
      </section>

      {summary && summary.overdue_tickets > 0 && (
        <div className="flex items-center justify-between rounded-xl border border-red-200 bg-red-50/70 px-5 py-3 text-xs text-red-800">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0 text-red-600" />
            <span>
              {summary.overdue_tickets} active ticket(s) have exceeded their SLA cutoff deadline and
              triggered automated escalation notices.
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
