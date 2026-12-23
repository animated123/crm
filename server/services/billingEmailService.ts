import { db } from '../db.ts';
import type {
  AppSettingsRecord,
  ClientStatementData,
  ClientStatementLine,
  CommercialLineItem,
  InvoiceRecord,
  NotificationLogRecord,
  QuoteRecord,
} from '../../shared/types.ts';
import { dispatchTicketNotification, getBillingFromAddress } from './emailService.ts';
import {
  buildClientStatementHtml,
  buildCommercialDocumentHtml,
  generatePdfBufferFromHtml,
  getApdfConfigStatus,
  getEmbeddedLogoDataUri,
  type PdfClientDetails,
} from './pdfService.ts';
import { getAppSettings } from './settingsService.ts';

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatMoney(amount: number, currency: 'USD' | 'KES' | 'EUR' | 'GBP'): string {
  const num = Number(amount || 0);
  if (currency === 'KES') {
    return `KSh ${new Intl.NumberFormat('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(num)}`;
  }
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(num);
}

function parseEmailList(raw: unknown): string[] {
  if (!raw) return [];
  const items = Array.isArray(raw) ? raw : String(raw).split(/[;,]/);
  return Array.from(
    new Set(
      items
        .map((e) => String(e || '').trim().toLowerCase())
        .filter((e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)),
    ),
  );
}

