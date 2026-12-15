import crypto from 'node:crypto';
import express, { type Request, type Response, type Router } from 'express';
import { db, runInTransaction, verifyPassword } from './db.ts';
import {
  requireAuth,
  requireRoles,
  signToken,
  type AuthenticatedRequest,
} from './auth.ts';
import { broadcastEvent } from './realtime.ts';
import {
  checkSlaCutoffsAndNotify,
  dispatchTicketNotification,
} from './services/emailService.ts';
import {
  createGatewayPaymentSession,
  recordPaymentAndUpdateInvoice,
  verifyPaymentWebhookSignature,
} from './services/paymentService.ts';
import {
  buildReplyToAddress,
  getHelpdeskDomain,
  getHelpdeskEmailAddress,
  getInboundEmailConfigStatus,
  normalizeInboundWebhookPayload,
  pollImapHelpdeskInbox,
  processInboundEmail,
  processResendWebhookEvent,
  resolveStoredAttachmentPath,
  verifyInboundWebhookSecret,
} from './services/inboundEmailService.ts';
import type {
  CommercialLineItem,
  JobcardChecklistItem,
  JobcardPhotoItem,
  TicketMessageAttachment,
  TicketMessageRecord,
  UserAccount,
  UserRole,
} from '../shared/types.ts';

function computeTicketOverdue(status: string, slaCutoffAt: string): boolean {
  if (status === 'Completed' || status === 'Closed') return false;
  return new Date(slaCutoffAt).getTime() < Date.now();
}

function defaultCutoffFromPriority(priority: string): string {
  const hours =
    priority === 'Critical' ? 2 : priority === 'High' ? 4 : priority === 'Medium' ? 8 : 24;
  return new Date(Date.now() + hours * 3600_000).toISOString();
}

function hydrateJobcard(row: Record<string, unknown> | undefined) {
  if (!row) return null;
  let checklist: JobcardChecklistItem[] = [];
  let photos: JobcardPhotoItem[] = [];
  try {
    checklist = JSON.parse(String(row.checklist_json || '[]'));
  } catch {
    checklist = [];
  }
  try {
    photos = JSON.parse(String(row.photos_json || '[]'));
  } catch {
    photos = [];
  }
  const parts = db
    .prepare(
      `SELECT jp.*, si.sku, si.name as item_name, si.unit
       FROM jobcard_parts jp
       JOIN stock_items si ON si.id = jp.stock_item_id
       WHERE jp.jobcard_id = ?
       ORDER BY jp.id ASC`,
    )
    .all(Number(row.id));

  const { checklist_json: _c, photos_json: _p, ...rest } = row;
  return { ...rest, checklist, photos, parts };
}

function getNextTicketCode(): string {
  const rows = db
    .prepare("SELECT ticket_code FROM tickets WHERE ticket_code LIKE 'TKT-%'")
    .all() as Array<{ ticket_code: string }>;
  let maxNum = 1000;
  for (const r of rows) {
    const m = r.ticket_code.match(/^TKT-(\d+)$/i);
    if (m) {
      const n = Number(m[1]);
      if (n > maxNum) maxNum = n;
    }
  }
  return `TKT-${maxNum + 1}`;
}

function getTicketThreadHeaders(ticketId: number): {
  inReplyTo?: string;
  references: string[];
} {
  const ticketRow = db
    .prepare('SELECT external_message_id FROM tickets WHERE id = ?')
    .get(ticketId) as { external_message_id?: string | null } | undefined;
  const msgRows = db
    .prepare(
      `SELECT message_id_header FROM ticket_messages
       WHERE ticket_id = ? AND message_id_header != ''
       ORDER BY id ASC`,
    )
    .all(ticketId) as Array<{ message_id_header: string }>;

  const refs = Array.from(
    new Set(
      [
        ticketRow?.external_message_id || '',
        ...msgRows.map((m) => m.message_id_header),
      ].filter(Boolean),
    ),
  );
  const inReplyTo = refs.length > 0 ? refs[refs.length - 1] : undefined;
  return { inReplyTo, references: refs };
}

function hydrateTicketMessage(row: Record<string, unknown>): TicketMessageRecord {
  let attachments: TicketMessageAttachment[] = [];
  try {
    attachments = JSON.parse(String(row.attachments_json || '[]'));
  } catch {
    attachments = [];
  }
  const resolvedDirection =
    row.direction === 'internal_note' || Number(row.is_internal || 0) === 1
      ? 'internal_note'
      : row.direction === 'inbound'
        ? 'inbound'
        : 'outbound';
  return {
    id: Number(row.id),
    ticket_id: Number(row.ticket_id),
    direction: resolvedDirection,
    is_internal: Number(row.is_internal || 0),
    sender_email: String(row.sender_email || ''),
    sender_name: String(row.sender_name || ''),
    subject: String(row.subject || ''),
    body_text: String(row.body_text || ''),
    stripped_reply_text: String(row.stripped_reply_text || row.body_text || ''),
    message_id_header: String(row.message_id_header || ''),
    in_reply_to_header: String(row.in_reply_to_header || ''),
    attachments,
    created_at: String(row.created_at || ''),
  };
}

