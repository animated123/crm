import fs from 'node:fs';
import path from 'node:path';
import type {
  AppSettingsRecord,
  CommercialLineItem,
  InvoiceRecord,
  QuoteRecord,
} from '../../shared/types.ts';

const APDF_BASE_URL = 'https://apdf.io/api';

let cachedLogoDataUri: string | null = null;

function getEmbeddedLogoDataUri(): string {
  if (cachedLogoDataUri !== null) {
    return cachedLogoDataUri;
  }
  const candidates = [
    path.resolve(process.cwd(), 'public', 'images', 'Logo_new.png'),
    path.resolve(process.cwd(), 'images', 'Logo_new.png'),
  ];
  for (const filePath of candidates) {
    try {
      if (fs.existsSync(filePath)) {
        const bytes = fs.readFileSync(filePath);
        cachedLogoDataUri = `data:image/png;base64,${bytes.toString('base64')}`;
        return cachedLogoDataUri;
      }
    } catch {
      // Try next candidate
    }
  }
  cachedLogoDataUri = '';
  return cachedLogoDataUri;
}

export function getApdfApiKey(): string {
  return String(process.env.APDF_API_KEY || '').trim();
}

export function getApdfConfigStatus(): { configured: boolean } {
  return {
    configured: Boolean(getApdfApiKey()),
  };
}

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatReadableDateOnly(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

function formatCurrencyForPdf(
  amount: number,
  currency: 'USD' | 'KES' | 'EUR' | 'GBP',
): string {
  const num = Number(amount || 0);
  if (currency === 'KES') {
    const formatted = new Intl.NumberFormat('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(Math.abs(num));
    return num < 0 ? `-KSh ${formatted}` : `KSh ${formatted}`;
  }
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(num);
}

function integerToWords(n: number): string {
  const ones = [
    '',
    'ONE',
    'TWO',
    'THREE',
    'FOUR',
    'FIVE',
    'SIX',
    'SEVEN',
    'EIGHT',
    'NINE',
    'TEN',
    'ELEVEN',
    'TWELVE',
    'THIRTEEN',
    'FOURTEEN',
    'FIFTEEN',
    'SIXTEEN',
    'SEVENTEEN',
    'EIGHTEEN',
    'NINETEEN',
  ];
  const tens = [
    '',
    '',
    'TWENTY',
    'THIRTY',
    'FORTY',
    'FIFTY',
    'SIXTY',
    'SEVENTY',
    'EIGHTY',
    'NINETY',
  ];
  const scales = ['', 'THOUSAND', 'MILLION', 'BILLION'];

  if (n === 0) return 'ZERO';

  const convertHundreds = (num: number): string => {
    const parts: string[] = [];
    if (num >= 100) {
      parts.push(`${ones[Math.floor(num / 100)]} HUNDRED`);
      num %= 100;
    }
    if (num >= 20) {
      parts.push(tens[Math.floor(num / 10)]);
      num %= 10;
    }
    if (num > 0) {
      parts.push(ones[num]);
    }
    return parts.join(' ');
  };

  const chunks: string[] = [];
  let scaleIdx = 0;
  let remaining = n;
  while (remaining > 0) {
    const chunk = remaining % 1000;
    if (chunk > 0) {
      const words = convertHundreds(chunk);
      const scale = scales[scaleIdx] ? ` ${scales[scaleIdx]}` : '';
      chunks.unshift(`${words}${scale}`);
    }
    remaining = Math.floor(remaining / 1000);
    scaleIdx++;
  }
  return chunks.join(' ').trim();
}

function numberToCurrencyWords(
  amount: number,
  currency: 'USD' | 'KES' | 'EUR' | 'GBP',
): string {
  const unitNames: Record<'USD' | 'KES' | 'EUR' | 'GBP', { major: string; minor: string }> = {
    KES: { major: 'SHILLINGS', minor: 'CENTS' },
    USD: { major: 'DOLLARS', minor: 'CENTS' },
    EUR: { major: 'EUROS', minor: 'CENTS' },
    GBP: { major: 'POUNDS', minor: 'PENCE' },
  };
  const { major, minor } = unitNames[currency] || unitNames.KES;
  const abs = Math.abs(Number(amount || 0));
  const whole = Math.floor(abs);
  const cents = Math.round((abs - whole) * 100);
  if (cents > 0) {
    return `${integerToWords(whole)} ${major} AND ${integerToWords(cents)} ${minor} ONLY`;
  }
  return `${integerToWords(whole)} ${major} ONLY`;
}

export interface PdfClientDetails {
  name?: string;
  email?: string;
  phone?: string;
  tax_id?: string;
  billing_address?: string;
}

export function buildCommercialDocumentHtml(params: {
  kind: 'Invoice' | 'Quote';
  doc: InvoiceRecord | QuoteRecord;
  items: CommercialLineItem[];
  client: PdfClientDetails;
  settings: AppSettingsRecord;
}): string {
  const { kind, doc, items, client, settings } = params;
  const currency = settings.default_currency || 'KES';
  const docNumber =
    kind === 'Invoice'
      ? (doc as InvoiceRecord).invoice_number
      : (doc as QuoteRecord).quote_number;
  const dateLabel = kind === 'Invoice' ? 'Invoice Date' : 'Quote Date';
  const dueLabel = kind === 'Invoice' ? 'Due Date' : 'Valid Until';
  const dueValue =
    kind === 'Invoice'
      ? (doc as InvoiceRecord).due_date
      : (doc as QuoteRecord).valid_until;
  const taxRate = Number(doc.tax_rate || 0);
  const totalInWords = numberToCurrencyWords(doc.total_amount, currency);
  const logoDataUri = getEmbeddedLogoDataUri();
  const issuerName =
    settings.company_name === 'Codexict CRM'
      ? 'Codexict Solutions Ltd'
      : settings.company_name;

  const clientName = doc.client_name || client.name || 'Client';
  const billingAddress =
    ('client_billing_address' in doc && doc.client_billing_address) ||
    client.billing_address ||
    '';
  const clientTaxId =
    ('client_tax_id' in doc && doc.client_tax_id) || client.tax_id || '';
  const clientEmail =
    ('client_email' in doc && doc.client_email) || client.email || '';
  const clientPhone =
    client.phone && client.phone !== 'N/A' ? client.phone : '';

  const rowsHtml = (items || [])
    .map((li, idx) => {
      const lineAmount = Number(
        li.line_total ?? Number(li.quantity || 0) * Number(li.unit_price || 0),
      );
      const lineVat = Number(((lineAmount * taxRate) / 100).toFixed(2));
      const lineTotalWithVat = Number((lineAmount + lineVat).toFixed(2));
      return `
        <tr>
          <td class="col-num">${idx + 1}.</td>
          <td class="col-item">${escapeHtml(li.description)}</td>
          <td class="col-center">${escapeHtml(li.quantity)}</td>
          <td class="col-center">${escapeHtml(formatCurrencyForPdf(li.unit_price, currency))}</td>
          <td class="col-center">${escapeHtml(formatCurrencyForPdf(lineAmount, currency))}</td>
          <td class="col-center">${escapeHtml(formatCurrencyForPdf(lineVat, currency))}</td>
          <td class="col-right bold">${escapeHtml(formatCurrencyForPdf(lineTotalWithVat, currency))}</td>
        </tr>
      `;
    })
    .join('');

  const discountRowHtml =
    Number(doc.discount_amount || 0) > 0
      ? `
        <div class="sum-row">
          <span>Discounts</span>
          <span class="num">(${escapeHtml(formatCurrencyForPdf(doc.discount_amount, currency))})</span>
        </div>
      `
      : '';

  const paymentSummaryHtml =
    kind === 'Invoice'
      ? `
        <div class="paid-block">
          <div class="sum-row paid">
            <span>Amount Paid</span>
            <span class="num">${escapeHtml(formatCurrencyForPdf((doc as InvoiceRecord).amount_paid, currency))}</span>
          </div>
          <div class="sum-row balance">
            <span>Balance Due</span>
            <span class="num">${escapeHtml(formatCurrencyForPdf((doc as InvoiceRecord).balance_due, currency))}</span>
          </div>
        </div>
      `
      : '';

  const notesHtml = doc.notes
    ? `
      <div class="notes-box">
        <div class="notes-title">Terms &amp; Notes</div>
        <div class="notes-body">${escapeHtml(doc.notes).replace(/\r?\n/g, '<br />')}</div>
      </div>
    `
    : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>${escapeHtml(docNumber)} - ${escapeHtml(clientName)}</title>
  <style>
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      background: #ffffff;
      color: #1e293b;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      font-size: 11px;
      line-height: 1.45;
    }
    .sheet {
      width: 100%;
      padding: 8px 6px;
    }
    .header-row {
      display: table;
      width: 100%;
      margin-bottom: 18px;
    }
    .header-left {
      display: table-cell;
      vertical-align: top;
      width: 60%;
    }
    .header-right {
      display: table-cell;
      vertical-align: top;
      width: 40%;
      text-align: right;
    }
    .doc-title {
      margin: 0 0 12px 0;
      font-size: 28px;
      font-weight: 400;
      letter-spacing: -0.02em;
      color: #1e293b;
    }
    .meta-table {
      border-collapse: collapse;
    }
    .meta-table td {
      padding: 2px 0;
      vertical-align: top;
    }
    .meta-label {
      width: 105px;
      color: #64748b;
    }
    .meta-val {
      font-weight: 600;
      color: #0f172a;
    }
    .logo-img {
      height: 58px;
      width: auto;
      max-width: 220px;
      object-fit: contain;
    }
    .status-line {
      margin-top: 6px;
      font-size: 10.5px;
      color: #64748b;
    }
    .status-line strong {
      color: #0f172a;
    }
    .cards-grid {
      display: table;
      width: 100%;
      table-layout: fixed;
      border-spacing: 14px 0;
      margin: 0 -14px 18px -14px;
    }
    .card-cell {
      display: table-cell;
      width: 50%;
      vertical-align: top;
      background-color: #E2E4E7;
      border-radius: 6px;
      padding: 14px 16px;
      color: #334155;
      line-height: 1.55;
    }
    .card-heading {
      font-size: 14px;
      font-weight: 400;
      color: #334155;
      margin-bottom: 5px;
    }
    .card-strong {
      font-weight: 700;
      color: #0f172a;
    }
    .items-wrap {
      border: 1px solid #cbd5e1;
      border-radius: 6px;
      overflow: hidden;
      margin-bottom: 18px;
    }
    table.items-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 10.5px;
    }
    table.items-table thead tr {
      background-color: #2D3540;
      color: #ffffff;
    }
    table.items-table th {
      padding: 9px 10px;
      font-weight: 600;
      text-align: left;
    }
    table.items-table th.col-num { width: 34px; text-align: center; }
    table.items-table th.col-center { text-align: center; }
    table.items-table th.col-right { text-align: right; }
    table.items-table tbody tr {
      background-color: #E2E4E7;
      border-top: 1px solid #cbd5e1;
    }
    table.items-table td {
      padding: 10px 10px;
      color: #1e293b;
      border-left: 1px solid #cbd5e1;
      font-variant-numeric: tabular-nums;
    }
    table.items-table td:first-child {
      border-left: none;
    }
    td.col-num { text-align: center; }
    td.col-item { font-weight: 600; color: #0f172a; }
    td.col-center { text-align: center; }
    td.col-right { text-align: right; }
    td.bold { font-weight: 600; }

    .lower-section {
      position: relative;
      padding-top: 4px;
    }
    .watermark {
      position: absolute;
      left: 50%;
      top: 18px;
      transform: translateX(-50%);
      height: 150px;
      width: auto;
      opacity: 0.06;
      z-index: 0;
    }
    .lower-grid {
      position: relative;
      z-index: 1;
      display: table;
      width: 100%;
      table-layout: fixed;
    }
    .lower-left {
      display: table-cell;
      width: 58%;
      vertical-align: top;
      padding-right: 22px;
    }
    .lower-right {
      display: table-cell;
      width: 42%;
      vertical-align: top;
    }
    .words-line {
      font-size: 10.5px;
      font-weight: 700;
      text-transform: uppercase;
      color: #0f172a;
      margin-bottom: 14px;
      line-height: 1.5;
    }
    .bank-card {
      background-color: rgba(226, 228, 231, 0.92);
      border-radius: 6px;
      padding: 14px 16px;
    }
    .bank-title {
      font-size: 14px;
      font-weight: 400;
      color: #334155;
      margin-bottom: 10px;
    }
    .bank-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 10.5px;
    }
    .bank-table td {
      padding: 3px 0;
      vertical-align: top;
    }
    .bank-key {
      width: 118px;
      font-weight: 700;
      color: #0f172a;
    }
    .mono {
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    }
    .sum-row {
      display: table;
      width: 100%;
      margin-bottom: 8px;
      font-size: 11px;
      color: #334155;
    }
    .sum-row > span {
      display: table-cell;
    }
    .sum-row > span.num {
      text-align: right;
      font-variant-numeric: tabular-nums;
    }
    .total-bar {
      display: table;
      width: 100%;
      margin-top: 10px;
      padding: 9px 0;
      border-top: 2px solid #0f172a;
      border-bottom: 2px solid #0f172a;
      font-size: 14px;
      font-weight: 700;
      color: #0f172a;
    }
    .total-bar > span {
      display: table-cell;
    }
    .total-bar > span.num {
      text-align: right;
      font-variant-numeric: tabular-nums;
    }
    .paid-block {
      margin-top: 8px;
    }
    .sum-row.paid {
      color: #047857;
      margin-bottom: 4px;
    }
    .sum-row.balance {
      font-weight: 700;
      color: #0f172a;
    }
    .notes-box {
      margin-top: 16px;
      padding: 10px 12px;
      border: 1px solid #e2e8f0;
      border-radius: 6px;
      background: #f8fafc;
    }
    .notes-title {
      font-weight: 700;
      color: #0f172a;
      margin-bottom: 3px;
    }
    .notes-body {
      color: #475569;
    }
  </style>
</head>
<body>
  <div class="sheet">
    <div class="header-row">
      <div class="header-left">
        <h1 class="doc-title">${escapeHtml(kind)}</h1>
        <table class="meta-table">
          <tr>
            <td class="meta-label">${kind === 'Invoice' ? 'Invoice No #' : 'Quote No #'}</td>
            <td class="meta-val">${escapeHtml(docNumber)}</td>
          </tr>
          <tr>
            <td class="meta-label">${escapeHtml(dateLabel)}</td>
            <td class="meta-val">${escapeHtml(formatReadableDateOnly(doc.created_at))}</td>
          </tr>
          <tr>
            <td class="meta-label">${escapeHtml(dueLabel)}</td>
            <td class="meta-val">${escapeHtml(formatReadableDateOnly(dueValue))}</td>
          </tr>
          <tr>
            <td class="meta-label">Reference</td>
            <td class="meta-val">${escapeHtml(doc.title)}</td>
          </tr>
        </table>
      </div>
      <div class="header-right">
        ${logoDataUri ? `<img src="${logoDataUri}" alt="Codexict Logo" class="logo-img" />` : ''}
        <div class="status-line">Status: <strong>${escapeHtml(doc.status)}</strong></div>
      </div>
    </div>

    <div class="cards-grid">
      <div class="card-cell">
        <div class="card-heading">Billed By</div>
        <div class="card-strong">${escapeHtml(issuerName)}</div>
        <div>Nairobi,</div>
        <div>Kenya - 05000</div>
        <div><span class="card-strong">VAT Number:</span> P051791671L</div>
        <div><span class="card-strong">Email:</span> service@codexict.co.ke</div>
        <div><span class="card-strong">Phone:</span> +254 752 269300</div>
      </div>
      <div class="card-cell">
        <div class="card-heading">Billed To</div>
        <div class="card-strong">${escapeHtml(clientName)}</div>
        ${
          billingAddress
            ? `<div>${escapeHtml(billingAddress)}</div>${
                doc.site_name ? `<div>Site: ${escapeHtml(doc.site_name)}</div>` : ''
              }`
            : `<div>${escapeHtml(doc.site_name || '')}</div>`
        }
        ${clientTaxId ? `<div><span class="card-strong">VAT Number:</span> ${escapeHtml(clientTaxId)}</div>` : ''}
        ${clientEmail ? `<div><span class="card-strong">Email:</span> ${escapeHtml(clientEmail)}</div>` : ''}
        ${clientPhone ? `<div><span class="card-strong">Phone:</span> ${escapeHtml(clientPhone)}</div>` : ''}
      </div>
    </div>

    <div class="items-wrap">
      <table class="items-table">
        <thead>
          <tr>
            <th class="col-num"></th>
            <th>Item</th>
            <th class="col-center">Quantity</th>
            <th class="col-center">Rate</th>
            <th class="col-center">Amount</th>
            <th class="col-center">VAT</th>
            <th class="col-right">Total</th>
          </tr>
        </thead>
        <tbody>
          ${rowsHtml}
        </tbody>
      </table>
    </div>

    <div class="lower-section">
      ${logoDataUri ? `<img src="${logoDataUri}" alt="" class="watermark" />` : ''}
      <div class="lower-grid">
        <div class="lower-left">
          <div class="words-line">Total (in words) : ${escapeHtml(totalInWords)}</div>
          <div class="bank-card">
            <div class="bank-title">Bank Details</div>
            <table class="bank-table">
              <tr>
                <td class="bank-key">Account Name</td>
                <td>CODEXICT SOLUTIONS</td>
              </tr>
              <tr>
                <td class="bank-key">Account Number</td>
                <td class="mono">1330131681</td>
              </tr>
              <tr>
                <td class="bank-key">SWIFT Code</td>
                <td class="mono">KCBLKENX108</td>
              </tr>
              <tr>
                <td class="bank-key">Bank</td>
                <td>KENYA COMMERCIAL BANK</td>
              </tr>
              <tr>
                <td class="bank-key">Branch Name</td>
                <td>THIKA</td>
              </tr>
            </table>
          </div>
        </div>
        <div class="lower-right">
          <div class="sum-row">
            <span>Amount</span>
            <span class="num">${escapeHtml(formatCurrencyForPdf(doc.subtotal, currency))}</span>
          </div>
          <div class="sum-row">
            <span>VAT (${escapeHtml(taxRate)}%)</span>
            <span class="num">${escapeHtml(formatCurrencyForPdf(doc.tax_amount, currency))}</span>
          </div>
          ${discountRowHtml}
          <div class="total-bar">
            <span>Total (${escapeHtml(currency)})</span>
            <span class="num">${escapeHtml(formatCurrencyForPdf(doc.total_amount, currency))}</span>
          </div>
          ${paymentSummaryHtml}
        </div>
      </div>
    </div>
    ${notesHtml}
  </div>
</body>
</html>`;
}

function isAllowedApdfDownloadUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
    /^169\.254\./.test(host)
  ) {
    return false;
  }
  return (
    host === 'apdf.io' ||
    host.endsWith('.apdf.io') ||
    host.endsWith('.amazonaws.com')
  );
}

async function pollApdfJob(jobId: string, apiKey: string): Promise<string> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 1200));
    const statusRes = await fetch(`${APDF_BASE_URL}/job/status/check`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ id: jobId }),
    });
    const statusData = (await statusRes.json().catch(() => ({}))) as {
      status?: string;
      result?: { file?: string; message?: string };
      message?: string;
      error?: string;
    };
    if (!statusRes.ok) {
      throw new Error(
        statusData.message || statusData.error || `aPDF.io status check failed (${statusRes.status})`,
      );
    }
    if (statusData.status === 'successful' && statusData.result?.file) {
      return statusData.result.file;
    }
    if (statusData.status === 'failed') {
      throw new Error(statusData.result?.message || statusData.message || 'aPDF.io PDF job failed.');
    }
  }
  throw new Error('aPDF.io PDF generation timed out.');
}

export async function generatePdfBufferFromHtml(html: string): Promise<Buffer> {
  const apiKey = getApdfApiKey();
  if (!apiKey) {
    throw new Error(
      'aPDF.io is not configured on the server. Add APDF_API_KEY in your environment secrets.',
    );
  }

  const createRes = await fetch(`${APDF_BASE_URL}/pdf/file/create`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      html,
      format: 'a4',
      unit: 'mm',
      margin_top: 10,
      margin_right: 10,
      margin_bottom: 10,
      margin_left: 10,
    }),
  });

  const payload = (await createRes.json().catch(() => ({}))) as {
    file?: string;
    job_id?: string;
    message?: string;
    error?: string;
    errors?: Record<string, string[]>;
  };

  if (!createRes.ok) {
    const firstValidationErr = payload.errors
      ? Object.values(payload.errors).flat()[0]
      : undefined;
    throw new Error(
      firstValidationErr ||
        payload.message ||
        payload.error ||
        `aPDF.io returned HTTP ${createRes.status}.`,
    );
  }

  let downloadUrl = payload.file;
  if (!downloadUrl && payload.job_id) {
    downloadUrl = await pollApdfJob(payload.job_id, apiKey);
  }

  if (!downloadUrl || !isAllowedApdfDownloadUrl(downloadUrl)) {
    throw new Error('aPDF.io did not return a valid PDF download URL.');
  }

  const pdfRes = await fetch(downloadUrl);
  if (!pdfRes.ok) {
    throw new Error(`Failed to fetch generated PDF from storage (${pdfRes.status}).`);
  }

  return Buffer.from(await pdfRes.arrayBuffer());
}
