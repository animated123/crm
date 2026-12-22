import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Download,
  ExternalLink,
  FileDown,
  Paperclip,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import {
  apiFetch,
  downloadAuthenticatedFile,
  fetchAuthenticatedBlobUrl,
  formatCurrency,
  formatDateOnly,
} from '../lib/api.ts';
import type {
  CompanyExpenseCategory,
  CompanyExpenseRecord,
  ExpenseManagerOverview,
  ExpensePaymentMethod,
  ProjectRecord,
  UnifiedExpenseItem,
  UserAccount,
} from '../../shared/types.ts';

interface ExpenseManagerViewProps {
  user: UserAccount;
  projects: ProjectRecord[];
  onRefreshAll: () => Promise<void>;
}

type RangePreset = 'week' | 'month' | 'last_month' | 'quarter' | 'year' | 'all' | 'custom';

const EXPENSE_CATEGORIES: CompanyExpenseCategory[] = [
  'Office Supplies & Books',
  'Rent & Utilities',
  'Software & Subscriptions',
  'Equipment & Tools',
  'Travel & Fuel',
  'Salaries & Allowances',
  'Marketing & Sales',
  'Repairs & Maintenance',
  'Misc Operating',
];

const PAYMENT_METHODS: ExpensePaymentMethod[] = [
  'M-Pesa',
  'Bank Transfer',
  'Cash',
  'Card',
];

const PRESET_LABELS: Array<{ key: RangePreset; label: string }> = [
  { key: 'week', label: 'This Week' },
  { key: 'month', label: 'This Month' },
  { key: 'last_month', label: 'Last Month' },
  { key: 'quarter', label: 'This Quarter' },
  { key: 'year', label: 'This Year' },
  { key: 'all', label: 'All Time' },
  { key: 'custom', label: 'Custom' },
];