export function createApiRouter(): Router {
  const router = express.Router();

  // Healthcheck for web & mobile clients
  router.get('/health', (_req, res) => {
    res.json({ ok: true, service: 'fieldgrid-crm', timestamp: new Date().toISOString() });
  });

  // ── Auth ───────────────────────────────────────────────────────────────────
  router.post('/auth/login', (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    if (!email || !password) {
      res.status(400).json({ error: 'Email and password are required.' });
      return;
    }
    const row = db
      .prepare('SELECT * FROM users WHERE LOWER(email) = ? AND active = 1')
      .get(email) as (UserAccount & { password_hash: string }) | undefined;

    if (!row || !verifyPassword(password, row.password_hash)) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    const { password_hash: _ph, ...user } = row;
    const token = signToken(user);
    res.json({ token, user });
  });

  router.post('/auth/demo-session', (req, res) => {
    const requestedRole = String(req.body?.role || 'Admin') as UserRole;
    const allowed: UserRole[] = ['Admin', 'Dispatcher', 'Technician', 'Client'];
    if (!allowed.includes(requestedRole)) {
      res.status(400).json({ error: 'Invalid role specified.' });
      return;
    }
    const row = db
      .prepare(
        'SELECT id, name, email, role, phone, specialty, avatar_url, client_id, active, created_at FROM users WHERE role = ? AND active = 1 ORDER BY id ASC LIMIT 1',
      )
      .get(requestedRole) as UserAccount | undefined;

    if (!row) {
      res.status(404).json({ error: `No active user found for role ${requestedRole}` });
      return;
    }
    const token = signToken(row);
    res.json({ token, user: row });
  });

  router.get('/auth/me', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json({ user: req.user });
  });

  router.get('/users/technicians', requireAuth, (_req, res) => {
    const rows = db
      .prepare(
        `SELECT id, name, email, role, phone, specialty, avatar_url, client_id, active, created_at
         FROM users WHERE role IN ('Technician', 'Dispatcher', 'Admin') AND active = 1 ORDER BY role DESC, name ASC`,
      )
      .all();
    res.json({ items: rows });
  });

  // ── Payment Webhook (Gateway Callback, verified via HMAC) ──────────────────
  router.post('/payments/webhook', (req, res) => {
    const rawBody = JSON.stringify(req.body || {});
    const signature = String(req.headers['x-webhook-signature'] || '');
    if (!verifyPaymentWebhookSignature(rawBody, signature)) {
      res.status(401).json({ error: 'Invalid webhook signature.' });
      return;
    }

    const invoiceId = Number(req.body?.invoiceId);
    const amount = Number(req.body?.amount);
    const reference = String(req.body?.reference || `WH-${Date.now()}`);
    const method = (req.body?.method || 'Card Gateway') as
      | 'Bank Transfer'
      | 'Mobile Money'
      | 'Card Gateway'
      | 'Cash';

    if (!invoiceId || !Number.isFinite(amount) || amount <= 0) {
      res.status(400).json({ error: 'Valid invoiceId and positive amount are required.' });
      return;
    }

    try {
      const result = recordPaymentAndUpdateInvoice({
        invoiceId,
        amount,
        method,
        reference,
        notes: 'Automated payment gateway webhook settlement',
        recordedBy: 'Payment Gateway Webhook',
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Webhook failed' });
    }
  });

  // ── Inbound Helpdesk Email Webhook (helpdesk@codexict.co.ke) ─────────────
  const handleInboundEmailWebhook = async (req: Request, res: Response) => {
    const providedSecret = String(
      req.headers['x-inbound-secret'] ||
        req.headers['x-webhook-secret'] ||
        req.headers['x-postmark-secret'] ||
        (req.headers.authorization?.startsWith('Bearer ')
          ? req.headers.authorization.slice(7)
          : '') ||
        '',
    );
    if (!verifyInboundWebhookSecret(providedSecret)) {
      res.status(401).json({ error: 'Invalid inbound email webhook secret.' });
      return;
    }

    const normalized = normalizeInboundWebhookPayload((req.body || {}) as Record<string, unknown>);
    if (!normalized.from || (!normalized.subject && !normalized.bodyText)) {
      res.status(400).json({ error: 'Sender email (from) and subject or body are required.' });
      return;
    }

    try {
      const record = await processInboundEmail(normalized);
      res.status(201).json({ ok: true, item: record });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Inbound email failed' });
    }
  };

  router.post('/webhooks/inbound-email', handleInboundEmailWebhook);
  router.post('/inbound-email/webhook', handleInboundEmailWebhook);

  // ── Resend Receiving Inbound Webhook (Svix raw-body signature verified) ──
  router.post('/webhooks/resend-inbound', async (req, res) => {
    const rawBody = (req as Request & { rawBody?: string }).rawBody || '';
    const svixId = String(req.headers['svix-id'] || '');
    const svixTimestamp = String(req.headers['svix-timestamp'] || '');
    const svixSignature = String(req.headers['svix-signature'] || '');

    try {
      const result = await processResendWebhookEvent(rawBody, {
        id: svixId,
        timestamp: svixTimestamp,
        signature: svixSignature,
      });
      if (result.ignored) {
        res.json({ ok: true, ignored: true, eventType: result.eventType });
        return;
      }
      res.status(201).json({ ok: true, item: result.item });
    } catch (err) {
      const statusCode =
        err instanceof Error && typeof (err as Error & { statusCode?: number }).statusCode === 'number'
          ? (err as Error & { statusCode?: number }).statusCode!
          : 500;
      res.status(statusCode).json({
        error: err instanceof Error ? err.message : 'Resend inbound webhook failed',
      });
    }
  });

  // All routes below require valid Bearer authentication
  router.use(requireAuth);

  // ── Dashboard Summary ──────────────────────────────────────────────────────
  router.get('/dashboard/summary', (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const isClient = user.role === 'Client';
    const clientId = user.client_id;

    const ticketRows = (
      isClient
        ? db.prepare('SELECT status, sla_cutoff_at FROM tickets WHERE client_id = ?').all(clientId)
        : db.prepare('SELECT status, sla_cutoff_at FROM tickets').all()
    ) as Array<{ status: string; sla_cutoff_at: string }>;

    const nowMs = Date.now();
    let openTickets = 0;
    let overdueTickets = 0;
    let approachingCutoff = 0;

    for (const t of ticketRows) {
      if (t.status !== 'Completed' && t.status !== 'Closed') {
        openTickets++;
        const diffMin = (new Date(t.sla_cutoff_at).getTime() - nowMs) / 60_000;
        if (diffMin < 0) overdueTickets++;
        else if (diffMin <= 90) approachingCutoff++;
      }
    }

    const activeJobcards = (
      isClient
        ? db
            .prepare(
              `SELECT COUNT(*) as cnt FROM jobcards j
               JOIN tickets t ON t.id = j.ticket_id
               WHERE t.client_id = ? AND j.status NOT IN ('Completed', 'Closed')`,
            )
            .get(clientId)
        : db
            .prepare(
              `SELECT COUNT(*) as cnt FROM jobcards WHERE status NOT IN ('Completed', 'Closed')`,
            )
            .get()
    ) as { cnt: number };

    const lowStockCount = (
      db
        .prepare(
          'SELECT COUNT(*) as cnt FROM stock_items WHERE (qty_on_hand - qty_reserved) <= reorder_level',
        )
        .get() as { cnt: number }
    ).cnt;

    const invAgg = (
      isClient
        ? db
            .prepare(
              `SELECT COALESCE(SUM(balance_due), 0) as due, COALESCE(SUM(amount_paid), 0) as paid
               FROM invoices WHERE client_id = ?`,
            )
            .get(clientId)
        : db
            .prepare(
              `SELECT COALESCE(SUM(balance_due), 0) as due, COALESCE(SUM(amount_paid), 0) as paid
               FROM invoices`,
            )
            .get()
    ) as { due: number; paid: number };

    const expiringAmcs = (
      isClient
        ? db
            .prepare(
              `SELECT COUNT(*) as cnt FROM amc_contracts
               WHERE client_id = ? AND (status = 'Expiring Soon' OR date(end_date) <= date('now', '+45 days'))`,
            )
            .get(clientId)
        : db
            .prepare(
              `SELECT COUNT(*) as cnt FROM amc_contracts
               WHERE status = 'Expiring Soon' OR date(end_date) <= date('now', '+45 days')`,
            )
            .get()
    ) as { cnt: number };

    res.json({
      open_tickets: openTickets,
      overdue_tickets: overdueTickets,
      approaching_cutoff: approachingCutoff,
      active_jobcards: activeJobcards.cnt,
      low_stock_count: isClient ? 0 : lowStockCount,
      outstanding_balance: Number(invAgg.due.toFixed(2)),
      monthly_collected: Number(invAgg.paid.toFixed(2)),
      expiring_amcs: expiringAmcs.cnt,
    });
  });

  // ── Clients, Sites, Assets, AMC Contracts ──────────────────────────────────
  router.get('/clients', (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const rows =
      user.role === 'Client'
        ? db
            .prepare(
              `SELECT c.*,
                (SELECT COUNT(*) FROM sites s WHERE s.client_id = c.id) as site_count,
                (SELECT COUNT(*) FROM assets a WHERE a.client_id = c.id) as asset_count,
                (SELECT COUNT(*) FROM tickets t WHERE t.client_id = c.id AND t.status NOT IN ('Completed','Closed')) as open_ticket_count
               FROM clients c WHERE c.id = ? ORDER BY c.name ASC`,
            )
            .all(user.client_id)
        : db
            .prepare(
              `SELECT c.*,
                (SELECT COUNT(*) FROM sites s WHERE s.client_id = c.id) as site_count,
                (SELECT COUNT(*) FROM assets a WHERE a.client_id = c.id) as asset_count,
                (SELECT COUNT(*) FROM tickets t WHERE t.client_id = c.id AND t.status NOT IN ('Completed','Closed')) as open_ticket_count
               FROM clients c ORDER BY c.id DESC`,
            )
            .all();
    res.json({ items: rows });
  });

  router.get('/clients/:id', (req: AuthenticatedRequest, res) => {
    const id = Number(req.params.id);
    if (req.user!.role === 'Client' && req.user!.client_id !== id) {
      res.status(403).json({ error: 'Cannot view another client record.' });
      return;
    }
    const client = db.prepare('SELECT * FROM clients WHERE id = ?').get(id);
    if (!client) {
      res.status(404).json({ error: 'Client not found.' });
      return;
    }
    const sites = db.prepare('SELECT * FROM sites WHERE client_id = ? ORDER BY id ASC').all(id);
    const assets = db
      .prepare(
        `SELECT a.*, s.name as site_name FROM assets a
         JOIN sites s ON s.id = a.site_id WHERE a.client_id = ? ORDER BY a.id DESC`,
      )
      .all(id);
    const amcs = db
      .prepare(
        `SELECT m.*, s.name as site_name FROM amc_contracts m
         LEFT JOIN sites s ON s.id = m.site_id WHERE m.client_id = ? ORDER BY m.id DESC`,
      )
      .all(id);
    const tickets = db
      .prepare(
        `SELECT t.*, s.name as site_name FROM tickets t
         JOIN sites s ON s.id = t.site_id WHERE t.client_id = ? ORDER BY t.id DESC`,
      )
      .all(id);
    const quotes = db
      .prepare('SELECT * FROM quotes WHERE client_id = ? ORDER BY id DESC')
      .all(id);
    const invoices = db
      .prepare('SELECT * FROM invoices WHERE client_id = ? ORDER BY id DESC')
      .all(id);

    res.json({ client, sites, assets, amcs, tickets, quotes, invoices });
  });

  router.post('/clients', requireRoles('Admin', 'Dispatcher'), (req: AuthenticatedRequest, res) => {
    const { type, name, contact_person, email, phone, tax_id, billing_address, payment_terms, notes } =
      req.body || {};
    if (!name || !contact_person || !email || !phone) {
      res.status(400).json({ error: 'Name, contact person, email, and phone are required.' });
      return;
    }
    const count = (db.prepare('SELECT COUNT(*) as cnt FROM clients').get() as { cnt: number }).cnt;
    const clientCode = `CL-${1001 + count}`;
    const now = new Date().toISOString();
    const result = db
      .prepare(
        `INSERT INTO clients (client_code, type, name, contact_person, email, phone, tax_id, billing_address, payment_terms, notes, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        clientCode,
        type === 'Individual' ? 'Individual' : 'Corporate',
        String(name).trim(),
        String(contact_person).trim(),
        String(email).trim(),
        String(phone).trim(),
        String(tax_id || '').trim(),
        String(billing_address || '').trim(),
        String(payment_terms || 'Net 15').trim(),
        String(notes || '').trim(),
        now,
      );
    const created = db.prepare('SELECT * FROM clients WHERE id = ?').get(Number(result.lastInsertRowid));
    broadcastEvent('client:updated', { clientId: Number(result.lastInsertRowid) });
    res.status(201).json({ item: created });
  });

  router.get('/sites', (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const clientIdFilter = req.query.clientId ? Number(req.query.clientId) : null;
    let sql = `SELECT s.*, c.name as client_name,
               (SELECT COUNT(*) FROM assets a WHERE a.site_id = s.id) as asset_count
               FROM sites s JOIN clients c ON c.id = s.client_id`;
    const params: (string | number)[] = [];
    if (user.role === 'Client') {
      sql += ' WHERE s.client_id = ?';
      params.push(user.client_id!);
    } else if (clientIdFilter) {
      sql += ' WHERE s.client_id = ?';
      params.push(clientIdFilter);
    }
    sql += ' ORDER BY s.id DESC';
    res.json({ items: db.prepare(sql).all(...params) });
  });

  router.post('/sites', requireRoles('Admin', 'Dispatcher'), (req, res) => {
    const { client_id, name, branch_code, address, city, site_contact, site_phone, access_notes } =
      req.body || {};
    if (!client_id || !name || !address) {
      res.status(400).json({ error: 'Client, site name, and address are required.' });
      return;
    }
    const now = new Date().toISOString();
    const result = db
      .prepare(
        `INSERT INTO sites (client_id, name, branch_code, address, city, site_contact, site_phone, access_notes, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        Number(client_id),
        String(name).trim(),
        String(branch_code || '').trim(),
        String(address).trim(),
        String(city || '').trim(),
        String(site_contact || '').trim(),
        String(site_phone || '').trim(),
        String(access_notes || '').trim(),
        now,
      );
    const created = db.prepare('SELECT * FROM sites WHERE id = ?').get(Number(result.lastInsertRowid));
    broadcastEvent('client:updated', { siteId: Number(result.lastInsertRowid) });
    res.status(201).json({ item: created });
  });

  router.get('/assets', (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const siteId = req.query.siteId ? Number(req.query.siteId) : null;
    let sql = `SELECT a.*, s.name as site_name, c.name as client_name
               FROM assets a
               JOIN sites s ON s.id = a.site_id
               JOIN clients c ON c.id = a.client_id`;
    const params: (string | number)[] = [];
    if (user.role === 'Client') {
      sql += ' WHERE a.client_id = ?';
      params.push(user.client_id!);
    } else if (siteId) {
      sql += ' WHERE a.site_id = ?';
      params.push(siteId);
    }
    sql += ' ORDER BY a.id DESC';
    res.json({ items: db.prepare(sql).all(...params) });
  });

  router.post(
    '/assets',
    requireRoles('Admin', 'Dispatcher', 'Technician'),
    (req, res) => {
      const {
        site_id,
        client_id,
        name,
        category,
        brand_model,
        serial_number,
        mac_address,
        ip_address,
        install_date,
        warranty_expiry,
        status,
        notes,
      } = req.body || {};

      if (!site_id || !name || !category) {
        res.status(400).json({ error: 'Site, asset name, and category are required.' });
        return;
      }

      const site = db.prepare('SELECT client_id FROM sites WHERE id = ?').get(Number(site_id)) as
        | { client_id: number }
        | undefined;
      if (!site) {
        res.status(404).json({ error: 'Selected site does not exist.' });
        return;
      }

      const now = new Date().toISOString();
      const result = db
        .prepare(
          `INSERT INTO assets (site_id, client_id, name, category, brand_model, serial_number, mac_address, ip_address, install_date, warranty_expiry, status, notes, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          Number(site_id),
          Number(client_id || site.client_id),
          String(name).trim(),
          String(category).trim(),
          String(brand_model || '').trim(),
          String(serial_number || '').trim(),
          String(mac_address || '').trim(),
          String(ip_address || '').trim(),
          String(install_date || now.slice(0, 10)),
          String(warranty_expiry || ''),
          String(status || 'Active'),
          String(notes || '').trim(),
          now,
        );

      const created = db
        .prepare(
          `SELECT a.*, s.name as site_name, c.name as client_name
           FROM assets a JOIN sites s ON s.id = a.site_id JOIN clients c ON c.id = a.client_id
           WHERE a.id = ?`,
        )
        .get(Number(result.lastInsertRowid));
      broadcastEvent('client:updated', { assetId: Number(result.lastInsertRowid) });
      res.status(201).json({ item: created });
    },
  );

  router.get('/amc', (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const sql =
      user.role === 'Client'
        ? `SELECT m.*, c.name as client_name, s.name as site_name
           FROM amc_contracts m
           JOIN clients c ON c.id = m.client_id
           LEFT JOIN sites s ON s.id = m.site_id
           WHERE m.client_id = ? ORDER BY m.id DESC`
        : `SELECT m.*, c.name as client_name, s.name as site_name
           FROM amc_contracts m
           JOIN clients c ON c.id = m.client_id
           LEFT JOIN sites s ON s.id = m.site_id
           ORDER BY m.id DESC`;
    const items =
      user.role === 'Client' ? db.prepare(sql).all(user.client_id!) : db.prepare(sql).all();
    res.json({ items });
  });

  router.post('/amc', requireRoles('Admin', 'Dispatcher'), (req, res) => {
    const {
      client_id,
      site_id,
      title,
      tier,
      start_date,
      end_date,
      included_hours,
      included_visits,
      annual_fee,
      notes,
    } = req.body || {};

    if (!client_id || !title || !start_date || !end_date) {
      res.status(400).json({ error: 'Client, title, start date, and end date are required.' });
      return;
    }
    const cnt = (db.prepare('SELECT COUNT(*) as cnt FROM amc_contracts').get() as { cnt: number }).cnt;
    const contractNumber = `AMC-2026-${String(cnt + 1).padStart(3, '0')}`;
    const now = new Date().toISOString();
    const resIns = db
      .prepare(
        `INSERT INTO amc_contracts (contract_number, client_id, site_id, title, tier, start_date, end_date, included_hours, used_hours, included_visits, used_visits, annual_fee, status, notes, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 0, ?, 'Active', ?, ?)`,
      )
      .run(
        contractNumber,
        Number(client_id),
        site_id ? Number(site_id) : null,
        String(title).trim(),
        String(tier || 'Silver Business'),
        String(start_date),
        String(end_date),
        Number(included_hours || 40),
        Number(included_visits || 12),
        Number(annual_fee || 0),
        String(notes || ''),
        now,
      );
    const created = db.prepare('SELECT * FROM amc_contracts WHERE id = ?').get(Number(resIns.lastInsertRowid));
    res.status(201).json({ item: created });
  });

  router.patch('/amc/:id', requireRoles('Admin', 'Dispatcher'), (req, res) => {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM amc_contracts WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'AMC contract not found.' });
      return;
    }
    const { status, end_date, add_hours, add_visit } = req.body || {};
    const nextHours = Number(existing.used_hours || 0) + Number(add_hours || 0);
    const nextVisits = Number(existing.used_visits || 0) + (add_visit ? 1 : 0);
    db.prepare(
      `UPDATE amc_contracts
       SET status = ?, end_date = ?, used_hours = ?, used_visits = ?
       WHERE id = ?`,
    ).run(
      status || existing.status,
      end_date || existing.end_date,
      nextHours,
      nextVisits,
      id,
    );
    const updated = db
      .prepare(
        `SELECT m.*, c.name as client_name, s.name as site_name
         FROM amc_contracts m JOIN clients c ON c.id = m.client_id LEFT JOIN sites s ON s.id = m.site_id
         WHERE m.id = ?`,
      )
      .get(id);
    res.json({ item: updated });
  });

  // ── Stock & Inventory Management ───────────────────────────────────────────
  router.get('/stock', requireRoles('Admin', 'Dispatcher', 'Technician'), (_req, res) => {
    const items = db.prepare('SELECT * FROM stock_items ORDER BY id ASC').all();
    res.json({ items });
  });

  router.post('/stock', requireRoles('Admin', 'Dispatcher'), (req: AuthenticatedRequest, res) => {
    const {
      sku,
      name,
      category,
      unit,
      unit_cost,
      selling_price,
      qty_on_hand,
      reorder_level,
      serial_tracked,
      supplier_name,
      location_bin,
    } = req.body || {};

    if (!sku || !name || !category) {
      res.status(400).json({ error: 'SKU, item name, and category are required.' });
      return;
    }

    const now = new Date().toISOString();
    try {
      const created = runInTransaction(() => {
        const ins = db
          .prepare(
            `INSERT INTO stock_items (sku, name, category, unit, unit_cost, selling_price, qty_on_hand, qty_reserved, reorder_level, serial_tracked, supplier_name, location_bin, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`,
          )
          .run(
            String(sku).trim().toUpperCase(),
            String(name).trim(),
            String(category).trim(),
            String(unit || 'unit').trim(),
            Number(unit_cost || 0),
            Number(selling_price || 0),
            Number(qty_on_hand || 0),
            Number(reorder_level || 3),
            serial_tracked ? 1 : 0,
            String(supplier_name || '').trim(),
            String(location_bin || '').trim(),
            now,
          );
        const itemId = Number(ins.lastInsertRowid);
        if (Number(qty_on_hand || 0) > 0) {
          db.prepare(
            `INSERT INTO stock_movements (stock_item_id, movement_type, quantity, reference_type, reference_id, serial_batch_notes, performed_by, notes, created_at)
             VALUES (?, 'Stock In', ?, 'Manual', 'OPENING', '', ?, 'Initial stock opening balance', ?)`,
          ).run(itemId, Number(qty_on_hand), req.user!.name, now);
        }
        return db.prepare('SELECT * FROM stock_items WHERE id = ?').get(itemId);
      });
      broadcastEvent('stock:updated', { action: 'created' });
      res.status(201).json({ item: created });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to create SKU' });
    }
  });

  router.post(
    '/stock/:id/move',
    requireRoles('Admin', 'Dispatcher', 'Technician'),
    (req: AuthenticatedRequest, res) => {
      const id = Number(req.params.id);
      const { movement_type, quantity, reference_type, reference_id, serial_batch_notes, notes } =
        req.body || {};

      const qty = Number(quantity);
      if (!Number.isInteger(qty) || qty === 0) {
        res.status(400).json({ error: 'Quantity must be a non-zero integer.' });
        return;
      }

      try {
        const updated = runInTransaction(() => {
          const item = db.prepare('SELECT * FROM stock_items WHERE id = ?').get(id) as
            | { id: number; qty_on_hand: number; qty_reserved: number; name: string }
            | undefined;
          if (!item) throw new Error('Stock item not found.');

          let deltaOnHand = 0;
          let deltaReserved = 0;
          let signedQty = qty;

          if (movement_type === 'Stock In' || movement_type === 'Returned') {
            deltaOnHand = Math.abs(qty);
            signedQty = deltaOnHand;
          } else if (movement_type === 'Issued') {
            const absQty = Math.abs(qty);
            if (item.qty_on_hand < absQty) {
              throw new Error(`Insufficient stock on hand (${item.qty_on_hand} available).`);
            }
            deltaOnHand = -absQty;
            signedQty = -absQty;
          } else if (movement_type === 'Reserved') {
            const absQty = Math.abs(qty);
            if (item.qty_on_hand - item.qty_reserved < absQty) {
              throw new Error('Insufficient unreserved stock available.');
            }
            deltaReserved = absQty;
            signedQty = -absQty;
          } else if (movement_type === 'Adjustment') {
            if (item.qty_on_hand + qty < 0) {
              throw new Error('Adjustment cannot reduce stock below zero.');
            }
            deltaOnHand = qty;
            signedQty = qty;
          } else {
            throw new Error('Invalid movement type.');
          }

          db.prepare(
            `UPDATE stock_items
             SET qty_on_hand = qty_on_hand + ?, qty_reserved = qty_reserved + ?
             WHERE id = ?`,
          ).run(deltaOnHand, deltaReserved, id);

          const now = new Date().toISOString();
          db.prepare(
            `INSERT INTO stock_movements (stock_item_id, movement_type, quantity, reference_type, reference_id, serial_batch_notes, performed_by, notes, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          ).run(
            id,
            movement_type,
            signedQty,
            reference_type || 'Manual',
            String(reference_id || 'MANUAL'),
            String(serial_batch_notes || ''),
            req.user!.name,
            String(notes || ''),
            now,
          );

          return db.prepare('SELECT * FROM stock_items WHERE id = ?').get(id);
        });

        broadcastEvent('stock:updated', { stockItemId: id });
        res.json({ item: updated });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Stock movement failed' });
      }
    },
  );

  router.get('/stock/movements', requireRoles('Admin', 'Dispatcher', 'Technician'), (_req, res) => {
    const items = db
      .prepare(
        `SELECT m.*, s.sku, s.name as item_name
         FROM stock_movements m
         JOIN stock_items s ON s.id = m.stock_item_id
         ORDER BY m.id DESC LIMIT 120`,
      )
      .all();
    res.json({ items });
  });

  router.get('/stock/restock-drafts', requireRoles('Admin', 'Dispatcher'), (_req, res) => {
    const rows = db.prepare('SELECT * FROM restock_drafts ORDER BY id DESC').all() as Array<
      Record<string, unknown>
    >;
    const items = rows.map((r) => ({
      ...r,
      items: JSON.parse(String(r.items_json || '[]')),
    }));
    res.json({ items });
  });

  router.post(
    '/stock/restock-drafts/generate',
    requireRoles('Admin', 'Dispatcher'),
    (req: AuthenticatedRequest, res) => {
      const lowItems = db
        .prepare(
          `SELECT * FROM stock_items WHERE (qty_on_hand - qty_reserved) <= reorder_level ORDER BY supplier_name ASC`,
        )
        .all() as Array<{
        id: number;
        sku: string;
        name: string;
        qty_on_hand: number;
        qty_reserved: number;
        reorder_level: number;
        unit_cost: number;
        supplier_name: string;
      }>;

      if (lowItems.length === 0) {
        res.status(400).json({ error: 'No low-stock items currently require restocking.' });
        return;
      }

      // Group by supplier
      const bySupplier = new Map<string, typeof lowItems>();
      for (const item of lowItems) {
        const sup = item.supplier_name || 'Primary ICT Supplier';
        const list = bySupplier.get(sup) || [];
        list.push(item);
        bySupplier.set(sup, list);
      }

      const createdDrafts: unknown[] = [];
      const now = new Date().toISOString();

      runInTransaction(() => {
        let idx = (db.prepare('SELECT COUNT(*) as cnt FROM restock_drafts').get() as { cnt: number }).cnt;
        for (const [supplier, supItems] of bySupplier.entries()) {
          idx++;
          const draftNumber = `PO-DRAFT-${String(100 + idx)}`;
          const lineItems = supItems.map((it) => {
            const targetQty = Math.max(it.reorder_level * 2 - (it.qty_on_hand - it.qty_reserved), 2);
            return {
              stock_item_id: it.id,
              sku: it.sku,
              name: it.name,
              current_qty: it.qty_on_hand,
              reorder_level: it.reorder_level,
              suggested_qty: targetQty,
              unit_cost: it.unit_cost,
            };
          });
          const totalCost = lineItems.reduce(
            (sum, li) => sum + li.suggested_qty * li.unit_cost,
            0,
          );
          const ins = db
            .prepare(
              `INSERT INTO restock_drafts (draft_number, supplier_name, status, items_json, total_estimated_cost, created_by, created_at)
               VALUES (?, ?, 'Draft', ?, ?, ?, ?)`,
            )
            .run(
              draftNumber,
              supplier,
              JSON.stringify(lineItems),
              Number(totalCost.toFixed(2)),
              req.user!.name,
              now,
            );
          createdDrafts.push({
            id: Number(ins.lastInsertRowid),
            draft_number: draftNumber,
            supplier_name: supplier,
            status: 'Draft',
            items: lineItems,
            total_estimated_cost: Number(totalCost.toFixed(2)),
            created_by: req.user!.name,
            created_at: now,
          });
        }
      });

      res.status(201).json({ items: createdDrafts });
    },
  );

  router.patch(
    '/stock/restock-drafts/:id',
    requireRoles('Admin', 'Dispatcher'),
    (req: AuthenticatedRequest, res) => {
      const id = Number(req.params.id);
      const nextStatus = String(req.body?.status || '');
      const draft = db.prepare('SELECT * FROM restock_drafts WHERE id = ?').get(id) as
        | {
            id: number;
            draft_number: string;
            status: string;
            items_json: string;
          }
        | undefined;

      if (!draft) {
        res.status(404).json({ error: 'Restock draft not found.' });
        return;
      }

      runInTransaction(() => {
        db.prepare('UPDATE restock_drafts SET status = ? WHERE id = ?').run(nextStatus, id);
        if (nextStatus === 'Received' && draft.status !== 'Received') {
          const items = JSON.parse(draft.items_json) as Array<{
            stock_item_id: number;
            suggested_qty: number;
          }>;
          const now = new Date().toISOString();
          for (const li of items) {
            db.prepare('UPDATE stock_items SET qty_on_hand = qty_on_hand + ? WHERE id = ?').run(
              li.suggested_qty,
              li.stock_item_id,
            );
            db.prepare(
              `INSERT INTO stock_movements (stock_item_id, movement_type, quantity, reference_type, reference_id, serial_batch_notes, performed_by, notes, created_at)
               VALUES (?, 'Stock In', ?, 'PO', ?, '', ?, 'Received from restock purchase draft', ?)`,
            ).run(li.stock_item_id, li.suggested_qty, draft.draft_number, req.user!.name, now);
          }
        }
      });
      broadcastEvent('stock:updated', { draftId: id });
      res.json({ ok: true });
    },
  );

  // ── Quotes & Invoices ──────────────────────────────────────────────────────
  router.get('/quotes', (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const sql =
      user.role === 'Client'
        ? `SELECT q.*, c.name as client_name, s.name as site_name
           FROM quotes q JOIN clients c ON c.id = q.client_id JOIN sites s ON s.id = q.site_id
           WHERE q.client_id = ? ORDER BY q.id DESC`
        : `SELECT q.*, c.name as client_name, s.name as site_name
           FROM quotes q JOIN clients c ON c.id = q.client_id JOIN sites s ON s.id = q.site_id
           ORDER BY q.id DESC`;
    const rows =
      user.role === 'Client' ? db.prepare(sql).all(user.client_id!) : db.prepare(sql).all();

    const withItems = (rows as Array<Record<string, unknown>>).map((q) => ({
      ...q,
      items: db.prepare('SELECT * FROM quote_items WHERE quote_id = ? ORDER BY id ASC').all(Number(q.id)),
    }));
    res.json({ items: withItems });
  });

  router.post('/quotes', requireRoles('Admin', 'Dispatcher'), (req: AuthenticatedRequest, res) => {
    const { client_id, site_id, title, discount_amount, tax_rate, payment_terms, valid_until, notes, items } =
      req.body || {};

    if (!client_id || !site_id || !title || !Array.isArray(items) || items.length === 0) {
      res.status(400).json({ error: 'Client, site, title, and at least one line item are required.' });
      return;
    }

    const parsedItems = (items as CommercialLineItem[]).map((it) => {
      const qty = Math.max(0.01, Number(it.quantity || 1));
      const price = Math.max(0, Number(it.unit_price || 0));
      return {
        stock_item_id: it.stock_item_id ? Number(it.stock_item_id) : null,
        item_type: it.item_type === 'Stock' ? 'Stock' : 'Service',
        description: String(it.description || '').trim(),
        quantity: qty,
        unit_price: price,
        line_total: Number((qty * price).toFixed(2)),
      };
    });

    const subtotal = Number(parsedItems.reduce((s, it) => s + it.line_total, 0).toFixed(2));
    const discount = Math.max(0, Number(discount_amount || 0));
    const rate = Math.max(0, Number(tax_rate ?? 16));
    const taxable = Math.max(0, subtotal - discount);
    const taxAmount = Number(((taxable * rate) / 100).toFixed(2));
    const totalAmount = Number((taxable + taxAmount).toFixed(2));
    const now = new Date().toISOString();

    const created = runInTransaction(() => {
      const cnt = (db.prepare('SELECT COUNT(*) as cnt FROM quotes').get() as { cnt: number }).cnt;
      const quoteNumber = `QT-2026-${101 + cnt}`;
      const ins = db
        .prepare(
          `INSERT INTO quotes (quote_number, client_id, site_id, title, status, discount_amount, tax_rate, subtotal, tax_amount, total_amount, payment_terms, valid_until, notes, converted_invoice_id, created_by, created_at)
           VALUES (?, ?, ?, ?, 'Draft', ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
        )
        .run(
          quoteNumber,
          Number(client_id),
          Number(site_id),
          String(title).trim(),
          discount,
          rate,
          subtotal,
          taxAmount,
          totalAmount,
          String(payment_terms || 'Net 15'),
          String(valid_until || new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10)),
          String(notes || ''),
          req.user!.name,
          now,
        );
      const qId = Number(ins.lastInsertRowid);
      const insItem = db.prepare(
        `INSERT INTO quote_items (quote_id, stock_item_id, item_type, description, quantity, unit_price, line_total)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const it of parsedItems) {
        insItem.run(
          qId,
          it.stock_item_id,
          it.item_type,
          it.description,
          it.quantity,
          it.unit_price,
          it.line_total,
        );
      }
      const qRow = db
        .prepare(
          `SELECT q.*, c.name as client_name, s.name as site_name
           FROM quotes q JOIN clients c ON c.id = q.client_id JOIN sites s ON s.id = q.site_id
           WHERE q.id = ?`,
        )
        .get(qId) as Record<string, unknown>;
      return {
        ...qRow,
        items: db.prepare('SELECT * FROM quote_items WHERE quote_id = ?').all(qId),
      };
    });

    res.status(201).json({ item: created });
  });

  router.patch('/quotes/:id/status', (req: AuthenticatedRequest, res) => {
    const id = Number(req.params.id);
    const nextStatus = String(req.body?.status || '');
    const quote = db.prepare('SELECT * FROM quotes WHERE id = ?').get(id) as
      | { id: number; client_id: number; status: string }
      | undefined;

    if (!quote) {
      res.status(404).json({ error: 'Quote not found.' });
      return;
    }

    if (req.user!.role === 'Client') {
      if (req.user!.client_id !== quote.client_id || !['Approved', 'Declined'].includes(nextStatus)) {
        res.status(403).json({ error: 'Clients can only approve or decline their own quotes.' });
        return;
      }
    } else if (!['Admin', 'Dispatcher'].includes(req.user!.role)) {
      res.status(403).json({ error: 'Permission denied.' });
      return;
    }

    db.prepare('UPDATE quotes SET status = ? WHERE id = ?').run(nextStatus, id);
    res.json({ ok: true });
  });

  router.post(
    '/quotes/:id/convert',
    requireRoles('Admin', 'Dispatcher'),
    (req: AuthenticatedRequest, res) => {
      const id = Number(req.params.id);
      try {
        const invoice = runInTransaction(() => {
          const quote = db.prepare('SELECT * FROM quotes WHERE id = ?').get(id) as
            | Record<string, unknown>
            | undefined;
          if (!quote) throw new Error('Quote not found.');
          if (quote.converted_invoice_id) {
            throw new Error('Quote has already been converted to an invoice.');
          }
          const qItems = db
            .prepare('SELECT * FROM quote_items WHERE quote_id = ? ORDER BY id ASC')
            .all(id) as unknown as CommercialLineItem[];

          const cnt = (db.prepare('SELECT COUNT(*) as cnt FROM invoices').get() as { cnt: number }).cnt;
          const invoiceNumber = `INV-2026-${201 + cnt}`;
          const now = new Date().toISOString();
          const dueDate = new Date(Date.now() + 15 * 86_400_000).toISOString().slice(0, 10);

          const insInv = db
            .prepare(
              `INSERT INTO invoices (invoice_number, quote_id, ticket_id, client_id, site_id, title, status, discount_amount, tax_rate, subtotal, tax_amount, total_amount, amount_paid, balance_due, payment_terms, due_date, notes, created_by, created_at)
               VALUES (?, ?, NULL, ?, ?, ?, 'Sent', ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
              invoiceNumber,
              id,
              Number(quote.client_id),
              Number(quote.site_id),
              String(quote.title),
              Number(quote.discount_amount),
              Number(quote.tax_rate),
              Number(quote.subtotal),
              Number(quote.tax_amount),
              Number(quote.total_amount),
              Number(quote.total_amount),
              String(quote.payment_terms),
              dueDate,
              String(quote.notes || ''),
              req.user!.name,
              now,
            );
          const invId = Number(insInv.lastInsertRowid);
          const insItem = db.prepare(
            `INSERT INTO invoice_items (invoice_id, stock_item_id, item_type, description, quantity, unit_price, line_total)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
          );
          for (const it of qItems) {
            insItem.run(
              invId,
              it.stock_item_id,
              it.item_type,
              it.description,
              it.quantity,
              it.unit_price,
              it.line_total,
            );
          }

          db.prepare(
            `UPDATE quotes SET status = 'Converted', converted_invoice_id = ? WHERE id = ?`,
          ).run(invId, id);

          return db.prepare('SELECT * FROM invoices WHERE id = ?').get(invId);
        });

        broadcastEvent('invoice:updated', { action: 'converted_from_quote', quoteId: id });
        res.status(201).json({ item: invoice });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Conversion failed' });
      }
    },
  );

  router.get('/invoices', (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const sql =
      user.role === 'Client'
        ? `SELECT i.*, c.name as client_name, c.email as client_email, c.tax_id as client_tax_id, c.billing_address as client_billing_address, s.name as site_name
           FROM invoices i JOIN clients c ON c.id = i.client_id JOIN sites s ON s.id = i.site_id
           WHERE i.client_id = ? ORDER BY i.id DESC`
        : `SELECT i.*, c.name as client_name, c.email as client_email, c.tax_id as client_tax_id, c.billing_address as client_billing_address, s.name as site_name
           FROM invoices i JOIN clients c ON c.id = i.client_id JOIN sites s ON s.id = i.site_id
           ORDER BY i.id DESC`;
    const rows =
      user.role === 'Client' ? db.prepare(sql).all(user.client_id!) : db.prepare(sql).all();

    const hydrated = (rows as Array<Record<string, unknown>>).map((inv) => ({
      ...inv,
      items: db
        .prepare('SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY id ASC')
        .all(Number(inv.id)),
      payments: db
        .prepare('SELECT * FROM payments WHERE invoice_id = ? ORDER BY id DESC')
        .all(Number(inv.id)),
    }));
    res.json({ items: hydrated });
  });

  router.post('/invoices', requireRoles('Admin', 'Dispatcher'), (req: AuthenticatedRequest, res) => {
    const { client_id, site_id, ticket_id, title, discount_amount, tax_rate, payment_terms, due_date, notes, items, status } =
      req.body || {};

    if (!client_id || !site_id || !title || !Array.isArray(items) || items.length === 0) {
      res.status(400).json({ error: 'Client, site, title, and line items are required.' });
      return;
    }

    const parsedItems = (items as CommercialLineItem[]).map((it) => {
      const qty = Math.max(0.01, Number(it.quantity || 1));
      const price = Math.max(0, Number(it.unit_price || 0));
      return {
        stock_item_id: it.stock_item_id ? Number(it.stock_item_id) : null,
        item_type: it.item_type === 'Stock' ? 'Stock' : 'Service',
        description: String(it.description || '').trim(),
        quantity: qty,
        unit_price: price,
        line_total: Number((qty * price).toFixed(2)),
      };
    });

    const subtotal = Number(parsedItems.reduce((s, it) => s + it.line_total, 0).toFixed(2));
    const discount = Math.max(0, Number(discount_amount || 0));
    const rate = Math.max(0, Number(tax_rate ?? 16));
    const taxable = Math.max(0, subtotal - discount);
    const taxAmount = Number(((taxable * rate) / 100).toFixed(2));
    const totalAmount = Number((taxable + taxAmount).toFixed(2));
    const now = new Date().toISOString();

    const created = runInTransaction(() => {
      const cnt = (db.prepare('SELECT COUNT(*) as cnt FROM invoices').get() as { cnt: number }).cnt;
      const invoiceNumber = `INV-2026-${201 + cnt}`;
      const ins = db
        .prepare(
          `INSERT INTO invoices (invoice_number, quote_id, ticket_id, client_id, site_id, title, status, discount_amount, tax_rate, subtotal, tax_amount, total_amount, amount_paid, balance_due, payment_terms, due_date, notes, created_by, created_at)
           VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          invoiceNumber,
          ticket_id ? Number(ticket_id) : null,
          Number(client_id),
          Number(site_id),
          String(title).trim(),
          status === 'Draft' ? 'Draft' : 'Sent',
          discount,
          rate,
          subtotal,
          taxAmount,
          totalAmount,
          totalAmount,
          String(payment_terms || 'Net 15'),
          String(due_date || new Date(Date.now() + 15 * 86_400_000).toISOString().slice(0, 10)),
          String(notes || ''),
          req.user!.name,
          now,
        );
      const invId = Number(ins.lastInsertRowid);
      const insItem = db.prepare(
        `INSERT INTO invoice_items (invoice_id, stock_item_id, item_type, description, quantity, unit_price, line_total)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const it of parsedItems) {
        insItem.run(
          invId,
          it.stock_item_id,
          it.item_type,
          it.description,
          it.quantity,
          it.unit_price,
          it.line_total,
        );
      }
      return db.prepare('SELECT * FROM invoices WHERE id = ?').get(invId);
    });

    broadcastEvent('invoice:updated', { action: 'created' }, Number(client_id));
    res.status(201).json({ item: created });
  });

  // ── Payments ───────────────────────────────────────────────────────────────
  router.get('/payments', (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const sql =
      user.role === 'Client'
        ? `SELECT p.*, i.invoice_number, c.name as client_name
           FROM payments p
           JOIN invoices i ON i.id = p.invoice_id
           JOIN clients c ON c.id = p.client_id
           WHERE p.client_id = ? ORDER BY p.id DESC`
        : `SELECT p.*, i.invoice_number, c.name as client_name
           FROM payments p
           JOIN invoices i ON i.id = p.invoice_id
           JOIN clients c ON c.id = p.client_id
           ORDER BY p.id DESC`;
    const items =
      user.role === 'Client' ? db.prepare(sql).all(user.client_id!) : db.prepare(sql).all();
    res.json({ items });
  });

  router.post(
    '/payments',
    requireRoles('Admin', 'Dispatcher'),
    (req: AuthenticatedRequest, res) => {
      const { invoice_id, method, reference, amount, payment_date, notes } = req.body || {};
      if (!invoice_id || !method || !reference || !amount) {
        res.status(400).json({ error: 'Invoice, method, reference, and amount are required.' });
        return;
      }
      try {
        const result = recordPaymentAndUpdateInvoice({
          invoiceId: Number(invoice_id),
          method,
          reference: String(reference),
          amount: Number(amount),
          paymentDate: payment_date ? String(payment_date) : undefined,
          notes: notes ? String(notes) : '',
          recordedBy: req.user!.name,
        });
        res.status(201).json(result);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Payment error' });
      }
    },
  );

  router.post('/payments/initiate', (req: AuthenticatedRequest, res) => {
    const invoiceId = Number(req.body?.invoice_id);
    const channel = String(req.body?.channel || 'Mobile Money');
    const inv = db.prepare('SELECT client_id FROM invoices WHERE id = ?').get(invoiceId) as
      | { client_id: number }
      | undefined;
    if (!inv) {
      res.status(404).json({ error: 'Invoice not found.' });
      return;
    }
    if (req.user!.role === 'Client' && req.user!.client_id !== inv.client_id) {
      res.status(403).json({ error: 'Cannot initiate payment for another client.' });
      return;
    }
    try {
      const session = createGatewayPaymentSession(invoiceId, channel);
      res.json({ session });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to initiate' });
    }
  });

  // ── Tickets, Jobcards, Parts & Timeline ────────────────────────────────────
  router.get('/tickets', (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    let sql = `
      SELECT t.*,
        c.name as client_name, c.email as client_email,
        s.name as site_name, s.address as site_address,
        a.name as asset_name, a.serial_number as asset_serial,
        u.name as assigned_tech_name,
        j.id as jobcard_id, j.jobcard_number
      FROM tickets t
      JOIN clients c ON c.id = t.client_id
      JOIN sites s ON s.id = t.site_id
      LEFT JOIN assets a ON a.id = t.asset_id
      LEFT JOIN users u ON u.id = t.assigned_tech_id
      LEFT JOIN jobcards j ON j.ticket_id = t.id
    `;
    const conditions: string[] = [];
    const params: (string | number)[] = [];

    if (user.role === 'Client') {
      conditions.push('t.client_id = ?');
      params.push(user.client_id!);
    } else if (req.query.mine === 'true' && user.role === 'Technician') {
      conditions.push('t.assigned_tech_id = ?');
      params.push(user.id);
    }

    if (req.query.status && req.query.status !== 'All') {
      conditions.push('t.status = ?');
      params.push(String(req.query.status));
    }

    if (conditions.length > 0) {
      sql += ' WHERE ' + conditions.join(' AND ');
    }
    sql += ' ORDER BY t.id DESC';

    const rows = db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
    const items = rows.map((r) => ({
      ...r,
      is_overdue: computeTicketOverdue(String(r.status), String(r.sla_cutoff_at)),
    }));
    res.json({ items });
  });

  router.get('/tickets/:id', (req: AuthenticatedRequest, res) => {
    const id = Number(req.params.id);
    const ticket = db
      .prepare(
        `SELECT t.*,
          c.name as client_name, c.email as client_email, c.contact_person as client_contact,
          s.name as site_name, s.address as site_address,
          a.name as asset_name, a.serial_number as asset_serial,
          u.name as assigned_tech_name
         FROM tickets t
         JOIN clients c ON c.id = t.client_id
         JOIN sites s ON s.id = t.site_id
         LEFT JOIN assets a ON a.id = t.asset_id
         LEFT JOIN users u ON u.id = t.assigned_tech_id
         WHERE t.id = ?`,
      )
      .get(id) as Record<string, unknown> | undefined;

    if (!ticket) {
      res.status(404).json({ error: 'Ticket not found.' });
      return;
    }
    if (req.user!.role === 'Client' && req.user!.client_id !== Number(ticket.client_id)) {
      res.status(403).json({ error: 'Access denied to this ticket.' });
      return;
    }

    const jcRow = db
      .prepare(
        `SELECT j.*, u.name as technician_name
         FROM jobcards j
         LEFT JOIN users u ON u.id = j.technician_id
         WHERE j.ticket_id = ?`,
      )
      .get(id) as Record<string, unknown> | undefined;

    const timeline = db
      .prepare('SELECT * FROM ticket_timeline WHERE ticket_id = ? ORDER BY id DESC')
      .all(id);
    const notifications = db
      .prepare('SELECT * FROM notification_logs WHERE ticket_id = ? ORDER BY id DESC')
      .all(id);

    const messagesSql =
      req.user!.role === 'Client'
        ? `SELECT * FROM ticket_messages WHERE ticket_id = ? AND is_internal = 0 AND direction != 'internal_note' ORDER BY id ASC`
        : `SELECT * FROM ticket_messages WHERE ticket_id = ? ORDER BY id ASC`;
    const rawMessages = db.prepare(messagesSql).all(id) as Array<Record<string, unknown>>;
    const messages = rawMessages.map(hydrateTicketMessage);

    const codeLabel = String(ticket.ticket_code || ticket.ticket_number);
    res.json({
      ticket: {
        ...ticket,
        reply_to_address: buildReplyToAddress(codeLabel),
        is_overdue: computeTicketOverdue(String(ticket.status), String(ticket.sla_cutoff_at)),
      },
      jobcard: hydrateJobcard(jcRow),
      timeline,
      notifications,
      messages,
    });
  });

  router.get('/tickets/:id/attachments/:fileKey', (req: AuthenticatedRequest, res) => {
    const ticketId = Number(req.params.id);
    const fileKey = String(req.params.fileKey || '');
    const ticket = db
      .prepare('SELECT id, client_id FROM tickets WHERE id = ?')
      .get(ticketId) as { id: number; client_id: number } | undefined;

    if (!ticket) {
      res.status(404).json({ error: 'Ticket not found.' });
      return;
    }
    if (req.user!.role === 'Client' && req.user!.client_id !== ticket.client_id) {
      res.status(403).json({ error: 'Access denied to this attachment.' });
      return;
    }

    const msgSql =
      req.user!.role === 'Client'
        ? `SELECT attachments_json FROM ticket_messages WHERE ticket_id = ? AND is_internal = 0 AND direction != 'internal_note'`
        : 'SELECT attachments_json FROM ticket_messages WHERE ticket_id = ?';
    const msgRows = db.prepare(msgSql).all(ticketId) as Array<{ attachments_json: string }>;

    let matchedAttachment: TicketMessageAttachment | undefined;
    for (const r of msgRows) {
      try {
        const list = JSON.parse(r.attachments_json || '[]') as TicketMessageAttachment[];
        matchedAttachment = list.find((a) => a.storage_key === fileKey);
        if (matchedAttachment) break;
      } catch {
        // Ignore malformed JSON row
      }
    }

    if (!matchedAttachment) {
      res.status(404).json({ error: 'Attachment not found on this ticket.' });
      return;
    }

    const resolvedPath = resolveStoredAttachmentPath(fileKey);
    if (!resolvedPath) {
      res.status(404).json({ error: 'Attachment file unavailable.' });
      return;
    }

    const safeDownloadName = (matchedAttachment.name || 'attachment').replace(/["\r\n]/g, '_');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Type', matchedAttachment.contentType || 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${safeDownloadName}"`);
    res.sendFile(resolvedPath);
  });

  router.post('/tickets', async (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const {
      client_id,
      site_id,
      asset_id,
      amc_contract_id,
      title,
      description,
      category,
      priority,
      assigned_tech_id,
      sla_cutoff_at,
      create_jobcard,
      scheduled_start,
      scheduled_end,
    } = req.body || {};

    const effectiveClientId = user.role === 'Client' ? user.client_id! : Number(client_id);
    if (!effectiveClientId || !site_id || !title) {
      res.status(400).json({ error: 'Client, site, and ticket title are required.' });
      return;
    }

    const client = db.prepare('SELECT * FROM clients WHERE id = ?').get(effectiveClientId) as
      | { id: number; name: string; contact_person: string; email: string }
      | undefined;
    if (!client) {
      res.status(404).json({ error: 'Client not found.' });
      return;
    }

    const effectivePriority = String(priority || 'Medium');
    const cutoffIso = sla_cutoff_at
      ? new Date(String(sla_cutoff_at)).toISOString()
      : defaultCutoffFromPriority(effectivePriority);
    const techId =
      user.role === 'Client' ? null : assigned_tech_id ? Number(assigned_tech_id) : null;
    const initialStatus = techId ? 'Assigned' : 'New';
    const now = new Date().toISOString();
    const helpdeskDomain = getHelpdeskDomain();

    const requesterEmail =
      user.role === 'Client'
        ? user.email.toLowerCase()
        : String(req.body?.requester_email || client.email || '')
            .trim()
            .toLowerCase();

    const created = runInTransaction(() => {
      const ticketCode = getNextTicketCode();
      const initialMsgId = `<ticket-${ticketCode.toLowerCase()}-${crypto.randomBytes(4).toString('hex')}@${helpdeskDomain}>`;

      const ins = db
        .prepare(
          `INSERT INTO tickets (ticket_number, ticket_code, requester_email, external_message_id, client_id, site_id, asset_id, amc_contract_id, title, description, category, priority, status, assigned_tech_id, sla_cutoff_at, sla_warning_sent, sla_breach_sent, created_by, created_at, updated_at, completed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, NULL)`,
        )
        .run(
          ticketCode,
          ticketCode,
          requesterEmail,
          initialMsgId,
          effectiveClientId,
          Number(site_id),
          asset_id ? Number(asset_id) : null,
          amc_contract_id ? Number(amc_contract_id) : null,
          String(title).trim(),
          String(description || '').trim(),
          String(category || 'Support'),
          effectivePriority,
          initialStatus,
          techId,
          cutoffIso,
          user.name,
          now,
          now,
        );

      const ticketId = Number(ins.lastInsertRowid);
      const replyToAddr = buildReplyToAddress(ticketCode);
      const cleanDesc = String(description || title).trim();

      db.prepare(
        `INSERT INTO ticket_messages (ticket_id, direction, is_internal, sender_email, sender_name, subject, body_text, stripped_reply_text, message_id_header, in_reply_to_header, attachments_json, created_at)
         VALUES (?, ?, 0, ?, ?, ?, ?, ?, ?, '', '[]', ?)`,
      ).run(
        ticketId,
        user.role === 'Client' ? 'inbound' : 'outbound',
        user.role === 'Client' ? user.email : replyToAddr,
        user.name,
        `[${ticketCode}] ${String(title).trim()}`,
        cleanDesc,
        cleanDesc,
        initialMsgId,
        now,
      );

      db.prepare(
        `INSERT INTO ticket_timeline (ticket_id, actor_name, actor_role, event_type, summary, created_at)
         VALUES (?, ?, ?, 'TICKET_CREATED', ?, ?)`,
      ).run(
        ticketId,
        user.name,
        user.role,
        `Ticket ${ticketCode} logged (${effectivePriority} priority, SLA cutoff ${cutoffIso}).`,
        now,
      );

      let jobcardNumber: string | null = null;
      if (create_jobcard || techId) {
        const jcCnt = (db.prepare('SELECT COUNT(*) as cnt FROM jobcards').get() as { cnt: number }).cnt;
        jobcardNumber = `JC-2026-${String(jcCnt + 1).padStart(3, '0')}`;
        const startIso = scheduled_start
          ? new Date(String(scheduled_start)).toISOString()
          : new Date(Date.now() + 30 * 60_000).toISOString();
        const endIso = scheduled_end
          ? new Date(String(scheduled_end)).toISOString()
          : cutoffIso;

        db.prepare(
          `INSERT INTO jobcards (jobcard_number, ticket_id, technician_id, scheduled_start, scheduled_end, cutoff_at, status, checklist_json, diagnosis, work_summary, technician_notes, photos_json, hours_logged, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 'Scheduled', ?, '', '', '', '[]', 0, ?, ?)`,
        ).run(
          jobcardNumber,
          ticketId,
          techId,
          startIso,
          endIso,
          cutoffIso,
          JSON.stringify([
            { id: 'chk-1', label: 'Site check-in & safety verification', done: false },
            { id: 'chk-2', label: 'Hardware/link diagnostics & root cause check', done: false },
            { id: 'chk-3', label: 'Remediation testing & client sign-off', done: false },
          ]),
          now,
          now,
        );
      }

      return { ticketId, ticketNumber: ticketCode, ticketCode, jobcardNumber, initialMsgId };
    });

    const replyToAddr = buildReplyToAddress(created.ticketCode);
    const ackMsgId = `<${created.ticketCode.toLowerCase()}-notify-${Date.now()}@${helpdeskDomain}>`;
    const ackSubject = `[${created.ticketCode}] ${created.jobcardNumber ? 'Jobcard Scheduled' : 'Ticket Logged'} — ${title}`;
    const ackBody = `Ticket ${created.ticketCode} (${title}) has been logged for ${client.name}. SLA Cutoff Deadline: ${cutoffIso}.${created.jobcardNumber ? ` Linked Jobcard: ${created.jobcardNumber}.` : ''} Reply directly to ${replyToAddr} to update this thread.`;

    const ackSendResult = await dispatchTicketNotification({
      ticketId: created.ticketId,
      ticketCode: created.ticketCode,
      clientId: effectiveClientId,
      recipientEmail: requesterEmail,
      recipientName: client.contact_person || client.name,
      eventType: created.jobcardNumber ? 'JOBCARD_SCHEDULED' : 'TICKET_CREATED',
      subject: ackSubject,
      bodyText: ackBody,
      replyTo: replyToAddr,
      messageId: ackMsgId,
      inReplyTo: created.initialMsgId,
      references: [created.initialMsgId],
    });

    db.prepare(
      `INSERT INTO ticket_messages (ticket_id, direction, is_internal, sender_email, sender_name, subject, body_text, stripped_reply_text, message_id_header, in_reply_to_header, attachments_json, created_at)
       VALUES (?, 'outbound', 0, ?, 'FieldGrid Support Desk', ?, ?, ?, ?, ?, '[]', ?)`,
    ).run(
      created.ticketId,
      replyToAddr,
      ackSubject,
      ackBody,
      ackBody,
      ackSendResult.message_id_header,
      created.initialMsgId,
      new Date().toISOString(),
    );

    broadcastEvent('ticket:updated', { ticketId: created.ticketId, action: 'created' }, effectiveClientId);
    res.status(201).json({
      id: created.ticketId,
      ticket_number: created.ticketNumber,
      ticket_code: created.ticketCode,
    });
  });

  router.post('/tickets/:id/messages', async (req: AuthenticatedRequest, res) => {
    const ticketId = Number(req.params.id);
    const user = req.user!;
    const rawBody = String(req.body?.body_text || '').trim();
    const requestedInternal =
      Boolean(req.body?.is_internal) || req.body?.direction === 'internal_note';
    const customSubject = String(req.body?.subject || '').trim();

    if (!rawBody) {
      res.status(400).json({ error: 'Message text is required.' });
      return;
    }

    const ticket = db
      .prepare(
        `SELECT t.*, c.email as client_email, c.contact_person as client_contact, c.name as client_name
         FROM tickets t JOIN clients c ON c.id = t.client_id WHERE t.id = ?`,
      )
      .get(ticketId) as
      | {
          id: number;
          ticket_number: string;
          ticket_code: string | null;
          requester_email: string;
          client_id: number;
          title: string;
          status: string;
          assigned_tech_id: number | null;
          client_email: string;
          client_contact: string;
          client_name: string;
        }
      | undefined;

    if (!ticket) {
      res.status(404).json({ error: 'Ticket not found.' });
      return;
    }

    if (user.role === 'Client' && user.client_id !== ticket.client_id) {
      res.status(403).json({ error: 'Access denied to this ticket.' });
      return;
    }

    const isInternal = user.role === 'Client' ? false : requestedInternal;
    const direction: 'inbound' | 'outbound' | 'internal_note' = isInternal
      ? 'internal_note'
      : user.role === 'Client'
        ? 'inbound'
        : 'outbound';
    const codeLabel = ticket.ticket_code || ticket.ticket_number;
    const helpdeskDomain = getHelpdeskDomain();
    const replyToAddr = buildReplyToAddress(codeLabel);
    const now = new Date().toISOString();
    const threadHeaders = getTicketThreadHeaders(ticketId);
    const newMsgId = `<msg-${ticketId}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}@${helpdeskDomain}>`;
    const subjectLine =
      customSubject && customSubject.includes(codeLabel)
        ? customSubject
        : `Re: ${ticket.title} [${codeLabel}]`;

    const saved = runInTransaction(() => {
      const ins = db
        .prepare(
          `INSERT INTO ticket_messages (ticket_id, direction, is_internal, sender_email, sender_name, subject, body_text, stripped_reply_text, message_id_header, in_reply_to_header, attachments_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?)`,
        )
        .run(
          ticketId,
          direction,
          isInternal ? 1 : 0,
          user.role === 'Client' ? user.email : isInternal ? user.email : replyToAddr,
          user.name,
          isInternal ? `[Internal Note] [${codeLabel}] ${ticket.title}` : subjectLine,
          rawBody,
          rawBody,
          newMsgId,
          threadHeaders.inReplyTo || '',
          now,
        );

      db.prepare('UPDATE tickets SET updated_at = ? WHERE id = ?').run(now, ticketId);

      db.prepare(
        `INSERT INTO ticket_timeline (ticket_id, actor_name, actor_role, event_type, summary, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(
        ticketId,
        user.name,
        user.role,
        isInternal ? 'INTERNAL_NOTE' : direction === 'inbound' ? 'CLIENT_REPLY' : 'AGENT_REPLY',
        isInternal
          ? `Internal note added: "${rawBody.slice(0, 160)}"`
          : `${user.name} sent reply: "${rawBody.slice(0, 160)}"`,
        now,
      );

      const row = db
        .prepare('SELECT * FROM ticket_messages WHERE id = ?')
        .get(Number(ins.lastInsertRowid)) as Record<string, unknown>;
      return hydrateTicketMessage(row);
    });

    if (!isInternal) {
      if (user.role === 'Client') {
        if (ticket.assigned_tech_id) {
          const tech = db
            .prepare('SELECT name, email FROM users WHERE id = ? AND active = 1')
            .get(ticket.assigned_tech_id) as { name: string; email: string } | undefined;
          if (tech) {
            await dispatchTicketNotification({
              ticketId,
              ticketCode: codeLabel,
              clientId: ticket.client_id,
              recipientEmail: tech.email,
              recipientName: tech.name,
              eventType: 'TICKET_REPLY_RECEIVED',
              subject: subjectLine,
              bodyText: `${user.name} added a portal reply on [${codeLabel}]:\n\n${rawBody}`,
              replyTo: replyToAddr,
              messageId: newMsgId,
              inReplyTo: threadHeaders.inReplyTo,
              references: threadHeaders.references,
            });
          }
        }
      } else {
        await dispatchTicketNotification({
          ticketId,
          ticketCode: codeLabel,
          clientId: ticket.client_id,
          recipientEmail: ticket.requester_email || ticket.client_email,
          recipientName: ticket.client_contact || ticket.client_name,
          eventType: 'TICKET_AGENT_REPLY',
          subject: subjectLine,
          bodyText: `${rawBody}\n\n— ${user.name}, FieldGrid Support\nReply directly to ${replyToAddr} to continue this thread.`,
          replyTo: replyToAddr,
          messageId: newMsgId,
          inReplyTo: threadHeaders.inReplyTo,
          references: threadHeaders.references,
        });
      }
    }

    broadcastEvent('ticket:updated', { ticketId, reason: 'message_added' }, ticket.client_id);
    res.status(201).json({ item: saved });
  });

  router.patch(
    '/tickets/:id',
    requireRoles('Admin', 'Dispatcher', 'Technician'),
    async (req: AuthenticatedRequest, res) => {
      const id = Number(req.params.id);
      const existing = db
        .prepare(
          `SELECT t.*, c.email as client_email, c.contact_person as client_contact, c.name as client_name
           FROM tickets t JOIN clients c ON c.id = t.client_id WHERE t.id = ?`,
        )
        .get(id) as
        | {
            id: number;
            ticket_number: string;
            ticket_code: string | null;
            requester_email: string;
            client_id: number;
            title: string;
            status: string;
            priority: string;
            assigned_tech_id: number | null;
            sla_cutoff_at: string;
            client_email: string;
            client_contact: string;
            client_name: string;
          }
        | undefined;

      if (!existing) {
        res.status(404).json({ error: 'Ticket not found.' });
        return;
      }

      const { status, priority, assigned_tech_id, sla_cutoff_at } = req.body || {};
      const nextStatus = status || existing.status;
      const nextPriority = priority || existing.priority;
      const nextTechId =
        assigned_tech_id !== undefined
          ? assigned_tech_id
            ? Number(assigned_tech_id)
            : null
          : existing.assigned_tech_id;
      const nextCutoff = sla_cutoff_at
        ? new Date(String(sla_cutoff_at)).toISOString()
        : existing.sla_cutoff_at;
      const now = new Date().toISOString();
      const completedAt = nextStatus === 'Completed' || nextStatus === 'Closed' ? now : null;
      const codeLabel = existing.ticket_code || existing.ticket_number;
      const helpdeskDomain = getHelpdeskDomain();
      const replyToAddr = buildReplyToAddress(codeLabel);
      const threadHeaders = getTicketThreadHeaders(id);
      const statusMsgId = `<status-${id}-${Date.now()}@${helpdeskDomain}>`;
      const linkedJc = db
        .prepare('SELECT work_summary, hours_logged FROM jobcards WHERE ticket_id = ?')
        .get(id) as { work_summary?: string; hours_logged?: number } | undefined;
      const isTicketCompletion = nextStatus === 'Completed' || nextStatus === 'Closed';
      const statusSubject = isTicketCompletion
        ? `[${codeLabel}] Ticket ${nextStatus} — ${existing.title}`
        : `[${codeLabel}] Status Updated: ${nextStatus} — ${existing.title}`;
      const statusBody = isTicketCompletion
        ? `Ticket ${codeLabel} (${existing.title}) has been marked '${nextStatus}' at ${now}. Work summary: ${linkedJc?.work_summary?.trim() || 'Service resolved and verified.'}${linkedJc?.hours_logged ? ` Hours logged: ${linkedJc.hours_logged}.` : ''} Reply directly to ${replyToAddr} if further assistance is needed.`
        : `Ticket ${codeLabel} (${existing.title}) is now '${nextStatus}'. Priority: ${nextPriority}. SLA Cutoff: ${nextCutoff}. Reply directly to ${replyToAddr} to update this thread.`;

      runInTransaction(() => {
        db.prepare(
          `UPDATE tickets
           SET status = ?, priority = ?, assigned_tech_id = ?, sla_cutoff_at = ?, updated_at = ?, completed_at = COALESCE(?, completed_at)
           WHERE id = ?`,
        ).run(nextStatus, nextPriority, nextTechId, nextCutoff, now, completedAt, id);

        // Ensure linked jobcard reflects technician/cutoff/status changes
        const jc = db.prepare('SELECT id FROM jobcards WHERE ticket_id = ?').get(id) as
          | { id: number }
          | undefined;
        if (jc) {
          const jcStatus =
            nextStatus === 'Assigned'
              ? 'Scheduled'
              : nextStatus === 'New'
                ? 'Scheduled'
                : nextStatus;
          db.prepare(
            `UPDATE jobcards SET technician_id = ?, cutoff_at = ?, status = ?, updated_at = ? WHERE id = ?`,
          ).run(nextTechId, nextCutoff, jcStatus, now, jc.id);
        } else if (nextTechId) {
          const jcCnt = (db.prepare('SELECT COUNT(*) as cnt FROM jobcards').get() as { cnt: number }).cnt;
          const jcNum = `JC-2026-${String(jcCnt + 1).padStart(3, '0')}`;
          db.prepare(
            `INSERT INTO jobcards (jobcard_number, ticket_id, technician_id, scheduled_start, scheduled_end, cutoff_at, status, checklist_json, photos_json, hours_logged, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, 'Scheduled', ?, '[]', 0, ?, ?)`,
          ).run(
            jcNum,
            id,
            nextTechId,
            now,
            nextCutoff,
            nextCutoff,
            JSON.stringify([
              { id: 'chk-1', label: 'Site check-in & safety verification', done: false },
              { id: 'chk-2', label: 'Hardware diagnostics & repair', done: false },
              { id: 'chk-3', label: 'Verification & client sign-off', done: false },
            ]),
            now,
            now,
          );
        }

        db.prepare(
          `INSERT INTO ticket_timeline (ticket_id, actor_name, actor_role, event_type, summary, created_at)
           VALUES (?, ?, ?, 'TICKET_UPDATED', ?, ?)`,
        ).run(
          id,
          req.user!.name,
          req.user!.role,
          `Status: ${nextStatus} | Priority: ${nextPriority} | Cutoff: ${nextCutoff}`,
          now,
        );

        db.prepare(
          `INSERT INTO ticket_messages (ticket_id, direction, is_internal, sender_email, sender_name, subject, body_text, stripped_reply_text, message_id_header, in_reply_to_header, attachments_json, created_at)
           VALUES (?, 'outbound', 0, ?, ?, ?, ?, ?, ?, ?, '[]', ?)`,
        ).run(
          id,
          replyToAddr,
          `${req.user!.name} (Status Update)`,
          statusSubject,
          statusBody,
          statusBody,
          statusMsgId,
          threadHeaders.inReplyTo || '',
          now,
        );
      });

      const eventType =
        nextStatus === 'Completed' ? 'TICKET_COMPLETED' : 'TICKET_STATUS_UPDATED';
      await dispatchTicketNotification({
        ticketId: id,
        ticketCode: codeLabel,
        clientId: existing.client_id,
        recipientEmail: existing.requester_email || existing.client_email,
        recipientName: existing.client_contact || existing.client_name,
        eventType,
        subject: statusSubject,
        bodyText: statusBody,
        replyTo: replyToAddr,
        messageId: statusMsgId,
        inReplyTo: threadHeaders.inReplyTo,
        references: threadHeaders.references,
      });

      broadcastEvent('ticket:updated', { ticketId: id }, existing.client_id);
      res.json({ ok: true });
    },
  );

  // ── Jobcards ───────────────────────────────────────────────────────────────
  router.get('/jobcards', (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    let sql = `
      SELECT j.*,
        t.ticket_number, t.title as ticket_title, t.priority as ticket_priority, t.client_id,
        c.name as client_name, s.name as site_name, s.address as site_address,
        a.name as asset_name, u.name as technician_name
      FROM jobcards j
      JOIN tickets t ON t.id = j.ticket_id
      JOIN clients c ON c.id = t.client_id
      JOIN sites s ON s.id = t.site_id
      LEFT JOIN assets a ON a.id = t.asset_id
      LEFT JOIN users u ON u.id = j.technician_id
    `;
    const params: (string | number)[] = [];
    if (user.role === 'Client') {
      sql += ' WHERE t.client_id = ?';
      params.push(user.client_id!);
    } else if (user.role === 'Technician' && req.query.mine === 'true') {
      sql += ' WHERE j.technician_id = ?';
      params.push(user.id);
    }
    sql += ' ORDER BY j.id DESC';
    const rows = db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
    res.json({ items: rows.map((r) => hydrateJobcard(r)) });
  });

  router.patch(
    '/jobcards/:id',
    requireRoles('Admin', 'Dispatcher', 'Technician'),
    async (req: AuthenticatedRequest, res) => {
      const id = Number(req.params.id);
      const jc = db
        .prepare(
          `SELECT j.*, t.id as ticket_id, t.ticket_number, t.ticket_code, t.requester_email, t.title as ticket_title, t.client_id, t.amc_contract_id,
             c.email as client_email, c.contact_person as client_contact, c.name as client_name
           FROM jobcards j
           JOIN tickets t ON t.id = j.ticket_id
           JOIN clients c ON c.id = t.client_id
           WHERE j.id = ?`,
        )
        .get(id) as
        | {
            id: number;
            jobcard_number: string;
            ticket_id: number;
            ticket_number: string;
            ticket_code: string | null;
            requester_email: string;
            ticket_title: string;
            client_id: number;
            amc_contract_id: number | null;
            client_email: string;
            client_contact: string;
            client_name: string;
            status: string;
            technician_id: number | null;
            checklist_json: string;
            diagnosis: string;
            work_summary: string;
            technician_notes: string;
            photos_json: string;
            hours_logged: number;
            client_signoff_name: string | null;
            client_signoff_at: string | null;
            cutoff_at: string;
          }
        | undefined;

      if (!jc) {
        res.status(404).json({ error: 'Jobcard not found.' });
        return;
      }

      const {
        status,
        technician_id,
        checklist,
        diagnosis,
        work_summary,
        technician_notes,
        photos,
        hours_logged,
        client_signoff_name,
        cutoff_at,
      } = req.body || {};

      const now = new Date().toISOString();
      const nextStatus = status || jc.status;
      const nextChecklist = checklist ? JSON.stringify(checklist) : jc.checklist_json;
      const nextPhotos = photos ? JSON.stringify(photos) : jc.photos_json;
      const nextSignoffName =
        client_signoff_name !== undefined ? client_signoff_name : jc.client_signoff_name;
      const nextSignoffAt =
        client_signoff_name && !jc.client_signoff_at ? now : jc.client_signoff_at;
      const nextHours =
        hours_logged !== undefined ? Number(hours_logged) : Number(jc.hours_logged || 0);
      const nextCutoff = cutoff_at ? new Date(String(cutoff_at)).toISOString() : jc.cutoff_at;
      const nextTechId =
        technician_id !== undefined
          ? technician_id
            ? Number(technician_id)
            : null
          : jc.technician_id;

      runInTransaction(() => {
        db.prepare(
          `UPDATE jobcards
           SET status = ?, technician_id = ?, checklist_json = ?, diagnosis = ?, work_summary = ?, technician_notes = ?, photos_json = ?, hours_logged = ?, client_signoff_name = ?, client_signoff_at = ?, cutoff_at = ?, updated_at = ?
           WHERE id = ?`,
        ).run(
          nextStatus,
          nextTechId,
          nextChecklist,
          diagnosis !== undefined ? String(diagnosis) : jc.diagnosis,
          work_summary !== undefined ? String(work_summary) : jc.work_summary,
          technician_notes !== undefined ? String(technician_notes) : jc.technician_notes,
          nextPhotos,
          nextHours,
          nextSignoffName,
          nextSignoffAt,
          nextCutoff,
          now,
          id,
        );

        const mappedTicketStatus =
          nextStatus === 'Scheduled' ? 'Assigned' : nextStatus;
        const completedAt =
          nextStatus === 'Completed' || nextStatus === 'Closed' ? now : null;

        db.prepare(
          `UPDATE tickets
           SET status = ?, assigned_tech_id = ?, sla_cutoff_at = ?, updated_at = ?, completed_at = COALESCE(?, completed_at)
           WHERE id = ?`,
        ).run(mappedTicketStatus, nextTechId, nextCutoff, now, completedAt, jc.ticket_id);

        // If completing for the first time and linked to AMC contract, increment AMC hours & visits
        if (
          nextStatus === 'Completed' &&
          jc.status !== 'Completed' &&
          jc.amc_contract_id
        ) {
          db.prepare(
            `UPDATE amc_contracts
             SET used_hours = used_hours + ?, used_visits = used_visits + 1
             WHERE id = ?`,
          ).run(Math.max(0.5, nextHours), jc.amc_contract_id);
        }

        db.prepare(
          `INSERT INTO ticket_timeline (ticket_id, actor_name, actor_role, event_type, summary, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        ).run(
          jc.ticket_id,
          req.user!.name,
          req.user!.role,
          nextStatus === 'Completed' ? 'TICKET_COMPLETED' : 'JOBCARD_PROGRESS',
          `Jobcard ${jc.jobcard_number} updated (${nextStatus})${nextSignoffName ? ` — Signed off by ${nextSignoffName}` : ''}.`,
          now,
        );
      });

      const isCompletion = nextStatus === 'Completed' && jc.status !== 'Completed';
      const codeLabel = jc.ticket_code || jc.ticket_number;
      const helpdeskDomain = getHelpdeskDomain();
      const replyToAddr = buildReplyToAddress(codeLabel);
      const threadHeaders = getTicketThreadHeaders(jc.ticket_id);
      const jcMsgId = `<jc-${jc.id}-${Date.now()}@${helpdeskDomain}>`;
      const jcSubject = isCompletion
        ? `[${codeLabel}] Work Completed — ${jc.ticket_title}`
        : `[${codeLabel}] Jobcard Update (${nextStatus}) — ${jc.ticket_title}`;
      const jcBody = isCompletion
        ? `Jobcard ${jc.jobcard_number} completed at ${now}. Summary: ${work_summary || jc.work_summary || 'Service completed.'} Hours logged: ${nextHours}.`
        : `Jobcard ${jc.jobcard_number} progressed to '${nextStatus}'. Technician notes: ${technician_notes || jc.technician_notes || 'Updated on site.'}`;

      if (nextStatus !== jc.status || isCompletion) {
        db.prepare(
          `INSERT INTO ticket_messages (ticket_id, direction, is_internal, sender_email, sender_name, subject, body_text, stripped_reply_text, message_id_header, in_reply_to_header, attachments_json, created_at)
           VALUES (?, 'outbound', 0, ?, ?, ?, ?, ?, ?, ?, '[]', ?)`,
        ).run(
          jc.ticket_id,
          replyToAddr,
          `${req.user!.name} (Jobcard Update)`,
          jcSubject,
          jcBody,
          jcBody,
          jcMsgId,
          threadHeaders.inReplyTo || '',
          now,
        );
      }

      await dispatchTicketNotification({
        ticketId: jc.ticket_id,
        ticketCode: codeLabel,
        clientId: jc.client_id,
        recipientEmail: jc.requester_email || jc.client_email,
        recipientName: jc.client_contact || jc.client_name,
        eventType: isCompletion ? 'TICKET_COMPLETED' : 'JOBCARD_PROGRESS',
        subject: jcSubject,
        bodyText: jcBody,
        replyTo: replyToAddr,
        messageId: jcMsgId,
        inReplyTo: threadHeaders.inReplyTo,
        references: threadHeaders.references,
      });

      broadcastEvent('jobcard:updated', { jobcardId: id, ticketId: jc.ticket_id }, jc.client_id);
      const updated = db
        .prepare(
          `SELECT j.*, u.name as technician_name
           FROM jobcards j LEFT JOIN users u ON u.id = j.technician_id WHERE j.id = ?`,
        )
        .get(id) as Record<string, unknown>;
      res.json({ item: hydrateJobcard(updated) });
    },
  );

  router.post(
    '/jobcards/:id/parts',
    requireRoles('Admin', 'Dispatcher', 'Technician'),
    (req: AuthenticatedRequest, res) => {
      const jobcardId = Number(req.params.id);
      const { stock_item_id, quantity, mode, serial_numbers } = req.body || {};
      const qty = Number(quantity);
      const partStatus = mode === 'Issued' ? 'Issued' : 'Reserved';

      if (!stock_item_id || !Number.isInteger(qty) || qty <= 0) {
        res.status(400).json({ error: 'Valid stock item and positive integer quantity required.' });
        return;
      }

      try {
        const result = runInTransaction(() => {
          const jc = db
            .prepare(
              `SELECT j.id, j.jobcard_number, j.ticket_id, t.client_id
               FROM jobcards j JOIN tickets t ON t.id = j.ticket_id WHERE j.id = ?`,
            )
            .get(jobcardId) as
            | { id: number; jobcard_number: string; ticket_id: number; client_id: number }
            | undefined;
          if (!jc) throw new Error('Jobcard not found.');

          const stock = db.prepare('SELECT * FROM stock_items WHERE id = ?').get(Number(stock_item_id)) as
            | {
                id: number;
                name: string;
                qty_on_hand: number;
                qty_reserved: number;
                selling_price: number;
              }
            | undefined;
          if (!stock) throw new Error('Stock item not found.');

          const available = stock.qty_on_hand - stock.qty_reserved;
          if (available < qty) {
            throw new Error(`Only ${available} unreserved units available for ${stock.name}.`);
          }

          if (partStatus === 'Issued') {
            db.prepare('UPDATE stock_items SET qty_on_hand = qty_on_hand - ? WHERE id = ?').run(
              qty,
              stock.id,
            );
          } else {
            db.prepare('UPDATE stock_items SET qty_reserved = qty_reserved + ? WHERE id = ?').run(
              qty,
              stock.id,
            );
          }

          const now = new Date().toISOString();
          const ins = db
            .prepare(
              `INSERT INTO jobcard_parts (jobcard_id, stock_item_id, quantity, status, serial_numbers, unit_price, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
              jobcardId,
              stock.id,
              qty,
              partStatus,
              String(serial_numbers || ''),
              stock.selling_price,
              now,
            );

          db.prepare(
            `INSERT INTO stock_movements (stock_item_id, movement_type, quantity, reference_type, reference_id, serial_batch_notes, performed_by, notes, created_at)
             VALUES (?, ?, ?, 'Jobcard', ?, ?, ?, ?, ?)`,
          ).run(
            stock.id,
            partStatus,
            -qty,
            jc.jobcard_number,
            String(serial_numbers || ''),
            req.user!.name,
            `${partStatus} on jobcard ${jc.jobcard_number}`,
            now,
          );

          db.prepare(
            `INSERT INTO ticket_timeline (ticket_id, actor_name, actor_role, event_type, summary, created_at)
             VALUES (?, ?, ?, 'PARTS_ALLOCATED', ?, ?)`,
          ).run(
            jc.ticket_id,
            req.user!.name,
            req.user!.role,
            `${qty}x ${stock.name} ${partStatus.toLowerCase()} on ${jc.jobcard_number}.`,
            now,
          );

          return { partId: Number(ins.lastInsertRowid), clientId: jc.client_id };
        });

        broadcastEvent('stock:updated', { jobcardId });
        broadcastEvent('jobcard:updated', { jobcardId }, result.clientId);
        res.status(201).json({ ok: true, id: result.partId });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Part allocation failed' });
      }
    },
  );

  router.patch(
    '/jobcards/:id/parts/:partId',
    requireRoles('Admin', 'Dispatcher', 'Technician'),
    (req: AuthenticatedRequest, res) => {
      const jobcardId = Number(req.params.id);
      const partId = Number(req.params.partId);
      const nextStatus = String(req.body?.status || '') as 'Issued' | 'Returned';

      if (!['Issued', 'Returned'].includes(nextStatus)) {
        res.status(400).json({ error: 'Status must be Issued or Returned.' });
        return;
      }

      try {
        const clientId = runInTransaction(() => {
          const part = db
            .prepare(
              `SELECT jp.*, j.jobcard_number, j.ticket_id, t.client_id
               FROM jobcard_parts jp
               JOIN jobcards j ON j.id = jp.jobcard_id
               JOIN tickets t ON t.id = j.ticket_id
               WHERE jp.id = ? AND jp.jobcard_id = ?`,
            )
            .get(partId, jobcardId) as
            | {
                id: number;
                stock_item_id: number;
                quantity: number;
                status: string;
                serial_numbers: string;
                jobcard_number: string;
                ticket_id: number;
                client_id: number;
              }
            | undefined;

          if (!part) throw new Error('Part allocation not found.');
          if (part.status !== 'Reserved') {
            throw new Error(`Part is already ${part.status}.`);
          }

          const now = new Date().toISOString();
          if (nextStatus === 'Issued') {
            db.prepare(
              `UPDATE stock_items SET qty_reserved = MAX(0, qty_reserved - ?), qty_on_hand = MAX(0, qty_on_hand - ?) WHERE id = ?`,
            ).run(part.quantity, part.quantity, part.stock_item_id);
          } else {
            db.prepare(
              `UPDATE stock_items SET qty_reserved = MAX(0, qty_reserved - ?) WHERE id = ?`,
            ).run(part.quantity, part.stock_item_id);
          }

          db.prepare('UPDATE jobcard_parts SET status = ? WHERE id = ?').run(nextStatus, partId);
          db.prepare(
            `INSERT INTO stock_movements (stock_item_id, movement_type, quantity, reference_type, reference_id, serial_batch_notes, performed_by, notes, created_at)
             VALUES (?, ?, ?, 'Jobcard', ?, ?, ?, ?, ?)`,
          ).run(
            part.stock_item_id,
            nextStatus,
            nextStatus === 'Returned' ? part.quantity : -part.quantity,
            part.jobcard_number,
            part.serial_numbers,
            req.user!.name,
            `Reserved part marked ${nextStatus} on ${part.jobcard_number}`,
            now,
          );

          return part.client_id;
        });

        broadcastEvent('stock:updated', { jobcardId });
        broadcastEvent('jobcard:updated', { jobcardId }, clientId);
        res.json({ ok: true });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Update failed' });
      }
    },
  );

  // ── Notification Logs ──────────────────────────────────────────────────────
  router.get('/notifications', (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const sql =
      user.role === 'Client'
        ? `SELECT n.*, t.ticket_number
           FROM notification_logs n
           JOIN tickets t ON t.id = n.ticket_id
           WHERE t.client_id = ? ORDER BY n.id DESC LIMIT 100`
        : `SELECT n.*, t.ticket_number
           FROM notification_logs n
           LEFT JOIN tickets t ON t.id = n.ticket_id
           ORDER BY n.id DESC LIMIT 100`;
    const items =
      user.role === 'Client' ? db.prepare(sql).all(user.client_id!) : db.prepare(sql).all();
    res.json({ items });
  });

  // ── Inbound Email Ingestion & Helpdesk Monitor ────────────────────────────
  router.get('/inbound-email', (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const sql =
      user.role === 'Client'
        ? `SELECT ie.*, c.name as matched_client_name, t.ticket_number
           FROM inbound_emails ie
           LEFT JOIN clients c ON c.id = ie.matched_client_id
           LEFT JOIN tickets t ON t.id = ie.ticket_id
           WHERE ie.matched_client_id = ?
           ORDER BY ie.id DESC LIMIT 100`
        : `SELECT ie.*, c.name as matched_client_name, t.ticket_number
           FROM inbound_emails ie
           LEFT JOIN clients c ON c.id = ie.matched_client_id
           LEFT JOIN tickets t ON t.id = ie.ticket_id
           ORDER BY ie.id DESC LIMIT 100`;
    const items =
      user.role === 'Client' ? db.prepare(sql).all(user.client_id!) : db.prepare(sql).all();
    res.json({ items, config: getInboundEmailConfigStatus() });
  });

  router.post('/inbound-email/test', async (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const fromEmail =
      user.role === 'Client' ? user.email : String(req.body?.from || '').trim();
    const fromName =
      user.role === 'Client' ? user.name : String(req.body?.fromName || '').trim();
    const toEmail = String(req.body?.to || getHelpdeskEmailAddress()).trim();
    const subject = String(req.body?.subject || '').trim();
    const bodyText = String(req.body?.bodyText || '').trim();

    if (!fromEmail || !subject) {
      res.status(400).json({ error: 'Sender email and subject are required.' });
      return;
    }

    try {
      const record = await processInboundEmail({
        from: fromEmail,
        fromName,
        to: toEmail,
        subject,
        bodyText,
        sourceChannel: 'Test Simulator',
      });
      res.status(201).json({ item: record });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Processing failed' });
    }
  });

  router.post(
    '/inbound-email/poll',
    requireRoles('Admin', 'Dispatcher'),
    async (_req, res) => {
      const result = await pollImapHelpdeskInbox();
      res.json({ ...result, config: getInboundEmailConfigStatus() });
    },
  );

  return router;
}
