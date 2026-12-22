import { db, getNextSequentialCode } from '../db.ts';
import { removeExpenseReceiptFile } from './fileStorageService.ts';
import type {
  CompanyExpenseCategory,
  CompanyExpenseRecord,
  ExpenseManagerOverview,
  ExpensePaymentMethod,
  PeriodProfitRow,
  ProjectProfitSummaryRow,
  ProjectStatus,
  UnifiedExpenseItem,
} from '../../shared/types.ts';

export const COMPANY_EXPENSE_CATEGORIES: CompanyExpenseCategory[] = [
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

export const EXPENSE_PAYMENT_METHODS: ExpensePaymentMethod[] = [
  'M-Pesa',
  'Bank Transfer',
  'Cash',
  'Card',
];

export type RangePreset = 'week' | 'month' | 'last_month' | 'quarter' | 'year' | 'all' | 'custom';

function toIsoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function startOfWeekMonday(d: Date): Date {
  const copy = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const day = copy.getDay(); // 0=Sun, 1=Mon
  const diff = day === 0 ? -6 : 1 - day;
  copy.setDate(copy.getDate() + diff);
  return copy;
}

export function resolveExpenseDateRange(params: {
  preset?: string;
  start_date?: string;
  end_date?: string;
}): {
  preset: RangePreset;
  start_date: string | null;
  end_date: string | null;
} {
  const now = new Date();
  const rawPreset = String(params.preset || 'month').trim().toLowerCase();
  const validPresets: RangePreset[] = [
    'week',
    'month',
    'last_month',
    'quarter',
    'year',
    'all',
    'custom',
  ];
  const preset: RangePreset = validPresets.includes(rawPreset as RangePreset)
    ? (rawPreset as RangePreset)
    : 'month';

  if (preset === 'all') {
    return { preset: 'all', start_date: null, end_date: null };
  }

  if (preset === 'week') {
    const mon = startOfWeekMonday(now);
    const sun = new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + 6);
    return { preset: 'week', start_date: toIsoDate(mon), end_date: toIsoDate(sun) };
  }

  if (preset === 'month') {
    const start = new Date(now.getFullYear(), now.getMonth(), 1);
    const end = new Date(now.getFullYear(), now.getMonth() + 1, 0);
    return { preset: 'month', start_date: toIsoDate(start), end_date: toIsoDate(end) };
  }

  if (preset === 'last_month') {
    const start = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const end = new Date(now.getFullYear(), now.getMonth(), 0);
    return { preset: 'last_month', start_date: toIsoDate(start), end_date: toIsoDate(end) };
  }

  if (preset === 'quarter') {
    const qStartMonth = Math.floor(now.getMonth() / 3) * 3;
    const start = new Date(now.getFullYear(), qStartMonth, 1);
    const end = new Date(now.getFullYear(), qStartMonth + 3, 0);
    return { preset: 'quarter', start_date: toIsoDate(start), end_date: toIsoDate(end) };
  }

  if (preset === 'year') {
    const start = new Date(now.getFullYear(), 0, 1);
    const end = new Date(now.getFullYear(), 11, 31);
    return { preset: 'year', start_date: toIsoDate(start), end_date: toIsoDate(end) };
  }

  // custom
  const s = /^\d{4}-\d{2}-\d{2}$/.test(String(params.start_date || ''))
    ? String(params.start_date)
    : null;
  const e = /^\d{4}-\d{2}-\d{2}$/.test(String(params.end_date || ''))
    ? String(params.end_date)
    : null;
  return { preset: 'custom', start_date: s, end_date: e };
}