export const ExpenseManagerView: React.FC<ExpenseManagerViewProps> = ({
  user,
  projects,
  onRefreshAll,
}) => {
  const canManage = user.role === 'Admin' || user.role === 'Dispatcher';

  const [preset, setPreset] = useState<RangePreset>('month');
  const [customStart, setCustomStart] = useState(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
  });
  const [customEnd, setCustomEnd] = useState(() => new Date().toISOString().slice(0, 10));

  const [overview, setOverview] = useState<ExpenseManagerOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Sub-filters inside the view
  const [profitInterval, setProfitInterval] = useState<'monthly' | 'weekly'>('monthly');
  const [sourceFilter, setSourceFilter] = useState<'all' | 'office' | 'project'>('all');
  const [categoryFilter, setCategoryFilter] = useState<string>('All');
  const [projectFilterId, setProjectFilterId] = useState<number | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

  // Create / Edit Expense modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [editingExpense, setEditingExpense] = useState<CompanyExpenseRecord | null>(null);
  const [fCategory, setFCategory] = useState<CompanyExpenseCategory>('Office Supplies & Books');
  const [fDescription, setFDescription] = useState('');
  const [fVendor, setFVendor] = useState('');
  const [fQty, setFQty] = useState('1');
  const [fUnitCost, setFUnitCost] = useState('');
  const [fMethod, setFMethod] = useState<ExpensePaymentMethod>('M-Pesa');
  const [fReceipt, setFReceipt] = useState('');
  const [fDate, setFDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [fProjectId, setFProjectId] = useState('');
  const [fNotes, setFNotes] = useState('');
  const [fReceiptFile, setFReceiptFile] = useState<File | null>(null);
  const [exportingCsv, setExportingCsv] = useState(false);
  const [exportingPdf, setExportingPdf] = useState(false);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ preset });
      if (preset === 'custom') {
        if (customStart) params.set('start_date', customStart);
        if (customEnd) params.set('end_date', customEnd);
      }
      const data = await apiFetch<ExpenseManagerOverview>(`/expenses/overview?${params.toString()}`);
      setOverview(data);
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to load expense analytics.',
      });
    } finally {
      setLoading(false);
    }
  }, [preset, customStart, customEnd]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  function openCreateModal(defaultProjectId?: number | null) {
    setEditingExpense(null);
    setFCategory('Office Supplies & Books');
    setFDescription('');
    setFVendor('');
    setFQty('1');
    setFUnitCost('');
    setFMethod('M-Pesa');
    setFReceipt('');
    setFDate(new Date().toISOString().slice(0, 10));
    setFProjectId(defaultProjectId ? String(defaultProjectId) : '');
    setFNotes('');
    setFReceiptFile(null);
    setModalOpen(true);
  }

  function openEditModal(exp: CompanyExpenseRecord) {
    setEditingExpense(exp);
    setFCategory(exp.category);
    setFDescription(exp.description);
    setFVendor(exp.vendor_or_payee);
    setFQty(String(exp.quantity));
    setFUnitCost(String(exp.unit_cost));
    setFMethod(exp.payment_method);
    setFReceipt(exp.receipt_reference);
    setFDate(exp.incurred_date);
    setFProjectId(exp.project_id ? String(exp.project_id) : '');
    setFNotes(exp.notes);
    setFReceiptFile(null);
    setModalOpen(true);
  }

  async function handleSaveExpense(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setFeedback(null);
    try {
      const payload = {
        category: fCategory,
        description: fDescription.trim(),
        vendor_or_payee: fVendor.trim(),
        quantity: Number(fQty || 1),
        unit_cost: Number(fUnitCost || 0),
        payment_method: fMethod,
        receipt_reference: fReceipt.trim(),
        incurred_date: fDate,
        project_id: fProjectId ? Number(fProjectId) : null,
        notes: fNotes.trim(),
      };

      let savedId = editingExpense?.id || 0;
      if (editingExpense) {
        await apiFetch(`/expenses/${editingExpense.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
      } else {
        const createdResp = await apiFetch<{ item: CompanyExpenseRecord }>('/expenses', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        savedId = createdResp.item.id;
      }

      if (fReceiptFile && savedId > 0) {
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ''));
          reader.onerror = () => reject(new Error('Failed to read receipt file.'));
          reader.readAsDataURL(fReceiptFile);
        });
        await apiFetch(`/expenses/${savedId}/receipt`, {
          method: 'POST',
          body: JSON.stringify({
            data: dataUrl,
            filename: fReceiptFile.name,
            contentType: fReceiptFile.type,
          }),
        });
      }

      setFeedback({
        type: 'ok',
        text: editingExpense
          ? `Updated expense ${editingExpense.expense_code}.`
          : fReceiptFile
            ? 'Company expense recorded with receipt attached.'
            : 'Company expense recorded.',
      });

      setModalOpen(false);
      setFReceiptFile(null);
      await loadOverview();
      await onRefreshAll();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to save expense.',
      });
    } finally {
      setSaving(false);
    }
  }

  function buildExportQuery(): string {
    const params = new URLSearchParams({ preset });
    if (preset === 'custom') {
      if (customStart) params.set('start_date', customStart);
      if (customEnd) params.set('end_date', customEnd);
    }
    return params.toString();
  }

  async function handleExportCsv() {
    setExportingCsv(true);
    setFeedback(null);
    try {
      await downloadAuthenticatedFile(
        `/api/expenses/export/csv?${buildExportQuery()}`,
        `expenses-${preset}.csv`,
      );
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to export CSV.',
      });
    } finally {
      setExportingCsv(false);
    }
  }

  async function handleExportPdf() {
    setExportingPdf(true);
    setFeedback(null);
    try {
      await downloadAuthenticatedFile(
        `/api/expenses/export/pdf?${buildExportQuery()}`,
        `expense-profit-report-${preset}.pdf`,
      );
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to export PDF report.',
      });
    } finally {
      setExportingPdf(false);
    }
  }

  async function handleViewReceipt(item: UnifiedExpenseItem) {
    setFeedback(null);
    try {
      const blobUrl = await fetchAuthenticatedBlobUrl(`/api/expenses/${item.source_id}/receipt`);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to open receipt file.',
      });
    }
  }

  async function handleDownloadReceipt(item: UnifiedExpenseItem) {
    setFeedback(null);
    try {
      await downloadAuthenticatedFile(
        `/api/expenses/${item.source_id}/receipt?download=1`,
        item.receipt_filename || `${item.code}-receipt`,
      );
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to download receipt.',
      });
    }
  }

  async function handleRemoveReceipt(expenseId: number) {
    setSaving(true);
    setFeedback(null);
    try {
      await apiFetch(`/expenses/${expenseId}/receipt`, { method: 'DELETE' });
      if (editingExpense && editingExpense.id === expenseId) {
        setEditingExpense({
          ...editingExpense,
          receipt_storage_key: '',
          receipt_filename: '',
          receipt_content_type: '',
        });
      }
      setFeedback({ type: 'ok', text: 'Receipt attachment removed.' });
      await loadOverview();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to remove receipt.',
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleDeleteExpense(item: UnifiedExpenseItem) {
    if (item.source !== 'office') return;
    setSaving(true);
    setFeedback(null);
    try {
      await apiFetch(`/expenses/${item.source_id}`, { method: 'DELETE' });
      setFeedback({ type: 'ok', text: `Removed expense ${item.code}.` });
      await loadOverview();
      await onRefreshAll();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to remove expense.',
      });
    } finally {
      setSaving(false);
    }
  }

  const availableCategories = useMemo(() => {
    const set = new Set<string>();
    for (const item of overview?.expenses || []) {
      if (item.category) set.add(item.category);
    }
    return ['All', ...Array.from(set).sort()];
  }, [overview]);

  const filteredExpenses = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return (overview?.expenses || []).filter((item) => {
      if (sourceFilter === 'office' && item.source !== 'office') return false;
      if (sourceFilter === 'project' && item.source !== 'project') return false;
      if (categoryFilter !== 'All' && item.category !== categoryFilter) return false;
      if (projectFilterId !== null && item.project_id !== projectFilterId) return false;
      if (!q) return true;
      return (
        item.description.toLowerCase().includes(q) ||
        item.vendor_or_payee.toLowerCase().includes(q) ||
        item.code.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q) ||
        item.receipt_reference.toLowerCase().includes(q) ||
        (item.project_code || '').toLowerCase().includes(q) ||
        (item.project_title || '').toLowerCase().includes(q)
      );
    });
  }, [overview, sourceFilter, categoryFilter, projectFilterId, searchQuery]);

  const filteredTotal = useMemo(
    () =>
      Number(
        filteredExpenses.reduce((sum, item) => sum + Number(item.total_amount || 0), 0).toFixed(2),
      ),
    [filteredExpenses],
  );

  const officeById = useMemo(() => {
    const map = new Map<number, CompanyExpenseRecord>();
    for (const row of overview?.office_expenses || []) {
      map.set(row.id, row);
    }
    return map;
  }, [overview]);

  const breakdownRows =
    profitInterval === 'weekly'
      ? overview?.weekly_breakdown || []
      : overview?.monthly_breakdown || [];

  const maxBreakdownBar = useMemo(() => {
    let maxVal = 1;
    for (const r of breakdownRows) {
      maxVal = Math.max(maxVal, r.paid_in, r.total_expenses);
    }
    return maxVal;
  }, [breakdownRows]);

  const maxCatTotal = useMemo(() => {
    let maxVal = 1;
    for (const c of overview?.category_totals || []) {
      maxVal = Math.max(maxVal, c.total);
    }
    return maxVal;
  }, [overview]);

  const selectedFilterProject = projects.find((p) => p.id === projectFilterId) || null;
  const totals = overview?.totals;
  const computedModalTotal = Number(
    (Math.max(0, Number(fQty || 0)) * Math.max(0, Number(fUnitCost || 0))).toFixed(2),
  );

  return (
    <div className="space-y-6">
      {/* Header & Period Controls */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-display text-xl font-bold tracking-tight text-slate-900">
            Company Expense Manager
          </h1>
          <p className="mt-1 text-xs text-slate-500">
            Track office purchases (books, stationery, utilities, rent), all project expenditures, client payments received, and weekly or monthly profit.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={exportingCsv}
            onClick={() => void handleExportCsv()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
          >
            <Download className="h-3.5 w-3.5" />
            {exportingCsv ? 'Exporting...' : 'Export CSV'}
          </button>
          <button
            type="button"
            disabled={exportingPdf}
            onClick={() => void handleExportPdf()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-blue-300 bg-blue-50 px-3 py-2 text-xs font-medium text-blue-800 hover:bg-blue-100 disabled:opacity-50 whitespace-nowrap"
          >
            <FileDown className="h-3.5 w-3.5" />
            {exportingPdf ? 'Generating...' : 'Export PDF'}
          </button>
          <button
            type="button"
            onClick={() => void loadOverview()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          {canManage && (
            <button
              type="button"
              onClick={() => openCreateModal(projectFilterId)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap"
            >
              <Plus className="h-3.5 w-3.5" />
              Log Expense
            </button>
          )}
        </div>
      </div>

      {/* Period Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3">
        <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1">
          {PRESET_LABELS.map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => setPreset(item.key)}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                preset === item.key
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        {preset === 'custom' ? (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <label className="text-slate-500">From</label>
            <input
              type="date"
              value={customStart}
              onChange={(e) => setCustomStart(e.target.value)}
              className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-slate-900"
            />
            <label className="text-slate-500">To</label>
            <input
              type="date"
              value={customEnd}
              onChange={(e) => setCustomEnd(e.target.value)}
              className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-slate-900"
            />
          </div>
        ) : (
          overview?.range && (
            <div className="text-xs text-slate-500">
              {overview.range.start_date && overview.range.end_date
                ? `${formatDateOnly(overview.range.start_date)} – ${formatDateOnly(overview.range.end_date)}`
                : 'All recorded dates'}
            </div>
          )
        )}
      </div>

      {feedback && (
        <div
          className={`flex items-center justify-between gap-3 rounded-lg border px-4 py-2.5 text-xs font-medium ${
            feedback.type === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-red-200 bg-red-50 text-red-700'
          }`}
        >
          <span>{feedback.text}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="rounded p-0.5 hover:bg-black/5"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Executive Summary Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="text-xs font-medium text-slate-500">Paid In (Period Revenue)</div>
          <div className="mt-2 font-display text-2xl font-bold tabular-nums text-slate-900">
            {formatCurrency(totals?.paid_in || 0)}
          </div>
          <div className="mt-1 text-[11px] text-slate-500">
            Invoiced in period: {formatCurrency(totals?.invoiced_total || 0)}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="text-xs font-medium text-slate-500">Total Company Expenses</div>
          <div className="mt-2 font-display text-2xl font-bold tabular-nums text-slate-900">
            {formatCurrency(totals?.total_expenses || 0)}
          </div>
          <div className="mt-1 text-[11px] text-slate-500">
            Projects: {formatCurrency(totals?.project_expenses || 0)} · Office:{' '}
            {formatCurrency(totals?.office_expenses || 0)}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="text-xs font-medium text-slate-500">Net Profit (Paid In - Expenses)</div>
          <div
            className={`mt-2 font-display text-2xl font-bold tabular-nums ${
              (totals?.net_profit || 0) >= 0 ? 'text-emerald-700' : 'text-red-600'
            }`}
          >
            {formatCurrency(totals?.net_profit || 0)}
          </div>
          <div className="mt-1 text-[11px] text-slate-500">
            Net margin: {totals?.profit_margin_pct || 0}%
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="text-xs font-medium text-slate-500">Office &amp; Overhead Spend</div>
          <div className="mt-2 font-display text-2xl font-bold tabular-nums text-slate-900">
            {formatCurrency(totals?.office_expenses || 0)}
          </div>
          <div className="mt-1 text-[11px] text-slate-500">
            Books, supplies, rent, utilities &amp; general ops
          </div>
        </div>
      </div>

      {/* Project Expenses vs Payments Received & Profit */}
      <div className="rounded-xl border border-slate-200 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div>
            <h2 className="font-display text-sm font-semibold text-slate-900">
              Project Expenses vs Payments Received
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Compare how much each project has spent against what clients have paid in. Click a project to filter its expenses below.
            </p>
          </div>
          {projectFilterId !== null && (
            <button
              type="button"
              onClick={() => setProjectFilterId(null)}
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              Show All Projects
            </button>
          )}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 font-medium text-slate-500">
                <th className="px-5 py-2.5">Project &amp; Client</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5 text-right">Contract / Invoiced</th>
                <th className="px-4 py-2.5 text-right">Paid In</th>
                <th className="px-4 py-2.5 text-right">Expenses Taken</th>
                <th className="px-4 py-2.5 text-right">Balance Due</th>
                <th className="px-5 py-2.5 text-right">Net Profit</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {(overview?.project_rows || []).length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-5 py-8 text-center text-slate-500">
                    No projects found yet. Expenses logged under Project Costs will automatically appear here.
                  </td>
                </tr>
              ) : (
                (overview?.project_rows || []).map((row) => {
                  const isSelected = projectFilterId === row.project_id;
                  const contractDisplay =
                    row.invoiced_amount > 0 ? row.invoiced_amount : row.contract_value;
                  return (
                    <tr
                      key={row.project_id}
                      onClick={() =>
                        setProjectFilterId(isSelected ? null : row.project_id)
                      }
                      className={`cursor-pointer transition-colors ${
                        isSelected ? 'bg-blue-50/60' : 'hover:bg-slate-50'
                      }`}
                    >
                      <td className="px-5 py-3 align-top">
                        <div className="font-mono font-semibold text-slate-900">
                          {row.project_code}
                        </div>
                        <div className="mt-0.5 font-medium text-slate-800">{row.title}</div>
                        <div className="text-[11px] text-slate-500">
                          {row.client_name}
                          {row.invoice_number ? ` · ${row.invoice_number}` : ''}
                        </div>
                      </td>
                      <td className="px-4 py-3 align-top text-slate-700">{row.status}</td>
                      <td className="px-4 py-3 text-right align-top font-mono tabular-nums text-slate-800">
                        {formatCurrency(contractDisplay)}
                      </td>
                      <td className="px-4 py-3 text-right align-top font-mono tabular-nums text-emerald-700">
                        <div>{formatCurrency(row.paid_in_total)}</div>
                        {preset !== 'all' && (
                          <div className="text-[10px] text-slate-500">
                            Period: {formatCurrency(row.paid_in_period)}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right align-top font-mono tabular-nums text-slate-900">
                        <div>{formatCurrency(row.project_expenses_total)}</div>
                        {preset !== 'all' && (
                          <div className="text-[10px] text-slate-500">
                            Period: {formatCurrency(row.project_expenses_period)}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right align-top font-mono tabular-nums text-amber-700">
                        {formatCurrency(row.balance_due)}
                      </td>
                      <td
                        className={`px-5 py-3 text-right align-top font-mono font-semibold tabular-nums ${
                          row.net_profit_total >= 0 ? 'text-emerald-700' : 'text-red-600'
                        }`}
                      >
                        <div>{formatCurrency(row.net_profit_total)}</div>
                        {preset !== 'all' && (
                          <div className="text-[10px] font-normal text-slate-500">
                            Period: {formatCurrency(row.net_profit_period)}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Weekly / Monthly Profit Breakdown & Category Split */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="rounded-xl border border-slate-200 bg-white lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-5 py-4">
            <div>
              <h2 className="font-display text-sm font-semibold text-slate-900">
                {profitInterval === 'weekly' ? 'Weekly' : 'Monthly'} Revenue, Expenses &amp; Profit
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Includes all completed payments received minus project and office expenses.
              </p>
            </div>
            <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => setProfitInterval('monthly')}
                className={`rounded-md px-3 py-1 text-xs font-medium transition-colors ${
                  profitInterval === 'monthly'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Monthly
              </button>
              <button
                type="button"
                onClick={() => setProfitInterval('weekly')}
                className={`rounded-md px-3 py-1 text-xs font-medium transition-colors ${
                  profitInterval === 'weekly'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Weekly
              </button>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 font-medium text-slate-500">
                  <th className="px-5 py-2.5">Period</th>
                  <th className="px-3 py-2.5 text-right">Paid In</th>
                  <th className="px-3 py-2.5 text-right">Projects</th>
                  <th className="px-3 py-2.5 text-right">Office</th>
                  <th className="px-5 py-2.5 text-right">Net Profit</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {breakdownRows.map((row) => {
                  const inPct = Math.min(100, Math.round((row.paid_in / maxBreakdownBar) * 100));
                  const outPct = Math.min(
                    100,
                    Math.round((row.total_expenses / maxBreakdownBar) * 100),
                  );
                  return (
                    <tr key={row.period_key} className="hover:bg-slate-50">
                      <td className="px-5 py-3">
                        <div className="font-medium text-slate-900">{row.period_label}</div>
                        <div className="mt-1.5 flex flex-col gap-1">
                          <div className="h-1.5 w-32 overflow-hidden rounded-full bg-slate-100">
                            <div
                              className="h-full rounded-full bg-emerald-600"
                              style={{ width: `${inPct}%` }}
                            />
                          </div>
                          <div className="h-1.5 w-32 overflow-hidden rounded-full bg-slate-100">
                            <div
                              className="h-full rounded-full bg-slate-700"
                              style={{ width: `${outPct}%` }}
                            />
                          </div>
                        </div>
                      </td>
                      <td className="px-3 py-3 text-right align-top font-mono tabular-nums text-emerald-700">
                        {formatCurrency(row.paid_in)}
                      </td>
                      <td className="px-3 py-3 text-right align-top font-mono tabular-nums text-slate-700">
                        {formatCurrency(row.project_expenses)}
                      </td>
                      <td className="px-3 py-3 text-right align-top font-mono tabular-nums text-slate-700">
                        {formatCurrency(row.office_expenses)}
                      </td>
                      <td
                        className={`px-5 py-3 text-right align-top font-mono font-semibold tabular-nums ${
                          row.net_profit >= 0 ? 'text-emerald-700' : 'text-red-600'
                        }`}
                      >
                        {formatCurrency(row.net_profit)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        {/* Category Breakdown */}
        <div className="rounded-xl border border-slate-200 bg-white lg:col-span-5">
          <div className="border-b border-slate-200 px-5 py-4">
            <h2 className="font-display text-sm font-semibold text-slate-900">
              Spend by Category (Selected Period)
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Combined breakdown across office overhead and project expenses.
            </p>
          </div>
          <div className="space-y-3.5 p-5">
            {(overview?.category_totals || []).length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-500">
                No expenses recorded in this period.
              </div>
            ) : (
              (overview?.category_totals || []).map((cat) => {
                const widthPct = Math.max(4, Math.round((cat.total / maxCatTotal) * 100));
                return (
                  <div key={cat.category} className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="truncate font-medium text-slate-800">
                        {cat.category}{' '}
                        <span className="text-[11px] font-normal text-slate-400">
                          · {cat.source === 'project' ? 'Project' : cat.source === 'office' ? 'Office' : 'Mixed'}
                        </span>
                      </span>
                      <span className="font-mono font-semibold tabular-nums text-slate-900">
                        {formatCurrency(cat.total)}
                      </span>
                    </div>
                    <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
                      <div
                        className={`h-full rounded-full ${
                          cat.source === 'office' ? 'bg-blue-700' : 'bg-slate-800'
                        }`}
                        style={{ width: `${widthPct}%` }}
                      />
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>

      {/* Unified Expense Ledger */}
      <div className="rounded-xl border border-slate-200 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div>
            <h2 className="font-display text-sm font-semibold text-slate-900">
              All Recorded Expenses
              {selectedFilterProject ? ` — ${selectedFilterProject.project_code}` : ''}
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Showing {filteredExpenses.length} entries totaling{' '}
              <span className="font-mono font-semibold text-slate-800">
                {formatCurrency(filteredTotal)}
              </span>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1">
              {(
                [
                  { key: 'all', label: 'All' },
                  { key: 'office', label: 'Office & Overhead' },
                  { key: 'project', label: 'Project Costs' },
                ] as const
              ).map((t) => (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => setSourceFilter(t.key)}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                    sourceFilter === t.key
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800"
            >
              {availableCategories.map((c) => (
                <option key={c} value={c}>
                  {c === 'All' ? 'All Categories' : c}
                </option>
              ))}
            </select>

            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search item, vendor, ref..."
                className="w-48 rounded-lg border border-slate-300 py-1.5 pl-8 pr-2.5 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
              />
            </div>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 font-medium text-slate-500">
                <th className="px-5 py-2.5">Date &amp; Ref</th>
                <th className="px-4 py-2.5">Source / Project</th>
                <th className="px-4 py-2.5">Category</th>
                <th className="px-4 py-2.5">Description &amp; Payee</th>
                <th className="px-4 py-2.5">Method</th>
                <th className="px-4 py-2.5 text-right">Amount</th>
                <th className="px-5 py-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredExpenses.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-5 py-8 text-center text-slate-500">
                    No matching expenses in this timeframe. Click &ldquo;Log Expense&rdquo; to add office supplies, books, utilities, or other company costs.
                  </td>
                </tr>
              ) : (
                filteredExpenses.map((item) => {
                  const officeRecord =
                    item.uid.startsWith('office-') ? officeById.get(item.source_id) : undefined;
                  return (
                    <tr key={item.uid} className="hover:bg-slate-50">
                      <td className="px-5 py-3 align-top">
                        <div className="font-mono font-medium text-slate-900">
                          {formatDateOnly(item.incurred_date)}
                        </div>
                        <div className="font-mono text-[11px] text-slate-500">{item.code}</div>
                      </td>
                      <td className="px-4 py-3 align-top">
                        {item.project_code ? (
                          <div>
                            <div className="font-mono font-semibold text-slate-800">
                              {item.project_code}
                            </div>
                            <div className="max-w-[160px] truncate text-[11px] text-slate-500">
                              {item.project_title}
                            </div>
                          </div>
                        ) : (
                          <div className="font-medium text-blue-800">Office Overhead</div>
                        )}
                      </td>
                      <td className="px-4 py-3 align-top text-slate-700">{item.category}</td>
                      <td className="px-4 py-3 align-top">
                        <div className="font-medium text-slate-900">{item.description}</div>
                        <div className="text-[11px] text-slate-500">
                          {item.vendor_or_payee || 'Direct purchase'}
                          {item.quantity !== 1
                            ? ` · Qty ${item.quantity} × ${formatCurrency(item.unit_cost)}`
                            : ''}
                          {item.logged_by ? ` · By ${item.logged_by}` : ''}
                        </div>
                      </td>
                      <td className="px-4 py-3 align-top">
                        <div className="text-slate-700">{item.payment_method}</div>
                        {item.receipt_reference && (
                          <div className="font-mono text-[11px] text-slate-500">
                            {item.receipt_reference}
                          </div>
                        )}
                        {item.receipt_storage_key && (
                          <div className="mt-1 flex items-center gap-2 text-[11px]">
                            <button
                              type="button"
                              onClick={() => void handleViewReceipt(item)}
                              className="inline-flex items-center gap-1 font-medium text-blue-700 hover:underline"
                            >
                              <ExternalLink className="h-3 w-3" />
                              Receipt
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDownloadReceipt(item)}
                              title="Download receipt"
                              className="text-slate-500 hover:text-slate-800"
                            >
                              <Download className="h-3 w-3" />
                            </button>
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right align-top font-mono font-semibold tabular-nums text-slate-900">
                        {formatCurrency(item.total_amount)}
                      </td>
                      <td className="px-5 py-3 text-right align-top">
                        {officeRecord && canManage ? (
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => openEditModal(officeRecord)}
                              title="Edit expense"
                              className="rounded border border-slate-300 p-1 text-slate-600 hover:bg-slate-50 hover:text-slate-900"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={saving}
                              onClick={() => void handleDeleteExpense(item)}
                              title="Delete expense"
                              className="rounded border border-red-200 p-1 text-red-600 hover:bg-red-50 disabled:opacity-50"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        ) : (
                          <span className="text-[11px] text-slate-400">
                            {item.approval_status ? `Project (${item.approval_status})` : 'Project Cost'}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Log / Edit Company Expense Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <h3 className="font-display text-sm font-semibold text-slate-900">
                {editingExpense
                  ? `Edit Expense (${editingExpense.expense_code})`
                  : 'Log Company or Office Expense'}
              </h3>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSaveExpense} className="space-y-4 p-6 text-xs">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Category</label>
                  <select
                    value={fCategory}
                    onChange={(e) => setFCategory(e.target.value as CompanyExpenseCategory)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-slate-900 focus:border-blue-600 focus:outline-none"
                  >
                    {EXPENSE_CATEGORIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="mb-1 block font-medium text-slate-700">Date Incurred</label>
                  <input
                    type="date"
                    required
                    value={fDate}
                    onChange={(e) => setFDate(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-slate-900 focus:border-blue-600 focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block font-medium text-slate-700">
                  Item / Expense Description
                </label>
                <input
                  type="text"
                  required
                  value={fDescription}
                  onChange={(e) => setFDescription(e.target.value)}
                  placeholder="e.g. Receipt books, A4 paper reams & office pens"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-slate-900 focus:border-blue-600 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Quantity</label>
                  <input
                    type="number"
                    min="0.01"
                    step="any"
                    required
                    value={fQty}
                    onChange={(e) => setFQty(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-slate-900 focus:border-blue-600 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1 block font-medium text-slate-700">Unit Cost</label>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    required
                    value={fUnitCost}
                    onChange={(e) => setFUnitCost(e.target.value)}
                    placeholder="0.00"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-slate-900 focus:border-blue-600 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1 block font-medium text-slate-700">Total Amount</label>
                  <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono font-semibold text-slate-900">
                    {formatCurrency(computedModalTotal)}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block font-medium text-slate-700">
                    Vendor / Payee
                  </label>
                  <input
                    type="text"
                    value={fVendor}
                    onChange={(e) => setFVendor(e.target.value)}
                    placeholder="e.g. Text Book Centre"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-slate-900 focus:border-blue-600 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1 block font-medium text-slate-700">Payment Method</label>
                  <select
                    value={fMethod}
                    onChange={(e) => setFMethod(e.target.value as ExpensePaymentMethod)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-slate-900 focus:border-blue-600 focus:outline-none"
                  >
                    {PAYMENT_METHODS.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block font-medium text-slate-700">
                    Receipt / M-Pesa Ref
                  </label>
                  <input
                    type="text"
                    value={fReceipt}
                    onChange={(e) => setFReceipt(e.target.value)}
                    placeholder="e.g. TJK82X91LM or RCP-441"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-slate-900 focus:border-blue-600 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1 block font-medium text-slate-700">
                    Assign to Project (Optional)
                  </label>
                  <select
                    value={fProjectId}
                    onChange={(e) => setFProjectId(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-slate-900 focus:border-blue-600 focus:outline-none"
                  >
                    <option value="">None (Office / Company Overhead)</option>
                    {projects.map((p) => (
                      <option key={p.id} value={String(p.id)}>
                        {p.project_code} — {p.title}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="mb-1 block font-medium text-slate-700">
                  Receipt Photo or PDF (Optional, max 8 MB)
                </label>
                <div className="flex flex-wrap items-center gap-3 rounded-lg border border-dashed border-slate-300 bg-slate-50/60 px-3 py-2.5">
                  <Paperclip className="h-4 w-4 text-slate-400 shrink-0" />
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp,application/pdf"
                    onChange={(e) => {
                      const file = e.target.files?.[0] || null;
                      if (file && file.size > 8 * 1024 * 1024) {
                        setFeedback({ type: 'err', text: 'Receipt file must be 8 MB or smaller.' });
                        e.target.value = '';
                        setFReceiptFile(null);
                        return;
                      }
                      setFReceiptFile(file);
                    }}
                    className="text-[11px] text-slate-700 file:mr-2.5 file:rounded file:border file:border-slate-300 file:bg-white file:px-2.5 file:py-1 file:text-[11px] file:font-medium file:text-slate-700 hover:file:bg-slate-50"
                  />
                </div>
                {editingExpense?.receipt_storage_key && !fReceiptFile && (
                  <div className="mt-1.5 flex items-center justify-between text-[11px] text-slate-600">
                    <span className="truncate">
                      Attached: <strong>{editingExpense.receipt_filename || 'receipt'}</strong>
                    </span>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => void handleRemoveReceipt(editingExpense.id)}
                      className="font-medium text-red-600 hover:underline disabled:opacity-50"
                    >
                      Remove
                    </button>
                  </div>
                )}
              </div>

              <div>
                <label className="mb-1 block font-medium text-slate-700">Notes (Optional)</label>
                <textarea
                  rows={2}
                  value={fNotes}
                  onChange={(e) => setFNotes(e.target.value)}
                  placeholder="Optional details for accounting or reimbursement..."
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-slate-900 focus:border-blue-600 focus:outline-none"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="rounded-lg border border-slate-300 px-4 py-2 font-medium text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-lg bg-blue-700 px-4 py-2 font-medium text-white hover:bg-blue-800 disabled:opacity-50"
                >
                  {saving ? 'Saving...' : editingExpense ? 'Save Changes' : 'Record Expense'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