export async function emailCommercialDocument(params: {
  kind: 'Invoice' | 'Quote';
  id: number;
  recipientEmail?: string;
  cc?: string | string[] | null;
  subject?: string;
  message?: string;
  actorName: string;
}): Promise<{
  log: NotificationLogRecord;
  pdf_attached: boolean;
  recipient_email: string;
  warning?: string;
}> {
  const isInvoice = params.kind === 'Invoice';
  const row = db
    .prepare(
      isInvoice
        ? `SELECT i.*, c.name as client_name, c.email as client_email, c.phone as client_phone, c.tax_id as client_tax_id, c.billing_address as client_billing_address, s.name as site_name
           FROM invoices i
           JOIN clients c ON c.id = i.client_id
           JOIN sites s ON s.id = i.site_id
           WHERE i.id = ?`
        : `SELECT q.*, c.name as client_name, c.email as client_email, c.phone as client_phone, c.tax_id as client_tax_id, c.billing_address as client_billing_address, s.name as site_name
           FROM quotes q
           JOIN clients c ON c.id = q.client_id
           JOIN sites s ON s.id = q.site_id
           WHERE q.id = ?`,
    )
    .get(params.id) as
    | (Record<string, unknown> & {
        id: number;
        client_id: number;
        title: string;
        total_amount: number;
        invoice_number?: string;
        quote_number?: string;
        balance_due?: number;
        due_date?: string;
        valid_until?: string;
        client_name?: string;
        client_email?: string;
        client_phone?: string;
        client_tax_id?: string;
        client_billing_address?: string;
      })
    | undefined;

  if (!row) {
    throw new Error(`${params.kind} not found.`);
  }

  const recipientEmail = String(params.recipientEmail || row.client_email || '')
    .trim()
    .toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipientEmail)) {
    throw new Error('A valid recipient email address is required.');
  }

  const items = db
    .prepare(
      isInvoice
        ? 'SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY id ASC'
        : 'SELECT * FROM quote_items WHERE quote_id = ? ORDER BY id ASC',
    )
    .all(params.id) as unknown as CommercialLineItem[];

  const settings = getAppSettings();
  const currency = settings.default_currency || 'KES';
  const issuerName =
    settings.company_legal_name?.trim() || settings.company_name || 'Codexict Solutions Ltd';
  const docNumber = String(
    (isInvoice ? row.invoice_number : row.quote_number) || `${params.kind}-${params.id}`,
  );
  const safeFile = docNumber.replace(/[^a-zA-Z0-9._-]/g, '_');

  const clientDetails: PdfClientDetails = {
    name: row.client_name,
    email: row.client_email,
    phone: row.client_phone,
    tax_id: row.client_tax_id,
    billing_address: row.client_billing_address,
  };

  const docHtml = buildCommercialDocumentHtml({
    kind: params.kind,
    doc: row as unknown as InvoiceRecord | QuoteRecord,
    items,
    client: clientDetails,
    settings,
  });

  let pdfBuffer: Buffer | null = null;
  let warning: string | undefined;
  if (getApdfConfigStatus().configured) {
    try {
      pdfBuffer = await generatePdfBufferFromHtml(docHtml);
    } catch (err) {
      warning =
        err instanceof Error
          ? `Sent without PDF attachment (${err.message}).`
          : 'Sent without PDF attachment due to PDF generation error.';
    }
  } else {
    warning = 'APDF_API_KEY is not configured; sent formatted HTML email instead of a PDF attachment.';
  }

  const ccList = parseEmailList(params.cc);
  const customMessage = String(params.message || '').trim();
  const subject =
    String(params.subject || '').trim() ||
    `${params.kind} ${docNumber} from ${issuerName} — ${row.title}`;

  const dueText = isInvoice
    ? row.due_date
      ? `Due date: ${row.due_date}`
      : ''
    : row.valid_until
      ? `Valid until: ${row.valid_until}`
      : '';

  const textLines = [
    `Hello ${row.client_name || 'Client'},`,
    '',
    customMessage ||
      `Please find your ${params.kind.toLowerCase()} ${docNumber} for "${row.title}" from ${issuerName}.`,
    '',
    `Total Amount: ${formatMoney(Number(row.total_amount || 0), currency)}`,
    isInvoice
      ? `Balance Due: ${formatMoney(Number(row.balance_due ?? row.total_amount ?? 0), currency)}`
      : '',
    dueText,
    '',
    pdfBuffer ? `The official PDF (${safeFile}.pdf) is attached.` : '',
    '',
    `Regards,`,
    issuerName,
    settings.company_phone || '',
    settings.company_email || '',
  ].filter((line, idx, arr) => line !== '' || arr[idx - 1] !== '');

  const emailHtml = pdfBuffer
    ? `<!DOCTYPE html>
<html>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1e293b;line-height:1.5;max-width:600px;margin:0 auto;padding:24px;">
  <h2 style="margin:0 0 12px 0;font-size:20px;color:#0f172a;">${escapeHtml(params.kind)} ${escapeHtml(docNumber)}</h2>
  <p style="margin:0 0 12px 0;">Hello ${escapeHtml(row.client_name || 'Client')},</p>
  <p style="margin:0 0 16px 0;">${escapeHtml(customMessage || `Please find attached your ${params.kind.toLowerCase()} ${docNumber} for "${row.title}" from ${issuerName}.`).replace(/\r?\n/g, '<br />')}</p>
  <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:14px 16px;margin-bottom:18px;">
    <div style="font-size:12px;color:#64748b;margin-bottom:4px;">${escapeHtml(row.title)}</div>
    <div style="font-size:16px;font-weight:700;color:#0f172a;">Total: ${escapeHtml(formatMoney(Number(row.total_amount || 0), currency))}</div>
    ${isInvoice ? `<div style="font-size:13px;color:#334155;margin-top:4px;">Balance Due: <strong>${escapeHtml(formatMoney(Number(row.balance_due ?? row.total_amount ?? 0), currency))}</strong></div>` : ''}
    ${dueText ? `<div style="font-size:12px;color:#64748b;margin-top:4px;">${escapeHtml(dueText)}</div>` : ''}
  </div>
  <p style="font-size:12px;color:#64748b;margin:0 0 16px 0;">Attached file: <strong>${escapeHtml(safeFile)}.pdf</strong></p>
  <p style="font-size:12px;color:#475569;margin:0;">
    <strong>${escapeHtml(issuerName)}</strong><br />
    ${settings.company_phone ? `${escapeHtml(settings.company_phone)}<br />` : ''}
    ${settings.company_email ? `${escapeHtml(settings.company_email)}` : ''}
  </p>
</body>
</html>`
    : docHtml;

  const log = await dispatchTicketNotification({
    ticketId: null,
    clientId: row.client_id,
    recipientEmail,
    recipientName: row.client_name || 'Client',
    cc: ccList,
    eventType: isInvoice ? 'INVOICE_SENT' : 'QUOTE_SENT',
    subject,
    bodyText: textLines.join('\n'),
    html: emailHtml,
    fromAddress: getBillingFromAddress(),
    replyTo: getBillingFromAddress(),
    ...(pdfBuffer
      ? {
          attachments: [
            {
              filename: `${safeFile}.pdf`,
              content: pdfBuffer,
              contentType: 'application/pdf',
            },
          ],
        }
      : {}),
  });

  return {
    log,
    pdf_attached: Boolean(pdfBuffer),
    recipient_email: recipientEmail,
    ...(warning ? { warning } : {}),
  };
}