function normalizeDateKey(raw: string | null | undefined): string {
  const s = String(raw || '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const parsed = new Date(s);
  if (!Number.isNaN(parsed.getTime())) return toIsoDate(parsed);
  return '';
}

function isInDateRange(
  dateKey: string,
  startDate: string | null,
  endDate: string | null,
): boolean {
  if (!dateKey) return !startDate && !endDate;
  if (startDate && dateKey < startDate) return false;
  if (endDate && dateKey > endDate) return false;
  return true;
}

function round2(n: number): number {
  return Number((Number.isFinite(n) ? n : 0).toFixed(2));
}

export function getExpenseManagerOverview(params: {
  preset?: string;
  start_date?: string;
  end_date?: string;
}): ExpenseManagerOverview {
  const range = resolveExpenseDateRange(params);

  const officeRows = db
    .prepare(
      `SELECT ce.*, p.project_code, p.title as project_title
       FROM company_expenses ce
       LEFT JOIN projects p ON p.id = ce.project_id
       ORDER BY ce.incurred_date DESC, ce.id DESC`,
    )
    .all() as unknown as CompanyExpenseRecord[];

  const projectCostRows = db
    .prepare(
      `SELECT pc.*, p.project_code, p.title as project_title
       FROM project_costs pc
       JOIN projects p ON p.id = pc.project_id
       ORDER BY pc.incurred_date DESC, pc.id DESC`,
    )
    .all() as Array<{
    id: number;
    project_id: number;
    project_code: string;
    project_title: string;
    cost_category: string;
    description: string;
    vendor_or_payee: string;
    quantity: number;
    unit_cost: number;
    total_cost: number;
    incurred_date: string;
    receipt_reference: string;
    approval_status: string;
    logged_by: string;
    created_at: string;
  }>;

  const paymentRows = db
    .prepare(
      `SELECT id, invoice_id, client_id, amount, payment_date, status, created_at
       FROM payments
       WHERE status = 'Completed'`,
    )
    .all() as Array<{
    id: number;
    invoice_id: number;
    client_id: number;
    amount: number;
    payment_date: string;
    status: string;
    created_at: string;
  }>;

  const invoiceRows = db
    .prepare(
      `SELECT id, invoice_number, quote_id, total_amount, amount_paid, balance_due, created_at
       FROM invoices`,
    )
    .all() as Array<{
    id: number;
    invoice_number: string;
    quote_id: number | null;
    total_amount: number;
    amount_paid: number;
    balance_due: number;
    created_at: string;
  }>;

  const invoiceById = new Map<number, (typeof invoiceRows)[number]>();
  const invoiceByQuoteId = new Map<number, (typeof invoiceRows)[number]>();
  for (const inv of invoiceRows) {
    invoiceById.set(inv.id, inv);
    if (inv.quote_id) {
      invoiceByQuoteId.set(inv.quote_id, inv);
    }
  }

  const projectDbRows = db
    .prepare(
      `SELECT p.*, c.name as client_name
       FROM projects p
       JOIN clients c ON c.id = p.client_id
       ORDER BY p.updated_at DESC, p.id DESC`,
    )
    .all() as Array<{
    id: number;
    project_code: string;
    title: string;
    client_name: string;
    status: ProjectStatus;
    quote_id: number | null;
    invoice_id: number | null;
    contract_value: number;
  }>;

  // Map invoice_id -> payments
  const paymentsByInvoiceId = new Map<number, typeof paymentRows>();
  for (const p of paymentRows) {
    const arr = paymentsByInvoiceId.get(p.invoice_id) || [];
    arr.push(p);
    paymentsByInvoiceId.set(p.invoice_id, arr);
  }

  // Unified list of expenses
  const allUnifiedExpenses: UnifiedExpenseItem[] = [];

  for (const ce of officeRows) {
    const isProjectLinked = ce.project_id !== null && ce.project_id !== undefined;
    allUnifiedExpenses.push({
      uid: `office-${ce.id}`,
      source: isProjectLinked ? 'project' : 'office',
      source_id: ce.id,
      code: ce.expense_code,
      category: ce.category,
      description: ce.description,
      vendor_or_payee: ce.vendor_or_payee,
      quantity: Number(ce.quantity || 1),
      unit_cost: Number(ce.unit_cost || 0),
      total_amount: Number(ce.total_amount || 0),
      payment_method: ce.payment_method,
      receipt_reference: ce.receipt_reference,
      incurred_date: normalizeDateKey(ce.incurred_date) || ce.created_at.slice(0, 10),
      project_id: ce.project_id ?? null,
      project_code: ce.project_code ?? null,
      project_title: ce.project_title ?? null,
      notes: ce.notes,
      logged_by: ce.logged_by,
      created_at: ce.created_at,
      receipt_storage_key: ce.receipt_storage_key || '',
      receipt_filename: ce.receipt_filename || '',
      receipt_content_type: ce.receipt_content_type || '',
    });
  }

  for (const pc of projectCostRows) {
    allUnifiedExpenses.push({
      uid: `project-cost-${pc.id}`,
      source: 'project',
      source_id: pc.id,
      code: `${pc.project_code}#${pc.id}`,
      category: pc.cost_category,
      description: pc.description,
      vendor_or_payee: pc.vendor_or_payee,
      quantity: Number(pc.quantity || 1),
      unit_cost: Number(pc.unit_cost || 0),
      total_amount: Number(pc.total_cost || 0),
      payment_method: 'Project Cost',
      receipt_reference: pc.receipt_reference,
      incurred_date: normalizeDateKey(pc.incurred_date) || pc.created_at.slice(0, 10),
      project_id: pc.project_id,
      project_code: pc.project_code,
      project_title: pc.project_title,
      approval_status: pc.approval_status,
      notes: '',
      logged_by: pc.logged_by,
      created_at: pc.created_at,
    });
  }

  allUnifiedExpenses.sort((a, b) => {
    const da = a.incurred_date || '';
    const dbDate = b.incurred_date || '';
    if (dbDate !== da) return dbDate.localeCompare(da);
    return b.created_at.localeCompare(a.created_at);
  });

  const periodExpenses = allUnifiedExpenses.filter((item) =>
    isInDateRange(item.incurred_date, range.start_date, range.end_date),
  );

  // Totals in selected range
  let paidInRange = 0;
  for (const p of paymentRows) {
    const dk = normalizeDateKey(p.payment_date) || p.created_at.slice(0, 10);
    if (isInDateRange(dk, range.start_date, range.end_date)) {
      paidInRange += Number(p.amount || 0);
    }
  }
  paidInRange = round2(paidInRange);

  let invoicedRange = 0;
  for (const inv of invoiceRows) {
    const dk = normalizeDateKey(inv.created_at);
    if (isInDateRange(dk, range.start_date, range.end_date)) {
      invoicedRange += Number(inv.total_amount || 0);
    }
  }
  invoicedRange = round2(invoicedRange);

  let projectExpensesRange = 0;
  let officeExpensesRange = 0;
  const catMap = new Map<string, { total: number; hasOffice: boolean; hasProject: boolean }>();

  for (const item of periodExpenses) {
    if (item.source === 'project') {
      projectExpensesRange += item.total_amount;
    } else {
      officeExpensesRange += item.total_amount;
    }
    const prev = catMap.get(item.category) || { total: 0, hasOffice: false, hasProject: false };
    prev.total = round2(prev.total + item.total_amount);
    if (item.source === 'office') prev.hasOffice = true;
    else prev.hasProject = true;
    catMap.set(item.category, prev);
  }

  projectExpensesRange = round2(projectExpensesRange);
  officeExpensesRange = round2(officeExpensesRange);
  const totalExpensesRange = round2(projectExpensesRange + officeExpensesRange);
  const netProfitRange = round2(paidInRange - totalExpensesRange);
  const profitMarginPct =
    paidInRange > 0 ? Number(((netProfitRange / paidInRange) * 100).toFixed(1)) : 0;

  // Per-project profit rows (All-time + Period)
  const expensesByProjectAll = new Map<number, number>();
  const expensesByProjectPeriod = new Map<number, number>();
  for (const item of allUnifiedExpenses) {
    if (!item.project_id) continue;
    expensesByProjectAll.set(
      item.project_id,
      round2((expensesByProjectAll.get(item.project_id) || 0) + item.total_amount),
    );
    if (isInDateRange(item.incurred_date, range.start_date, range.end_date)) {
      expensesByProjectPeriod.set(
        item.project_id,
        round2((expensesByProjectPeriod.get(item.project_id) || 0) + item.total_amount),
      );
    }
  }

  const projectRows: ProjectProfitSummaryRow[] = projectDbRows.map((proj) => {
    const linkedInv =
      (proj.invoice_id ? invoiceById.get(proj.invoice_id) : undefined) ||
      (proj.quote_id ? invoiceByQuoteId.get(proj.quote_id) : undefined);

    const invPayments = linkedInv ? paymentsByInvoiceId.get(linkedInv.id) || [] : [];
    let paidTotal = 0;
    let paidPeriod = 0;
    for (const p of invPayments) {
      const amt = Number(p.amount || 0);
      paidTotal += amt;
      const dk = normalizeDateKey(p.payment_date) || p.created_at.slice(0, 10);
      if (isInDateRange(dk, range.start_date, range.end_date)) {
        paidPeriod += amt;
      }
    }
    paidTotal = round2(paidTotal);
    paidPeriod = round2(paidPeriod);

    const expTotal = expensesByProjectAll.get(proj.id) || 0;
    const expPeriod = expensesByProjectPeriod.get(proj.id) || 0;

    return {
      project_id: proj.id,
      project_code: proj.project_code,
      title: proj.title,
      client_name: proj.client_name,
      status: proj.status,
      contract_value: round2(Number(proj.contract_value || 0)),
      invoiced_amount: round2(Number(linkedInv?.total_amount || 0)),
      paid_in_total: paidTotal,
      paid_in_period: paidPeriod,
      balance_due: round2(Number(linkedInv?.balance_due || 0)),
      project_expenses_total: expTotal,
      project_expenses_period: expPeriod,
      net_profit_total: round2(paidTotal - expTotal),
      net_profit_period: round2(paidPeriod - expPeriod),
      invoice_number: linkedInv?.invoice_number || null,
    };
  });

  // Monthly breakdown (last 6 months including current month)
  const now = new Date();
  const monthlyMap = new Map<string, PeriodProfitRow>();
  const monthKeys: string[] = [];
  for (let i = 5; i >= 0; i--) {
    const dt = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const key = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
    const label = dt.toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
    monthKeys.push(key);
    monthlyMap.set(key, {
      period_key: key,
      period_label: label,
      paid_in: 0,
      project_expenses: 0,
      office_expenses: 0,
      total_expenses: 0,
      net_profit: 0,
    });
  }

  for (const p of paymentRows) {
    const dk = normalizeDateKey(p.payment_date) || p.created_at.slice(0, 10);
    const mk = dk.slice(0, 7);
    const bucket = monthlyMap.get(mk);
    if (bucket) bucket.paid_in = round2(bucket.paid_in + Number(p.amount || 0));
  }
  for (const item of allUnifiedExpenses) {
    const mk = item.incurred_date.slice(0, 7);
    const bucket = monthlyMap.get(mk);
    if (!bucket) continue;
    if (item.source === 'project') {
      bucket.project_expenses = round2(bucket.project_expenses + item.total_amount);
    } else {
      bucket.office_expenses = round2(bucket.office_expenses + item.total_amount);
    }
  }
  const monthlyBreakdown: PeriodProfitRow[] = monthKeys
    .slice()
    .reverse()
    .map((k) => {
      const b = monthlyMap.get(k)!;
      b.total_expenses = round2(b.project_expenses + b.office_expenses);
      b.net_profit = round2(b.paid_in - b.total_expenses);
      return b;
    });

  // Weekly breakdown (last 8 Monday-Sunday weeks including current week)
  const currentMon = startOfWeekMonday(now);
  const weeklyMap = new Map<string, PeriodProfitRow>();
  const weekKeys: string[] = [];
  for (let i = 7; i >= 0; i--) {
    const wStart = new Date(
      currentMon.getFullYear(),
      currentMon.getMonth(),
      currentMon.getDate() - i * 7,
    );
    const wEnd = new Date(wStart.getFullYear(), wStart.getMonth(), wStart.getDate() + 6);
    const key = toIsoDate(wStart);
    const label = `${wStart.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
    })} – ${wEnd.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;
    weekKeys.push(key);
    weeklyMap.set(key, {
      period_key: key,
      period_label: label,
      paid_in: 0,
      project_expenses: 0,
      office_expenses: 0,
      total_expenses: 0,
      net_profit: 0,
    });
  }

  for (const p of paymentRows) {
    const dk = normalizeDateKey(p.payment_date) || p.created_at.slice(0, 10);
    if (!dk) continue;
    const parsed = new Date(`${dk}T00:00:00`);
    if (Number.isNaN(parsed.getTime())) continue;
    const wk = toIsoDate(startOfWeekMonday(parsed));
    const bucket = weeklyMap.get(wk);
    if (bucket) bucket.paid_in = round2(bucket.paid_in + Number(p.amount || 0));
  }
  for (const item of allUnifiedExpenses) {
    if (!item.incurred_date) continue;
    const parsed = new Date(`${item.incurred_date}T00:00:00`);
    if (Number.isNaN(parsed.getTime())) continue;
    const wk = toIsoDate(startOfWeekMonday(parsed));
    const bucket = weeklyMap.get(wk);
    if (!bucket) continue;
    if (item.source === 'project') {
      bucket.project_expenses = round2(bucket.project_expenses + item.total_amount);
    } else {
      bucket.office_expenses = round2(bucket.office_expenses + item.total_amount);
    }
  }
  const weeklyBreakdown: PeriodProfitRow[] = weekKeys
    .slice()
    .reverse()
    .map((k) => {
      const b = weeklyMap.get(k)!;
      b.total_expenses = round2(b.project_expenses + b.office_expenses);
      b.net_profit = round2(b.paid_in - b.total_expenses);
      return b;
    });

  const categoryTotals = Array.from(catMap.entries())
    .map(([category, info]) => ({
      category,
      source: (info.hasOffice && info.hasProject
        ? 'mixed'
        : info.hasProject
          ? 'project'
          : 'office') as 'office' | 'project' | 'mixed',
      total: info.total,
    }))
    .sort((a, b) => b.total - a.total);

  return {
    range,
    totals: {
      paid_in: paidInRange,
      invoiced_total: invoicedRange,
      project_expenses: projectExpensesRange,
      office_expenses: officeExpensesRange,
      total_expenses: totalExpensesRange,
      net_profit: netProfitRange,
      profit_margin_pct: profitMarginPct,
    },
    project_rows: projectRows,
    monthly_breakdown: monthlyBreakdown,
    weekly_breakdown: weeklyBreakdown,
    category_totals: categoryTotals,
    expenses: periodExpenses,
    office_expenses: officeRows,
  };
}

export function createCompanyExpense(input: {
  category: string;
  description: string;
  vendor_or_payee?: string;
  quantity?: number;
  unit_cost: number;
  payment_method?: string;
  receipt_reference?: string;
  incurred_date?: string;
  project_id?: number | null;
  notes?: string;
  logged_by: string;
}): CompanyExpenseRecord {
  const description = String(input.description || '').trim();
  if (!description) {
    throw new Error('Expense description is required.');
  }
  const category = COMPANY_EXPENSE_CATEGORIES.includes(input.category as CompanyExpenseCategory)
    ? (input.category as CompanyExpenseCategory)
    : 'Office Supplies & Books';

  const quantity = Number(input.quantity ?? 1);
  const unitCost = Number(input.unit_cost);
  if (!Number.isFinite(quantity) || quantity <= 0) {
    throw new Error('Quantity must be greater than zero.');
  }
  if (!Number.isFinite(unitCost) || unitCost < 0) {
    throw new Error('Unit cost must be a valid non-negative number.');
  }

  const paymentMethod = EXPENSE_PAYMENT_METHODS.includes(
    input.payment_method as ExpensePaymentMethod,
  )
    ? (input.payment_method as ExpensePaymentMethod)
    : 'M-Pesa';

  const now = new Date().toISOString();
  const incurredDate = /^\d{4}-\d{2}-\d{2}$/.test(String(input.incurred_date || '').trim())
    ? String(input.incurred_date).trim()
    : now.slice(0, 10);

  let projectId: number | null = null;
  if (input.project_id !== undefined && input.project_id !== null && String(input.project_id) !== '') {
    const pid = Number(input.project_id);
    if (!Number.isInteger(pid) || pid <= 0) {
      throw new Error('Invalid project selection.');
    }
    const exists = db.prepare('SELECT id FROM projects WHERE id = ?').get(pid);
    if (!exists) {
      throw new Error('Selected project does not exist.');
    }
    projectId = pid;
  }

  const totalAmount = round2(quantity * unitCost);
  const expenseCode = getNextSequentialCode('company_expenses', 'expense_code', 'EXP-2026-', 101, 3);

  const ins = db
    .prepare(
      `INSERT INTO company_expenses (expense_code, category, description, vendor_or_payee, quantity, unit_cost, total_amount, payment_method, receipt_reference, incurred_date, project_id, notes, logged_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      expenseCode,
      category,
      description.slice(0, 240),
      String(input.vendor_or_payee || '').trim().slice(0, 160),
      quantity,
      round2(unitCost),
      totalAmount,
      paymentMethod,
      String(input.receipt_reference || '').trim().slice(0, 120),
      incurredDate,
      projectId,
      String(input.notes || '').trim().slice(0, 1000),
      input.logged_by,
      now,
      now,
    );

  return db
    .prepare(
      `SELECT ce.*, p.project_code, p.title as project_title
       FROM company_expenses ce
       LEFT JOIN projects p ON p.id = ce.project_id
       WHERE ce.id = ?`,
    )
    .get(Number(ins.lastInsertRowid)) as unknown as CompanyExpenseRecord;
}

export function updateCompanyExpense(
  id: number,
  updates: {
    category?: string;
    description?: string;
    vendor_or_payee?: string;
    quantity?: number;
    unit_cost?: number;
    payment_method?: string;
    receipt_reference?: string;
    incurred_date?: string;
    project_id?: number | null;
    notes?: string;
  },
): CompanyExpenseRecord | null {
  const existing = db
    .prepare('SELECT * FROM company_expenses WHERE id = ?')
    .get(id) as CompanyExpenseRecord | undefined;
  if (!existing) return null;

  const nextCategory =
    updates.category && COMPANY_EXPENSE_CATEGORIES.includes(updates.category as CompanyExpenseCategory)
      ? (updates.category as CompanyExpenseCategory)
      : existing.category;
  const nextDescription =
    updates.description !== undefined
      ? String(updates.description).trim() || existing.description
      : existing.description;
  const nextQty = updates.quantity !== undefined ? Number(updates.quantity) : existing.quantity;
  const nextUnitCost =
    updates.unit_cost !== undefined ? Number(updates.unit_cost) : existing.unit_cost;

  if (!Number.isFinite(nextQty) || nextQty <= 0 || !Number.isFinite(nextUnitCost) || nextUnitCost < 0) {
    throw new Error('Quantity must be positive and unit cost non-negative.');
  }

  const nextMethod =
    updates.payment_method &&
    EXPENSE_PAYMENT_METHODS.includes(updates.payment_method as ExpensePaymentMethod)
      ? (updates.payment_method as ExpensePaymentMethod)
      : existing.payment_method;

  const nextDate =
    updates.incurred_date !== undefined && /^\d{4}-\d{2}-\d{2}$/.test(updates.incurred_date.trim())
      ? updates.incurred_date.trim()
      : existing.incurred_date;

  let nextProjectId = existing.project_id;
  if (updates.project_id !== undefined) {
    if (updates.project_id === null || String(updates.project_id) === '') {
      nextProjectId = null;
    } else {
      const pid = Number(updates.project_id);
      if (!Number.isInteger(pid) || pid <= 0 || !db.prepare('SELECT id FROM projects WHERE id = ?').get(pid)) {
        throw new Error('Selected project does not exist.');
      }
      nextProjectId = pid;
    }
  }

  const nextTotal = round2(nextQty * nextUnitCost);
  const now = new Date().toISOString();

  db.prepare(
    `UPDATE company_expenses
     SET category = ?, description = ?, vendor_or_payee = ?, quantity = ?, unit_cost = ?, total_amount = ?, payment_method = ?, receipt_reference = ?, incurred_date = ?, project_id = ?, notes = ?, updated_at = ?
     WHERE id = ?`,
  ).run(
    nextCategory,
    nextDescription.slice(0, 240),
    updates.vendor_or_payee !== undefined
      ? String(updates.vendor_or_payee).trim().slice(0, 160)
      : existing.vendor_or_payee,
    nextQty,
    round2(nextUnitCost),
    nextTotal,
    nextMethod,
    updates.receipt_reference !== undefined
      ? String(updates.receipt_reference).trim().slice(0, 120)
      : existing.receipt_reference,
    nextDate,
    nextProjectId,
    updates.notes !== undefined ? String(updates.notes).trim().slice(0, 1000) : existing.notes,
    now,
    id,
  );

  return db
    .prepare(
      `SELECT ce.*, p.project_code, p.title as project_title
       FROM company_expenses ce
       LEFT JOIN projects p ON p.id = ce.project_id
       WHERE ce.id = ?`,
    )
    .get(id) as unknown as CompanyExpenseRecord;
}

export function deleteCompanyExpense(id: number): boolean {
  const existing = db
    .prepare('SELECT receipt_storage_key FROM company_expenses WHERE id = ?')
    .get(id) as { receipt_storage_key?: string } | undefined;
  const res = db.prepare('DELETE FROM company_expenses WHERE id = ?').run(id);
  if (res.changes > 0 && existing?.receipt_storage_key) {
    removeExpenseReceiptFile(existing.receipt_storage_key);
  }
  return res.changes > 0;
}
