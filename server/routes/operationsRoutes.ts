import type { Router } from 'express';
import { db, getNextSequentialCode, runInTransaction } from '../db.ts';
import { requireRoles, type AuthenticatedRequest } from '../auth.ts';
import { broadcastEvent } from '../realtime.ts';
import { listAuditLogs, logAuditEvent } from '../services/auditService.ts';
import {
  dispatchTicketNotification,
  getNotificationsFromAddress,
} from '../services/emailService.ts';
import { getAppSettings } from '../services/settingsService.ts';
import type {
  DeliveryNoteItemRecord,
  DeliveryNoteRecord,
  DeliveryNoteStatus,
  GoodsReceivedNoteItemRecord,
  GoodsReceivedNoteRecord,
  PurchaseOrderItemRecord,
  PurchaseOrderRecord,
  PurchaseOrderStatus,
  RmaStatus,
  StockSerialStatus,
  TeamChannel,
  UserAccount,
} from '../../shared/types.ts';

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function neutralizeCsvCell(value: unknown): string {
  const raw = String(value ?? '');
  const trimmed = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${trimmed.replace(/"/g, '""')}"`;
}

function formatMoney(amount: number, currency: string): string {
  const num = Number(amount || 0);
  if (currency === 'KES') {
    return `KSh ${new Intl.NumberFormat('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(num)}`;
  }
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: currency || 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(num);
}

const PO_STATUSES: PurchaseOrderStatus[] = [
  'Draft',
  'Sent',
  'Partially Received',
  'Received',
  'Cancelled',
];

const SERIAL_STATUSES: StockSerialStatus[] = [
  'In Stock',
  'Reserved',
  'Issued',
  'RMA / Defective',
  'Returned',
  'Decommissioned',
];

const RMA_STATUSES: RmaStatus[] = [
  'Logged',
  'Sent to Vendor',
  'Under Repair',
  'Replacement Issued',
  'Returned to Client',
  'Closed',
  'Rejected',
];

const TEAM_CHANNELS: TeamChannel[] = ['general', 'shift-handover', 'field-ops', 'billing'];

export async function processInternalMentions(params: {
  body: string;
  actor: UserAccount;
  sourceType: 'team_chat' | 'ticket_note';
  sourceId: number;
  channel: string;
  ticketId?: number | null;
  ticketCode?: string | null;
}): Promise<Array<{ user_id: number; name: string }>> {
  const matches = Array.from(params.body.matchAll(/@([a-zA-Z0-9._-]{2,40})/g)).map((m) =>
    m[1].toLowerCase(),
  );
  if (matches.length === 0) return [];

  const staff = db
    .prepare(
      `SELECT id, name, email, role FROM users WHERE active = 1 AND role != 'Client'`,
    )
    .all() as Array<{ id: number; name: string; email: string; role: string }>;

  const mentionedMap = new Map<number, { id: number; name: string; email: string }>();
  for (const token of matches) {
    for (const s of staff) {
      if (s.id === params.actor.id) continue;
      const emailPrefix = s.email.split('@')[0].toLowerCase();
      const firstName = s.name.split(/\s+/)[0]?.toLowerCase() || '';
      const slugName = s.name.toLowerCase().replace(/\s+/g, '');
      const dotName = s.name.toLowerCase().replace(/\s+/g, '.');
      if (
        token === emailPrefix ||
        token === firstName ||
        token === slugName ||
        token === dotName
      ) {
        mentionedMap.set(s.id, s);
      }
    }
  }

  const now = new Date().toISOString();
  const excerpt = params.body.slice(0, 180);
  const fromAddress = getNotificationsFromAddress();
  const mentionedList: Array<{ user_id: number; name: string }> = [];

  for (const target of mentionedMap.values()) {
    mentionedList.push({ user_id: target.id, name: target.name });
    db.prepare(
      `INSERT INTO team_mentions (mentioned_user_id, source_type, source_id, ticket_id, channel, actor_name, excerpt, is_read, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)`,
    ).run(
      target.id,
      params.sourceType,
      params.sourceId,
      params.ticketId ?? null,
      params.channel,
      params.actor.name,
      excerpt,
      now,
    );

    broadcastEvent('team:mention', {
      mentionedUserId: target.id,
      sourceType: params.sourceType,
      sourceId: params.sourceId,
      ticketId: params.ticketId ?? null,
      ticketCode: params.ticketCode ?? null,
      channel: params.channel,
      actorName: params.actor.name,
      excerpt,
    });

    const subject =
      params.sourceType === 'ticket_note'
        ? `[@Mention] ${params.actor.name} mentioned you on ${params.ticketCode || `Ticket #${params.ticketId}`}`
        : `[@Mention] ${params.actor.name} mentioned you in #${params.channel}`;

    const text = [
      `Hello ${target.name},`,
      '',
      `${params.actor.name} mentioned you in ${
        params.sourceType === 'ticket_note'
          ? `an internal ticket note (${params.ticketCode || `Ticket #${params.ticketId}`})`
          : `#${params.channel}`
      }:`,
      '',
      `"${params.body}"`,
    ].join('\n');

    const html = `<!DOCTYPE html><html><body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1e293b;padding:24px;max-width:560px;margin:0 auto;">
      <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:#1d4ed8;margin-bottom:6px;">Internal @Mention</div>
      <h2 style="margin:0 0 12px 0;font-size:18px;color:#0f172a;">${escapeHtml(params.actor.name)} mentioned you</h2>
      <p style="margin:0 0 12px 0;font-size:13px;color:#475569;">Source: <strong>${escapeHtml(
        params.sourceType === 'ticket_note'
          ? `Ticket ${params.ticketCode || `#${params.ticketId}`}`
          : `#${params.channel}`,
      )}</strong></p>
      <div style="background:#f8fafc;border-left:3px solid #2563eb;border-radius:6px;padding:12px 14px;font-size:13px;color:#0f172a;white-space:pre-wrap;">${escapeHtml(params.body)}</div>
    </body></html>`;

    void dispatchTicketNotification({
      ticketId: params.ticketId ?? null,
      recipientEmail: target.email,
      recipientName: target.name,
      eventType: 'TEAM_MENTION',
      subject,
      bodyText: text,
      html,
      fromAddress,
      replyTo: fromAddress,
    }).catch(() => {
      // Non-fatal mention notification guard
    });
  }

  return mentionedList;
}

function hydratePurchaseOrders(poRows: Array<Record<string, unknown>>): PurchaseOrderRecord[] {
  if (poRows.length === 0) return [];
  const ids = poRows.map((r) => Number(r.id));
  const placeholders = ids.map(() => '?').join(',');

  const items = db
    .prepare(
      `SELECT poi.*, si.sku, si.name as item_name, si.unit
       FROM purchase_order_items poi
       LEFT JOIN stock_items si ON si.id = poi.stock_item_id
       WHERE poi.po_id IN (${placeholders})
       ORDER BY poi.id ASC`,
    )
    .all(...ids) as unknown as PurchaseOrderItemRecord[];

  const grns = db
    .prepare(
      `SELECT * FROM goods_received_notes WHERE po_id IN (${placeholders}) ORDER BY id DESC`,
    )
    .all(...ids) as unknown as GoodsReceivedNoteRecord[];

  const grnItems =
    grns.length > 0
      ? (db
          .prepare(
            `SELECT gi.*, poi.description
             FROM grn_items gi
             LEFT JOIN purchase_order_items poi ON poi.id = gi.po_item_id
             WHERE gi.grn_id IN (${grns.map(() => '?').join(',')})
             ORDER BY gi.id ASC`,
          )
          .all(...grns.map((g) => g.id)) as unknown as GoodsReceivedNoteItemRecord[])
      : [];

  return poRows.map((row) => {
    const poId = Number(row.id);
    return {
      ...(row as unknown as PurchaseOrderRecord),
      items: items.filter((i) => i.po_id === poId),
      grns: grns
        .filter((g) => g.po_id === poId)
        .map((g) => ({
          ...g,
          items: grnItems.filter((gi) => gi.grn_id === g.id),
        })),
    };
  });
}

function buildPurchaseOrderHtml(po: PurchaseOrderRecord): string {
  const settings = getAppSettings();
  const currency = settings.default_currency || 'KES';
  const issuerName =
    settings.company_legal_name?.trim() || settings.company_name || 'Codexict Solutions Ltd';

  const itemRows = po.items
    .map(
      (item, idx) => `<tr>
        <td style="text-align:center;">${idx + 1}</td>
        <td class="mono">${escapeHtml(item.sku || '—')}</td>
        <td>${escapeHtml(item.description)}</td>
        <td class="num">${escapeHtml(item.qty_ordered)} ${escapeHtml(item.unit || '')}</td>
        <td class="num">${escapeHtml(item.qty_received)}</td>
        <td class="num">${escapeHtml(formatMoney(item.unit_cost, currency))}</td>
        <td class="num"><strong>${escapeHtml(formatMoney(item.line_total, currency))}</strong></td>
      </tr>`,
    )
    .join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Purchase Order ${escapeHtml(po.po_number)}</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; padding: 24px; font-family: -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif; color: #1e293b; font-size: 12px; line-height: 1.5; }
    .hdr { display: flex; justify-content: space-between; border-bottom: 2px solid #0f172a; padding-bottom: 12px; margin-bottom: 18px; }
    h1 { margin: 0; font-size: 22px; color: #0f172a; }
    .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; margin-bottom: 18px; }
    .card { background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 8px; padding: 12px 14px; }
    .card-t { font-size: 10px; text-transform: uppercase; letter-spacing: 0.05em; color: #64748b; font-weight: 700; margin-bottom: 4px; }
    table { width: 100%; border-collapse: collapse; margin-bottom: 18px; }
    thead tr { background: #1e293b; color: #fff; }
    th, td { padding: 8px 10px; border-bottom: 1px solid #e2e8f0; text-align: left; }
    .num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 11px; }
    .totals { max-width: 280px; margin-left: auto; }
    .trow { display: flex; justify-content: space-between; padding: 4px 0; }
    .tgrand { border-top: 2px solid #0f172a; border-bottom: 2px solid #0f172a; font-weight: 700; font-size: 14px; padding: 8px 0; margin-top: 6px; }
  </style>
</head>
<body>
  <div class="hdr">
    <div>
      <h1>Purchase Order</h1>
      <div style="color:#475569;margin-top:4px;">PO #: <strong>${escapeHtml(po.po_number)}</strong> &middot; Status: <strong>${escapeHtml(po.status)}</strong></div>
      ${po.expected_date ? `<div style="color:#64748b;font-size:11px;">Expected Delivery: ${escapeHtml(po.expected_date)}</div>` : ''}
    </div>
    <div style="text-align:right;">
      <div style="font-weight:700;font-size:14px;color:#0f172a;">${escapeHtml(issuerName)}</div>
      ${settings.company_address_line1 ? `<div>${escapeHtml(settings.company_address_line1)}</div>` : ''}
      ${settings.company_email ? `<div>${escapeHtml(settings.company_email)}</div>` : ''}
      ${settings.company_phone ? `<div>${escapeHtml(settings.company_phone)}</div>` : ''}
    </div>
  </div>
  <div class="grid">
    <div class="card">
      <div class="card-t">Supplier / Vendor</div>
      <div style="font-weight:700;color:#0f172a;">${escapeHtml(po.supplier_name)}</div>
      ${po.supplier_email ? `<div>${escapeHtml(po.supplier_email)}</div>` : ''}
    </div>
    <div class="card">
      <div class="card-t">Order Details</div>
      <div><strong>Issued By:</strong> ${escapeHtml(po.created_by)}</div>
      <div><strong>Order Date:</strong> ${escapeHtml(po.created_at.slice(0, 10))}</div>
      ${po.notes ? `<div><strong>Notes:</strong> ${escapeHtml(po.notes)}</div>` : ''}
    </div>
  </div>
  <table>
    <thead>
      <tr>
        <th style="width:36px;text-align:center;">#</th>
        <th style="width:110px;">SKU</th>
        <th>Description</th>
        <th class="num">Ordered</th>
        <th class="num">Received</th>
        <th class="num">Unit Cost</th>
        <th class="num">Line Total</th>
      </tr>
    </thead>
    <tbody>${itemRows}</tbody>
  </table>
  <div class="totals">
    <div class="trow"><span>Subtotal</span><span class="num">${escapeHtml(formatMoney(po.subtotal, currency))}</span></div>
    <div class="trow"><span>Tax (${escapeHtml(po.tax_rate)}%)</span><span class="num">${escapeHtml(formatMoney(po.tax_amount, currency))}</span></div>
    <div class="trow tgrand"><span>Total (${escapeHtml(currency)})</span><span class="num">${escapeHtml(formatMoney(po.total_amount, currency))}</span></div>
  </div>
</body>
</html>`;
}

export function registerOperationsRoutes(router: Router): void {
  // ── 1. System-Wide Immutable Audit Log (Admin Only) ───────────────────────
  router.get('/audit-logs', requireRoles('Admin'), (req, res) => {
    const data = listAuditLogs({
      search: String(req.query.search || ''),
      entity_type: String(req.query.entity_type || 'all'),
      action: String(req.query.action || 'all'),
      actor: String(req.query.actor || ''),
      limit: Number(req.query.limit || 120),
      offset: Number(req.query.offset || 0),
    });
    res.json(data);
  });

  router.get('/audit-logs/export', requireRoles('Admin'), (req, res) => {
    const data = listAuditLogs({
      search: String(req.query.search || ''),
      entity_type: String(req.query.entity_type || 'all'),
      action: String(req.query.action || 'all'),
      actor: String(req.query.actor || ''),
      limit: 5000,
      offset: 0,
    });
    const headers = [
      'Timestamp',
      'Actor Name',
      'Actor Email',
      'Role',
      'Action',
      'Entity Type',
      'Entity ID',
      'Entity Label',
      'Summary',
      'IP Address',
    ];
    const rows = data.items.map((r) =>
      [
        r.created_at,
        r.actor_name,
        r.actor_email,
        r.actor_role,
        r.action,
        r.entity_type,
        r.entity_id || '',
        r.entity_label,
        r.summary,
        r.ip_address,
      ]
        .map(neutralizeCsvCell)
        .join(','),
    );
    const csv = [headers.map(neutralizeCsvCell).join(','), ...rows].join('\n');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="ismp-audit-log-${new Date().toISOString().slice(0, 10)}.csv"`,
    );
    res.setHeader('Cache-Control', 'no-store');
    res.send(csv);
  });

  // ── 2. Suppliers / Vendors Directory ──────────────────────────────────────
  router.get('/suppliers', requireRoles('Admin', 'Dispatcher', 'Technician'), (_req, res) => {
    const items = db
      .prepare(
        `SELECT s.*, (SELECT COUNT(*) FROM purchase_orders po WHERE po.supplier_id = s.id) as po_count
         FROM suppliers s
         ORDER BY s.name ASC`,
      )
      .all();
    res.json({ items });
  });

  router.post('/suppliers', requireRoles('Admin', 'Dispatcher'), (req: AuthenticatedRequest, res) => {
    const name = String(req.body?.name || '').trim();
    if (!name) {
      res.status(400).json({ error: 'Supplier name is required.' });
      return;
    }
    const existing = db
      .prepare('SELECT id FROM suppliers WHERE LOWER(name) = ?')
      .get(name.toLowerCase()) as { id: number } | undefined;
    if (existing) {
      res.status(409).json({ error: `Supplier "${name}" already exists.` });
      return;
    }

    const now = new Date().toISOString();
    const code = getNextSequentialCode('suppliers', 'supplier_code', 'SUP-', 1001);
    const ins = db
      .prepare(
        `INSERT INTO suppliers (supplier_code, name, contact_person, email, phone, address, tax_id, payment_terms, lead_time_days, status, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        code,
        name,
        String(req.body?.contact_person || '').trim(),
        String(req.body?.email || '').trim().toLowerCase(),
        String(req.body?.phone || '').trim(),
        String(req.body?.address || '').trim(),
        String(req.body?.tax_id || '').trim(),
        String(req.body?.payment_terms || 'Net 30').trim(),
        Math.max(0, Number(req.body?.lead_time_days || 7)),
        req.body?.status === 'Inactive' ? 'Inactive' : 'Active',
        String(req.body?.notes || '').trim(),
        now,
        now,
      );

    const created = db
      .prepare('SELECT * FROM suppliers WHERE id = ?')
      .get(Number(ins.lastInsertRowid));

    logAuditEvent({
      actor: req.user,
      action: 'SUPPLIER_CREATED',
      entityType: 'supplier',
      entityId: Number(ins.lastInsertRowid),
      entityLabel: `${code} · ${name}`,
      summary: `Created supplier ${name} (${code}).`,
      req,
    });
    broadcastEvent('stock:updated', { reason: 'supplier_created' });
    res.status(201).json({ item: created });
  });

  router.patch(
    '/suppliers/:id',
    requireRoles('Admin', 'Dispatcher'),
    (req: AuthenticatedRequest, res) => {
      const id = Number(req.params.id);
      const existing = db.prepare('SELECT * FROM suppliers WHERE id = ?').get(id) as
        | Record<string, unknown>
        | undefined;
      if (!existing) {
        res.status(404).json({ error: 'Supplier not found.' });
        return;
      }

      const name =
        req.body?.name !== undefined ? String(req.body.name).trim() : String(existing.name);
      if (!name) {
        res.status(400).json({ error: 'Supplier name cannot be empty.' });
        return;
      }
      const now = new Date().toISOString();
      db.prepare(
        `UPDATE suppliers
         SET name = ?, contact_person = ?, email = ?, phone = ?, address = ?, tax_id = ?, payment_terms = ?, lead_time_days = ?, status = ?, notes = ?, updated_at = ?
         WHERE id = ?`,
      ).run(
        name,
        req.body?.contact_person !== undefined
          ? String(req.body.contact_person).trim()
          : String(existing.contact_person ?? ''),
        req.body?.email !== undefined
          ? String(req.body.email).trim().toLowerCase()
          : String(existing.email ?? ''),
        req.body?.phone !== undefined ? String(req.body.phone).trim() : String(existing.phone ?? ''),
        req.body?.address !== undefined
          ? String(req.body.address).trim()
          : String(existing.address ?? ''),
        req.body?.tax_id !== undefined
          ? String(req.body.tax_id).trim()
          : String(existing.tax_id ?? ''),
        req.body?.payment_terms !== undefined
          ? String(req.body.payment_terms).trim()
          : String(existing.payment_terms ?? ''),
        req.body?.lead_time_days !== undefined
          ? Math.max(0, Number(req.body.lead_time_days))
          : Number(existing.lead_time_days ?? 7),
        req.body?.status === 'Inactive' ? 'Inactive' : 'Active',
        req.body?.notes !== undefined ? String(req.body.notes).trim() : String(existing.notes ?? ''),
        now,
        id,
      );

      const updated = db.prepare('SELECT * FROM suppliers WHERE id = ?').get(id);
      logAuditEvent({
        actor: req.user,
        action: 'SUPPLIER_UPDATED',
        entityType: 'supplier',
        entityId: id,
        entityLabel: `${existing.supplier_code} · ${name}`,
        summary: `Updated supplier ${name}.`,
        req,
      });
      res.json({ item: updated });
    },
  );

  router.delete(
    '/suppliers/:id',
    requireRoles('Admin'),
    (req: AuthenticatedRequest, res) => {
      const id = Number(req.params.id);
      const existing = db.prepare('SELECT * FROM suppliers WHERE id = ?').get(id) as
        | { id: number; supplier_code: string; name: string }
        | undefined;
      if (!existing) {
        res.status(404).json({ error: 'Supplier not found.' });
        return;
      }
      db.prepare('DELETE FROM suppliers WHERE id = ?').run(id);
      logAuditEvent({
        actor: req.user,
        action: 'SUPPLIER_DELETED',
        entityType: 'supplier',
        entityId: id,
        entityLabel: `${existing.supplier_code} · ${existing.name}`,
        summary: `Deleted supplier ${existing.name} (${existing.supplier_code}).`,
        req,
      });
      res.json({ ok: true });
    },
  );

  // ── 3. Purchase Orders & Goods Received Notes (GRN) ───────────────────────
  router.get('/purchase-orders', requireRoles('Admin', 'Dispatcher', 'Technician'), (_req, res) => {
    const rows = db
      .prepare(
        `SELECT po.*, s.email as supplier_email
         FROM purchase_orders po
         LEFT JOIN suppliers s ON s.id = po.supplier_id
         ORDER BY po.id DESC`,
      )
      .all() as Array<Record<string, unknown>>;
    res.json({ items: hydratePurchaseOrders(rows) });
  });

  router.post(
    '/purchase-orders',
    requireRoles('Admin', 'Dispatcher'),
    (req: AuthenticatedRequest, res) => {
      const supplierIdRaw = req.body?.supplier_id ? Number(req.body.supplier_id) : null;
      const supplierRow = supplierIdRaw
        ? (db.prepare('SELECT id, name FROM suppliers WHERE id = ?').get(supplierIdRaw) as
            | { id: number; name: string }
            | undefined)
        : undefined;
      const supplierName =
        supplierRow?.name || String(req.body?.supplier_name || '').trim();
      const rawItems = Array.isArray(req.body?.items) ? req.body.items : [];

      if (!supplierName) {
        res.status(400).json({ error: 'Supplier is required.' });
        return;
      }
      if (rawItems.length === 0) {
        res.status(400).json({ error: 'At least one purchase order line item is required.' });
        return;
      }

      const settings = getAppSettings();
      const taxRate =
        req.body?.tax_rate !== undefined
          ? Math.max(0, Number(req.body.tax_rate))
          : Number(settings.default_tax_rate || 16);

      const normalizedItems = rawItems
        .map((it: Record<string, unknown>) => {
          const qty = Math.max(0.01, Number(it.qty_ordered ?? it.quantity ?? 1));
          const cost = Math.max(0, Number(it.unit_cost ?? 0));
          return {
            stock_item_id: it.stock_item_id ? Number(it.stock_item_id) : null,
            description: String(it.description || '').trim(),
            qty_ordered: qty,
            unit_cost: cost,
            line_total: Number((qty * cost).toFixed(2)),
          };
        })
        .filter((it: { description: string }) => it.description.length > 0);

      if (normalizedItems.length === 0) {
        res.status(400).json({ error: 'Each PO line item needs a description.' });
        return;
      }

      const subtotal = Number(
        normalizedItems.reduce((sum: number, i: { line_total: number }) => sum + i.line_total, 0).toFixed(2),
      );
      const taxAmount = Number(((subtotal * taxRate) / 100).toFixed(2));
      const totalAmount = Number((subtotal + taxAmount).toFixed(2));
      const now = new Date().toISOString();
      const year = new Date().getFullYear();
      const poNumber = getNextSequentialCode('purchase_orders', 'po_number', `PO-${year}-`, 101);

      const createdId = runInTransaction(() => {
        const ins = db
          .prepare(
            `INSERT INTO purchase_orders (po_number, supplier_id, supplier_name, restock_draft_id, status, expected_date, subtotal, tax_rate, tax_amount, total_amount, notes, created_by, created_at, updated_at)
             VALUES (?, ?, ?, NULL, 'Draft', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            poNumber,
            supplierRow?.id ?? null,
            supplierName,
            String(req.body?.expected_date || '').trim(),
            subtotal,
            taxRate,
            taxAmount,
            totalAmount,
            String(req.body?.notes || '').trim(),
            req.user!.name,
            now,
            now,
          );
        const poId = Number(ins.lastInsertRowid);
        const insItem = db.prepare(
          `INSERT INTO purchase_order_items (po_id, stock_item_id, description, qty_ordered, qty_received, unit_cost, line_total)
           VALUES (?, ?, ?, ?, 0, ?, ?)`,
        );
        for (const item of normalizedItems) {
          insItem.run(
            poId,
            item.stock_item_id,
            item.description,
            item.qty_ordered,
            item.unit_cost,
            item.line_total,
          );
        }
        return poId;
      });

      const poRow = db
        .prepare(
          `SELECT po.*, s.email as supplier_email FROM purchase_orders po LEFT JOIN suppliers s ON s.id = po.supplier_id WHERE po.id = ?`,
        )
        .get(createdId) as Record<string, unknown>;
      logAuditEvent({
        actor: req.user,
        action: 'PO_CREATED',
        entityType: 'purchase_order',
        entityId: createdId,
        entityLabel: poNumber,
        summary: `Created purchase order ${poNumber} for ${supplierName} (${totalAmount}).`,
        metadata: { supplier_name: supplierName, total_amount: totalAmount, items: normalizedItems.length },
        req,
      });
      broadcastEvent('stock:updated', { reason: 'po_created' });
      res.status(201).json({ item: hydratePurchaseOrders([poRow])[0] });
    },
  );

  router.post(
    '/purchase-orders/from-restock/:draftId',
    requireRoles('Admin', 'Dispatcher'),
    (req: AuthenticatedRequest, res) => {
      const draftId = Number(req.params.draftId);
      const draft = db
        .prepare('SELECT * FROM restock_drafts WHERE id = ?')
        .get(draftId) as
        | {
            id: number;
            draft_number: string;
            supplier_name: string;
            items_json: string;
            status: string;
          }
        | undefined;
      if (!draft) {
        res.status(404).json({ error: 'Restock draft not found.' });
        return;
      }

      let draftItems: Array<{
        stock_item_id: number;
        sku: string;
        name: string;
        suggested_qty: number;
        unit_cost: number;
      }> = [];
      try {
        draftItems = JSON.parse(draft.items_json || '[]');
      } catch {
        draftItems = [];
      }
      if (draftItems.length === 0) {
        res.status(400).json({ error: 'Restock draft has no line items.' });
        return;
      }

      const settings = getAppSettings();
      const taxRate = Number(settings.default_tax_rate || 16);
      const now = new Date().toISOString();
      const year = new Date().getFullYear();

      const createdId = runInTransaction(() => {
        let supplier = db
          .prepare('SELECT id, name FROM suppliers WHERE LOWER(name) = ? LIMIT 1')
          .get(draft.supplier_name.trim().toLowerCase()) as
          | { id: number; name: string }
          | undefined;
        if (!supplier && draft.supplier_name.trim()) {
          const supCode = getNextSequentialCode('suppliers', 'supplier_code', 'SUP-', 1001);
          const supIns = db
            .prepare(
              `INSERT INTO suppliers (supplier_code, name, payment_terms, lead_time_days, status, notes, created_at, updated_at)
               VALUES (?, ?, 'Net 30', 7, 'Active', 'Auto-created from restock draft', ?, ?)`,
            )
            .run(supCode, draft.supplier_name.trim(), now, now);
          supplier = { id: Number(supIns.lastInsertRowid), name: draft.supplier_name.trim() };
        }

        const subtotal = Number(
          draftItems
            .reduce((s, i) => s + Number(i.suggested_qty || 1) * Number(i.unit_cost || 0), 0)
            .toFixed(2),
        );
        const taxAmount = Number(((subtotal * taxRate) / 100).toFixed(2));
        const totalAmount = Number((subtotal + taxAmount).toFixed(2));
        const poNumber = getNextSequentialCode('purchase_orders', 'po_number', `PO-${year}-`, 101);

        const ins = db
          .prepare(
            `INSERT INTO purchase_orders (po_number, supplier_id, supplier_name, restock_draft_id, status, expected_date, subtotal, tax_rate, tax_amount, total_amount, notes, created_by, created_at, updated_at)
             VALUES (?, ?, ?, ?, 'Draft', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            poNumber,
            supplier?.id ?? null,
            supplier?.name || draft.supplier_name,
            draft.id,
            new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10),
            subtotal,
            taxRate,
            taxAmount,
            totalAmount,
            `Converted from restock draft ${draft.draft_number}`,
            req.user!.name,
            now,
            now,
          );
        const poId = Number(ins.lastInsertRowid);
        const insItem = db.prepare(
          `INSERT INTO purchase_order_items (po_id, stock_item_id, description, qty_ordered, qty_received, unit_cost, line_total)
           VALUES (?, ?, ?, ?, 0, ?, ?)`,
        );
        for (const it of draftItems) {
          const qty = Math.max(1, Number(it.suggested_qty || 1));
          const cost = Math.max(0, Number(it.unit_cost || 0));
          insItem.run(
            poId,
            it.stock_item_id || null,
            `${it.sku} — ${it.name}`,
            qty,
            cost,
            Number((qty * cost).toFixed(2)),
          );
        }
        db.prepare(`UPDATE restock_drafts SET status = 'Ordered' WHERE id = ?`).run(draft.id);
        return poId;
      });

      const poRow = db
        .prepare(
          `SELECT po.*, s.email as supplier_email FROM purchase_orders po LEFT JOIN suppliers s ON s.id = po.supplier_id WHERE po.id = ?`,
        )
        .get(createdId) as Record<string, unknown>;
      const po = hydratePurchaseOrders([poRow])[0];

      logAuditEvent({
        actor: req.user,
        action: 'PO_CONVERTED_FROM_DRAFT',
        entityType: 'purchase_order',
        entityId: createdId,
        entityLabel: po.po_number,
        summary: `Converted restock draft ${draft.draft_number} into PO ${po.po_number}.`,
        req,
      });
      broadcastEvent('stock:updated', { reason: 'po_created' });
      res.status(201).json({ item: po });
    },
  );

  router.patch(
    '/purchase-orders/:id/status',
    requireRoles('Admin', 'Dispatcher'),
    (req: AuthenticatedRequest, res) => {
      const id = Number(req.params.id);
      const nextStatus = String(req.body?.status || '') as PurchaseOrderStatus;
      if (!PO_STATUSES.includes(nextStatus)) {
        res.status(400).json({ error: 'Invalid purchase order status.' });
        return;
      }
      const existing = db.prepare('SELECT id, po_number, status FROM purchase_orders WHERE id = ?').get(id) as
        | { id: number; po_number: string; status: string }
        | undefined;
      if (!existing) {
        res.status(404).json({ error: 'Purchase order not found.' });
        return;
      }
      db.prepare('UPDATE purchase_orders SET status = ?, updated_at = ? WHERE id = ?').run(
        nextStatus,
        new Date().toISOString(),
        id,
      );
      logAuditEvent({
        actor: req.user,
        action: 'PO_STATUS_CHANGED',
        entityType: 'purchase_order',
        entityId: id,
        entityLabel: existing.po_number,
        summary: `Changed ${existing.po_number} status from ${existing.status} to ${nextStatus}.`,
        req,
      });
      const poRow = db
        .prepare(
          `SELECT po.*, s.email as supplier_email FROM purchase_orders po LEFT JOIN suppliers s ON s.id = po.supplier_id WHERE po.id = ?`,
        )
        .get(id) as Record<string, unknown>;
      res.json({ item: hydratePurchaseOrders([poRow])[0] });
    },
  );

  router.get(
    '/purchase-orders/:id/html',
    requireRoles('Admin', 'Dispatcher', 'Technician'),
    (req, res) => {
      const id = Number(req.params.id);
      const poRow = db
        .prepare(
          `SELECT po.*, s.email as supplier_email FROM purchase_orders po LEFT JOIN suppliers s ON s.id = po.supplier_id WHERE po.id = ?`,
        )
        .get(id) as Record<string, unknown> | undefined;
      if (!poRow) {
        res.status(404).json({ error: 'Purchase order not found.' });
        return;
      }
      const po = hydratePurchaseOrders([poRow])[0];
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.send(buildPurchaseOrderHtml(po));
    },
  );

  router.post(
    '/purchase-orders/:id/email',
    requireRoles('Admin', 'Dispatcher'),
    async (req: AuthenticatedRequest, res) => {
      const id = Number(req.params.id);
      const poRow = db
        .prepare(
          `SELECT po.*, s.email as supplier_email FROM purchase_orders po LEFT JOIN suppliers s ON s.id = po.supplier_id WHERE po.id = ?`,
        )
        .get(id) as Record<string, unknown> | undefined;
      if (!poRow) {
        res.status(404).json({ error: 'Purchase order not found.' });
        return;
      }
      const po = hydratePurchaseOrders([poRow])[0];
      const recipientEmail = String(req.body?.recipient_email || po.supplier_email || '')
        .trim()
        .toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipientEmail)) {
        res.status(400).json({ error: 'A valid supplier recipient email is required.' });
        return;
      }

      const fromAddress = getNotificationsFromAddress();
      const html = buildPurchaseOrderHtml(po);
      const log = await dispatchTicketNotification({
        ticketId: null,
        recipientEmail,
        recipientName: po.supplier_name,
        eventType: 'PURCHASE_ORDER_SENT',
        subject: `Purchase Order ${po.po_number} from ${getAppSettings().company_name || 'Codexict Solutions'}`,
        bodyText: `Please find Purchase Order ${po.po_number} for ${po.supplier_name}. Expected delivery: ${po.expected_date || 'TBD'}.`,
        html,
        fromAddress,
        replyTo: fromAddress,
      });

      const now = new Date().toISOString();
      db.prepare(
        `UPDATE purchase_orders SET emailed_at = ?, status = CASE WHEN status = 'Draft' THEN 'Sent' ELSE status END, updated_at = ? WHERE id = ?`,
      ).run(now, now, id);

      logAuditEvent({
        actor: req.user,
        action: 'PO_EMAILED',
        entityType: 'purchase_order',
        entityId: id,
        entityLabel: po.po_number,
        summary: `Emailed PO ${po.po_number} to ${recipientEmail} (${log.delivery_status}).`,
        req,
      });

      res.json({ log });
    },
  );

  // Goods Received Note (Partial or Full Delivery)
  router.post(
    '/purchase-orders/:id/grn',
    requireRoles('Admin', 'Dispatcher'),
    (req: AuthenticatedRequest, res) => {
      const poId = Number(req.params.id);
      const po = db
        .prepare('SELECT * FROM purchase_orders WHERE id = ?')
        .get(poId) as
        | { id: number; po_number: string; supplier_id: number | null; status: string }
        | undefined;
      if (!po) {
        res.status(404).json({ error: 'Purchase order not found.' });
        return;
      }
      if (po.status === 'Cancelled') {
        res.status(400).json({ error: 'Cannot receive goods for a cancelled purchase order.' });
        return;
      }

      const lines = Array.isArray(req.body?.items) ? req.body.items : [];
      const deliveryNoteRef = String(req.body?.delivery_note_ref || '').trim();
      const receivedDate =
        String(req.body?.received_date || '').trim() || new Date().toISOString().slice(0, 10);
      const notes = String(req.body?.notes || '').trim();

      const validLines = lines
        .map((l: Record<string, unknown>) => {
          const serials = Array.isArray(l.serial_numbers)
            ? l.serial_numbers.map((s) => String(s || '').trim()).filter(Boolean)
            : String(l.serial_numbers || '')
                .split(/[\n,;]+/)
                .map((s) => s.trim())
                .filter(Boolean);
          return {
            po_item_id: Number(l.po_item_id),
            qty_received: Math.max(0, Number(l.qty_received || 0)),
            serial_numbers: Array.from(new Set(serials)),
            notes: String(l.notes || '').trim(),
          };
        })
        .filter((l: { po_item_id: number; qty_received: number }) => l.po_item_id > 0 && l.qty_received > 0);

      if (validLines.length === 0) {
        res.status(400).json({ error: 'Enter a received quantity greater than 0 for at least one line item.' });
        return;
      }

      const now = new Date().toISOString();
      const year = new Date().getFullYear();

      try {
        const result = runInTransaction(() => {
          const grnNumber = getNextSequentialCode('goods_received_notes', 'grn_number', `GRN-${year}-`, 101);
          const insGrn = db
            .prepare(
              `INSERT INTO goods_received_notes (grn_number, po_id, supplier_id, delivery_note_ref, received_date, received_by, notes, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(grnNumber, poId, po.supplier_id, deliveryNoteRef, receivedDate, req.user!.name, notes, now);
          const grnId = Number(insGrn.lastInsertRowid);

          let serialsAdded = 0;
          for (const line of validLines) {
            const poItem = db
              .prepare('SELECT * FROM purchase_order_items WHERE id = ? AND po_id = ?')
              .get(line.po_item_id, poId) as PurchaseOrderItemRecord | undefined;
            if (!poItem) {
              throw new Error(`PO line item #${line.po_item_id} not found.`);
            }

            const newReceived = Number((Number(poItem.qty_received) + line.qty_received).toFixed(2));
            db.prepare('UPDATE purchase_order_items SET qty_received = ? WHERE id = ?').run(
              newReceived,
              poItem.id,
            );

            db.prepare(
              `INSERT INTO grn_items (grn_id, po_item_id, stock_item_id, qty_received, serial_numbers_json, notes)
               VALUES (?, ?, ?, ?, ?, ?)`,
            ).run(
              grnId,
              poItem.id,
              poItem.stock_item_id,
              line.qty_received,
              JSON.stringify(line.serial_numbers),
              line.notes,
            );

            if (poItem.stock_item_id) {
              db.prepare('UPDATE stock_items SET qty_on_hand = qty_on_hand + ? WHERE id = ?').run(
                Math.round(line.qty_received),
                poItem.stock_item_id,
              );
              db.prepare(
                `INSERT INTO stock_movements (stock_item_id, movement_type, quantity, reference_type, reference_id, serial_batch_notes, performed_by, notes, created_at)
                 VALUES (?, 'Stock In', ?, 'PO', ?, ?, ?, ?, ?)`,
              ).run(
                poItem.stock_item_id,
                Math.round(line.qty_received),
                `${po.po_number} / ${grnNumber}`,
                line.serial_numbers.join(', '),
                req.user!.name,
                deliveryNoteRef ? `Delivery Note: ${deliveryNoteRef}` : `Received via ${grnNumber}`,
                now,
              );

              for (const sn of line.serial_numbers) {
                db.prepare(
                  `INSERT OR IGNORE INTO stock_serial_units (stock_item_id, serial_number, status, supplier_id, po_id, grn_id, notes, created_at, updated_at)
                   VALUES (?, ?, 'In Stock', ?, ?, ?, ?, ?, ?)`,
                ).run(
                  poItem.stock_item_id,
                  sn,
                  po.supplier_id,
                  poId,
                  grnId,
                  `Received via ${grnNumber}`,
                  now,
                  now,
                );
                serialsAdded += 1;
              }
            }
          }

          const allItems = db
            .prepare('SELECT qty_ordered, qty_received FROM purchase_order_items WHERE po_id = ?')
            .all(poId) as Array<{ qty_ordered: number; qty_received: number }>;
          const allReceived = allItems.every(
            (i) => Number(i.qty_received) >= Number(i.qty_ordered) - 0.001,
          );
          const nextPoStatus: PurchaseOrderStatus = allReceived ? 'Received' : 'Partially Received';

          db.prepare('UPDATE purchase_orders SET status = ?, updated_at = ? WHERE id = ?').run(
            nextPoStatus,
            now,
            poId,
          );

          return { grnId, grnNumber, nextPoStatus, serialsAdded };
        });

        logAuditEvent({
          actor: req.user,
          action: 'GRN_RECEIVED',
          entityType: 'purchase_order',
          entityId: poId,
          entityLabel: `${po.po_number} / ${result.grnNumber}`,
          summary: `Recorded ${result.grnNumber} against ${po.po_number} (${result.nextPoStatus}, ${result.serialsAdded} serials).`,
          metadata: { delivery_note_ref: deliveryNoteRef, line_count: validLines.length },
          req,
        });
        broadcastEvent('stock:updated', { reason: 'grn_received', poId });
        res.status(201).json(result);
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Unable to record goods received note.',
        });
      }
    },
  );

  // ── 4. Warehouse Serial Number Tracking ───────────────────────────────────
  router.get('/stock/serials', requireRoles('Admin', 'Dispatcher', 'Technician'), (req, res) => {
    const stockItemId = req.query.stock_item_id ? Number(req.query.stock_item_id) : null;
    const status = String(req.query.status || 'all');
    const search = String(req.query.search || '').trim().toLowerCase();

    const where: string[] = [];
    const binds: Array<string | number> = [];
    if (stockItemId) {
      where.push('u.stock_item_id = ?');
      binds.push(stockItemId);
    }
    if (status && status !== 'all') {
      where.push('u.status = ?');
      binds.push(status);
    }
    if (search) {
      const like = `%${search}%`;
      where.push(
        '(LOWER(u.serial_number) LIKE ? OR LOWER(u.mac_address) LIKE ? OR LOWER(si.sku) LIKE ? OR LOWER(si.name) LIKE ? OR LOWER(COALESCE(c.name, \'\')) LIKE ?)',
      );
      binds.push(like, like, like, like, like);
    }

    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const items = db
      .prepare(
        `SELECT u.*, si.sku, si.name as item_name, si.category,
                sup.name as supplier_name, po.po_number,
                c.name as client_name, s.name as site_name, j.jobcard_number
         FROM stock_serial_units u
         JOIN stock_items si ON si.id = u.stock_item_id
         LEFT JOIN suppliers sup ON sup.id = u.supplier_id
         LEFT JOIN purchase_orders po ON po.id = u.po_id
         LEFT JOIN clients c ON c.id = u.client_id
         LEFT JOIN sites s ON s.id = u.site_id
         LEFT JOIN jobcards j ON j.id = u.jobcard_id
         ${clause}
         ORDER BY u.id DESC
         LIMIT 500`,
      )
      .all(...binds);
    res.json({ items });
  });

  router.post(
    '/stock/:id/serials',
    requireRoles('Admin', 'Dispatcher'),
    (req: AuthenticatedRequest, res) => {
      const stockItemId = Number(req.params.id);
      const stockItem = db
        .prepare('SELECT id, sku, name FROM stock_items WHERE id = ?')
        .get(stockItemId) as { id: number; sku: string; name: string } | undefined;
      if (!stockItem) {
        res.status(404).json({ error: 'Stock item not found.' });
        return;
      }

      const rawSerials: string[] = Array.isArray(req.body?.serial_numbers)
        ? req.body.serial_numbers.map((s: unknown) => String(s || '').trim())
        : String(req.body?.serial_numbers || req.body?.serial_number || '')
            .split(/[\n,;]+/)
            .map((s) => s.trim());

      const uniqueSerials = Array.from(new Set(rawSerials.filter(Boolean)));
      if (uniqueSerials.length === 0) {
        res.status(400).json({ error: 'At least one serial number is required.' });
        return;
      }

      const incrementQty = Boolean(req.body?.increment_qty_on_hand);
      const macAddress = uniqueSerials.length === 1 ? String(req.body?.mac_address || '').trim() : '';
      const supplierId = req.body?.supplier_id ? Number(req.body.supplier_id) : null;
      const warrantyExpiry = String(req.body?.warranty_expiry || '').trim();
      const notes = String(req.body?.notes || '').trim();
      const now = new Date().toISOString();

      let added = 0;
      const duplicates: string[] = [];

      runInTransaction(() => {
        for (const sn of uniqueSerials) {
          const exists = db
            .prepare('SELECT id FROM stock_serial_units WHERE serial_number = ?')
            .get(sn) as { id: number } | undefined;
          if (exists) {
            duplicates.push(sn);
            continue;
          }
          db.prepare(
            `INSERT INTO stock_serial_units (stock_item_id, serial_number, mac_address, status, supplier_id, warranty_expiry, notes, created_at, updated_at)
             VALUES (?, ?, ?, 'In Stock', ?, ?, ?, ?, ?)`,
          ).run(stockItemId, sn, macAddress, supplierId, warrantyExpiry, notes, now, now);
          added += 1;
        }
        if (incrementQty && added > 0) {
          db.prepare('UPDATE stock_items SET qty_on_hand = qty_on_hand + ? WHERE id = ?').run(
            added,
            stockItemId,
          );
          db.prepare(
            `INSERT INTO stock_movements (stock_item_id, movement_type, quantity, reference_type, reference_id, serial_batch_notes, performed_by, notes, created_at)
             VALUES (?, 'Stock In', ?, 'Manual', 'SERIAL-REG', ?, ?, 'Registered serialized warehouse units', ?)`,
          ).run(stockItemId, added, uniqueSerials.slice(0, 10).join(', '), req.user!.name, now);
        }
      });

      logAuditEvent({
        actor: req.user,
        action: 'SERIAL_UNITS_REGISTERED',
        entityType: 'stock_item',
        entityId: stockItemId,
        entityLabel: `${stockItem.sku} · ${stockItem.name}`,
        summary: `Registered ${added} serial unit(s) for ${stockItem.sku}${duplicates.length ? ` (${duplicates.length} duplicate skipped)` : ''}.`,
        req,
      });
      broadcastEvent('stock:updated', { reason: 'serials_added', stockItemId });
      res.status(201).json({ added, duplicates });
    },
  );

  router.patch(
    '/stock/serials/:serialId',
    requireRoles('Admin', 'Dispatcher', 'Technician'),
    (req: AuthenticatedRequest, res) => {
      const serialId = Number(req.params.serialId);
      const existing = db
        .prepare('SELECT * FROM stock_serial_units WHERE id = ?')
        .get(serialId) as Record<string, unknown> | undefined;
      if (!existing) {
        res.status(404).json({ error: 'Serial unit not found.' });
        return;
      }

      const nextStatus = (req.body?.status || existing.status) as StockSerialStatus;
      if (!SERIAL_STATUSES.includes(nextStatus)) {
        res.status(400).json({ error: 'Invalid serial unit status.' });
        return;
      }
      const now = new Date().toISOString();
      db.prepare(
        `UPDATE stock_serial_units
         SET status = ?, client_id = ?, site_id = ?, jobcard_id = ?, warranty_expiry = ?, mac_address = ?, notes = ?, updated_at = ?
         WHERE id = ?`,
      ).run(
        nextStatus,
        req.body?.client_id !== undefined
          ? req.body.client_id
            ? Number(req.body.client_id)
            : null
          : existing.client_id != null
            ? Number(existing.client_id)
            : null,
        req.body?.site_id !== undefined
          ? req.body.site_id
            ? Number(req.body.site_id)
            : null
          : existing.site_id != null
            ? Number(existing.site_id)
            : null,
        req.body?.jobcard_id !== undefined
          ? req.body.jobcard_id
            ? Number(req.body.jobcard_id)
            : null
          : existing.jobcard_id != null
            ? Number(existing.jobcard_id)
            : null,
        req.body?.warranty_expiry !== undefined
          ? String(req.body.warranty_expiry).trim()
          : String(existing.warranty_expiry ?? ''),
        req.body?.mac_address !== undefined
          ? String(req.body.mac_address).trim()
          : String(existing.mac_address ?? ''),
        req.body?.notes !== undefined ? String(req.body.notes).trim() : String(existing.notes ?? ''),
        now,
        serialId,
      );

      logAuditEvent({
        actor: req.user,
        action: 'SERIAL_UNIT_UPDATED',
        entityType: 'stock_serial',
        entityId: serialId,
        entityLabel: String(existing.serial_number),
        summary: `Updated serial ${existing.serial_number} status from ${existing.status} to ${nextStatus}.`,
        req,
      });
      broadcastEvent('stock:updated', { reason: 'serial_updated', serialId });
      res.json({ item: db.prepare('SELECT * FROM stock_serial_units WHERE id = ?').get(serialId) });
    },
  );

  // ── 5. RMA / Warranty Claims Tracking ─────────────────────────────────────
  router.get('/rma', (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const params: Array<string | number> = [];
    let where = '';
    if (user.role === 'Client') {
      where = 'WHERE r.client_id = ?';
      params.push(user.client_id!);
    }
    const items = db
      .prepare(
        `SELECT r.*, c.name as client_name, s.name as site_name, a.name as asset_name,
                si.sku as stock_sku, si.name as stock_item_name, sup.name as supplier_name
         FROM rma_claims r
         LEFT JOIN clients c ON c.id = r.client_id
         LEFT JOIN sites s ON s.id = r.site_id
         LEFT JOIN assets a ON a.id = r.asset_id
         LEFT JOIN stock_items si ON si.id = r.stock_item_id
         LEFT JOIN suppliers sup ON sup.id = r.supplier_id
         ${where}
         ORDER BY r.id DESC`,
      )
      .all(...params);
    res.json({ items });
  });

  router.post(
    '/rma',
    requireRoles('Admin', 'Dispatcher', 'Technician'),
    (req: AuthenticatedRequest, res) => {
      const issueDescription = String(req.body?.issue_description || '').trim();
      if (!issueDescription) {
        res.status(400).json({ error: 'Issue description is required.' });
        return;
      }

      const now = new Date().toISOString();
      const year = new Date().getFullYear();
      const rmaNumber = getNextSequentialCode('rma_claims', 'rma_number', `RMA-${year}-`, 101);
      const stockSerialUnitId = req.body?.stock_serial_unit_id
        ? Number(req.body.stock_serial_unit_id)
        : null;
      const loanerStockUnitId = req.body?.loaner_stock_unit_id
        ? Number(req.body.loaner_stock_unit_id)
        : null;

      const createdId = runInTransaction(() => {
        const ins = db
          .prepare(
            `INSERT INTO rma_claims (rma_number, client_id, site_id, asset_id, stock_item_id, stock_serial_unit_id, supplier_id, vendor_rma_ref, serial_number, loaner_serial_number, loaner_stock_unit_id, warranty_status, issue_description, status, sent_date, expected_return_date, returned_date, resolution_notes, created_by, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Logged', ?, ?, '', ?, ?, ?, ?)`,
          )
          .run(
            rmaNumber,
            req.body?.client_id ? Number(req.body.client_id) : null,
            req.body?.site_id ? Number(req.body.site_id) : null,
            req.body?.asset_id ? Number(req.body.asset_id) : null,
            req.body?.stock_item_id ? Number(req.body.stock_item_id) : null,
            stockSerialUnitId,
            req.body?.supplier_id ? Number(req.body.supplier_id) : null,
            String(req.body?.vendor_rma_ref || '').trim(),
            String(req.body?.serial_number || '').trim(),
            String(req.body?.loaner_serial_number || '').trim(),
            loanerStockUnitId,
            ['Under Warranty', 'Extended / AMC', 'Out of Warranty', 'Unknown'].includes(
              String(req.body?.warranty_status),
            )
              ? String(req.body.warranty_status)
              : 'Under Warranty',
            issueDescription,
            String(req.body?.sent_date || '').trim(),
            String(req.body?.expected_return_date || '').trim(),
            String(req.body?.resolution_notes || '').trim(),
            req.user!.name,
            now,
            now,
          );

        if (stockSerialUnitId) {
          db.prepare(
            `UPDATE stock_serial_units SET status = 'RMA / Defective', updated_at = ? WHERE id = ?`,
          ).run(now, stockSerialUnitId);
        }
        if (loanerStockUnitId) {
          db.prepare(
            `UPDATE stock_serial_units SET status = 'Reserved', client_id = COALESCE(?, client_id), updated_at = ? WHERE id = ?`,
          ).run(req.body?.client_id ? Number(req.body.client_id) : null, now, loanerStockUnitId);
        }
        return Number(ins.lastInsertRowid);
      });

      logAuditEvent({
        actor: req.user,
        action: 'RMA_CREATED',
        entityType: 'rma',
        entityId: createdId,
        entityLabel: rmaNumber,
        summary: `Logged RMA claim ${rmaNumber} (SN: ${req.body?.serial_number || 'N/A'}).`,
        req,
      });
      broadcastEvent('stock:updated', { reason: 'rma_created' });
      res.status(201).json({
        item: db.prepare('SELECT * FROM rma_claims WHERE id = ?').get(createdId),
      });
    },
  );

  router.patch(
    '/rma/:id',
    requireRoles('Admin', 'Dispatcher', 'Technician'),
    (req: AuthenticatedRequest, res) => {
      const id = Number(req.params.id);
      const existing = db.prepare('SELECT * FROM rma_claims WHERE id = ?').get(id) as
        | Record<string, unknown>
        | undefined;
      if (!existing) {
        res.status(404).json({ error: 'RMA claim not found.' });
        return;
      }

      const nextStatus = (req.body?.status || existing.status) as RmaStatus;
      if (!RMA_STATUSES.includes(nextStatus)) {
        res.status(400).json({ error: 'Invalid RMA status.' });
        return;
      }

      const now = new Date().toISOString();
      const returnedDate =
        req.body?.returned_date !== undefined
          ? String(req.body.returned_date).trim()
          : (nextStatus === 'Returned to Client' || nextStatus === 'Closed') &&
              !existing.returned_date
            ? now.slice(0, 10)
            : String(existing.returned_date || '');

      runInTransaction(() => {
        db.prepare(
          `UPDATE rma_claims
           SET status = ?, vendor_rma_ref = ?, loaner_serial_number = ?, sent_date = ?, expected_return_date = ?, returned_date = ?, warranty_status = ?, resolution_notes = ?, updated_at = ?
           WHERE id = ?`,
        ).run(
          nextStatus,
          req.body?.vendor_rma_ref !== undefined
            ? String(req.body.vendor_rma_ref).trim()
            : String(existing.vendor_rma_ref ?? ''),
          req.body?.loaner_serial_number !== undefined
            ? String(req.body.loaner_serial_number).trim()
            : String(existing.loaner_serial_number ?? ''),
          req.body?.sent_date !== undefined
            ? String(req.body.sent_date).trim()
            : String(existing.sent_date ?? ''),
          req.body?.expected_return_date !== undefined
            ? String(req.body.expected_return_date).trim()
            : String(existing.expected_return_date ?? ''),
          returnedDate,
          req.body?.warranty_status !== undefined
            ? String(req.body.warranty_status)
            : String(existing.warranty_status ?? ''),
          req.body?.resolution_notes !== undefined
            ? String(req.body.resolution_notes).trim()
            : String(existing.resolution_notes ?? ''),
          now,
          id,
        );

        // If RMA is closed/returned and linked to a defective warehouse unit, restore or mark returned
        if (
          existing.stock_serial_unit_id &&
          (nextStatus === 'Returned to Client' || nextStatus === 'Closed')
        ) {
          const restoredStatus =
            req.body?.restore_serial_status === 'In Stock' ? 'In Stock' : 'Returned';
          db.prepare('UPDATE stock_serial_units SET status = ?, updated_at = ? WHERE id = ?').run(
            restoredStatus,
            now,
            Number(existing.stock_serial_unit_id),
          );
        }
      });

      logAuditEvent({
        actor: req.user,
        action: 'RMA_UPDATED',
        entityType: 'rma',
        entityId: id,
        entityLabel: String(existing.rma_number),
        summary: `Updated RMA ${existing.rma_number} status from ${existing.status} to ${nextStatus}.`,
        req,
      });
      broadcastEvent('stock:updated', { reason: 'rma_updated', id });
      res.json({ item: db.prepare('SELECT * FROM rma_claims WHERE id = ?').get(id) });
    },
  );

  // ── 6. Internal Team Chat, Shift-Handover Feed & @Mentions ────────────────
  router.get('/team/staff', requireRoles('Admin', 'Dispatcher', 'Technician'), (_req, res) => {
    const items = db
      .prepare(
        `SELECT id, name, email, role, specialty FROM users WHERE active = 1 AND role != 'Client' ORDER BY name ASC`,
      )
      .all();
    res.json({ items });
  });

  router.get(
    '/team/messages',
    requireRoles('Admin', 'Dispatcher', 'Technician'),
    (req, res) => {
      const channelRaw = String(req.query.channel || 'general');
      const channel = TEAM_CHANNELS.includes(channelRaw as TeamChannel)
        ? channelRaw
        : 'general';
      const search = String(req.query.search || '').trim().toLowerCase();
      const pinnedOnly = req.query.pinned === 'true';

      const where: string[] = ['m.channel = ?'];
      const binds: Array<string | number> = [channel];
      if (pinnedOnly) where.push('m.pinned = 1');
      if (search) {
        where.push('(LOWER(m.body) LIKE ? OR LOWER(m.author_name) LIKE ?)');
        binds.push(`%${search}%`, `%${search}%`);
      }

      const rows = db
        .prepare(
          `SELECT m.*, t.ticket_number, t.ticket_code
           FROM team_messages m
           LEFT JOIN tickets t ON t.id = m.ticket_id
           WHERE ${where.join(' AND ')}
           ORDER BY m.id DESC
           LIMIT 120`,
        )
        .all(...binds) as Array<Record<string, unknown>>;

      const items = rows.reverse().map((r) => {
        let mentions: Array<{ user_id: number; name: string }> = [];
        try {
          mentions = JSON.parse(String(r.mentions_json || '[]'));
        } catch {
          mentions = [];
        }
        return {
          ...r,
          mentions,
        };
      });
      res.json({ items });
    },
  );

  router.post(
    '/team/messages',
    requireRoles('Admin', 'Dispatcher', 'Technician'),
    async (req: AuthenticatedRequest, res) => {
      const body = String(req.body?.body || '').trim();
      if (!body) {
        res.status(400).json({ error: 'Message text is required.' });
        return;
      }
      if (body.length > 4000) {
        res.status(400).json({ error: 'Message is too long (max 4,000 characters).' });
        return;
      }
      const channelRaw = String(req.body?.channel || 'general');
      const channel: TeamChannel = TEAM_CHANNELS.includes(channelRaw as TeamChannel)
        ? (channelRaw as TeamChannel)
        : 'general';
      const ticketId = req.body?.ticket_id ? Number(req.body.ticket_id) : null;
      const shiftLabel = String(req.body?.shift_label || '').trim().slice(0, 60);
      const pinned =
        (req.user!.role === 'Admin' || req.user!.role === 'Dispatcher') && Boolean(req.body?.pinned)
          ? 1
          : 0;
      const now = new Date().toISOString();

      let ticketCode: string | null = null;
      if (ticketId) {
        const t = db
          .prepare('SELECT ticket_code, ticket_number FROM tickets WHERE id = ?')
          .get(ticketId) as { ticket_code: string | null; ticket_number: string } | undefined;
        ticketCode = t?.ticket_code || t?.ticket_number || null;
      }

      const ins = db
        .prepare(
          `INSERT INTO team_messages (channel, author_id, author_name, author_role, body, ticket_id, mentions_json, pinned, shift_label, created_at)
           VALUES (?, ?, ?, ?, ?, ?, '[]', ?, ?, ?)`,
        )
        .run(
          channel,
          req.user!.id,
          req.user!.name,
          req.user!.role,
          body,
          ticketId,
          pinned,
          shiftLabel,
          now,
        );
      const msgId = Number(ins.lastInsertRowid);

      const mentions = await processInternalMentions({
        body,
        actor: req.user!,
        sourceType: 'team_chat',
        sourceId: msgId,
        channel,
        ticketId,
        ticketCode,
      });

      if (mentions.length > 0) {
        db.prepare('UPDATE team_messages SET mentions_json = ? WHERE id = ?').run(
          JSON.stringify(mentions),
          msgId,
        );
      }

      const created = {
        id: msgId,
        channel,
        author_id: req.user!.id,
        author_name: req.user!.name,
        author_role: req.user!.role,
        body,
        ticket_id: ticketId,
        ticket_code: ticketCode,
        mentions,
        pinned,
        shift_label: shiftLabel,
        created_at: now,
      };
      broadcastEvent('team:message', { channel, messageId: msgId });
      res.status(201).json({ item: created });
    },
  );

  router.patch(
    '/team/messages/:id/pin',
    requireRoles('Admin', 'Dispatcher'),
    (req: AuthenticatedRequest, res) => {
      const id = Number(req.params.id);
      const row = db
        .prepare('SELECT id, pinned, channel FROM team_messages WHERE id = ?')
        .get(id) as { id: number; pinned: number; channel: string } | undefined;
      if (!row) {
        res.status(404).json({ error: 'Message not found.' });
        return;
      }
      const nextPin = req.body?.pinned !== undefined ? (req.body.pinned ? 1 : 0) : row.pinned ? 0 : 1;
      db.prepare('UPDATE team_messages SET pinned = ? WHERE id = ?').run(nextPin, id);
      broadcastEvent('team:message', { channel: row.channel, messageId: id, pinned: nextPin });
      res.json({ ok: true, pinned: nextPin });
    },
  );

  router.get(
    '/team/mentions/unread',
    requireRoles('Admin', 'Dispatcher', 'Technician'),
    (req: AuthenticatedRequest, res) => {
      const items = db
        .prepare(
          `SELECT tm.*, t.ticket_code
           FROM team_mentions tm
           LEFT JOIN tickets t ON t.id = tm.ticket_id
           WHERE tm.mentioned_user_id = ? AND tm.is_read = 0
           ORDER BY tm.id DESC
           LIMIT 30`,
        )
        .all(req.user!.id);
      res.json({ count: items.length, items });
    },
  );

  router.post(
    '/team/mentions/mark-read',
    requireRoles('Admin', 'Dispatcher', 'Technician'),
    (req: AuthenticatedRequest, res) => {
      db.prepare('UPDATE team_mentions SET is_read = 1 WHERE mentioned_user_id = ?').run(
        req.user!.id,
      );
      res.json({ ok: true });
    },
  );

  // ── Delivery Notes (DNotes) ───────────────────────────────────────────────
  const DNOTE_STATUSES: DeliveryNoteStatus[] = [
    'Draft',
    'Dispatched',
    'Delivered',
    'Signed',
    'Cancelled',
  ];

  function isValidSignatureDataUrl(val: unknown): val is string {
    if (typeof val !== 'string') return false;
    return (
      val.length <= 350_000 &&
      /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(val.trim())
    );
  }

  function loadDeliveryNotes(whereClause = '', params: Array<string | number> = []): DeliveryNoteRecord[] {
    const rows = db
      .prepare(
        `SELECT dn.*,
                c.name AS client_name,
                s.name AS site_name,
                inv.invoice_number,
                q.quote_number,
                jc.jobcard_number
         FROM delivery_notes dn
         LEFT JOIN clients c ON c.id = dn.client_id
         LEFT JOIN sites s ON s.id = dn.site_id
         LEFT JOIN invoices inv ON inv.id = dn.invoice_id
         LEFT JOIN quotes q ON q.id = dn.quote_id
         LEFT JOIN jobcards jc ON jc.id = dn.jobcard_id
         ${whereClause}
         ORDER BY dn.id DESC`,
      )
      .all(...params) as unknown as Array<Omit<DeliveryNoteRecord, 'items'>>;

    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.id);
    const placeholders = ids.map(() => '?').join(',');
    const itemRows = db
      .prepare(`SELECT * FROM delivery_note_items WHERE delivery_note_id IN (${placeholders}) ORDER BY id ASC`)
      .all(...ids) as unknown as DeliveryNoteItemRecord[];

    const byNote = new Map<number, DeliveryNoteItemRecord[]>();
    for (const item of itemRows) {
      const list = byNote.get(item.delivery_note_id) || [];
      list.push(item);
      byNote.set(item.delivery_note_id, list);
    }
    return rows.map((r) => ({ ...r, items: byNote.get(r.id) || [] }));
  }

  function buildDeliveryNoteHtml(dn: DeliveryNoteRecord): string {
    const settings = getAppSettings();
    const company = settings.company_legal_name || settings.company_name || 'Codexict Solutions Ltd';
    const itemRows = dn.items
      .map(
        (it, idx) => `
          <tr>
            <td style="padding:8px 10px;border-bottom:1px solid #e2e8f0;color:#64748b;">${idx + 1}</td>
            <td style="padding:8px 10px;border-bottom:1px solid #e2e8f0;">
              <div style="font-weight:600;color:#0f172a;">${escapeHtml(it.description)}</div>
              ${it.serial_numbers ? `<div style="font-family:monospace;font-size:11px;color:#475569;margin-top:2px;">S/N: ${escapeHtml(it.serial_numbers)}</div>` : ''}
            </td>
            <td style="padding:8px 10px;border-bottom:1px solid #e2e8f0;text-align:center;">${escapeHtml(it.unit || 'unit')}</td>
            <td style="padding:8px 10px;border-bottom:1px solid #e2e8f0;text-align:right;font-family:monospace;">${Number(it.qty_ordered)}</td>
            <td style="padding:8px 10px;border-bottom:1px solid #e2e8f0;text-align:right;font-family:monospace;font-weight:700;">${Number(it.qty_delivered)}</td>
          </tr>`,
      )
      .join('');

    const signatureBlock =
      dn.recipient_signature_data && isValidSignatureDataUrl(dn.recipient_signature_data)
        ? `<img src="${dn.recipient_signature_data}" alt="Recipient signature" style="max-height:70px;max-width:240px;display:block;margin-top:4px;" />`
        : `<div style="height:48px;border-bottom:1px dashed #94a3b8;margin-top:12px;"></div>`;

    return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Delivery Note ${escapeHtml(dn.dnote_number)}</title>
  <style>
    body { font-family: Arial, Helvetica, sans-serif; color: #0f172a; margin: 28px; font-size: 13px; }
    @media print { body { margin: 12px; } }
  </style>
</head>
<body>
  <div style="display:flex;justify-content:space-between;align-items:flex-start;border-bottom:2px solid #0f172a;padding-bottom:14px;margin-bottom:20px;">
    <div>
      <h1 style="margin:0;font-size:20px;">${escapeHtml(company)}</h1>
      <div style="color:#475569;margin-top:4px;font-size:12px;">
        ${[settings.company_address_line1, settings.company_address_line2].filter(Boolean).map(escapeHtml).join(', ')}
      </div>
      <div style="color:#475569;font-size:12px;">
        ${[settings.company_email || settings.notifications_from_email, settings.company_phone].filter(Boolean).map(escapeHtml).join(' &middot; ')}
      </div>
    </div>
    <div style="text-align:right;">
      <div style="font-size:18px;font-weight:700;letter-spacing:0.04em;">DELIVERY NOTE</div>
      <div style="font-family:monospace;font-size:14px;font-weight:700;margin-top:4px;">${escapeHtml(dn.dnote_number)}</div>
      <div style="font-size:12px;color:#475569;margin-top:2px;">Date: <strong>${escapeHtml(dn.delivery_date)}</strong> &middot; Status: <strong>${escapeHtml(dn.status)}</strong></div>
    </div>
  </div>

  <div style="display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-bottom:20px;font-size:12px;">
    <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px;padding:12px;">
      <div style="font-weight:700;color:#475569;text-transform:uppercase;font-size:10px;margin-bottom:4px;">Deliver To</div>
      <div style="font-weight:700;font-size:13px;">${escapeHtml(dn.client_name || 'Client')}</div>
      ${dn.site_name ? `<div style="color:#334155;margin-top:2px;">Site: ${escapeHtml(dn.site_name)}</div>` : ''}
      ${dn.invoice_number ? `<div style="color:#334155;margin-top:2px;">Invoice Ref: <strong>${escapeHtml(dn.invoice_number)}</strong></div>` : ''}
      ${dn.quote_number ? `<div style="color:#334155;margin-top:2px;">Quote Ref: <strong>${escapeHtml(dn.quote_number)}</strong></div>` : ''}
      ${dn.jobcard_number ? `<div style="color:#334155;margin-top:2px;">Jobcard Ref: <strong>${escapeHtml(dn.jobcard_number)}</strong></div>` : ''}
    </div>
    <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px;padding:12px;">
      <div style="font-weight:700;color:#475569;text-transform:uppercase;font-size:10px;margin-bottom:4px;">Dispatch Details</div>
      <div>Dispatched By: <strong>${escapeHtml(dn.dispatched_by || dn.created_by)}</strong></div>
      <div>Driver / Courier: <strong>${escapeHtml(dn.driver_name || '—')}</strong></div>
      <div>Vehicle Reg: <strong>${escapeHtml(dn.vehicle_reg || '—')}</strong></div>
    </div>
  </div>

  <table style="width:100%;border-collapse:collapse;font-size:12px;margin-bottom:18px;">
    <thead>
      <tr style="background:#f1f5f9;border-bottom:1px solid #cbd5e1;text-align:left;">
        <th style="padding:8px 10px;width:36px;">#</th>
        <th style="padding:8px 10px;">Description &amp; Serial Numbers</th>
        <th style="padding:8px 10px;text-align:center;width:70px;">Unit</th>
        <th style="padding:8px 10px;text-align:right;width:85px;">Ordered</th>
        <th style="padding:8px 10px;text-align:right;width:85px;">Delivered</th>
      </tr>
    </thead>
    <tbody>
      ${itemRows || '<tr><td colspan="5" style="padding:16px;text-align:center;color:#64748b;">No items listed.</td></tr>'}
    </tbody>
  </table>

  ${dn.notes ? `<div style="font-size:12px;color:#334155;background:#f8fafc;border-left:3px solid #0f172a;padding:10px 12px;margin-bottom:20px;"><strong>Notes:</strong> ${escapeHtml(dn.notes)}</div>` : ''}

  <div style="display:grid;grid-template-columns:1fr 1fr;gap:24px;margin-top:26px;font-size:12px;">
    <div style="border:1px solid #e2e8f0;border-radius:6px;padding:12px;">
      <div style="font-weight:700;color:#475569;text-transform:uppercase;font-size:10px;">Dispatched By</div>
      <div style="margin-top:6px;">Name: <strong>${escapeHtml(dn.dispatched_by || dn.created_by)}</strong></div>
      <div style="margin-top:4px;">Date: <strong>${escapeHtml(dn.delivery_date)}</strong></div>
      <div style="height:48px;border-bottom:1px dashed #94a3b8;margin-top:12px;"></div>
    </div>
    <div style="border:1px solid #e2e8f0;border-radius:6px;padding:12px;">
      <div style="font-weight:700;color:#475569;text-transform:uppercase;font-size:10px;">Received In Good Order By</div>
      <div style="margin-top:6px;">Name: <strong>${escapeHtml(dn.recipient_name || '____________________')}</strong></div>
      <div style="margin-top:4px;">Phone / ID: <strong>${escapeHtml([dn.recipient_phone, dn.recipient_id_no].filter(Boolean).join(' · ') || '____________________')}</strong></div>
      ${signatureBlock}
      ${dn.signed_at ? `<div style="font-size:10px;color:#64748b;margin-top:4px;">Signed: ${escapeHtml(dn.signed_at)}</div>` : ''}
    </div>
  </div>
</body>
</html>`;
  }

  router.get('/delivery-notes', (req: AuthenticatedRequest, res) => {
    const isClient = req.user?.role === 'Client';
    if (isClient) {
      if (!req.user?.client_id) {
        res.json({ items: [] });
        return;
      }
      res.json({ items: loadDeliveryNotes('WHERE dn.client_id = ?', [req.user.client_id]) });
      return;
    }
    res.json({ items: loadDeliveryNotes() });
  });

  router.post(
    '/delivery-notes',
    requireRoles('Admin', 'Dispatcher', 'Technician'),
    (req: AuthenticatedRequest, res) => {
      const clientId = Number(req.body?.client_id);
      if (!clientId) {
        res.status(400).json({ error: 'Client is required.' });
        return;
      }
      const rawItems = Array.isArray(req.body?.items) ? req.body.items : [];
      const items = rawItems
        .map((it: Record<string, unknown>) => ({
          stock_item_id: it.stock_item_id ? Number(it.stock_item_id) : null,
          description: String(it.description || '').trim(),
          serial_numbers: String(it.serial_numbers || '').trim(),
          unit: String(it.unit || 'unit').trim() || 'unit',
          qty_ordered: Math.max(0, Number(it.qty_ordered ?? it.qty_delivered ?? 1)),
          qty_delivered: Math.max(0, Number(it.qty_delivered ?? it.qty_ordered ?? 1)),
          notes: String(it.notes || '').trim(),
        }))
        .filter((it: { description: string }) => it.description.length > 0);

      if (items.length === 0) {
        res.status(400).json({ error: 'Add at least one line item to the delivery note.' });
        return;
      }

      const year = new Date().getFullYear();
      const now = new Date().toISOString();
      const deliveryDate = String(req.body?.delivery_date || now.slice(0, 10)).trim();
      const status: DeliveryNoteStatus = DNOTE_STATUSES.includes(req.body?.status)
        ? req.body.status
        : 'Draft';

      const createdId = runInTransaction(() => {
        const dnoteNumber = getNextSequentialCode('delivery_notes', 'dnote_number', `DN-${year}-`, 101);
        const info = db
          .prepare(
            `INSERT INTO delivery_notes
              (dnote_number, client_id, site_id, invoice_id, quote_id, jobcard_id, status, delivery_date, dispatched_by, driver_name, vehicle_reg, recipient_name, recipient_phone, recipient_id_no, notes, created_by, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            dnoteNumber,
            clientId,
            req.body?.site_id ? Number(req.body.site_id) : null,
            req.body?.invoice_id ? Number(req.body.invoice_id) : null,
            req.body?.quote_id ? Number(req.body.quote_id) : null,
            req.body?.jobcard_id ? Number(req.body.jobcard_id) : null,
            status,
            deliveryDate,
            String(req.body?.dispatched_by || req.user!.name).trim(),
            String(req.body?.driver_name || '').trim(),
            String(req.body?.vehicle_reg || '').trim(),
            String(req.body?.recipient_name || '').trim(),
            String(req.body?.recipient_phone || '').trim(),
            String(req.body?.recipient_id_no || '').trim(),
            String(req.body?.notes || '').trim(),
            req.user!.name,
            now,
            now,
          );
        const dnId = Number(info.lastInsertRowid);
        const insertItem = db.prepare(
          `INSERT INTO delivery_note_items (delivery_note_id, stock_item_id, description, serial_numbers, unit, qty_ordered, qty_delivered, notes)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const it of items) {
          insertItem.run(
            dnId,
            it.stock_item_id,
            it.description,
            it.serial_numbers,
            it.unit,
            it.qty_ordered,
            it.qty_delivered,
            it.notes,
          );
        }
        return dnId;
      });

      const created = loadDeliveryNotes('WHERE dn.id = ?', [createdId])[0];
      logAuditEvent({
        actor: req.user,
        action: 'DELIVERY_NOTE_CREATED',
        entityType: 'delivery_note',
        entityId: created.id,
        entityLabel: created.dnote_number,
        summary: `Created delivery note ${created.dnote_number} for ${created.client_name || 'Client'}.`,
        req,
      });
      broadcastEvent('delivery_note:updated', { id: created.id });
      res.status(201).json({ item: created });
    },
  );

  router.post(
    '/delivery-notes/from-invoice/:invoiceId',
    requireRoles('Admin', 'Dispatcher'),
    (req: AuthenticatedRequest, res) => {
      const invoiceId = Number(req.params.invoiceId);
      const inv = db
        .prepare('SELECT id, invoice_number, quote_id, client_id, site_id, title FROM invoices WHERE id = ?')
        .get(invoiceId) as
        | {
            id: number;
            invoice_number: string;
            quote_id: number | null;
            client_id: number;
            site_id: number | null;
            title: string;
          }
        | undefined;
      if (!inv) {
        res.status(404).json({ error: 'Invoice not found.' });
        return;
      }

      const invItems = db
        .prepare('SELECT stock_item_id, description, quantity FROM invoice_items WHERE invoice_id = ? ORDER BY id ASC')
        .all(invoiceId) as Array<{
        stock_item_id: number | null;
        description: string;
        quantity: number;
      }>;

      const year = new Date().getFullYear();
      const now = new Date().toISOString();

      const createdId = runInTransaction(() => {
        const dnoteNumber = getNextSequentialCode('delivery_notes', 'dnote_number', `DN-${year}-`, 101);
        const info = db
          .prepare(
            `INSERT INTO delivery_notes
              (dnote_number, client_id, site_id, invoice_id, quote_id, status, delivery_date, dispatched_by, notes, created_by, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, 'Draft', ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            dnoteNumber,
            inv.client_id,
            inv.site_id,
            inv.id,
            inv.quote_id,
            now.slice(0, 10),
            req.user!.name,
            `Generated from invoice ${inv.invoice_number}${inv.title ? ` — ${inv.title}` : ''}`,
            req.user!.name,
            now,
            now,
          );
        const dnId = Number(info.lastInsertRowid);
        const insertItem = db.prepare(
          `INSERT INTO delivery_note_items (delivery_note_id, stock_item_id, description, serial_numbers, unit, qty_ordered, qty_delivered, notes)
           VALUES (?, ?, ?, '', 'unit', ?, ?, '')`,
        );
        if (invItems.length > 0) {
          for (const it of invItems) {
            insertItem.run(dnId, it.stock_item_id, it.description, Number(it.quantity), Number(it.quantity));
          }
        } else {
          insertItem.run(dnId, null, inv.title || `Delivery for ${inv.invoice_number}`, 1, 1);
        }
        return dnId;
      });

      const created = loadDeliveryNotes('WHERE dn.id = ?', [createdId])[0];
      logAuditEvent({
        actor: req.user,
        action: 'DELIVERY_NOTE_CREATED_FROM_INVOICE',
        entityType: 'delivery_note',
        entityId: created.id,
        entityLabel: created.dnote_number,
        summary: `Generated delivery note ${created.dnote_number} from invoice ${inv.invoice_number}.`,
        req,
      });
      broadcastEvent('delivery_note:updated', { id: created.id });
      res.status(201).json({ item: created });
    },
  );

  router.patch(
    '/delivery-notes/:id',
    requireRoles('Admin', 'Dispatcher', 'Technician'),
    (req: AuthenticatedRequest, res) => {
      const id = Number(req.params.id);
      const existing = db.prepare('SELECT * FROM delivery_notes WHERE id = ?').get(id) as
        | Record<string, unknown>
        | undefined;
      if (!existing) {
        res.status(404).json({ error: 'Delivery note not found.' });
        return;
      }

      const nextStatus = (req.body?.status || existing.status) as DeliveryNoteStatus;
      if (!DNOTE_STATUSES.includes(nextStatus)) {
        res.status(400).json({ error: 'Invalid delivery note status.' });
        return;
      }

      let signatureData: string | null =
        typeof existing.recipient_signature_data === 'string'
          ? existing.recipient_signature_data
          : null;
      let signedAt: string | null =
        typeof existing.signed_at === 'string' ? existing.signed_at : null;
      const now = new Date().toISOString();

      if (req.body?.recipient_signature_data !== undefined) {
        if (req.body.recipient_signature_data === null || req.body.recipient_signature_data === '') {
          signatureData = null;
          signedAt = null;
        } else if (!isValidSignatureDataUrl(req.body.recipient_signature_data)) {
          res.status(400).json({ error: 'Invalid signature image format.' });
          return;
        } else {
          signatureData = String(req.body.recipient_signature_data).trim();
          signedAt = now;
        }
      }

      db.prepare(
        `UPDATE delivery_notes
         SET status = ?, delivery_date = ?, dispatched_by = ?, driver_name = ?, vehicle_reg = ?,
             recipient_name = ?, recipient_phone = ?, recipient_id_no = ?,
             recipient_signature_data = ?, signed_at = ?, notes = ?, updated_at = ?
         WHERE id = ?`,
      ).run(
        signatureData && req.body?.status === undefined ? 'Signed' : nextStatus,
        req.body?.delivery_date !== undefined
          ? String(req.body.delivery_date).trim()
          : String(existing.delivery_date ?? ''),
        req.body?.dispatched_by !== undefined
          ? String(req.body.dispatched_by).trim()
          : String(existing.dispatched_by ?? ''),
        req.body?.driver_name !== undefined
          ? String(req.body.driver_name).trim()
          : String(existing.driver_name ?? ''),
        req.body?.vehicle_reg !== undefined
          ? String(req.body.vehicle_reg).trim()
          : String(existing.vehicle_reg ?? ''),
        req.body?.recipient_name !== undefined
          ? String(req.body.recipient_name).trim()
          : String(existing.recipient_name ?? ''),
        req.body?.recipient_phone !== undefined
          ? String(req.body.recipient_phone).trim()
          : String(existing.recipient_phone ?? ''),
        req.body?.recipient_id_no !== undefined
          ? String(req.body.recipient_id_no).trim()
          : String(existing.recipient_id_no ?? ''),
        signatureData,
        signedAt,
        req.body?.notes !== undefined ? String(req.body.notes).trim() : String(existing.notes ?? ''),
        now,
        id,
      );

      const updated = loadDeliveryNotes('WHERE dn.id = ?', [id])[0];
      logAuditEvent({
        actor: req.user,
        action: 'DELIVERY_NOTE_UPDATED',
        entityType: 'delivery_note',
        entityId: updated.id,
        entityLabel: updated.dnote_number,
        summary: `Updated delivery note ${updated.dnote_number} (${updated.status}).`,
        req,
      });
      broadcastEvent('delivery_note:updated', { id: updated.id });
      res.json({ item: updated });
    },
  );

  router.get('/delivery-notes/:id/html', (req: AuthenticatedRequest, res) => {
    const id = Number(req.params.id);
    const dn = loadDeliveryNotes('WHERE dn.id = ?', [id])[0];
    if (!dn) {
      res.status(404).json({ error: 'Delivery note not found.' });
      return;
    }
    if (req.user?.role === 'Client' && dn.client_id !== req.user.client_id) {
      res.status(403).json({ error: 'Forbidden: cannot access another client delivery note.' });
      return;
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(buildDeliveryNoteHtml(dn));
  });

  router.post(
    '/delivery-notes/:id/email',
    requireRoles('Admin', 'Dispatcher'),
    async (req: AuthenticatedRequest, res) => {
      const id = Number(req.params.id);
      const dn = loadDeliveryNotes('WHERE dn.id = ?', [id])[0];
      if (!dn) {
        res.status(404).json({ error: 'Delivery note not found.' });
        return;
      }
      const clientRow = db
        .prepare('SELECT email, name FROM clients WHERE id = ?')
        .get(dn.client_id) as { email: string; name: string } | undefined;
      const recipientEmail = String(req.body?.recipient_email || clientRow?.email || '')
        .trim()
        .toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipientEmail)) {
        res.status(400).json({ error: 'A valid recipient email address is required.' });
        return;
      }

      const fromAddress = getNotificationsFromAddress();
      const html = buildDeliveryNoteHtml(dn);
      const log = await dispatchTicketNotification({
        ticketId: null,
        recipientEmail,
        recipientName: dn.recipient_name || clientRow?.name || dn.client_name || 'Client',
        eventType: 'DELIVERY_NOTE_SENT',
        subject: `Delivery Note ${dn.dnote_number} from ${getAppSettings().company_name || 'Codexict Solutions'}`,
        bodyText: `Please find Delivery Note ${dn.dnote_number} dated ${dn.delivery_date} for ${dn.client_name || 'your account'}.`,
        html,
        fromAddress,
        replyTo: fromAddress,
      });

      const now = new Date().toISOString();
      db.prepare('UPDATE delivery_notes SET emailed_at = ?, updated_at = ? WHERE id = ?').run(
        now,
        now,
        id,
      );
      logAuditEvent({
        actor: req.user,
        action: 'DELIVERY_NOTE_EMAILED',
        entityType: 'delivery_note',
        entityId: dn.id,
        entityLabel: dn.dnote_number,
        summary: `Emailed delivery note ${dn.dnote_number} to ${recipientEmail} (${log.delivery_status}).`,
        req,
      });
      res.json({ ok: true, log });
    },
  );

  router.delete(
    '/delivery-notes/:id',
    requireRoles('Admin'),
    (req: AuthenticatedRequest, res) => {
      const id = Number(req.params.id);
      const existing = db
        .prepare('SELECT id, dnote_number FROM delivery_notes WHERE id = ?')
        .get(id) as { id: number; dnote_number: string } | undefined;
      if (!existing) {
        res.status(404).json({ error: 'Delivery note not found.' });
        return;
      }
      db.prepare('DELETE FROM delivery_notes WHERE id = ?').run(id);
      logAuditEvent({
        actor: req.user,
        action: 'DELIVERY_NOTE_DELETED',
        entityType: 'delivery_note',
        entityId: existing.id,
        entityLabel: existing.dnote_number,
        summary: `Deleted delivery note ${existing.dnote_number}.`,
        req,
      });
      broadcastEvent('delivery_note:updated', { id });
      res.json({ ok: true });
    },
  );
}