function buildPaymentReceiptHtml(params: {
  settings: AppSettingsRecord;
  clientName: string;
  receiptNumber: string;
  invoiceNumber: string;
  invoiceTitle: string;
  amount: number;
  method: string;
  reference: string;
  paymentDate: string;
  totalAmount: number;
  amountPaid: number;
  balanceDue: number;
}): string {
  const { settings } = params;
  const currency = settings.default_currency || 'KES';
  const issuerName =
    settings.company_legal_name?.trim() || settings.company_name || 'Codexict Solutions Ltd';
  const logoDataUri = getEmbeddedLogoDataUri(settings);
  const statusLabel = params.balanceDue <= 0.01 ? 'Paid in Full' : 'Partial Payment Received';

  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8" /><title>Payment Receipt ${escapeHtml(params.receiptNumber)}</title></head>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1e293b;background:#f8fafc;margin:0;padding:24px;">
  <div style="max-width:580px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:10px;overflow:hidden;">
    <div style="padding:20px 24px;border-bottom:1px solid #e2e8f0;display:flex;justify-content:space-between;align-items:center;">
      <div>
        <div style="font-size:11px;text-transform:uppercase;letter-spacing:0.06em;color:#047857;font-weight:700;">${escapeHtml(statusLabel)}</div>
        <h1 style="margin:4px 0 0 0;font-size:20px;color:#0f172a;">Payment Receipt</h1>
        <div style="font-size:12px;color:#64748b;margin-top:2px;">Receipt #${escapeHtml(params.receiptNumber)}</div>
      </div>
      ${logoDataUri ? `<img src="${logoDataUri}" alt="${escapeHtml(issuerName)}" style="height:36px;width:auto;max-width:160px;object-fit:contain;" />` : ''}
    </div>
    <div style="padding:20px 24px;">
      <p style="margin:0 0 14px 0;font-size:13px;">Hello ${escapeHtml(params.clientName)},</p>
      <p style="margin:0 0 18px 0;font-size:13px;">Thank you! We have received your payment for invoice <strong>${escapeHtml(params.invoiceNumber)}</strong> (${escapeHtml(params.invoiceTitle)}).</p>
      <table style="width:100%;border-collapse:collapse;font-size:13px;margin-bottom:16px;">
        <tr><td style="padding:6px 0;color:#64748b;border-bottom:1px solid #f1f5f9;">Amount Received</td><td style="padding:6px 0;text-align:right;font-weight:700;color:#047857;border-bottom:1px solid #f1f5f9;">${escapeHtml(formatMoney(params.amount, currency))}</td></tr>
        <tr><td style="padding:6px 0;color:#64748b;border-bottom:1px solid #f1f5f9;">Payment Method</td><td style="padding:6px 0;text-align:right;font-weight:600;color:#0f172a;border-bottom:1px solid #f1f5f9;">${escapeHtml(params.method)}</td></tr>
        <tr><td style="padding:6px 0;color:#64748b;border-bottom:1px solid #f1f5f9;">Reference</td><td style="padding:6px 0;text-align:right;font-family:monospace;color:#0f172a;border-bottom:1px solid #f1f5f9;">${escapeHtml(params.reference)}</td></tr>
        <tr><td style="padding:6px 0;color:#64748b;border-bottom:1px solid #f1f5f9;">Payment Date</td><td style="padding:6px 0;text-align:right;color:#0f172a;border-bottom:1px solid #f1f5f9;">${escapeHtml(params.paymentDate)}</td></tr>
        <tr><td style="padding:6px 0;color:#64748b;border-bottom:1px solid #f1f5f9;">Invoice Total</td><td style="padding:6px 0;text-align:right;color:#0f172a;border-bottom:1px solid #f1f5f9;">${escapeHtml(formatMoney(params.totalAmount, currency))}</td></tr>
        <tr><td style="padding:6px 0;color:#64748b;border-bottom:1px solid #f1f5f9;">Total Paid</td><td style="padding:6px 0;text-align:right;color:#0f172a;border-bottom:1px solid #f1f5f9;">${escapeHtml(formatMoney(params.amountPaid, currency))}</td></tr>
        <tr><td style="padding:8px 0;font-weight:700;color:#0f172a;">Remaining Balance</td><td style="padding:8px 0;text-align:right;font-weight:700;color:#0f172a;">${escapeHtml(formatMoney(params.balanceDue, currency))}</td></tr>
      </table>
      <div style="font-size:12px;color:#475569;line-height:1.6;">
        <strong>${escapeHtml(issuerName)}</strong><br />
        ${settings.company_vat_number ? `VAT: ${escapeHtml(settings.company_vat_number)}<br />` : ''}
        ${settings.company_email ? `${escapeHtml(settings.company_email)}` : ''}${settings.company_email && settings.company_phone ? ' &middot; ' : ''}${settings.company_phone ? `${escapeHtml(settings.company_phone)}` : ''}
      </div>
    </div>
  </div>
</body>
</html>`;
}

export async function sendPaymentReceiptEmail(params: {
  paymentId: number;
  invoiceId: number;
}): Promise<NotificationLogRecord | null> {
  const settings = getAppSettings();
  if (!settings.auto_send_payment_receipts) {
    return null;
  }

  const row = db
    .prepare(
      `SELECT p.id, p.receipt_number, p.amount, p.method, p.reference, p.payment_date,
              i.id as invoice_id, i.invoice_number, i.title as invoice_title, i.total_amount, i.amount_paid, i.balance_due, i.client_id,
              c.name as client_name, c.email as client_email
       FROM payments p
       JOIN invoices i ON i.id = p.invoice_id
       JOIN clients c ON c.id = p.client_id
       WHERE p.id = ? AND i.id = ?`,
    )
    .get(params.paymentId, params.invoiceId) as
    | {
        id: number;
        receipt_number: string;
        amount: number;
        method: string;
        reference: string;
        payment_date: string;
        invoice_id: number;
        invoice_number: string;
        invoice_title: string;
        total_amount: number;
        amount_paid: number;
        balance_due: number;
        client_id: number;
        client_name: string;
        client_email: string;
      }
    | undefined;

  if (!row) return null;

  const recipientEmail = String(row.client_email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipientEmail)) {
    return null;
  }

  const currency = settings.default_currency || 'KES';
  const issuerName =
    settings.company_legal_name?.trim() || settings.company_name || 'Codexict Solutions Ltd';

  const html = buildPaymentReceiptHtml({
    settings,
    clientName: row.client_name,
    receiptNumber: row.receipt_number,
    invoiceNumber: row.invoice_number,
    invoiceTitle: row.invoice_title,
    amount: Number(row.amount || 0),
    method: row.method,
    reference: row.reference,
    paymentDate: row.payment_date,
    totalAmount: Number(row.total_amount || 0),
    amountPaid: Number(row.amount_paid || 0),
    balanceDue: Number(row.balance_due || 0),
  });

  const bodyText = [
    `Hello ${row.client_name},`,
    '',
    `Thank you! We received your payment of ${formatMoney(Number(row.amount || 0), currency)} for invoice ${row.invoice_number} (${row.invoice_title}).`,
    `Receipt Number: ${row.receipt_number}`,
    `Method: ${row.method}`,
    `Reference: ${row.reference}`,
    `Date: ${row.payment_date}`,
    `Remaining Balance: ${formatMoney(Number(row.balance_due || 0), currency)}`,
    '',
    issuerName,
  ].join('\n');

  const log = await dispatchTicketNotification({
    ticketId: null,
    clientId: row.client_id,
    recipientEmail,
    recipientName: row.client_name,
    eventType: 'PAYMENT_RECEIPT',
    subject: `Payment Receipt ${row.receipt_number} — Invoice ${row.invoice_number}`,
    bodyText,
    html,
    fromAddress: getBillingFromAddress(),
    replyTo: getBillingFromAddress(),
  });

  return log;
}

function normalizeIsoDate(raw: unknown): string | null {
  if (!raw) return null;
  const s = String(raw).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  return s;
}

export function buildClientStatementData(
  clientId: number,
  options?: { start_date?: string | null; end_date?: string | null },
): ClientStatementData {
  const client = db
    .prepare(
      `SELECT id, client_code, name, contact_person, email, phone, tax_id, billing_address, payment_terms
       FROM clients WHERE id = ?`,
    )
    .get(clientId) as ClientStatementData['client'] | undefined;

  if (!client) {
    throw new Error('Client not found.');
  }

  const startDate = normalizeIsoDate(options?.start_date);
  const endDate = normalizeIsoDate(options?.end_date);
  const today = new Date().toISOString().slice(0, 10);

  const invoiceRows = db
    .prepare(
      `SELECT id, invoice_number, title, total_amount, amount_paid, balance_due, status, due_date, created_at
       FROM invoices
       WHERE client_id = ?
       ORDER BY created_at ASC, id ASC`,
    )
    .all(clientId) as Array<{
    id: number;
    invoice_number: string;
    title: string;
    total_amount: number;
    amount_paid: number;
    balance_due: number;
    status: string;
    due_date: string;
    created_at: string;
  }>;

  const paymentRows = db
    .prepare(
      `SELECT p.id, p.receipt_number, p.amount, p.method, p.reference, p.payment_date, p.created_at, i.invoice_number
       FROM payments p
       JOIN invoices i ON i.id = p.invoice_id
       WHERE p.client_id = ? AND p.status = 'Completed'
       ORDER BY p.payment_date ASC, p.id ASC`,
    )
    .all(clientId) as Array<{
    id: number;
    receipt_number: string;
    amount: number;
    method: string;
    reference: string;
    payment_date: string;
    created_at: string;
    invoice_number: string;
  }>;

  const rawEvents: Array<{
    id: string;
    dateOnly: string;
    sortTs: string;
    orderTie: number;
    type: 'invoice' | 'payment';
    reference: string;
    description: string;
    due_date?: string | null;
    status?: string;
    debit: number;
    credit: number;
  }> = [];

  for (const inv of invoiceRows) {
    const dateOnly = String(inv.created_at || '').slice(0, 10);
    rawEvents.push({
      id: `inv-${inv.id}`,
      dateOnly,
      sortTs: `${dateOnly}T00:00:00`,
      orderTie: 0,
      type: 'invoice',
      reference: inv.invoice_number,
      description: inv.title || 'Invoice issued',
      due_date: inv.due_date,
      status: inv.status,
      debit: Number(Number(inv.total_amount || 0).toFixed(2)),
      credit: 0,
    });
  }

  for (const pay of paymentRows) {
    const dateOnly = String(pay.payment_date || pay.created_at || '').slice(0, 10);
    rawEvents.push({
      id: `pay-${pay.id}`,
      dateOnly,
      sortTs: `${dateOnly}T12:00:00`,
      orderTie: 1,
      type: 'payment',
      reference: pay.receipt_number,
      description: `Payment for ${pay.invoice_number} (${pay.method}${pay.reference ? ` · ${pay.reference}` : ''})`,
      debit: 0,
      credit: Number(Number(pay.amount || 0).toFixed(2)),
    });
  }

  rawEvents.sort((a, b) => {
    if (a.dateOnly !== b.dateOnly) return a.dateOnly.localeCompare(b.dateOnly);
    if (a.orderTie !== b.orderTie) return a.orderTie - b.orderTie;
    return a.id.localeCompare(b.id);
  });

  let openingBalance = 0;
  let running = 0;
  let totalInvoiced = 0;
  let totalPaid = 0;
  const lines: ClientStatementLine[] = [];

  for (const ev of rawEvents) {
    if (endDate && ev.dateOnly > endDate) {
      continue;
    }
    if (startDate && ev.dateOnly < startDate) {
      openingBalance = Number((openingBalance + ev.debit - ev.credit).toFixed(2));
      running = openingBalance;
      continue;
    }
    running = Number((running + ev.debit - ev.credit).toFixed(2));
    totalInvoiced = Number((totalInvoiced + ev.debit).toFixed(2));
    totalPaid = Number((totalPaid + ev.credit).toFixed(2));
    lines.push({
      id: ev.id,
      date: ev.dateOnly,
      type: ev.type,
      reference: ev.reference,
      description: ev.description,
      due_date: ev.due_date ?? null,
      status: ev.status,
      debit: ev.debit,
      credit: ev.credit,
      running_balance: running,
    });
  }

  let unpaidInvoiceCount = 0;
  let overdueInvoiceCount = 0;
  let overdueAmount = 0;
  for (const inv of invoiceRows) {
    const bal = Number(inv.balance_due || 0);
    if (bal > 0.01) {
      unpaidInvoiceCount += 1;
      const dueOnly = String(inv.due_date || '').slice(0, 10);
      if ((dueOnly && dueOnly < today) || inv.status === 'Overdue') {
        overdueInvoiceCount += 1;
        overdueAmount = Number((overdueAmount + bal).toFixed(2));
      }
    }
  }

  return {
    client,
    range: { start_date: startDate, end_date: endDate },
    opening_balance: openingBalance,
    totals: {
      total_invoiced: totalInvoiced,
      total_paid: totalPaid,
      balance_due: running,
      overdue_amount: overdueAmount,
      unpaid_invoice_count: unpaidInvoiceCount,
      overdue_invoice_count: overdueInvoiceCount,
    },
    lines,
    generated_at: new Date().toISOString(),
  };
}

export async function sendInvoiceReminderEmail(params: {
  invoiceId: number;
  recipientEmail?: string;
  cc?: string | string[] | null;
  message?: string;
  actorName: string;
}): Promise<{
  log: NotificationLogRecord;
  pdf_attached: boolean;
  recipient_email: string;
  warning?: string;
}> {
  const row = db
    .prepare(
      `SELECT i.*, c.name as client_name, c.email as client_email, c.phone as client_phone,
              c.tax_id as client_tax_id, c.billing_address as client_billing_address, s.name as site_name
       FROM invoices i
       JOIN clients c ON c.id = i.client_id
       JOIN sites s ON s.id = i.site_id
       WHERE i.id = ?`,
    )
    .get(params.invoiceId) as
    | (InvoiceRecord & {
        client_email?: string;
        client_phone?: string;
        client_tax_id?: string;
        client_billing_address?: string;
      })
    | undefined;

  if (!row) {
    throw new Error('Invoice not found.');
  }
  if (Number(row.balance_due || 0) <= 0.01) {
    throw new Error(`Invoice ${row.invoice_number} is already paid in full.`);
  }

  const recipientEmail = String(params.recipientEmail || row.client_email || '')
    .trim()
    .toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipientEmail)) {
    throw new Error('A valid recipient email address is required.');
  }

  const settings = getAppSettings();
  const currency = settings.default_currency || 'KES';
  const issuerName =
    settings.company_legal_name?.trim() || settings.company_name || 'Codexict Solutions Ltd';
  const today = new Date().toISOString().slice(0, 10);
  const dueOnly = String(row.due_date || '').slice(0, 10);
  const isOverdue = Boolean(dueOnly && dueOnly < today) || row.status === 'Overdue';
  const daysOverdue =
    isOverdue && dueOnly
      ? Math.max(1, Math.floor((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${dueOnly}T00:00:00Z`)) / 86_400_000))
      : 0;

  const items = db
    .prepare('SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY id ASC')
    .all(params.invoiceId) as unknown as CommercialLineItem[];

  let pdfBuffer: Buffer | null = null;
  let warning: string | undefined;
  if (getApdfConfigStatus().configured) {
    try {
      const docHtml = buildCommercialDocumentHtml({
        kind: 'Invoice',
        doc: row,
        items,
        client: {
          name: row.client_name,
          email: row.client_email,
          phone: row.client_phone,
          tax_id: row.client_tax_id,
          billing_address: row.client_billing_address,
        },
        settings,
      });
      pdfBuffer = await generatePdfBufferFromHtml(docHtml);
    } catch (err) {
      warning =
        err instanceof Error
          ? `Sent without PDF attachment (${err.message}).`
          : 'Sent without PDF attachment.';
    }
  }

  const safeFile = String(row.invoice_number).replace(/[^a-zA-Z0-9._-]/g, '_');
  const subject = isOverdue
    ? `Overdue Payment Reminder: Invoice ${row.invoice_number} (${daysOverdue}d overdue)`
    : `Payment Reminder: Invoice ${row.invoice_number} due ${dueOnly}`;
  const customNote = String(params.message || '').trim();
  const intro = customNote
    ? customNote
    : isOverdue
      ? `This is a friendly reminder that invoice ${row.invoice_number} ("${row.title}") is ${daysOverdue} day${daysOverdue === 1 ? '' : 's'} past due. Please arrange payment at your earliest convenience.`
      : `This is a friendly reminder that invoice ${row.invoice_number} ("${row.title}") has an outstanding balance due on ${dueOnly}.`;

  const bankLines = [
    settings.bank_account_name ? `Account Name: ${settings.bank_account_name}` : '',
    settings.bank_account_number ? `Account Number: ${settings.bank_account_number}` : '',
    settings.bank_name ? `Bank: ${settings.bank_name}` : '',
    settings.bank_branch ? `Branch: ${settings.bank_branch}` : '',
    settings.bank_swift_code ? `SWIFT: ${settings.bank_swift_code}` : '',
  ].filter(Boolean);

  const bodyText = [
    `Hello ${row.client_name || 'Client'},`,
    '',
    intro,
    '',
    `Invoice Number: ${row.invoice_number}`,
    `Invoice Total: ${formatMoney(Number(row.total_amount || 0), currency)}`,
    `Amount Paid: ${formatMoney(Number(row.amount_paid || 0), currency)}`,
    `Balance Due: ${formatMoney(Number(row.balance_due || 0), currency)}`,
    `Due Date: ${dueOnly || '—'}`,
    '',
    ...(bankLines.length ? ['Bank Payment Details:', ...bankLines, ''] : []),
    pdfBuffer ? `A copy of the invoice (${safeFile}.pdf) is attached.` : '',
    '',
    `Regards,`,
    issuerName,
    settings.company_phone || '',
    settings.company_email || '',
  ]
    .filter((line, idx, arr) => line !== '' || arr[idx - 1] !== '')
    .join('\n');

  const html = `<!DOCTYPE html>
<html>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1e293b;line-height:1.5;max-width:600px;margin:0 auto;padding:24px;">
  <div style="border-left:4px solid ${isOverdue ? '#dc2626' : '#2563eb'};padding-left:14px;margin-bottom:16px;">
    <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:${isOverdue ? '#dc2626' : '#2563eb'};">
      ${isOverdue ? `Overdue · ${daysOverdue} day${daysOverdue === 1 ? '' : 's'} past due` : 'Upcoming Payment Reminder'}
    </div>
    <h2 style="margin:4px 0 0 0;font-size:20px;color:#0f172a;">Invoice ${escapeHtml(row.invoice_number)}</h2>
  </div>
  <p style="margin:0 0 12px 0;">Hello ${escapeHtml(row.client_name || 'Client')},</p>
  <p style="margin:0 0 16px 0;">${escapeHtml(intro).replace(/\r?\n/g, '<br />')}</p>
  <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:14px 16px;margin-bottom:16px;">
    <div style="font-size:12px;color:#64748b;margin-bottom:4px;">${escapeHtml(row.title)}</div>
    <div style="font-size:18px;font-weight:700;color:${isOverdue ? '#b91c1c' : '#0f172a'};">Balance Due: ${escapeHtml(formatMoney(Number(row.balance_due || 0), currency))}</div>
    <div style="font-size:12px;color:#475569;margin-top:6px;">
      Total: ${escapeHtml(formatMoney(Number(row.total_amount || 0), currency))} &middot; Paid: ${escapeHtml(formatMoney(Number(row.amount_paid || 0), currency))} &middot; Due: <strong>${escapeHtml(dueOnly || '—')}</strong>
    </div>
  </div>
  ${
    bankLines.length
      ? `<div style="background:#f1f5f9;border-radius:8px;padding:12px 14px;margin-bottom:16px;font-size:12px;color:#334155;">
      <div style="font-weight:700;color:#0f172a;margin-bottom:4px;">Bank Payment Details</div>
      ${bankLines.map((l) => `<div>${escapeHtml(l)}</div>`).join('')}
    </div>`
      : ''
  }
  ${pdfBuffer ? `<p style="font-size:12px;color:#64748b;margin:0 0 16px 0;">Attached PDF: <strong>${escapeHtml(safeFile)}.pdf</strong></p>` : ''}
  <p style="font-size:12px;color:#475569;margin:0;">
    <strong>${escapeHtml(issuerName)}</strong><br />
    ${settings.company_phone ? `${escapeHtml(settings.company_phone)}<br />` : ''}
    ${settings.company_email ? `${escapeHtml(settings.company_email)}` : ''}
  </p>
</body>
</html>`;

  const log = await dispatchTicketNotification({
    ticketId: null,
    clientId: row.client_id,
    recipientEmail,
    recipientName: row.client_name || 'Client',
    cc: parseEmailList(params.cc),
    eventType: 'INVOICE_REMINDER',
    subject,
    bodyText,
    html,
    fromAddress: getBillingFromAddress(),
    replyTo: getBillingFromAddress(),
    ...(pdfBuffer
      ? {
          attachments: [
            {
              filename: `${safeFile}.pdf`,
              content: pdfBuffer,
              contentType: 'application/pdf',
            },
          ],
        }
      : {}),
  });

  return {
    log,
    pdf_attached: Boolean(pdfBuffer),
    recipient_email: recipientEmail,
    ...(warning ? { warning } : {}),
  };
}

