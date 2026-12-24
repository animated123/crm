import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : process.env.VERCEL
    ? path.join('/tmp', 'fieldgrid-data')
    : path.resolve(process.cwd(), 'data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const DB_PATH = path.join(DATA_DIR, 'fieldgrid.db');
export const db = new DatabaseSync(DB_PATH);

db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');
db.exec('PRAGMA busy_timeout = 5000;');

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  const keyBuf = Buffer.from(keyHex, 'hex');
  const derivedBuf = crypto.scryptSync(password, salt, 64);
  if (keyBuf.length !== derivedBuf.length) return false;
  return crypto.timingSafeEqual(keyBuf, derivedBuf);
}

export function runInTransaction<T>(fn: () => T): T {
  db.exec('BEGIN IMMEDIATE;');
  try {
    const result = fn();
    db.exec('COMMIT;');
    return result;
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }
}

const SEQUENTIAL_CODE_ALLOWLIST: Record<string, ReadonlySet<string>> = {
  clients: new Set(['client_code']),
  amc_contracts: new Set(['contract_number']),
  restock_drafts: new Set(['draft_number']),
  quotes: new Set(['quote_number']),
  invoices: new Set(['invoice_number']),
  jobcards: new Set(['jobcard_number']),
  projects: new Set(['project_code']),
  payments: new Set(['receipt_number']),
  tickets: new Set(['ticket_code', 'ticket_number']),
  email_campaigns: new Set(['campaign_code']),
  company_expenses: new Set(['expense_code']),
  suppliers: new Set(['supplier_code']),
  purchase_orders: new Set(['po_number']),
  goods_received_notes: new Set(['grn_number']),
  rma_claims: new Set(['rma_number']),
  delivery_notes: new Set(['dnote_number']),
};

export function getNextSequentialCode(
  table: string,
  column: string,
  prefix: string,
  startNumber: number,
  padLength = 0,
): string {
  const allowedCols = SEQUENTIAL_CODE_ALLOWLIST[table];
  if (!allowedCols || !allowedCols.has(column)) {
    throw new Error(`Invalid sequential code target: ${table}.${column}`);
  }

  const rows = db
    .prepare(`SELECT ${column} as code FROM ${table} WHERE ${column} LIKE ?`)
    .all(`${prefix}%`) as Array<{ code: string | null }>;

  let maxNum = startNumber - 1;
  const escapedPrefix = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`^${escapedPrefix}(\\d+)$`, 'i');

  for (const row of rows) {
    if (!row.code) continue;
    const match = String(row.code).match(pattern);
    if (match) {
      const n = Number(match[1]);
      if (Number.isFinite(n) && n > maxNum) {
        maxNum = n;
      }
    }
  }

  const nextNum = maxNum + 1;
  const suffix = padLength > 0 ? String(nextNum).padStart(padLength, '0') : String(nextNum);
  return `${prefix}${suffix}`;
}

export const AUTO_ADMIN_EMAILS = ['ngugimaina4@gmail.com'] as const;

export function isAutoAdminEmail(email: string | null | undefined): boolean {
  const normalized = String(email || '').trim().toLowerCase();
  return (AUTO_ADMIN_EMAILS as readonly string[]).includes(normalized);
}

export function ensureAutoAdminUsers(): void {
  const now = new Date().toISOString();
  for (const adminEmail of AUTO_ADMIN_EMAILS) {
    const existing = db
      .prepare('SELECT id, role, active, client_id FROM users WHERE LOWER(email) = ? LIMIT 1')
      .get(adminEmail) as
      | { id: number; role: string; active: number; client_id: number | null }
      | undefined;

    if (existing) {
      if (existing.role !== 'Admin' || existing.active !== 1 || existing.client_id !== null) {
        db.prepare(
          `UPDATE users
           SET role = 'Admin',
               active = 1,
               client_id = NULL,
               specialty = COALESCE(NULLIF(specialty, ''), 'System Administrator')
           WHERE id = ?`,
        ).run(existing.id);
      }
    } else {
      const unreachablePass = hashPassword(crypto.randomBytes(32).toString('hex'));
      const defaultName = adminEmail === 'ngugimaina4@gmail.com' ? 'John Maina' : 'System Administrator';
      db.prepare(
        `INSERT INTO users (name, email, password_hash, role, phone, specialty, avatar_url, client_id, auth_provider, firebase_uid, active, created_at)
         VALUES (?, ?, ?, 'Admin', '', 'System Administrator', NULL, NULL, 'google', NULL, 1, ?)`,
      ).run(defaultName, adminEmail, unreachablePass, now);
    }
  }
}

