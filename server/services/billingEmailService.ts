import { db } from '../db.ts';
import type {
  AppSettingsRecord,
  CommercialLineItem,
  InvoiceRecord,
  NotificationLogRecord,
  QuoteRecord,
} from '../../shared/types.ts';
import { dispatchTicketNotification } from './emailService.ts';
import {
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
    replyTo: settings.company_email?.trim() || undefined,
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
    replyTo: settings.company_email?.trim() || undefined,
  });

  return log;
}