export async function sendOverdueInvoiceRemindersBulk(params: {
  actorName: string;
  minIntervalHours?: number;
}): Promise<{
  sent_count: number;
  skipped_count: number;
  failed_count: number;
  results: Array<{ invoice_number: string; status: 'sent' | 'skipped' | 'failed'; reason?: string }>;
}> {
  const today = new Date().toISOString().slice(0, 10);
  const intervalHours = Math.max(1, Number(params.minIntervalHours || 24));
  const cutoffIso = new Date(Date.now() - intervalHours * 60 * 60 * 1000).toISOString();

  const overdueInvoices = db
    .prepare(
      `SELECT i.id, i.invoice_number, i.client_id, i.due_date, i.balance_due, c.email as client_email
       FROM invoices i
       JOIN clients c ON c.id = i.client_id
       WHERE i.balance_due > 0.01 AND (substr(i.due_date, 1, 10) < ? OR i.status = 'Overdue')
       ORDER BY i.due_date ASC`,
    )
    .all(today) as Array<{
    id: number;
    invoice_number: string;
    client_id: number;
    due_date: string;
    balance_due: number;
    client_email: string;
  }>;

  let sentCount = 0;
  let skippedCount = 0;
  let failedCount = 0;
  const results: Array<{
    invoice_number: string;
    status: 'sent' | 'skipped' | 'failed';
    reason?: string;
  }> = [];

  for (const inv of overdueInvoices) {
    const email = String(inv.client_email || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      skippedCount += 1;
      results.push({
        invoice_number: inv.invoice_number,
        status: 'skipped',
        reason: 'No valid client email',
      });
      continue;
    }

    const recentReminder = db
      .prepare(
        `SELECT id FROM notification_logs
         WHERE lower(recipient_email) = ? AND event_type = 'INVOICE_REMINDER' AND subject LIKE ? AND delivery_status != 'Failed' AND created_at >= ?
         LIMIT 1`,
      )
      .get(email, `%${inv.invoice_number}%`, cutoffIso) as { id: number } | undefined;

    if (recentReminder) {
      skippedCount += 1;
      results.push({
        invoice_number: inv.invoice_number,
        status: 'skipped',
        reason: `Already reminded within ${intervalHours}h`,
      });
      continue;
    }

    try {
      await sendInvoiceReminderEmail({
        invoiceId: inv.id,
        actorName: params.actorName,
      });
      sentCount += 1;
      results.push({ invoice_number: inv.invoice_number, status: 'sent' });
    } catch (err) {
      failedCount += 1;
      results.push({
        invoice_number: inv.invoice_number,
        status: 'failed',
        reason: err instanceof Error ? err.message : 'Send failed',
      });
    }
  }

  return {
    sent_count: sentCount,
    skipped_count: skippedCount,
    failed_count: failedCount,
    results,
  };
}