export function initDatabase(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('Admin', 'Dispatcher', 'Technician', 'Client')),
      phone TEXT NOT NULL DEFAULT '',
      specialty TEXT NOT NULL DEFAULT '',
      avatar_url TEXT,
      client_id INTEGER,
      auth_provider TEXT NOT NULL DEFAULT 'local',
      firebase_uid TEXT,
      active INTEGER NOT NULL DEFAULT 1,
      failed_login_attempts INTEGER NOT NULL DEFAULT 0,
      locked_until TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS email_templates (
      template_key TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL,
      subject_template TEXT NOT NULL,
      html_template TEXT NOT NULL,
      updated_by TEXT NOT NULL DEFAULT 'System',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS clients (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      client_code TEXT NOT NULL UNIQUE,
      type TEXT NOT NULL CHECK(type IN ('Corporate', 'Individual')),
      name TEXT NOT NULL,
      contact_person TEXT NOT NULL,
      email TEXT NOT NULL,
      phone TEXT NOT NULL,
      tax_id TEXT NOT NULL DEFAULT '',
      billing_address TEXT NOT NULL DEFAULT '',
      payment_terms TEXT NOT NULL DEFAULT 'Net 15',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sites (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      branch_code TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL,
      city TEXT NOT NULL DEFAULT '',
      site_contact TEXT NOT NULL DEFAULT '',
      site_phone TEXT NOT NULL DEFAULT '',
      access_notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS assets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      site_id INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      category TEXT NOT NULL,
      brand_model TEXT NOT NULL DEFAULT '',
      serial_number TEXT NOT NULL DEFAULT '',
      mac_address TEXT NOT NULL DEFAULT '',
      ip_address TEXT NOT NULL DEFAULT '',
      install_date TEXT NOT NULL DEFAULT '',
      warranty_expiry TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'Active',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS amc_contracts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      contract_number TEXT NOT NULL UNIQUE,
      client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
      site_id INTEGER REFERENCES sites(id) ON DELETE SET NULL,
      title TEXT NOT NULL,
      tier TEXT NOT NULL,
      start_date TEXT NOT NULL,
      end_date TEXT NOT NULL,
      included_hours REAL NOT NULL DEFAULT 0,
      used_hours REAL NOT NULL DEFAULT 0,
      included_visits INTEGER NOT NULL DEFAULT 0,
      used_visits INTEGER NOT NULL DEFAULT 0,
      annual_fee REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'Active',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS stock_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sku TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      category TEXT NOT NULL,
      unit TEXT NOT NULL DEFAULT 'pcs',
      unit_cost REAL NOT NULL DEFAULT 0,
      selling_price REAL NOT NULL DEFAULT 0,
      qty_on_hand INTEGER NOT NULL DEFAULT 0,
      qty_reserved INTEGER NOT NULL DEFAULT 0,
      reorder_level INTEGER NOT NULL DEFAULT 5,
      serial_tracked INTEGER NOT NULL DEFAULT 0,
      supplier_name TEXT NOT NULL DEFAULT '',
      location_bin TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS stock_movements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      stock_item_id INTEGER NOT NULL REFERENCES stock_items(id) ON DELETE CASCADE,
      movement_type TEXT NOT NULL,
      quantity INTEGER NOT NULL,
      reference_type TEXT NOT NULL,
      reference_id TEXT NOT NULL DEFAULT '',
      serial_batch_notes TEXT NOT NULL DEFAULT '',
      performed_by TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS restock_drafts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      draft_number TEXT NOT NULL UNIQUE,
      supplier_name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Draft',
      items_json TEXT NOT NULL,
      total_estimated_cost REAL NOT NULL DEFAULT 0,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS quotes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      quote_number TEXT NOT NULL UNIQUE,
      client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
      site_id INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Draft',
      discount_amount REAL NOT NULL DEFAULT 0,
      tax_rate REAL NOT NULL DEFAULT 16,
      subtotal REAL NOT NULL DEFAULT 0,
      tax_amount REAL NOT NULL DEFAULT 0,
      total_amount REAL NOT NULL DEFAULT 0,
      payment_terms TEXT NOT NULL DEFAULT 'Net 15',
      valid_until TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      converted_invoice_id INTEGER,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS quote_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      quote_id INTEGER NOT NULL REFERENCES quotes(id) ON DELETE CASCADE,
      stock_item_id INTEGER REFERENCES stock_items(id) ON DELETE SET NULL,
      item_type TEXT NOT NULL CHECK(item_type IN ('Stock', 'Service')),
      description TEXT NOT NULL,
      quantity REAL NOT NULL DEFAULT 1,
      unit_price REAL NOT NULL DEFAULT 0,
      line_total REAL NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS invoices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_number TEXT NOT NULL UNIQUE,
      quote_id INTEGER REFERENCES quotes(id) ON DELETE SET NULL,
      ticket_id INTEGER,
      client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
      site_id INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Draft',
      discount_amount REAL NOT NULL DEFAULT 0,
      tax_rate REAL NOT NULL DEFAULT 16,
      subtotal REAL NOT NULL DEFAULT 0,
      tax_amount REAL NOT NULL DEFAULT 0,
      total_amount REAL NOT NULL DEFAULT 0,
      amount_paid REAL NOT NULL DEFAULT 0,
      balance_due REAL NOT NULL DEFAULT 0,
      payment_terms TEXT NOT NULL DEFAULT 'Net 15',
      due_date TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS invoice_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
      stock_item_id INTEGER REFERENCES stock_items(id) ON DELETE SET NULL,
      item_type TEXT NOT NULL CHECK(item_type IN ('Stock', 'Service')),
      description TEXT NOT NULL,
      quantity REAL NOT NULL DEFAULT 1,
      unit_price REAL NOT NULL DEFAULT 0,
      line_total REAL NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      receipt_number TEXT NOT NULL UNIQUE,
      invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
      client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
      method TEXT NOT NULL,
      reference TEXT NOT NULL,
      amount REAL NOT NULL,
      payment_date TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Completed',
      notes TEXT NOT NULL DEFAULT '',
      recorded_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS payment_transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      reference TEXT NOT NULL UNIQUE,
      provider TEXT NOT NULL DEFAULT 'paystack',
      invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
      client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
      amount REAL NOT NULL,
      currency TEXT NOT NULL DEFAULT 'KES',
      channel TEXT NOT NULL DEFAULT 'All',
      customer_email TEXT NOT NULL,
      access_code TEXT NOT NULL DEFAULT '',
      authorization_url TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'Pending',
      gateway_response TEXT NOT NULL DEFAULT '',
      paid_at TEXT,
      payment_id INTEGER REFERENCES payments(id) ON DELETE SET NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tickets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ticket_number TEXT NOT NULL UNIQUE,
      ticket_code TEXT UNIQUE,
      requester_email TEXT NOT NULL DEFAULT '',
      external_message_id TEXT,
      client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
      site_id INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      asset_id INTEGER REFERENCES assets(id) ON DELETE SET NULL,
      amc_contract_id INTEGER REFERENCES amc_contracts(id) ON DELETE SET NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'Support',
      priority TEXT NOT NULL DEFAULT 'Medium',
      status TEXT NOT NULL DEFAULT 'New',
      assigned_tech_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      sla_cutoff_at TEXT NOT NULL,
      sla_warning_sent INTEGER NOT NULL DEFAULT 0,
      sla_breach_sent INTEGER NOT NULL DEFAULT 0,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      completed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS jobcards (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      jobcard_number TEXT NOT NULL UNIQUE,
      ticket_id INTEGER NOT NULL UNIQUE REFERENCES tickets(id) ON DELETE CASCADE,
      technician_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      scheduled_start TEXT NOT NULL,
      scheduled_end TEXT NOT NULL,
      cutoff_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Scheduled',
      checklist_json TEXT NOT NULL DEFAULT '[]',
      diagnosis TEXT NOT NULL DEFAULT '',
      work_summary TEXT NOT NULL DEFAULT '',
      technician_notes TEXT NOT NULL DEFAULT '',
      photos_json TEXT NOT NULL DEFAULT '[]',
      client_signoff_name TEXT,
      client_signoff_at TEXT,
      client_signature_data TEXT,
      hours_logged REAL NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS jobcard_parts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      jobcard_id INTEGER NOT NULL REFERENCES jobcards(id) ON DELETE CASCADE,
      stock_item_id INTEGER NOT NULL REFERENCES stock_items(id) ON DELETE CASCADE,
      quantity INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'Reserved',
      serial_numbers TEXT NOT NULL DEFAULT '',
      unit_price REAL NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ticket_timeline (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
      actor_name TEXT NOT NULL,
      actor_role TEXT NOT NULL,
      event_type TEXT NOT NULL,
      summary TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notification_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ticket_id INTEGER REFERENCES tickets(id) ON DELETE CASCADE,
      recipient_email TEXT NOT NULL,
      recipient_name TEXT NOT NULL,
      event_type TEXT NOT NULL,
      subject TEXT NOT NULL,
      body_preview TEXT NOT NULL,
      provider TEXT NOT NULL DEFAULT 'ServerMail',
      delivery_status TEXT NOT NULL DEFAULT 'Delivered',
      error_message TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS inbound_emails (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      message_id TEXT NOT NULL UNIQUE,
      from_email TEXT NOT NULL,
      from_name TEXT NOT NULL DEFAULT '',
      to_email TEXT NOT NULL,
      subject TEXT NOT NULL,
      body_text TEXT NOT NULL DEFAULT '',
      matched_client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL,
      ticket_id INTEGER REFERENCES tickets(id) ON DELETE SET NULL,
      action_taken TEXT NOT NULL,
      source_channel TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ticket_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
      direction TEXT NOT NULL CHECK(direction IN ('inbound', 'outbound', 'internal_note')),
      is_internal INTEGER NOT NULL DEFAULT 0,
      sender_email TEXT NOT NULL DEFAULT '',
      sender_name TEXT NOT NULL DEFAULT '',
      subject TEXT NOT NULL DEFAULT '',
      body_text TEXT NOT NULL DEFAULT '',
      stripped_reply_text TEXT NOT NULL DEFAULT '',
      message_id_header TEXT NOT NULL DEFAULT '',
      in_reply_to_header TEXT NOT NULL DEFAULT '',
      attachments_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS projects (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_code TEXT NOT NULL UNIQUE,
      client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
      site_id INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      quote_id INTEGER REFERENCES quotes(id) ON DELETE SET NULL,
      invoice_id INTEGER REFERENCES invoices(id) ON DELETE SET NULL,
      project_manager_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT 'Infrastructure',
      status TEXT NOT NULL DEFAULT 'In Progress',
      start_date TEXT NOT NULL,
      target_end_date TEXT NOT NULL,
      budget_amount REAL NOT NULL DEFAULT 0,
      contract_value REAL NOT NULL DEFAULT 0,
      notes TEXT NOT NULL DEFAULT '',
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS project_costs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      cost_category TEXT NOT NULL,
      description TEXT NOT NULL,
      vendor_or_payee TEXT NOT NULL DEFAULT '',
      stock_item_id INTEGER REFERENCES stock_items(id) ON DELETE SET NULL,
      quantity REAL NOT NULL DEFAULT 1,
      unit_cost REAL NOT NULL DEFAULT 0,
      total_cost REAL NOT NULL DEFAULT 0,
      billable INTEGER NOT NULL DEFAULT 1,
      incurred_date TEXT NOT NULL,
      receipt_reference TEXT NOT NULL DEFAULT '',
      approval_status TEXT NOT NULL DEFAULT 'Approved',
      logged_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS project_budget_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      cost_category TEXT NOT NULL,
      description TEXT NOT NULL,
      planned_quantity REAL NOT NULL DEFAULT 1,
      planned_unit_cost REAL NOT NULL DEFAULT 0,
      planned_total REAL NOT NULL DEFAULT 0,
      notes TEXT NOT NULL DEFAULT '',
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS email_campaigns (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      campaign_code TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      subject TEXT NOT NULL,
      body_text TEXT NOT NULL,
      html_override TEXT NOT NULL DEFAULT '',
      cta_label TEXT NOT NULL DEFAULT '',
      cta_url TEXT NOT NULL DEFAULT '',
      audience_filter TEXT NOT NULL DEFAULT 'all',
      recipient_client_ids_json TEXT NOT NULL DEFAULT '[]',
      total_recipients INTEGER NOT NULL DEFAULT 0,
      sent_count INTEGER NOT NULL DEFAULT 0,
      failed_count INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'Sent',
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS email_campaign_recipients (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      campaign_id INTEGER NOT NULL REFERENCES email_campaigns(id) ON DELETE CASCADE,
      client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL,
      client_name TEXT NOT NULL,
      recipient_email TEXT NOT NULL,
      delivery_status TEXT NOT NULL DEFAULT 'Delivered',
      provider TEXT NOT NULL DEFAULT 'ServerMail',
      error_message TEXT,
      sent_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS company_expenses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      expense_code TEXT NOT NULL UNIQUE,
      category TEXT NOT NULL,
      description TEXT NOT NULL,
      vendor_or_payee TEXT NOT NULL DEFAULT '',
      quantity REAL NOT NULL DEFAULT 1,
      unit_cost REAL NOT NULL DEFAULT 0,
      total_amount REAL NOT NULL DEFAULT 0,
      payment_method TEXT NOT NULL DEFAULT 'M-Pesa',
      receipt_reference TEXT NOT NULL DEFAULT '',
      incurred_date TEXT NOT NULL,
      project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
      receipt_storage_key TEXT NOT NULL DEFAULT '',
      receipt_filename TEXT NOT NULL DEFAULT '',
      receipt_content_type TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      logged_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      actor_id INTEGER,
      actor_name TEXT NOT NULL DEFAULT 'System',
      actor_email TEXT NOT NULL DEFAULT '',
      actor_role TEXT NOT NULL DEFAULT 'System',
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT,
      entity_label TEXT NOT NULL DEFAULT '',
      summary TEXT NOT NULL,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      ip_address TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON audit_logs(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_audit_logs_entity ON audit_logs(entity_type, entity_id);
    CREATE INDEX IF NOT EXISTS idx_audit_logs_action ON audit_logs(action);

    CREATE TRIGGER IF NOT EXISTS trg_audit_logs_no_update
    BEFORE UPDATE ON audit_logs
    BEGIN
      SELECT RAISE(ABORT, 'audit_logs is immutable');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_audit_logs_no_delete
    BEFORE DELETE ON audit_logs
    BEGIN
      SELECT RAISE(ABORT, 'audit_logs is immutable');
    END;

    CREATE TABLE IF NOT EXISTS suppliers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      supplier_code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL UNIQUE,
      contact_person TEXT NOT NULL DEFAULT '',
      email TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      tax_id TEXT NOT NULL DEFAULT '',
      payment_terms TEXT NOT NULL DEFAULT 'Net 30',
      lead_time_days INTEGER NOT NULL DEFAULT 7,
      status TEXT NOT NULL DEFAULT 'Active' CHECK(status IN ('Active', 'Inactive')),
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS purchase_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      po_number TEXT NOT NULL UNIQUE,
      supplier_id INTEGER REFERENCES suppliers(id) ON DELETE SET NULL,
      supplier_name TEXT NOT NULL,
      restock_draft_id INTEGER REFERENCES restock_drafts(id) ON DELETE SET NULL,
      status TEXT NOT NULL DEFAULT 'Draft' CHECK(status IN ('Draft', 'Sent', 'Partially Received', 'Received', 'Cancelled')),
      expected_date TEXT NOT NULL DEFAULT '',
      subtotal REAL NOT NULL DEFAULT 0,
      tax_rate REAL NOT NULL DEFAULT 0,
      tax_amount REAL NOT NULL DEFAULT 0,
      total_amount REAL NOT NULL DEFAULT 0,
      notes TEXT NOT NULL DEFAULT '',
      emailed_at TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS purchase_order_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      po_id INTEGER NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
      stock_item_id INTEGER REFERENCES stock_items(id) ON DELETE SET NULL,
      description TEXT NOT NULL,
      qty_ordered REAL NOT NULL DEFAULT 1,
      qty_received REAL NOT NULL DEFAULT 0,
      unit_cost REAL NOT NULL DEFAULT 0,
      line_total REAL NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS goods_received_notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      grn_number TEXT NOT NULL UNIQUE,
      po_id INTEGER NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
      supplier_id INTEGER REFERENCES suppliers(id) ON DELETE SET NULL,
      delivery_note_ref TEXT NOT NULL DEFAULT '',
      received_date TEXT NOT NULL,
      received_by TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS grn_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      grn_id INTEGER NOT NULL REFERENCES goods_received_notes(id) ON DELETE CASCADE,
      po_item_id INTEGER NOT NULL REFERENCES purchase_order_items(id) ON DELETE CASCADE,
      stock_item_id INTEGER REFERENCES stock_items(id) ON DELETE SET NULL,
      qty_received REAL NOT NULL DEFAULT 0,
      serial_numbers_json TEXT NOT NULL DEFAULT '[]',
      notes TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS delivery_notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      dnote_number TEXT NOT NULL UNIQUE,
      client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
      site_id INTEGER REFERENCES sites(id) ON DELETE SET NULL,
      invoice_id INTEGER REFERENCES invoices(id) ON DELETE SET NULL,
      quote_id INTEGER REFERENCES quotes(id) ON DELETE SET NULL,
      jobcard_id INTEGER REFERENCES jobcards(id) ON DELETE SET NULL,
      status TEXT NOT NULL DEFAULT 'Draft' CHECK(status IN ('Draft', 'Dispatched', 'Delivered', 'Signed', 'Cancelled')),
      delivery_date TEXT NOT NULL,
      dispatched_by TEXT NOT NULL DEFAULT '',
      driver_name TEXT NOT NULL DEFAULT '',
      vehicle_reg TEXT NOT NULL DEFAULT '',
      recipient_name TEXT NOT NULL DEFAULT '',
      recipient_phone TEXT NOT NULL DEFAULT '',
      recipient_id_no TEXT NOT NULL DEFAULT '',
      recipient_signature_data TEXT,
      signed_at TEXT,
      emailed_at TEXT,
      notes TEXT NOT NULL DEFAULT '',
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_delivery_notes_client ON delivery_notes(client_id, status);

    CREATE TABLE IF NOT EXISTS delivery_note_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      delivery_note_id INTEGER NOT NULL REFERENCES delivery_notes(id) ON DELETE CASCADE,
      stock_item_id INTEGER REFERENCES stock_items(id) ON DELETE SET NULL,
      description TEXT NOT NULL,
      serial_numbers TEXT NOT NULL DEFAULT '',
      unit TEXT NOT NULL DEFAULT 'unit',
      qty_ordered REAL NOT NULL DEFAULT 1,
      qty_delivered REAL NOT NULL DEFAULT 1,
      notes TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS stock_serial_units (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      stock_item_id INTEGER NOT NULL REFERENCES stock_items(id) ON DELETE CASCADE,
      serial_number TEXT NOT NULL UNIQUE,
      mac_address TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'In Stock' CHECK(status IN ('In Stock', 'Reserved', 'Issued', 'RMA / Defective', 'Returned', 'Decommissioned')),
      supplier_id INTEGER REFERENCES suppliers(id) ON DELETE SET NULL,
      po_id INTEGER REFERENCES purchase_orders(id) ON DELETE SET NULL,
      grn_id INTEGER REFERENCES goods_received_notes(id) ON DELETE SET NULL,
      client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL,
      site_id INTEGER REFERENCES sites(id) ON DELETE SET NULL,
      jobcard_id INTEGER REFERENCES jobcards(id) ON DELETE SET NULL,
      warranty_expiry TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_stock_serial_units_item ON stock_serial_units(stock_item_id, status);

    CREATE TABLE IF NOT EXISTS rma_claims (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      rma_number TEXT NOT NULL UNIQUE,
      client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL,
      site_id INTEGER REFERENCES sites(id) ON DELETE SET NULL,
      asset_id INTEGER REFERENCES assets(id) ON DELETE SET NULL,
      stock_item_id INTEGER REFERENCES stock_items(id) ON DELETE SET NULL,
      stock_serial_unit_id INTEGER REFERENCES stock_serial_units(id) ON DELETE SET NULL,
      supplier_id INTEGER REFERENCES suppliers(id) ON DELETE SET NULL,
      vendor_rma_ref TEXT NOT NULL DEFAULT '',
      serial_number TEXT NOT NULL DEFAULT '',
      loaner_serial_number TEXT NOT NULL DEFAULT '',
      loaner_stock_unit_id INTEGER REFERENCES stock_serial_units(id) ON DELETE SET NULL,
      warranty_status TEXT NOT NULL DEFAULT 'Under Warranty' CHECK(warranty_status IN ('Under Warranty', 'Extended / AMC', 'Out of Warranty', 'Unknown')),
      issue_description TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Logged' CHECK(status IN ('Logged', 'Sent to Vendor', 'Under Repair', 'Replacement Issued', 'Returned to Client', 'Closed', 'Rejected')),
      sent_date TEXT NOT NULL DEFAULT '',
      expected_return_date TEXT NOT NULL DEFAULT '',
      returned_date TEXT NOT NULL DEFAULT '',
      resolution_notes TEXT NOT NULL DEFAULT '',
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS team_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      channel TEXT NOT NULL DEFAULT 'general' CHECK(channel IN ('general', 'shift-handover', 'field-ops', 'billing')),
      author_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      author_name TEXT NOT NULL,
      author_role TEXT NOT NULL,
      body TEXT NOT NULL,
      ticket_id INTEGER REFERENCES tickets(id) ON DELETE SET NULL,
      mentions_json TEXT NOT NULL DEFAULT '[]',
      pinned INTEGER NOT NULL DEFAULT 0,
      shift_label TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_team_messages_channel ON team_messages(channel, id DESC);

    CREATE TABLE IF NOT EXISTS team_mentions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      mentioned_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      source_type TEXT NOT NULL CHECK(source_type IN ('team_chat', 'ticket_note')),
      source_id INTEGER NOT NULL,
      ticket_id INTEGER REFERENCES tickets(id) ON DELETE CASCADE,
      channel TEXT NOT NULL DEFAULT 'general',
      actor_name TEXT NOT NULL,
      excerpt TEXT NOT NULL,
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_team_mentions_user ON team_mentions(mentioned_user_id, is_read, id DESC);
  `);

  // Safe column migration for existing SQLite files
  const userCols = db.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>;
  if (!userCols.some((c) => c.name === 'auth_provider')) {
    db.exec("ALTER TABLE users ADD COLUMN auth_provider TEXT NOT NULL DEFAULT 'local';");
  }
  if (!userCols.some((c) => c.name === 'firebase_uid')) {
    db.exec('ALTER TABLE users ADD COLUMN firebase_uid TEXT;');
  }
  if (!userCols.some((c) => c.name === 'failed_login_attempts')) {
    db.exec('ALTER TABLE users ADD COLUMN failed_login_attempts INTEGER NOT NULL DEFAULT 0;');
  }
  if (!userCols.some((c) => c.name === 'locked_until')) {
    db.exec('ALTER TABLE users ADD COLUMN locked_until TEXT;');
  }

  const ticketCols = db.prepare('PRAGMA table_info(tickets)').all() as Array<{ name: string }>;
  const colNames = new Set(ticketCols.map((c) => c.name));
  if (!colNames.has('ticket_code')) {
    db.exec('ALTER TABLE tickets ADD COLUMN ticket_code TEXT;');
  }
  if (!colNames.has('requester_email')) {
    db.exec("ALTER TABLE tickets ADD COLUMN requester_email TEXT NOT NULL DEFAULT '';");
  }
  if (!colNames.has('external_message_id')) {
    db.exec('ALTER TABLE tickets ADD COLUMN external_message_id TEXT;');
  }

  const expenseCols = db.prepare('PRAGMA table_info(company_expenses)').all() as Array<{ name: string }>;
  const expenseColNames = new Set(expenseCols.map((c) => c.name));
  if (!expenseColNames.has('receipt_storage_key')) {
    db.exec("ALTER TABLE company_expenses ADD COLUMN receipt_storage_key TEXT NOT NULL DEFAULT '';");
  }
  if (!expenseColNames.has('receipt_filename')) {
    db.exec("ALTER TABLE company_expenses ADD COLUMN receipt_filename TEXT NOT NULL DEFAULT '';");
  }
  if (!expenseColNames.has('receipt_content_type')) {
    db.exec("ALTER TABLE company_expenses ADD COLUMN receipt_content_type TEXT NOT NULL DEFAULT '';");
  }

  const jobcardCols = db.prepare('PRAGMA table_info(jobcards)').all() as Array<{ name: string }>;
  const jobcardColNames = new Set(jobcardCols.map((c) => c.name));
  if (!jobcardColNames.has('client_signature_data')) {
    db.exec('ALTER TABLE jobcards ADD COLUMN client_signature_data TEXT;');
  }

  // Migrate ticket_messages CHECK constraint if existing table lacks 'internal_note'
  const tmDef = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'ticket_messages'")
    .get() as { sql: string } | undefined;
  if (tmDef && !tmDef.sql.includes("'internal_note'")) {
    db.exec(`
      PRAGMA foreign_keys = OFF;
      CREATE TABLE ticket_messages_v2 (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
        direction TEXT NOT NULL CHECK(direction IN ('inbound', 'outbound', 'internal_note')),
        is_internal INTEGER NOT NULL DEFAULT 0,
        sender_email TEXT NOT NULL DEFAULT '',
        sender_name TEXT NOT NULL DEFAULT '',
        subject TEXT NOT NULL DEFAULT '',
        body_text TEXT NOT NULL DEFAULT '',
        stripped_reply_text TEXT NOT NULL DEFAULT '',
        message_id_header TEXT NOT NULL DEFAULT '',
        in_reply_to_header TEXT NOT NULL DEFAULT '',
        attachments_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL
      );
      INSERT INTO ticket_messages_v2 (id, ticket_id, direction, is_internal, sender_email, sender_name, subject, body_text, stripped_reply_text, message_id_header, in_reply_to_header, attachments_json, created_at)
      SELECT id, ticket_id, CASE WHEN is_internal = 1 THEN 'internal_note' ELSE direction END, is_internal, sender_email, sender_name, subject, body_text, stripped_reply_text, message_id_header, in_reply_to_header, attachments_json, created_at
      FROM ticket_messages;
      DROP TABLE ticket_messages;
      ALTER TABLE ticket_messages_v2 RENAME TO ticket_messages;
      PRAGMA foreign_keys = ON;
    `);
  }

  // Ensure every ticket has a unique TKT-10XX ticket_code and requester_email
  const missingCodeRows = db
    .prepare("SELECT id, ticket_number FROM tickets WHERE ticket_code IS NULL OR ticket_code = '' ORDER BY id ASC")
    .all() as Array<{ id: number; ticket_number: string }>;
  for (const row of missingCodeRows) {
    const code = /^TKT-\d{4}$/i.test(row.ticket_number)
      ? row.ticket_number.toUpperCase()
      : `TKT-${1000 + row.id}`;
    db.prepare('UPDATE tickets SET ticket_code = ? WHERE id = ?').run(code, row.id);
  }
  db.exec(
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_tickets_ticket_code ON tickets(ticket_code) WHERE ticket_code IS NOT NULL;',
  );
  db.exec(`
    UPDATE tickets
    SET requester_email = COALESCE(
      (SELECT email FROM clients WHERE clients.id = tickets.client_id),
      ''
    )
    WHERE requester_email IS NULL OR requester_email = '';
  `);

  ensureAutoAdminUsers();
}

export function resetOperationalData(options: { removeNonAdminUsers?: boolean; removeDemoUsers?: boolean } = {}): {
  remaining_admins: number;
} {
  const { removeNonAdminUsers = true, removeDemoUsers = true } = options;

  return runInTransaction(() => {
    const tablesToClear = [
      'company_expenses',
      'project_budget_items',
      'project_costs',
      'projects',
      'ticket_messages',
      'inbound_emails',
      'notification_logs',
      'ticket_timeline',
      'jobcard_parts',
      'jobcards',
      'tickets',
      'payment_transactions',
      'payments',
      'invoice_items',
      'invoices',
      'quote_items',
      'quotes',
      'restock_drafts',
      'stock_movements',
      'stock_items',
      'amc_contracts',
      'assets',
      'sites',
      'clients',
    ];

    for (const table of tablesToClear) {
      db.exec(`DELETE FROM ${table};`);
    }

    if (removeDemoUsers) {
      db.prepare(
        `DELETE FROM users
         WHERE LOWER(email) LIKE '%@fieldgrid.io'
            OR LOWER(email) = 'it-ops@meridianlogistics.co.ke'`,
      ).run();
    }

    if (removeNonAdminUsers) {
      db.prepare(`DELETE FROM users WHERE role != 'Admin'`).run();
    } else {
      db.prepare(`UPDATE users SET client_id = NULL WHERE client_id IS NOT NULL`).run();
    }

    ensureAutoAdminUsers();

    const adminCount = (
      db.prepare(`SELECT COUNT(*) as cnt FROM users WHERE role = 'Admin' AND active = 1`).get() as {
        cnt: number;
      }
    ).cnt;

    return { remaining_admins: adminCount };
  });
}
