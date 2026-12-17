import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Check,
  FileText,
  Maximize2,
  Minimize2,
  Pencil,
  Plus,
  Printer,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { apiFetch, formatCurrency, formatDateOnly } from '../lib/api.ts';
import type {
  ClientRecord,
  InvoiceRecord,
  ProjectBudgetItemRecord,
  ProjectCategory,
  ProjectCostApprovalStatus,
  ProjectCostCategory,
  ProjectCostEntryRecord,
  ProjectRecord,
  ProjectStatus,
  QuoteRecord,
  SiteRecord,
  StockItemRecord,
  UserAccount,
} from '../../shared/types.ts';

interface ProjectCostTrackerViewProps {
  user: UserAccount;
  projects: ProjectRecord[];
  clients: ClientRecord[];
  sites: SiteRecord[];
  quotes: QuoteRecord[];
  invoices: InvoiceRecord[];
  stockItems: StockItemRecord[];
  staffUsers: UserAccount[];
  onRefreshAll: () => Promise<void>;
}

const PROJECT_CATEGORIES: ProjectCategory[] = [
  'Infrastructure',
  'Security / CCTV',
  'Networking',
  'Fiber & Cabling',
  'Power & UPS',
  'Managed Rollout',
];

const PROJECT_STATUSES: ProjectStatus[] = [
  'Planning',
  'In Progress',
  'On Hold',
  'Completed',
  'Cancelled',
];

const COST_CATEGORIES: ProjectCostCategory[] = [
  'Hardware & Materials',
  'Field Labor',
  'Subcontractor',
  'Travel & Logistics',
  'Software & Licensing',
  'Misc / Contingency',
];