export async function emailClientStatement(params: {
  clientId: number;
  recipientEmail?: string;
  cc?: string | string[] | null;
  message?: string;
  start_date?: string | null;
  end_date?: string | null;
  actorName: string;
}): Promise<{
  log: NotificationLogRecord;
  pdf_attached: boolean;
  recipient_email: string;
  warning?: string;
}> {
  const statement = buildClientStatementData(params.clientId, {
    start_date: params.start_date,
    end_date: params.end_date,
  });

  const recipientEmail = String(params.recipientEmail || statement.client.email || '')
    .trim()
    .toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipientEmail)) {
    throw new Error('A valid recipient email address is required.');
  }

  const settings = getAppSettings();
  const currency = settings.default_currency || 'KES';
  const issuerName =
    settings.company_legal_name?.trim() || settings.company_name || 'Codexict Solutions Ltd';
  const statementHtml = buildClientStatementHtml(statement, settings);
  const safeCode = statement.client.client_code.replace(/[^a-zA-Z0-9._-]/g, '_');

  let pdfBuffer: Buffer | null = null;
  let warning: string | undefined;
  if (getApdfConfigStatus().configured) {
    try {
      pdfBuffer = await generatePdfBufferFromHtml(statementHtml);
    } catch (err) {
      warning =
        err instanceof Error
          ? `Sent without PDF attachment (${err.message}).`
          : 'Sent without PDF attachment.';
    }
  } else {
    warning = 'APDF_API_KEY is not configured; sent formatted HTML statement instead of a PDF attachment.';
  }

  const customMessage = String(params.message || '').trim();
  const periodLabel =
    statement.range.start_date && statement.range.end_date
      ? `${statement.range.start_date} to ${statement.range.end_date}`
      : 'All Activity';
  const subject = `Statement of Account — ${statement.client.name} (${periodLabel})`;
  const textLines = [
    `Hello ${statement.client.name},`,
    '',
    customMessage || `Please find your Statement of Account (${periodLabel}) from ${issuerName}.`,
    '',
    `Total Invoiced: ${formatMoney(statement.totals.total_invoiced, currency)}`,
    `Total Paid: ${formatMoney(statement.totals.total_paid, currency)}`,
    `Closing Balance Due: ${formatMoney(statement.totals.balance_due, currency)}`,
    '',
    pdfBuffer ? `Attached PDF: Statement-${safeCode}.pdf` : '',
    '',
    issuerName,
    settings.company_phone || '',
    settings.company_email || '',
  ].filter((line, idx, arr) => line !== '' || arr[idx - 1] !== '');

  const emailHtml = pdfBuffer
    ? `<!DOCTYPE html>
<html>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1e293b;line-height:1.5;max-width:600px;margin:0 auto;padding:24px;">
  <h2 style="margin:0 0 12px 0;font-size:20px;color:#0f172a;">Statement of Account</h2>
  <p style="margin:0 0 12px 0;">Hello ${escapeHtml(statement.client.name)},</p>
  <p style="margin:0 0 16px 0;">${escapeHtml(customMessage || `Please find attached your Statement of Account (${periodLabel}) from ${issuerName}.`).replace(/\r?\n/g, '<br />')}</p>
  <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:14px 16px;margin-bottom:18px;">
    <div style="font-size:12px;color:#64748b;margin-bottom:4px;">Period: ${escapeHtml(periodLabel)}</div>
    <div style="font-size:14px;color:#334155;">Total Invoiced: <strong>${escapeHtml(formatMoney(statement.totals.total_invoiced, currency))}</strong></div>
    <div style="font-size:14px;color:#047857;margin-top:2px;">Total Paid: <strong>${escapeHtml(formatMoney(statement.totals.total_paid, currency))}</strong></div>
    <div style="font-size:17px;font-weight:700;color:${statement.totals.balance_due > 0.01 ? '#b91c1c' : '#0f172a'};margin-top:8px;">Closing Balance Due: ${escapeHtml(formatMoney(statement.totals.balance_due, currency))}</div>
  </div>
  <p style="font-size:12px;color:#64748b;margin:0 0 16px 0;">Attached file: <strong>Statement-${escapeHtml(safeCode)}.pdf</strong></p>
  <p style="font-size:12px;color:#475569;margin:0;">
    <strong>${escapeHtml(issuerName)}</strong><br />
    ${settings.company_phone ? `${escapeHtml(settings.company_phone)}<br />` : ''}
    ${settings.company_email ? `${escapeHtml(settings.company_email)}` : ''}
  </p>
</body>
</html>`
    : statementHtml;

  const log = await dispatchTicketNotification({
    ticketId: null,
    clientId: statement.client.id,
    recipientEmail,
    recipientName: statement.client.name,
    cc: parseEmailList(params.cc),
    eventType: 'CLIENT_STATEMENT',
    subject,
    bodyText: textLines.join('\n'),
    html: emailHtml,
    fromAddress: getBillingFromAddress(),
    replyTo: getBillingFromAddress(),
    ...(pdfBuffer
      ? {
          attachments: [
            {
              filename: `Statement-${safeCode}.pdf`,
              content: pdfBuffer,
              contentType: 'application/pdf',
            },
          ],
        }
      : {}),
  });

  return {
    log,
    pdf_attached: Boolean(pdfBuffer),
    recipient_email: recipientEmail,
    ...(warning ? { warning } : {}),
  };
}