export const ProjectCostTrackerView: React.FC<ProjectCostTrackerViewProps> = ({
  user,
  projects,
  clients,
  sites,
  quotes,
  invoices,
  stockItems,
  staffUsers,
  onRefreshAll,
}) => {
  const canManage = user.role === 'Admin' || user.role === 'Dispatcher';
  const isAdmin = user.role === 'Admin';

  const [selectedProjectId, setSelectedProjectId] = useState<number | null>(
    projects[0]?.id ?? null,
  );
  const [fullPageMode, setFullPageMode] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'All' | ProjectStatus>('All');
  const [costCategoryFilter, setCostCategoryFilter] = useState<'All' | ProjectCostCategory>('All');
  const [approvalFilter, setApprovalFilter] = useState<'All' | ProjectCostApprovalStatus>('All');

  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [saving, setSaving] = useState(false);

  // Project create/edit modal state
  const [projectModalOpen, setProjectModalOpen] = useState(false);
  const [editingProject, setEditingProject] = useState<ProjectRecord | null>(null);
  const [pClientId, setPClientId] = useState('');
  const [pSiteId, setPSiteId] = useState('');
  const [pTitle, setPTitle] = useState('');
  const [pDescription, setPDescription] = useState('');
  const [pCategory, setPCategory] = useState<ProjectCategory>('Infrastructure');
  const [pStatus, setPStatus] = useState<ProjectStatus>('Planning');
  const [pStartDate, setPStartDate] = useState('');
  const [pTargetDate, setPTargetDate] = useState('');
  const [pBudget, setPBudget] = useState('');
  const [pContractVal, setPContractVal] = useState('');
  const [pManagerId, setPManagerId] = useState('');
  const [pQuoteId, setPQuoteId] = useState('');
  const [pInvoiceId, setPInvoiceId] = useState('');
  const [pNotes, setPNotes] = useState('');

  // Log Cost modal state
  const [costModalOpen, setCostModalOpen] = useState(false);
  const [cCategory, setCCategory] = useState<ProjectCostCategory>('Hardware & Materials');
  const [cStockItemId, setCStockItemId] = useState('');
  const [cIssueFromStock, setCIssueFromStock] = useState(false);
  const [cDescription, setCDescription] = useState('');
  const [cVendor, setCVendor] = useState('');
  const [cQty, setCQty] = useState('1');
  const [cUnitCost, setCUnitCost] = useState('');
  const [cBillable, setCBillable] = useState(true);
  const [cDate, setCDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [cRef, setCRef] = useState('');
  const [cApproval, setCApproval] = useState<ProjectCostApprovalStatus>('Approved');

  // Planned Cost Breakdown / Budget item modal state
  const [budgetModalOpen, setBudgetModalOpen] = useState(false);
  const [editingBudgetItem, setEditingBudgetItem] = useState<ProjectBudgetItemRecord | null>(null);
  const [bCategory, setBCategory] = useState<ProjectCostCategory>('Hardware & Materials');
  const [bStockItemId, setBStockItemId] = useState('');
  const [bDescription, setBDescription] = useState('');
  const [bQty, setBQty] = useState('1');
  const [bUnitCost, setBUnitCost] = useState('');
  const [bNotes, setBNotes] = useState('');
  const [bSyncBudget, setBSyncBudget] = useState(true);

  useEffect(() => {
    if (projects.length === 0) {
      setSelectedProjectId(null);
      return;
    }
    if (!selectedProjectId || !projects.some((p) => p.id === selectedProjectId)) {
      setSelectedProjectId(projects[0].id);
    }
  }, [projects, selectedProjectId]);

  const filteredProjects = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return projects.filter((p) => {
      if (statusFilter !== 'All' && p.status !== statusFilter) return false;
      if (!q) return true;
      return (
        p.project_code.toLowerCase().includes(q) ||
        p.title.toLowerCase().includes(q) ||
        (p.client_name || '').toLowerCase().includes(q) ||
        (p.site_name || '').toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q)
      );
    });
  }, [projects, searchQuery, statusFilter]);

  const selectedProject = useMemo(
    () =>
      projects.find((p) => p.id === selectedProjectId) ||
      filteredProjects[0] ||
      projects[0] ||
      null,
    [projects, filteredProjects, selectedProjectId],
  );

  const filteredCosts = useMemo(() => {
    if (!selectedProject?.costs) return [];
    return selectedProject.costs.filter((c) => {
      if (costCategoryFilter !== 'All' && c.cost_category !== costCategoryFilter) return false;
      if (approvalFilter !== 'All' && c.approval_status !== approvalFilter) return false;
      return true;
    });
  }, [selectedProject, costCategoryFilter, approvalFilter]);

  // Portfolio KPI totals
  const portfolioStats = useMemo(() => {
    const active = projects.filter((p) => p.status === 'In Progress' || p.status === 'Planning');
    const totalBudget = projects.reduce((s, p) => s + Number(p.budget_amount || 0), 0);
    const totalActual = projects.reduce((s, p) => s + Number(p.actual_cost || 0), 0);
    const totalContract = projects.reduce((s, p) => s + Number(p.contract_value || 0), 0);
    const overBudgetCount = projects.filter(
      (p) => Number(p.budget_amount || 0) > 0 && Number(p.actual_cost || 0) > Number(p.budget_amount || 0),
    ).length;
    const avgUtil = totalBudget > 0 ? (totalActual / totalBudget) * 100 : 0;
    const totalMargin = totalContract - totalActual;
    const marginPct = totalContract > 0 ? (totalMargin / totalContract) * 100 : 0;
    return {
      activeCount: active.length,
      totalCount: projects.length,
      totalBudget,
      totalActual,
      totalContract,
      overBudgetCount,
      avgUtil,
      totalMargin,
      marginPct,
    };
  }, [projects]);

  const clientSites = useMemo(
    () => sites.filter((s) => String(s.client_id) === pClientId),
    [sites, pClientId],
  );

  const selectedStockItem = useMemo(
    () => stockItems.find((s) => String(s.id) === cStockItemId) || null,
    [stockItems, cStockItemId],
  );

  function openNewProjectModal() {
    const firstClient = clients[0] ? String(clients[0].id) : '';
    const firstSite = sites.find((s) => String(s.client_id) === firstClient);
    setEditingProject(null);
    setPClientId(firstClient);
    setPSiteId(firstSite ? String(firstSite.id) : '');
    setPTitle('');
    setPDescription('');
    setPCategory('Infrastructure');
    setPStatus('Planning');
    setPStartDate(new Date().toISOString().slice(0, 10));
    setPTargetDate(new Date(Date.now() + 21 * 86_400_000).toISOString().slice(0, 10));
    setPBudget('1000');
    setPContractVal('1500');
    setPManagerId(staffUsers[0] ? String(staffUsers[0].id) : '');
    setPQuoteId('');
    setPInvoiceId('');
    setPNotes('');
    setProjectModalOpen(true);
  }

  function openEditProjectModal(project: ProjectRecord) {
    setEditingProject(project);
    setPClientId(String(project.client_id));
    setPSiteId(String(project.site_id));
    setPTitle(project.title);
    setPDescription(project.description || '');
    setPCategory(project.category);
    setPStatus(project.status);
    setPStartDate(project.start_date);
    setPTargetDate(project.target_end_date);
    setPBudget(String(project.budget_amount));
    setPContractVal(String(project.contract_value));
    setPManagerId(project.project_manager_id ? String(project.project_manager_id) : '');
    setPQuoteId(project.quote_id ? String(project.quote_id) : '');
    setPInvoiceId(project.invoice_id ? String(project.invoice_id) : '');
    setPNotes(project.notes || '');
    setProjectModalOpen(true);
  }

  function openLogCostModal() {
    setCCategory('Hardware & Materials');
    setCStockItemId('');
    setCIssueFromStock(false);
    setCDescription('');
    setCVendor('');
    setCQty('1');
    setCUnitCost('');
    setCBillable(true);
    setCDate(new Date().toISOString().slice(0, 10));
    setCRef('');
    setCApproval(canManage ? 'Approved' : 'Pending');
    setCostModalOpen(true);
  }

  function handleSelectStockSku(skuId: string) {
    setCStockItemId(skuId);
    const found = stockItems.find((s) => String(s.id) === skuId);
    if (found) {
      setCCategory('Hardware & Materials');
      setCDescription(found.name);
      setCVendor(found.supplier_name || 'Codexict CRM Warehouse Stock');
      setCUnitCost(String(found.unit_cost));
    } else {
      setCIssueFromStock(false);
    }
  }

  function openNewBudgetItemModal() {
    setEditingBudgetItem(null);
    setBCategory('Hardware & Materials');
    setBStockItemId('');
    setBDescription('');
    setBQty('1');
    setBUnitCost('');
    setBNotes('');
    setBSyncBudget(true);
    setBudgetModalOpen(true);
  }

  function openEditBudgetItemModal(item: ProjectBudgetItemRecord) {
    setEditingBudgetItem(item);
    setBCategory(item.cost_category);
    setBStockItemId('');
    setBDescription(item.description);
    setBQty(String(item.planned_quantity));
    setBUnitCost(String(item.planned_unit_cost));
    setBNotes(item.notes || '');
    setBSyncBudget(true);
    setBudgetModalOpen(true);
  }

  function handleSelectBudgetStockSku(skuId: string) {
    setBStockItemId(skuId);
    const found = stockItems.find((s) => String(s.id) === skuId);
    if (found) {
      setBCategory('Hardware & Materials');
      setBDescription(found.name);
      setBUnitCost(String(found.unit_cost));
    }
  }

  async function handleSaveProject(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setFeedback(null);
    try {
      const payload = {
        client_id: Number(pClientId),
        site_id: Number(pSiteId),
        title: pTitle.trim(),
        description: pDescription.trim(),
        category: pCategory,
        status: pStatus,
        start_date: pStartDate,
        target_end_date: pTargetDate,
        budget_amount: Number(pBudget || 0),
        contract_value: Number(pContractVal || 0),
        project_manager_id: pManagerId ? Number(pManagerId) : null,
        quote_id: pQuoteId ? Number(pQuoteId) : null,
        invoice_id: pInvoiceId ? Number(pInvoiceId) : null,
        notes: pNotes.trim(),
      };

      if (editingProject) {
        const res = await apiFetch<{ item: ProjectRecord }>(`/projects/${editingProject.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        setSelectedProjectId(res.item.id);
        setFeedback({ type: 'ok', text: `Updated ${res.item.project_code}.` });
      } else {
        const res = await apiFetch<{ item: ProjectRecord }>('/projects', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        setSelectedProjectId(res.item.id);
        setFeedback({ type: 'ok', text: `Created project ${res.item.project_code}.` });
      }
      setProjectModalOpen(false);
      await onRefreshAll();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to save project.',
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleQuickProjectStatus(projectId: number, status: ProjectStatus) {
    setSaving(true);
    setFeedback(null);
    try {
      await apiFetch(`/projects/${projectId}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      await onRefreshAll();
      setFeedback({ type: 'ok', text: `Project status updated to ${status}.` });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Status update failed.',
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleLogCost(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedProject) return;
    setSaving(true);
    setFeedback(null);
    try {
      await apiFetch(`/projects/${selectedProject.id}/costs`, {
        method: 'POST',
        body: JSON.stringify({
          cost_category: cCategory,
          stock_item_id: cStockItemId ? Number(cStockItemId) : null,
          issue_from_stock: Boolean(cStockItemId && cIssueFromStock),
          description: cDescription.trim(),
          vendor_or_payee: cVendor.trim(),
          quantity: Number(cQty || 1),
          unit_cost: Number(cUnitCost || 0),
          billable: cBillable,
          incurred_date: cDate,
          receipt_reference: cRef.trim(),
          approval_status: cApproval,
        }),
      });
      setCostModalOpen(false);
      await onRefreshAll();
      setFeedback({
        type: 'ok',
        text: cIssueFromStock
          ? 'Cost entry logged and stock quantity issued from inventory.'
          : 'Cost entry added to project ledger.',
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to log cost entry.',
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleCostApprovalChange(
    entry: ProjectCostEntryRecord,
    nextStatus: ProjectCostApprovalStatus,
  ) {
    if (!selectedProject) return;
    setSaving(true);
    setFeedback(null);
    try {
      await apiFetch(`/projects/${selectedProject.id}/costs/${entry.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ approval_status: nextStatus }),
      });
      await onRefreshAll();
      setFeedback({ type: 'ok', text: `Marked entry as ${nextStatus}.` });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to update entry.',
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleDeleteCost(entry: ProjectCostEntryRecord) {
    if (!selectedProject) return;
    setSaving(true);
    setFeedback(null);
    try {
      await apiFetch(`/projects/${selectedProject.id}/costs/${entry.id}`, {
        method: 'DELETE',
      });
      await onRefreshAll();
      setFeedback({ type: 'ok', text: 'Cost entry removed.' });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to delete cost entry.',
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleDeleteProject(project: ProjectRecord) {
    setSaving(true);
    setFeedback(null);
    try {
      await apiFetch(`/projects/${project.id}`, { method: 'DELETE' });
      setSelectedProjectId(null);
      setFullPageMode(false);
      await onRefreshAll();
      setFeedback({ type: 'ok', text: `Deleted project ${project.project_code}.` });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to delete project.',
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleGenerateInvoice(project: ProjectRecord) {
    setSaving(true);
    setFeedback(null);
    try {
      const res = await apiFetch<{ item: InvoiceRecord }>(
        `/projects/${project.id}/generate-invoice`,
        { method: 'POST' },
      );
      await onRefreshAll();
      setFeedback({
        type: 'ok',
        text: `Draft invoice ${res.item.invoice_number} created and linked to ${project.project_code}.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to generate invoice.',
      });
    } finally {
      setSaving(false);
    }
  }

  function statusTextClass(status: ProjectStatus): string {
    if (status === 'Completed') return 'text-emerald-700';
    if (status === 'In Progress') return 'text-blue-700';
    if (status === 'On Hold') return 'text-amber-700';
    if (status === 'Cancelled') return 'text-red-600';
    return 'text-slate-600';
  }

  function approvalTextClass(status: ProjectCostApprovalStatus): string {
    if (status === 'Approved' || status === 'Reimbursed') return 'text-emerald-700';
    return 'text-amber-700';
  }

  async function handleSaveBudgetItem(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedProject) return;
    setSaving(true);
    setFeedback(null);
    try {
      const payload = {
        cost_category: bCategory,
        description: bDescription.trim(),
        planned_quantity: Number(bQty || 1),
        planned_unit_cost: Number(bUnitCost || 0),
        notes: bNotes.trim(),
        sync_budget: bSyncBudget,
      };
      if (editingBudgetItem) {
        await apiFetch(`/projects/${selectedProject.id}/budget-items/${editingBudgetItem.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        setFeedback({ type: 'ok', text: 'Updated planned budget line item.' });
      } else {
        await apiFetch(`/projects/${selectedProject.id}/budget-items`, {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        setFeedback({ type: 'ok', text: 'Added item to planned cost breakdown.' });
      }
      setBudgetModalOpen(false);
      await onRefreshAll();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to save planned budget item.',
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleDeleteBudgetItem(item: ProjectBudgetItemRecord) {
    if (!selectedProject) return;
    setSaving(true);
    setFeedback(null);
    try {
      await apiFetch(`/projects/${selectedProject.id}/budget-items/${item.id}`, {
        method: 'DELETE',
      });
      await onRefreshAll();
      setFeedback({ type: 'ok', text: 'Removed planned budget item.' });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to remove planned budget item.',
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleSyncBudgetTotal(projectId: number) {
    setSaving(true);
    setFeedback(null);
    try {
      const res = await apiFetch<{ ok: boolean; budget_amount: number }>(
        `/projects/${projectId}/sync-budget`,
        { method: 'POST' },
      );
      await onRefreshAll();
      setFeedback({
        type: 'ok',
        text: `Synced project planned budget to ${formatCurrency(res.budget_amount)}.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to sync planned budget.',
      });
    } finally {
      setSaving(false);
    }
  }

  const computedEntryTotal =
    Number(cQty || 0) > 0 && Number(cUnitCost || 0) >= 0
      ? Number(cQty || 0) * Number(cUnitCost || 0)
      : 0;

  const computedBudgetItemTotal =
    Number(bQty || 0) > 0 && Number(bUnitCost || 0) >= 0
      ? Number(bQty || 0) * Number(bUnitCost || 0)
      : 0;

  const isFullPage = fullPageMode && Boolean(selectedProject);

  return (
    <div className="space-y-6">
      {isFullPage && selectedProject ? (
        <div className="no-print flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-5 py-3">
          <button
            type="button"
            onClick={() => setFullPageMode(false)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to All Projects
          </button>
          <span className="font-mono text-xs text-slate-500">
            {selectedProject.project_code} · {selectedProject.title}
          </span>
        </div>
      ) : (
        <>
          {/* Top 4-column hairline KPI strip */}
          <div className="no-print grid grid-cols-1 divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white sm:grid-cols-2 sm:divide-x sm:divide-y-0 lg:grid-cols-4">
            <div className="p-5">
              <div className="text-xs font-medium text-slate-500">Tracked Projects</div>
              <div className="mt-2 flex items-baseline gap-3">
                <span className="font-mono text-2xl font-semibold text-slate-900 tabular-nums">
                  {portfolioStats.activeCount}
                </span>
                <span className="text-xs text-slate-500 tabular-nums">
                  active · {portfolioStats.totalCount} total
                </span>
              </div>
            </div>

            <div className="p-5">
              <div className="text-xs font-medium text-slate-500">Planned Cost Budget</div>
              <div className="mt-2 flex items-baseline gap-3">
                <span className="font-mono text-2xl font-semibold text-slate-900 tabular-nums">
                  {formatCurrency(portfolioStats.totalBudget)}
                </span>
                <span className="text-xs text-slate-500 tabular-nums">
                  {portfolioStats.avgUtil.toFixed(1)}% utilized
                </span>
              </div>
            </div>

            <div className="p-5">
              <div className="text-xs font-medium text-slate-500">Actual Spend Logged</div>
              <div className="mt-2 flex items-baseline gap-3">
                <span className="font-mono text-2xl font-semibold text-slate-900 tabular-nums">
                  {formatCurrency(portfolioStats.totalActual)}
                </span>
                <span
                  className={`text-xs tabular-nums ${
                    portfolioStats.overBudgetCount > 0 ? 'text-red-600 font-medium' : 'text-slate-500'
                  }`}
                >
                  {portfolioStats.overBudgetCount} over budget
                </span>
              </div>
            </div>

            <div className="p-5">
              <div className="text-xs font-medium text-slate-500">Projected Gross Margin</div>
              <div className="mt-2 flex items-baseline gap-3">
                <span
                  className={`font-mono text-2xl font-semibold tabular-nums ${
                    portfolioStats.totalMargin >= 0 ? 'text-emerald-700' : 'text-red-600'
                  }`}
                >
                  {formatCurrency(portfolioStats.totalMargin)}
                </span>
                <span className="text-xs text-slate-500 tabular-nums">
                  {portfolioStats.marginPct.toFixed(1)}% of {formatCurrency(portfolioStats.totalContract)}
                </span>
              </div>
            </div>
          </div>

          {feedback && (
            <div
              className={`no-print flex items-center justify-between rounded-xl border px-4 py-3 text-xs ${
                feedback.type === 'ok'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                  : 'border-red-200 bg-red-50 text-red-700'
              }`}
            >
              <span>{feedback.text}</span>
              <button
                type="button"
                onClick={() => setFeedback(null)}
                className="ml-3 text-current opacity-70 hover:opacity-100"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {/* Workspace Filter & Action Toolbar */}
          <div className="no-print flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search code, project, client or site..."
                  className="w-64 rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none"
                />
              </div>

              <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1">
                {(['All', 'Planning', 'In Progress', 'On Hold', 'Completed'] as const).map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setStatusFilter(st)}
                    className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      statusFilter === st
                        ? 'bg-white text-slate-900 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {st}
                  </button>
                ))}
              </div>
            </div>

            {canManage && (
              <button
                type="button"
                onClick={openNewProjectModal}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap shrink-0"
              >
                <Plus className="h-3.5 w-3.5" />
                New Project
              </button>
            )}
          </div>
        </>
      )}

      {isFullPage && feedback && (
        <div
          className={`no-print flex items-center justify-between rounded-xl border px-4 py-3 text-xs ${
            feedback.type === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-red-200 bg-red-50 text-red-700'
          }`}
        >
          <span>{feedback.text}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="ml-3 text-current opacity-70 hover:opacity-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Main Split Workspace */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        {/* Left: Projects Directory */}
        {!isFullPage && (
        <section className="no-print rounded-xl border border-slate-200 bg-white xl:col-span-5">
          <div className="border-b border-slate-200 px-5 py-4">
            <h2 className="font-display text-sm font-semibold text-slate-900">
              Field &amp; Infrastructure Projects
            </h2>
            <p className="text-xs text-slate-500">
              Select to preview · Double-click to open full page
            </p>
          </div>

          {filteredProjects.length === 0 ? (
            <div className="p-8 text-center">
              <p className="text-xs text-slate-500">
                No projects match the current search or status filter.
              </p>
              {canManage && projects.length === 0 && (
                <button
                  type="button"
                  onClick={openNewProjectModal}
                  className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Create First Project
                </button>
              )}
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {filteredProjects.map((project) => {
                const isSelected = selectedProject?.id === project.id;
                const util = Number(project.budget_utilization_pct || 0);
                const overBudget =
                  Number(project.budget_amount || 0) > 0 &&
                  Number(project.actual_cost || 0) > Number(project.budget_amount || 0);
                const barWidth = Math.min(100, Math.max(0, util));
                const barColor = overBudget
                  ? 'bg-red-600'
                  : util >= 85
                    ? 'bg-amber-600'
                    : 'bg-emerald-600';

                return (
                  <button
                    key={project.id}
                    type="button"
                    onClick={() => setSelectedProjectId(project.id)}
                    onDoubleClick={() => {
                      setSelectedProjectId(project.id);
                      setFullPageMode(true);
                    }}
                    title="Click to preview · Double-click to open full page"
                    className={`w-full px-5 py-4 text-left transition-colors ${
                      isSelected ? 'bg-slate-50' : 'bg-white hover:bg-slate-50/70'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-2 truncate text-slate-500">
                        <span className="font-mono font-semibold text-slate-900">
                          {project.project_code}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="truncate">{project.category}</span>
                      </div>
                      <span
                        className={`font-medium whitespace-nowrap shrink-0 ${statusTextClass(
                          project.status,
                        )}`}
                      >
                        {project.status}
                      </span>
                    </div>

                    <div className="mt-1.5 text-sm font-semibold text-slate-900">
                      {project.title}
                    </div>
                    <div className="mt-0.5 truncate text-xs text-slate-500">
                      {project.client_name} · {project.site_name}
                    </div>

                    <div className="mt-3">
                      <div className="mb-1 flex items-center justify-between text-xs tabular-nums">
                        <span className="text-slate-600">
                          Spend{' '}
                          <span className="font-mono font-semibold text-slate-900">
                            {formatCurrency(project.actual_cost ?? 0)}
                          </span>{' '}
                          / {formatCurrency(project.budget_amount)}
                        </span>
                        <span
                          className={`font-mono font-medium ${
                            overBudget
                              ? 'text-red-600'
                              : util >= 85
                                ? 'text-amber-700'
                                : 'text-slate-700'
                          }`}
                        >
                          {util.toFixed(1)}%
                        </span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                        <div className={`h-full ${barColor}`} style={{ width: `${barWidth}%` }} />
                      </div>
                    </div>

                    <div className="mt-2.5 flex items-center justify-between text-[11px] text-slate-500 tabular-nums">
                      <span>
                        {project.entry_count ?? 0} cost entries · Due{' '}
                        {formatDateOnly(project.target_end_date)}
                      </span>
                      <span
                        className={`font-mono font-medium ${
                          (project.gross_margin_amount ?? 0) >= 0
                            ? 'text-emerald-700'
                            : 'text-red-600'
                        }`}
                      >
                        Margin {formatCurrency(project.gross_margin_amount ?? 0)} (
                        {(project.gross_margin_pct ?? 0).toFixed(1)}%)
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </section>
        )}

        {/* Right: Selected Project Financial & Cost Ledger */}
        <section
          className={`rounded-xl border border-slate-200 bg-white ${
            isFullPage ? 'xl:col-span-12' : 'xl:col-span-7'
          }`}
        >
          {!selectedProject ? (
            <div className="p-10 text-center">
              <h3 className="font-display text-sm font-semibold text-slate-900">
                No Project Selected
              </h3>
              <p className="mt-1 text-xs text-slate-500">
                Choose a project from the list or create a new project to begin tracking costs.
              </p>
            </div>
          ) : (
            <div>
              {/* Project Header */}
              <div className="border-b border-slate-200 px-6 py-5">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                      <span className="font-mono font-semibold text-slate-900">
                        {selectedProject.project_code}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{selectedProject.category}</span>
                      <span aria-hidden="true">·</span>
                      <span>{selectedProject.client_name}</span>
                      <span aria-hidden="true">·</span>
                      <span>{selectedProject.site_name}</span>
                    </div>
                    <h2 className="mt-1.5 font-display text-lg font-bold text-slate-900">
                      {selectedProject.title}
                    </h2>
                    {selectedProject.description && (
                      <p className="mt-1 text-xs leading-relaxed text-slate-600">
                        {selectedProject.description}
                      </p>
                    )}
                    <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-slate-500">
                      <span>
                        Window: {formatDateOnly(selectedProject.start_date)} –{' '}
                        {formatDateOnly(selectedProject.target_end_date)}
                      </span>
                      {selectedProject.project_manager_name && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>Lead: {selectedProject.project_manager_name}</span>
                        </>
                      )}
                      {selectedProject.quote_number && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono">Quote {selectedProject.quote_number}</span>
                        </>
                      )}
                      {selectedProject.invoice_number && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono text-emerald-700">
                            Invoice {selectedProject.invoice_number}
                          </span>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="no-print flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => setFullPageMode((v) => !v)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                    >
                      {isFullPage ? (
                        <>
                          <Minimize2 className="h-3.5 w-3.5" />
                          Split View
                        </>
                      ) : (
                        <>
                          <Maximize2 className="h-3.5 w-3.5" />
                          Full Page
                        </>
                      )}
                    </button>
                    {canManage && (
                      <select
                        value={selectedProject.status}
                        onChange={(e) =>
                          void handleQuickProjectStatus(
                            selectedProject.id,
                            e.target.value as ProjectStatus,
                          )
                        }
                        disabled={saving}
                        aria-label="Project status"
                        className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800 focus:border-blue-700 focus:outline-none"
                      >
                        {PROJECT_STATUSES.map((st) => (
                          <option key={st} value={st}>
                            {st}
                          </option>
                        ))}
                      </select>
                    )}

                    {canManage && (
                      <button
                        type="button"
                        onClick={() => openEditProjectModal(selectedProject)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                        Edit
                      </button>
                    )}

                    {canManage && !selectedProject.invoice_id && (
                      <button
                        type="button"
                        onClick={() => void handleGenerateInvoice(selectedProject)}
                        disabled={saving}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                      >
                        <FileText className="h-3.5 w-3.5" />
                        Generate Invoice
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => window.print()}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                    >
                      <Printer className="h-3.5 w-3.5" />
                      Print Report
                    </button>

                    {isAdmin && (
                      <button
                        type="button"
                        onClick={() => void handleDeleteProject(selectedProject)}
                        disabled={saving}
                        title="Delete project"
                        className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-white px-2.5 py-1.5 text-xs font-medium text-red-600 hover:bg-red-50"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {/* Financial Summary Hairline Strip */}
              <div className="grid grid-cols-2 divide-y divide-slate-200 border-b border-slate-200 sm:grid-cols-4 sm:divide-x sm:divide-y-0">
                <div className="px-5 py-4">
                  <div className="text-[11px] font-medium text-slate-500">Planned Budget</div>
                  <div className="mt-1 font-mono text-base font-semibold text-slate-900 tabular-nums">
                    {formatCurrency(selectedProject.budget_amount)}
                  </div>
                  <div
                    className={`mt-0.5 text-[11px] tabular-nums ${
                      (selectedProject.budget_remaining ?? 0) < 0
                        ? 'text-red-600 font-medium'
                        : 'text-slate-500'
                    }`}
                  >
                    {(selectedProject.budget_remaining ?? 0) < 0
                      ? `${formatCurrency(Math.abs(selectedProject.budget_remaining ?? 0))} over budget`
                      : `${formatCurrency(selectedProject.budget_remaining ?? 0)} remaining`}
                  </div>
                </div>

                <div className="px-5 py-4">
                  <div className="text-[11px] font-medium text-slate-500">Actual Spend</div>
                  <div className="mt-1 font-mono text-base font-semibold text-slate-900 tabular-nums">
                    {formatCurrency(selectedProject.actual_cost ?? 0)}
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-500 tabular-nums">
                    {(selectedProject.budget_utilization_pct ?? 0).toFixed(1)}% of budget
                  </div>
                </div>

                <div className="px-5 py-4">
                  <div className="text-[11px] font-medium text-slate-500">Contract Value</div>
                  <div className="mt-1 font-mono text-base font-semibold text-slate-900 tabular-nums">
                    {formatCurrency(selectedProject.contract_value)}
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-500 tabular-nums">
                    {formatCurrency(selectedProject.billable_cost ?? 0)} billable costs
                  </div>
                </div>

                <div className="px-5 py-4">
                  <div className="text-[11px] font-medium text-slate-500">Gross Margin</div>
                  <div
                    className={`mt-1 font-mono text-base font-semibold tabular-nums ${
                      (selectedProject.gross_margin_amount ?? 0) >= 0
                        ? 'text-emerald-700'
                        : 'text-red-600'
                    }`}
                  >
                    {formatCurrency(selectedProject.gross_margin_amount ?? 0)}
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-500 tabular-nums">
                    {(selectedProject.gross_margin_pct ?? 0).toFixed(1)}% margin rate
                  </div>
                </div>
              </div>

              {/* Planned Cost Breakdown / Budget Section */}
              <div className="border-b border-slate-200 px-6 py-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h3 className="font-display text-sm font-semibold text-slate-900">
                      Planned Cost Breakdown / Budget
                    </h3>
                    <p className="mt-0.5 text-xs text-slate-500">
                      Itemized cost allocations across hardware, labor, subcontractors, and contingency ·{' '}
                      <span className="font-mono font-semibold text-slate-800 tabular-nums">
                        {formatCurrency(selectedProject.planned_budget_total ?? 0)}
                      </span>{' '}
                      allocated
                    </p>
                  </div>

                  <div className="no-print flex flex-wrap items-center gap-2">
                    {canManage &&
                      (selectedProject.budget_items?.length ?? 0) > 0 &&
                      Math.abs(
                        Number(selectedProject.planned_budget_total ?? 0) -
                          Number(selectedProject.budget_amount ?? 0),
                      ) > 0.01 && (
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => void handleSyncBudgetTotal(selectedProject.id)}
                          className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-medium text-amber-800 hover:bg-amber-100 whitespace-nowrap"
                        >
                          Sync Total ({formatCurrency(selectedProject.planned_budget_total ?? 0)})
                        </button>
                      )}
                    {canManage && (
                      <button
                        type="button"
                        onClick={openNewBudgetItemModal}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap shrink-0"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        Add Planned Item
                      </button>
                    )}
                  </div>
                </div>

                {/* Category Planned vs Actual Variance Bars */}
                <div className="mt-4 grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2">
                  {(selectedProject.planned_vs_actual_breakdown || [])
                    .filter((row) => row.planned > 0 || row.actual > 0)
                    .map((row) => {
                      const denom = Math.max(row.planned, row.actual, 1);
                      const plannedPct = Math.round((row.planned / denom) * 100);
                      const actualPct = Math.round((row.actual / denom) * 100);
                      const overCatBudget = row.planned > 0 && row.actual > row.planned;
                      return (
                        <div key={row.category} className="rounded-lg border border-slate-200/80 bg-slate-50/40 p-3">
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="font-medium text-slate-800 truncate">{row.category}</span>
                            <span
                              className={`font-mono text-[11px] font-medium tabular-nums shrink-0 ${
                                overCatBudget
                                  ? 'text-red-600'
                                  : row.planned > 0
                                    ? 'text-emerald-700'
                                    : 'text-slate-500'
                              }`}
                            >
                              {row.planned > 0
                                ? row.variance < 0
                                  ? `Over ${formatCurrency(Math.abs(row.variance))}`
                                  : `${formatCurrency(row.variance)} left`
                                : 'Unbudgeted spend'}
                            </span>
                          </div>
                          <div className="mt-1.5 flex items-center justify-between font-mono text-[11px] text-slate-600 tabular-nums">
                            <span>Actual: {formatCurrency(row.actual)}</span>
                            <span>Planned: {formatCurrency(row.planned)}</span>
                          </div>
                          <div className="mt-1.5 space-y-1">
                            <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200/70">
                              <div
                                className="h-full rounded-full bg-slate-400"
                                style={{ width: `${row.planned > 0 ? Math.max(2, plannedPct) : 0}%` }}
                              />
                            </div>
                            <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200/70">
                              <div
                                className={`h-full rounded-full ${
                                  overCatBudget ? 'bg-red-600' : 'bg-blue-700'
                                }`}
                                style={{ width: `${row.actual > 0 ? Math.max(2, actualPct) : 0}%` }}
                              />
                            </div>
                          </div>
                        </div>
                      );
                    })}
                </div>

                {/* Planned Budget Line Items Table */}
                {(selectedProject.budget_items || []).length === 0 ? (
                  <div className="mt-4 rounded-lg border border-dashed border-slate-200 bg-slate-50/50 px-5 py-5 text-center">
                    <p className="text-xs font-medium text-slate-700">
                      No itemized planned cost breakdown added yet
                    </p>
                    <p className="mt-1 text-xs text-slate-500">
                      Break down the planned budget ({formatCurrency(selectedProject.budget_amount)}) by hardware, labor, subcontractor, and logistics line items to track category variance.
                    </p>
                    {canManage && (
                      <button
                        type="button"
                        onClick={openNewBudgetItemModal}
                        className="mt-3 inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        Add First Planned Line Item
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="mt-4 overflow-x-auto rounded-lg border border-slate-200">
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 bg-slate-50/80 text-[11px] font-medium text-slate-500">
                          <th className="px-4 py-2">Category</th>
                          <th className="px-4 py-2">Planned Line Item</th>
                          <th className="px-4 py-2 text-right">Qty × Est. Unit</th>
                          <th className="px-4 py-2 text-right">Planned Total</th>
                          {canManage && <th className="no-print px-3 py-2 text-right">Actions</th>}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {(selectedProject.budget_items || []).map((item) => (
                          <tr key={item.id} className="hover:bg-slate-50/70">
                            <td className="px-4 py-2.5 font-medium text-slate-700 whitespace-nowrap">
                              {item.cost_category}
                            </td>
                            <td className="px-4 py-2.5">
                              <div className="font-medium text-slate-900">{item.description}</div>
                              {item.notes && (
                                <div className="mt-0.5 text-[11px] text-slate-500">{item.notes}</div>
                              )}
                            </td>
                            <td className="px-4 py-2.5 text-right font-mono text-slate-600 whitespace-nowrap tabular-nums">
                              {item.planned_quantity} × {formatCurrency(item.planned_unit_cost)}
                            </td>
                            <td className="px-4 py-2.5 text-right font-mono font-semibold text-slate-900 whitespace-nowrap tabular-nums">
                              {formatCurrency(item.planned_total)}
                            </td>
                            {canManage && (
                              <td className="no-print px-3 py-2.5 text-right whitespace-nowrap">
                                <div className="inline-flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => openEditBudgetItemModal(item)}
                                    title="Edit planned item"
                                    className="rounded border border-slate-200 bg-white p-1 text-slate-500 hover:bg-slate-50 hover:text-slate-800"
                                  >
                                    <Pencil className="h-3 w-3" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void handleDeleteBudgetItem(item)}
                                    title="Remove planned item"
                                    className="rounded border border-slate-200 bg-white p-1 text-slate-400 hover:border-red-200 hover:text-red-600"
                                  >
                                    <Trash2 className="h-3 w-3" />
                                  </button>
                                </div>
                              </td>
                            )}
                          </tr>
                        ))}
                      </tbody>
                      <tfoot>
                        <tr className="border-t border-slate-200 bg-slate-50/70 font-medium text-slate-900">
                          <td colSpan={3} className="px-4 py-2.5 text-right text-xs text-slate-600">
                            Total Planned Breakdown ({(selectedProject.budget_items || []).length} items)
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono text-xs font-bold tabular-nums">
                            {formatCurrency(selectedProject.planned_budget_total ?? 0)}
                          </td>
                          {canManage && <td className="no-print" />}
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                )}
              </div>

              {/* Actual Cost Breakdown by Category */}
              <div className="border-b border-slate-200 px-6 py-4">
                <div className="mb-3 flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-slate-900">
                    Actual Spend Breakdown by Cost Category
                  </h3>
                  <span className="text-[11px] text-slate-500 tabular-nums">
                    Non-billable internal: {formatCurrency(selectedProject.non_billable_cost ?? 0)}
                  </span>
                </div>
                <div className="grid grid-cols-1 gap-x-6 gap-y-2.5 sm:grid-cols-2">
                  {(selectedProject.cost_breakdown || []).map((row) => {
                    const total = Number(selectedProject.actual_cost || 0);
                    const pct = total > 0 ? (row.amount / total) * 100 : 0;
                    return (
                      <div key={row.category}>
                        <div className="mb-1 flex items-center justify-between text-xs">
                          <span className="text-slate-700">{row.category}</span>
                          <span className="font-mono text-slate-900 tabular-nums">
                            {formatCurrency(row.amount)}{' '}
                            <span className="text-slate-400">({pct.toFixed(0)}%)</span>
                          </span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                          <div
                            className="h-full bg-slate-800"
                            style={{ width: `${Math.min(100, pct)}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Cost Ledger Controls */}
              <div className="no-print flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-6 py-3.5">
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={costCategoryFilter}
                    onChange={(e) =>
                      setCostCategoryFilter(e.target.value as 'All' | ProjectCostCategory)
                    }
                    className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700 focus:border-blue-700 focus:outline-none"
                  >
                    <option value="All">All Categories</option>
                    {COST_CATEGORIES.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>

                  <select
                    value={approvalFilter}
                    onChange={(e) =>
                      setApprovalFilter(e.target.value as 'All' | ProjectCostApprovalStatus)
                    }
                    className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700 focus:border-blue-700 focus:outline-none"
                  >
                    <option value="All">All Approval States</option>
                    <option value="Approved">Approved</option>
                    <option value="Pending">Pending</option>
                    <option value="Reimbursed">Reimbursed</option>
                  </select>
                </div>

                <button
                  type="button"
                  onClick={openLogCostModal}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap shrink-0"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Log Cost Entry
                </button>
              </div>

              {/* Cost Entries Ledger Table */}
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/70 text-[11px] font-medium text-slate-500">
                      <th className="px-5 py-2.5">Date</th>
                      <th className="px-4 py-2.5">Category &amp; Item</th>
                      <th className="px-4 py-2.5">Vendor / Ref</th>
                      <th className="px-4 py-2.5 text-right">Qty × Cost</th>
                      <th className="px-4 py-2.5">Status</th>
                      <th className="px-5 py-2.5 text-right">Total</th>
                      <th className="no-print px-4 py-2.5 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredCosts.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="px-6 py-8 text-center text-xs text-slate-500">
                          No cost entries match this filter yet. Click &ldquo;Log Cost Entry&rdquo;
                          to record hardware, labor, subcontractor, or travel expenses.
                        </td>
                      </tr>
                    ) : (
                      filteredCosts.map((entry) => {
                        const canDelete =
                          canManage ||
                          (entry.logged_by === user.name && entry.approval_status === 'Pending');
                        return (
                          <tr key={entry.id} className="hover:bg-slate-50/70">
                            <td className="px-5 py-3 font-mono text-slate-600 whitespace-nowrap tabular-nums">
                              {formatDateOnly(entry.incurred_date)}
                            </td>
                            <td className="px-4 py-3">
                              <div className="font-medium text-slate-900">{entry.description}</div>
                              <div className="mt-0.5 text-[11px] text-slate-500">
                                {entry.cost_category}
                                {entry.stock_sku ? ` · SKU ${entry.stock_sku}` : ''}
                                {' · '}
                                {entry.billable ? 'Billable' : 'Internal'}
                              </div>
                            </td>
                            <td className="px-4 py-3 text-slate-600">
                              <div>{entry.vendor_or_payee || '—'}</div>
                              {entry.receipt_reference && (
                                <div className="font-mono text-[11px] text-slate-400">
                                  {entry.receipt_reference}
                                </div>
                              )}
                            </td>
                            <td className="px-4 py-3 text-right font-mono text-slate-600 whitespace-nowrap tabular-nums">
                              {entry.quantity} × {formatCurrency(entry.unit_cost)}
                            </td>
                            <td className="px-4 py-3 whitespace-nowrap">
                              <span
                                className={`font-medium ${approvalTextClass(entry.approval_status)}`}
                              >
                                {entry.approval_status}
                              </span>
                            </td>
                            <td className="px-5 py-3 text-right font-mono font-semibold text-slate-900 whitespace-nowrap tabular-nums">
                              {formatCurrency(entry.total_cost)}
                            </td>
                            <td className="no-print px-4 py-3 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-1.5">
                                {canManage && entry.approval_status === 'Pending' && (
                                  <button
                                    type="button"
                                    onClick={() => void handleCostApprovalChange(entry, 'Approved')}
                                    title="Approve cost entry"
                                    className="rounded border border-emerald-200 bg-white px-2 py-1 text-[11px] font-medium text-emerald-700 hover:bg-emerald-50"
                                  >
                                    <Check className="h-3 w-3" />
                                  </button>
                                )}
                                {canManage && entry.approval_status === 'Approved' && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void handleCostApprovalChange(entry, 'Reimbursed')
                                    }
                                    className="rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-50"
                                  >
                                    Reimburse
                                  </button>
                                )}
                                {canDelete && (
                                  <button
                                    type="button"
                                    onClick={() => void handleDeleteCost(entry)}
                                    title="Delete cost entry"
                                    className="rounded border border-slate-200 bg-white p-1 text-slate-400 hover:border-red-200 hover:text-red-600"
                                  >
                                    <Trash2 className="h-3 w-3" />
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                  {filteredCosts.length > 0 && (
                    <tfoot>
                      <tr className="border-t border-slate-200 bg-slate-50/70 font-medium text-slate-900">
                        <td colSpan={5} className="px-5 py-3 text-right text-xs text-slate-600">
                          Filtered Ledger Subtotal ({filteredCosts.length} entries)
                        </td>
                        <td className="px-5 py-3 text-right font-mono text-xs font-bold tabular-nums">
                          {formatCurrency(
                            filteredCosts.reduce((sum, e) => sum + Number(e.total_cost || 0), 0),
                          )}
                        </td>
                        <td className="no-print" />
                      </tr>
                    </tfoot>
                  )}
                </table>
              </div>

              {selectedProject.notes && (
                <div className="border-t border-slate-200 px-6 py-3.5 text-xs text-slate-600">
                  <span className="font-medium text-slate-800">Project Notes: </span>
                  {selectedProject.notes}
                </div>
              )}
            </div>
          )}
        </section>
      </div>

      {/* Create / Edit Project Modal */}
      {projectModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-slate-200 bg-white p-6">
            <div className="flex items-center justify-between border-b border-slate-200 pb-4">
              <div>
                <h3 className="font-display text-base font-semibold text-slate-900">
                  {editingProject
                    ? `Edit Project ${editingProject.project_code}`
                    : 'Create Tracked Project'}
                </h3>
                <p className="text-xs text-slate-500">
                  Define planned cost budget, contract revenue, and client site linkage
                </p>
              </div>
              <button
                type="button"
                onClick={() => setProjectModalOpen(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={(e) => void handleSaveProject(e)} className="mt-5 space-y-4 text-xs">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Client</label>
                  <select
                    value={pClientId}
                    disabled={Boolean(editingProject)}
                    onChange={(e) => {
                      const nextClient = e.target.value;
                      setPClientId(nextClient);
                      const firstSite = sites.find((s) => String(s.client_id) === nextClient);
                      setPSiteId(firstSite ? String(firstSite.id) : '');
                    }}
                    required
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-slate-900 disabled:bg-slate-50"
                  >
                    {clients.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="mb-1 block font-medium text-slate-700">Physical Site</label>
                  <select
                    value={pSiteId}
                    disabled={Boolean(editingProject)}
                    onChange={(e) => setPSiteId(e.target.value)}
                    required
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-slate-900 disabled:bg-slate-50"
                  >
                    {clientSites.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name} ({s.city || s.branch_code})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="mb-1 block font-medium text-slate-700">Project Title</label>
                <input
                  type="text"
                  value={pTitle}
                  onChange={(e) => setPTitle(e.target.value)}
                  required
                  placeholder="e.g., Campus Core Fiber Ring & CCTV Rollout"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-slate-900 focus:border-blue-700 focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block font-medium text-slate-700">Scope Description</label>
                <textarea
                  rows={2}
                  value={pDescription}
                  onChange={(e) => setPDescription(e.target.value)}
                  placeholder="Deliverables, hardware scope, or milestone criteria..."
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-slate-900 focus:border-blue-700 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Category</label>
                  <select
                    value={pCategory}
                    onChange={(e) => setPCategory(e.target.value as ProjectCategory)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-slate-900"
                  >
                    {PROJECT_CATEGORIES.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="mb-1 block font-medium text-slate-700">Status</label>
                  <select
                    value={pStatus}
                    onChange={(e) => setPStatus(e.target.value as ProjectStatus)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-slate-900"
                  >
                    {PROJECT_STATUSES.map((st) => (
                      <option key={st} value={st}>
                        {st}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="mb-1 block font-medium text-slate-700">Project Lead</label>
                  <select
                    value={pManagerId}
                    onChange={(e) => setPManagerId(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-slate-900"
                  >
                    <option value="">Unassigned</option>
                    {staffUsers.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name} ({u.role})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Start Date</label>
                  <input
                    type="date"
                    value={pStartDate}
                    onChange={(e) => setPStartDate(e.target.value)}
                    required
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-slate-900"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Target End</label>
                  <input
                    type="date"
                    value={pTargetDate}
                    onChange={(e) => setPTargetDate(e.target.value)}
                    required
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-slate-900"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Planned Budget</label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={pBudget}
                    onChange={(e) => setPBudget(e.target.value)}
                    required
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-slate-900"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Contract Value</label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={pContractVal}
                    onChange={(e) => setPContractVal(e.target.value)}
                    required
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-slate-900"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block font-medium text-slate-700">
                    Link Quote (Optional)
                  </label>
                  <select
                    value={pQuoteId}
                    onChange={(e) => setPQuoteId(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-slate-900"
                  >
                    <option value="">None</option>
                    {quotes.map((q) => (
                      <option key={q.id} value={q.id}>
                        {q.quote_number} — {q.title}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">
                    Link Invoice (Optional)
                  </label>
                  <select
                    value={pInvoiceId}
                    onChange={(e) => setPInvoiceId(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-slate-900"
                  >
                    <option value="">None</option>
                    {invoices.map((inv) => (
                      <option key={inv.id} value={inv.id}>
                        {inv.invoice_number} — {inv.title}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="mb-1 block font-medium text-slate-700">Internal Notes</label>
                <input
                  type="text"
                  value={pNotes}
                  onChange={(e) => setPNotes(e.target.value)}
                  placeholder="Optional procurement or margin notes..."
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-slate-900"
                />
              </div>

              <div className="flex items-center justify-end gap-2 border-t border-slate-200 pt-4">
                <button
                  type="button"
                  onClick={() => setProjectModalOpen(false)}
                  className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-60"
                >
                  {saving ? 'Saving...' : editingProject ? 'Save Changes' : 'Create Project'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Log Cost Entry Modal */}
      {costModalOpen && selectedProject && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-xl border border-slate-200 bg-white p-6">
            <div className="flex items-center justify-between border-b border-slate-200 pb-4">
              <div>
                <h3 className="font-display text-base font-semibold text-slate-900">
                  Log Project Cost · {selectedProject.project_code}
                </h3>
                <p className="text-xs text-slate-500">{selectedProject.title}</p>
              </div>
              <button
                type="button"
                onClick={() => setCostModalOpen(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={(e) => void handleLogCost(e)} className="mt-5 space-y-4 text-xs">
              <div>
                <label className="mb-1 block font-medium text-slate-700">
                  Pull from Inventory SKU (Optional)
                </label>
                <select
                  value={cStockItemId}
                  onChange={(e) => handleSelectStockSku(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-slate-900"
                >
                  <option value="">Manual expense (no stock SKU)</option>
                  {stockItems.map((item) => {
                    const available = item.qty_on_hand - item.qty_reserved;
                    return (
                      <option key={item.id} value={item.id}>
                        {item.sku} — {item.name} ({available} avail @ {formatCurrency(item.unit_cost)})
                      </option>
                    );
                  })}
                </select>
                {selectedStockItem && (
                  <label className="mt-2 flex items-center gap-2 text-slate-700">
                    <input
                      type="checkbox"
                      checked={cIssueFromStock}
                      onChange={(e) => setCIssueFromStock(e.target.checked)}
                      className="rounded border-slate-300"
                    />
                    <span>
                      Deduct quantity from warehouse stock on hand (
                      {selectedStockItem.qty_on_hand - selectedStockItem.qty_reserved} available)
                    </span>
                  </label>
                )}
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Cost Category</label>
                  <select
                    value={cCategory}
                    onChange={(e) => setCCategory(e.target.value as ProjectCostCategory)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-slate-900"
                  >
                    {COST_CATEGORIES.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="mb-1 block font-medium text-slate-700">Incurred Date</label>
                  <input
                    type="date"
                    value={cDate}
                    onChange={(e) => setCDate(e.target.value)}
                    required
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-slate-900"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block font-medium text-slate-700">Description</label>
                <input
                  type="text"
                  value={cDescription}
                  onChange={(e) => setCDescription(e.target.value)}
                  required
                  placeholder="e.g., Fiber splicing crew overtime or galvanized conduit pipes"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-slate-900"
                />
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Vendor / Payee</label>
                  <input
                    type="text"
                    value={cVendor}
                    onChange={(e) => setCVendor(e.target.value)}
                    placeholder="Supplier, contractor, or technician name"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-slate-900"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">
                    Receipt / PO / Reference
                  </label>
                  <input
                    type="text"
                    value={cRef}
                    onChange={(e) => setCRef(e.target.value)}
                    placeholder="e.g., PO-9140 or EXP-302"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-slate-900"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Quantity</label>
                  <input
                    type="number"
                    min="0.1"
                    step="0.1"
                    value={cQty}
                    onChange={(e) => setCQty(e.target.value)}
                    required
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-slate-900"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Unit Cost</label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={cUnitCost}
                    onChange={(e) => setCUnitCost(e.target.value)}
                    required
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-slate-900"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Calculated Total</label>
                  <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono font-semibold text-slate-900 tabular-nums">
                    {formatCurrency(computedEntryTotal)}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-4 pt-1">
                <label className="flex items-center gap-2 text-slate-700">
                  <input
                    type="checkbox"
                    checked={cBillable}
                    onChange={(e) => setCBillable(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  <span>Client-billable expense</span>
                </label>

                {canManage && (
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-slate-700">Approval:</span>
                    <select
                      value={cApproval}
                      onChange={(e) =>
                        setCApproval(e.target.value as ProjectCostApprovalStatus)
                      }
                      className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-slate-900"
                    >
                      <option value="Approved">Approved</option>
                      <option value="Pending">Pending</option>
                      <option value="Reimbursed">Reimbursed</option>
                    </select>
                  </div>
                )}
              </div>

              <div className="flex items-center justify-end gap-2 border-t border-slate-200 pt-4">
                <button
                  type="button"
                  onClick={() => setCostModalOpen(false)}
                  className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-60"
                >
                  {saving ? 'Logging...' : 'Save Cost Entry'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Add / Edit Planned Cost Breakdown Item Modal */}
      {budgetModalOpen && selectedProject && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-xl border border-slate-200 bg-white p-6">
            <div className="flex items-center justify-between border-b border-slate-200 pb-4">
              <div>
                <h3 className="font-display text-base font-semibold text-slate-900">
                  {editingBudgetItem
                    ? `Edit Planned Budget Item · ${selectedProject.project_code}`
                    : `Add Planned Budget Item · ${selectedProject.project_code}`}
                </h3>
                <p className="text-xs text-slate-500">{selectedProject.title}</p>
              </div>
              <button
                type="button"
                onClick={() => setBudgetModalOpen(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={(e) => void handleSaveBudgetItem(e)} className="mt-5 space-y-4 text-xs">
              {!editingBudgetItem && stockItems.length > 0 && (
                <div>
                  <label className="mb-1 block font-medium text-slate-700">
                    Prefill from Inventory SKU (Optional)
                  </label>
                  <select
                    value={bStockItemId}
                    onChange={(e) => handleSelectBudgetStockSku(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-slate-900"
                  >
                    <option value="">Custom budget line item</option>
                    {stockItems.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.sku} — {item.name} (Est. cost {formatCurrency(item.unit_cost)})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label className="mb-1 block font-medium text-slate-700">Cost Category</label>
                <select
                  value={bCategory}
                  onChange={(e) => setBCategory(e.target.value as ProjectCostCategory)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-slate-900"
                >
                  {COST_CATEGORIES.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="mb-1 block font-medium text-slate-700">
                  Planned Item / Budget Scope
                </label>
                <input
                  type="text"
                  required
                  value={bDescription}
                  onChange={(e) => setBDescription(e.target.value)}
                  placeholder="e.g., 8x Hikvision IP Cameras, Conduit Labor Allowance, Trenching Subcontractor"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-slate-900 focus:border-blue-700 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Planned Qty</label>
                  <input
                    type="number"
                    min="0.1"
                    step="0.1"
                    required
                    value={bQty}
                    onChange={(e) => setBQty(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-slate-900"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">
                    Est. Unit Cost (KSh)
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    required
                    value={bUnitCost}
                    onChange={(e) => setBUnitCost(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-slate-900"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Planned Total</label>
                  <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono font-semibold text-slate-900 tabular-nums">
                    {formatCurrency(computedBudgetItemTotal)}
                  </div>
                </div>
              </div>

              <div>
                <label className="mb-1 block font-medium text-slate-700">
                  Planning Notes (Optional)
                </label>
                <input
                  type="text"
                  value={bNotes}
                  onChange={(e) => setBNotes(e.target.value)}
                  placeholder="Vendor quote reference, allowance assumption, or phase milestone..."
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-slate-900"
                />
              </div>

              <label className="flex items-center gap-2 text-slate-700">
                <input
                  type="checkbox"
                  checked={bSyncBudget}
                  onChange={(e) => setBSyncBudget(e.target.checked)}
                  className="rounded border-slate-300"
                />
                <span>Automatically update total Project Planned Budget to match breakdown sum</span>
              </label>

              <div className="flex items-center justify-end gap-2 border-t border-slate-200 pt-4">
                <button
                  type="button"
                  onClick={() => setBudgetModalOpen(false)}
                  className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-60"
                >
                  {saving
                    ? 'Saving...'
                    : editingBudgetItem
                      ? 'Save Planned Item'
                      : 'Add to Planned Budget'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
