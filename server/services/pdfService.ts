import fs from 'node:fs';
import type {
  AppSettingsRecord,
  ClientStatementData,
  CommercialLineItem,
  ExpenseManagerOverview,
  InvoiceRecord,
  QuoteRecord,
} from '../../shared/types.ts';
import {
  getInvoiceLogoFilePath,
  resolveDefaultLogoFilePath,
} from './fileStorageService.ts';

const APDF_BASE_URL = 'https://apdf.io/api';

export function getEmbeddedLogoDataUri(settings?: Partial<AppSettingsRecord>): string {
  const customKey = settings?.invoice_logo_storage_key?.trim();
  const resolved =
    (customKey ? getInvoiceLogoFilePath(customKey) : null) ||
    resolveDefaultLogoFilePath();
  if (!resolved) return '';
  try {
    const bytes = fs.readFileSync(resolved.filePath);
    return `data:${resolved.contentType};base64,${bytes.toString('base64')}`;
  } catch {
    return '';
  }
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
  const logoDataUri = getEmbeddedLogoDataUri(settings);
  const issuerName =
    settings.company_legal_name?.trim() ||
    (settings.company_name === 'Codexict CRM'
      ? 'Codexict Solutions Ltd'
      : settings.company_name);
  const addr1 = settings.company_address_line1?.trim() || 'Nairobi,';
  const addr2 = settings.company_address_line2?.trim() || 'Kenya - 05000';
  const companyVat = settings.company_vat_number?.trim() || '';
  const companyEmail = settings.company_email?.trim() || '';
  const companyPhone = settings.company_phone?.trim() || '';
  const bankAccountName = settings.bank_account_name?.trim() || '';
  const bankAccountNumber = settings.bank_account_number?.trim() || '';
  const bankSwiftCode = settings.bank_swift_code?.trim() || '';
  const bankName = settings.bank_name?.trim() || '';
  const bankBranch = settings.bank_branch?.trim() || '';
  const hasBankDetails = Boolean(
    bankAccountName || bankAccountNumber || bankSwiftCode || bankName || bankBranch,
  );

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
        ${logoDataUri ? `<img src="${logoDataUri}" alt="${escapeHtml(issuerName)}" class="logo-img" />` : ''}
        <div class="status-line">Status: <strong>${escapeHtml(doc.status)}</strong></div>
      </div>
    </div>

    <div class="cards-grid">
      <div class="card-cell">
        <div class="card-heading">Billed By</div>
        <div class="card-strong">${escapeHtml(issuerName)}</div>
        ${addr1 ? `<div>${escapeHtml(addr1)}</div>` : ''}
        ${addr2 ? `<div>${escapeHtml(addr2)}</div>` : ''}
        ${companyVat ? `<div><span class="card-strong">VAT Number:</span> ${escapeHtml(companyVat)}</div>` : ''}
        ${companyEmail ? `<div><span class="card-strong">Email:</span> ${escapeHtml(companyEmail)}</div>` : ''}
        ${companyPhone ? `<div><span class="card-strong">Phone:</span> ${escapeHtml(companyPhone)}</div>` : ''}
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
          ${
            hasBankDetails
              ? `<div class="bank-card">
            <div class="bank-title">Bank Details</div>
            <table class="bank-table">
              ${bankAccountName ? `<tr><td class="bank-key">Account Name</td><td>${escapeHtml(bankAccountName)}</td></tr>` : ''}
              ${bankAccountNumber ? `<tr><td class="bank-key">Account Number</td><td class="mono">${escapeHtml(bankAccountNumber)}</td></tr>` : ''}
              ${bankSwiftCode ? `<tr><td class="bank-key">SWIFT Code</td><td class="mono">${escapeHtml(bankSwiftCode)}</td></tr>` : ''}
              ${bankName ? `<tr><td class="bank-key">Bank</td><td>${escapeHtml(bankName)}</td></tr>` : ''}
              ${bankBranch ? `<tr><td class="bank-key">Branch Name</td><td>${escapeHtml(bankBranch)}</td></tr>` : ''}
            </table>
          </div>`
              : ''
          }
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

export function buildExpenseReportHtml(
  overview: ExpenseManagerOverview,
  settings: AppSettingsRecord,
): string {
  const currency = settings.default_currency || 'KES';
  const issuerName =
    settings.company_legal_name?.trim() || settings.company_name || 'Codexict Solutions Ltd';
  const logoDataUri = getEmbeddedLogoDataUri(settings);
  const rangeLabel =
    overview.range.start_date && overview.range.end_date
      ? `${overview.range.start_date} to ${overview.range.end_date}`
      : overview.range.preset === 'all'
        ? 'All Time'
        : overview.range.preset;
  const generatedOn = new Date().toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });

  const projectRowsHtml =
    overview.project_rows.length === 0
      ? `<tr><td colspan="6" style="text-align:center;color:#64748b;padding:12px;">No projects recorded.</td></tr>`
      : overview.project_rows
          .map(
            (p) => `
          <tr>
            <td><strong>${escapeHtml(p.project_code)}</strong><div class="sub">${escapeHtml(p.title)}</div></td>
            <td>${escapeHtml(p.client_name)}</td>
            <td class="num">${escapeHtml(formatCurrencyForPdf(p.paid_in_total, currency))}</td>
            <td class="num">${escapeHtml(formatCurrencyForPdf(p.project_expenses_total, currency))}</td>
            <td class="num ${p.net_profit_total < 0 ? 'neg' : 'pos'}">${escapeHtml(formatCurrencyForPdf(p.net_profit_total, currency))}</td>
            <td class="num">${escapeHtml(formatCurrencyForPdf(p.balance_due, currency))}</td>
          </tr>`,
          )
          .join('');

  const monthlyRowsHtml = overview.monthly_breakdown
    .map(
      (m) => `
      <tr>
        <td><strong>${escapeHtml(m.period_label)}</strong></td>
        <td class="num">${escapeHtml(formatCurrencyForPdf(m.paid_in, currency))}</td>
        <td class="num">${escapeHtml(formatCurrencyForPdf(m.project_expenses, currency))}</td>
        <td class="num">${escapeHtml(formatCurrencyForPdf(m.office_expenses, currency))}</td>
        <td class="num">${escapeHtml(formatCurrencyForPdf(m.total_expenses, currency))}</td>
        <td class="num ${m.net_profit < 0 ? 'neg' : 'pos'}">${escapeHtml(formatCurrencyForPdf(m.net_profit, currency))}</td>
      </tr>`,
    )
    .join('');

  const expenseRowsHtml =
    overview.expenses.length === 0
      ? `<tr><td colspan="6" style="text-align:center;color:#64748b;padding:12px;">No expenses recorded in this period.</td></tr>`
      : overview.expenses
          .map(
            (e) => `
          <tr>
            <td>${escapeHtml(e.incurred_date)}</td>
            <td><strong>${escapeHtml(e.code)}</strong><div class="sub">${escapeHtml(e.source === 'project' ? e.project_code || 'Project' : 'Office')}</div></td>
            <td>${escapeHtml(e.category)}</td>
            <td>${escapeHtml(e.description)}${e.vendor_or_payee ? `<div class="sub">${escapeHtml(e.vendor_or_payee)}</div>` : ''}</td>
            <td>${escapeHtml(e.payment_method)}</td>
            <td class="num">${escapeHtml(formatCurrencyForPdf(e.total_amount, currency))}</td>
          </tr>`,
          )
          .join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Expense &amp; Profit Report</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 8px 6px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      font-size: 10.5px;
      color: #1e293b;
      line-height: 1.4;
    }
    .hdr { display: table; width: 100%; margin-bottom: 16px; border-bottom: 2px solid #0f172a; padding-bottom: 10px; }
    .hdr-l { display: table-cell; vertical-align: top; }
    .hdr-r { display: table-cell; vertical-align: top; text-align: right; }
    h1 { margin: 0 0 4px 0; font-size: 20px; font-weight: 700; color: #0f172a; }
    .meta { color: #64748b; font-size: 10px; }
    .logo-img { height: 42px; width: auto; max-width: 180px; object-fit: contain; }
    .kpi-grid { display: table; width: 100%; table-layout: fixed; border-spacing: 8px 0; margin: 0 -8px 16px -8px; }
    .kpi { display: table-cell; background: #f1f5f9; border: 1px solid #cbd5e1; border-radius: 5px; padding: 9px 10px; vertical-align: top; }
    .kpi-label { font-size: 9px; text-transform: uppercase; letter-spacing: 0.05em; color: #475569; margin-bottom: 3px; }
    .kpi-val { font-size: 13.5px; font-weight: 700; color: #0f172a; font-variant-numeric: tabular-nums; }
    .kpi-val.pos { color: #047857; }
    .kpi-val.neg { color: #b91c1c; }
    .section-title { font-size: 12px; font-weight: 700; color: #0f172a; margin: 16px 0 6px 0; }
    table { width: 100%; border-collapse: collapse; font-size: 9.5px; }
    thead tr { background: #2D3540; color: #ffffff; }
    th { text-align: left; padding: 6px 8px; font-weight: 600; }
    td { padding: 6px 8px; border-bottom: 1px solid #e2e8f0; vertical-align: top; }
    tbody tr:nth-child(even) { background: #f8fafc; }
    .num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
    .sub { font-size: 8.5px; color: #64748b; }
    .pos { color: #047857; font-weight: 600; }
    .neg { color: #b91c1c; font-weight: 600; }
  </style>
</head>
<body>
  <div class="hdr">
    <div class="hdr-l">
      <h1>Expense &amp; Profit Report</h1>
      <div class="meta">${escapeHtml(issuerName)} &middot; Period: ${escapeHtml(rangeLabel)} &middot; Generated ${escapeHtml(generatedOn)}</div>
    </div>
    <div class="hdr-r">
      ${logoDataUri ? `<img src="${logoDataUri}" alt="${escapeHtml(issuerName)}" class="logo-img" />` : ''}
    </div>
  </div>

  <div class="kpi-grid">
    <div class="kpi">
      <div class="kpi-label">Paid In</div>
      <div class="kpi-val">${escapeHtml(formatCurrencyForPdf(overview.totals.paid_in, currency))}</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Project Spend</div>
      <div class="kpi-val">${escapeHtml(formatCurrencyForPdf(overview.totals.project_expenses, currency))}</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Office Overhead</div>
      <div class="kpi-val">${escapeHtml(formatCurrencyForPdf(overview.totals.office_expenses, currency))}</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Net Profit (${escapeHtml(overview.totals.profit_margin_pct)}%)</div>
      <div class="kpi-val ${overview.totals.net_profit < 0 ? 'neg' : 'pos'}">${escapeHtml(formatCurrencyForPdf(overview.totals.net_profit, currency))}</div>
    </div>
  </div>

  <div class="section-title">Project Spend vs. Paid-In (All Time)</div>
  <table>
    <thead>
      <tr>
        <th>Project</th>
        <th>Client</th>
        <th class="num">Paid In</th>
        <th class="num">Project Spend</th>
        <th class="num">Net Profit</th>
        <th class="num">Balance Due</th>
      </tr>
    </thead>
    <tbody>${projectRowsHtml}</tbody>
  </table>

  <div class="section-title">Monthly Profit Breakdown</div>
  <table>
    <thead>
      <tr>
        <th>Month</th>
        <th class="num">Paid In</th>
        <th class="num">Project Spend</th>
        <th class="num">Office Overhead</th>
        <th class="num">Total Expenses</th>
        <th class="num">Net Profit</th>
      </tr>
    </thead>
    <tbody>${monthlyRowsHtml}</tbody>
  </table>

  <div class="section-title">Itemized Expense Ledger (${escapeHtml(rangeLabel)})</div>
  <table>
    <thead>
      <tr>
        <th>Date</th>
        <th>Code / Scope</th>
        <th>Category</th>
        <th>Description / Vendor</th>
        <th>Method</th>
        <th class="num">Amount</th>
      </tr>
    </thead>
    <tbody>${expenseRowsHtml}</tbody>
  </table>
</body>
</html>`;
}

export function buildClientStatementHtml(
  statement: ClientStatementData,
  settings: AppSettingsRecord,
): string {
  const currency = settings.default_currency || 'KES';
  const issuerName =
    settings.company_legal_name?.trim() ||
    (settings.company_name === 'Codexict CRM'
      ? 'Codexict Solutions Ltd'
      : settings.company_name);
  const addr1 = settings.company_address_line1?.trim() || '';
  const addr2 = settings.company_address_line2?.trim() || '';
  const companyVat = settings.company_vat_number?.trim() || '';
  const companyEmail = settings.company_email?.trim() || '';
  const companyPhone = settings.company_phone?.trim() || '';
  const bankAccountName = settings.bank_account_name?.trim() || '';
  const bankAccountNumber = settings.bank_account_number?.trim() || '';
  const bankSwiftCode = settings.bank_swift_code?.trim() || '';
  const bankName = settings.bank_name?.trim() || '';
  const bankBranch = settings.bank_branch?.trim() || '';
  const hasBankDetails = Boolean(
    bankAccountName || bankAccountNumber || bankSwiftCode || bankName || bankBranch,
  );
  const logoDataUri = getEmbeddedLogoDataUri(settings);
  const periodLabel =
    statement.range.start_date && statement.range.end_date
      ? `${statement.range.start_date} to ${statement.range.end_date}`
      : statement.range.start_date
        ? `From ${statement.range.start_date}`
        : statement.range.end_date
          ? `Up to ${statement.range.end_date}`
          : 'All Activity';

  const openingRowHtml = statement.range.start_date
    ? `<tr style="background:#f8fafc;">
        <td>${escapeHtml(statement.range.start_date)}</td>
        <td>—</td>
        <td><strong>Opening Balance</strong></td>
        <td class="num">—</td>
        <td class="num">—</td>
        <td class="num"><strong>${escapeHtml(formatCurrencyForPdf(statement.opening_balance, currency))}</strong></td>
      </tr>`
    : '';

  const rowsHtml =
    statement.lines.length === 0
      ? `<tr><td colspan="6" style="text-align:center;color:#64748b;padding:16px;">No invoices or payments recorded for this period.</td></tr>`
      : statement.lines
          .map(
            (line) => `
          <tr>
            <td>${escapeHtml(formatReadableDateOnly(line.date))}</td>
            <td class="mono"><strong>${escapeHtml(line.reference)}</strong></td>
            <td>
              <div>${escapeHtml(line.description)}</div>
              <div class="sub">${
                line.type === 'invoice'
                  ? `Invoice${line.due_date ? ` · Due ${escapeHtml(formatReadableDateOnly(line.due_date))}` : ''}${line.status ? ` · ${escapeHtml(line.status)}` : ''}`
                  : 'Payment Received'
              }</div>
            </td>
            <td class="num">${line.debit > 0 ? escapeHtml(formatCurrencyForPdf(line.debit, currency)) : '—'}</td>
            <td class="num pos">${line.credit > 0 ? escapeHtml(formatCurrencyForPdf(line.credit, currency)) : '—'}</td>
            <td class="num"><strong>${escapeHtml(formatCurrencyForPdf(line.running_balance, currency))}</strong></td>
          </tr>`,
          )
          .join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Statement of Account - ${escapeHtml(statement.client.name)}</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 8px 6px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      font-size: 10.5px;
      color: #1e293b;
      line-height: 1.45;
    }
    .hdr { display: table; width: 100%; margin-bottom: 16px; border-bottom: 2px solid #0f172a; padding-bottom: 12px; }
    .hdr-l { display: table-cell; vertical-align: top; width: 62%; }
    .hdr-r { display: table-cell; vertical-align: top; width: 38%; text-align: right; }
    h1 { margin: 0 0 4px 0; font-size: 24px; font-weight: 500; color: #0f172a; letter-spacing: -0.02em; }
    .meta { color: #64748b; font-size: 10px; }
    .logo-img { height: 48px; width: auto; max-width: 190px; object-fit: contain; }
    .cards { display: table; width: 100%; table-layout: fixed; border-spacing: 12px 0; margin: 0 -12px 16px -12px; }
    .card { display: table-cell; width: 50%; vertical-align: top; background: #E2E4E7; border-radius: 6px; padding: 12px 14px; color: #334155; }
    .card-h { font-size: 12px; color: #475569; margin-bottom: 4px; }
    .card-b { font-weight: 700; color: #0f172a; }
    .kpis { display: table; width: 100%; table-layout: fixed; border-spacing: 8px 0; margin: 0 -8px 16px -8px; }
    .kpi { display: table-cell; background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 6px; padding: 9px 11px; vertical-align: top; }
    .kpi-l { font-size: 9px; text-transform: uppercase; letter-spacing: 0.05em; color: #64748b; margin-bottom: 3px; }
    .kpi-v { font-size: 13px; font-weight: 700; color: #0f172a; font-variant-numeric: tabular-nums; }
    .kpi-v.due { color: ${statement.totals.balance_due > 0.01 ? '#b91c1c' : '#047857'}; }
    .kpi-v.paid { color: #047857; }
    table { width: 100%; border-collapse: collapse; font-size: 10px; }
    thead tr { background: #2D3540; color: #ffffff; }
    th { text-align: left; padding: 8px 8px; font-weight: 600; }
    td { padding: 8px 8px; border-bottom: 1px solid #e2e8f0; vertical-align: top; }
    tbody tr:nth-child(even) { background: #f8fafc; }
    .num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 9.5px; }
    .sub { font-size: 8.5px; color: #64748b; margin-top: 2px; }
    .pos { color: #047857; }
    .closing { display: table; width: 100%; margin-top: 16px; }
    .closing-l { display: table-cell; width: 58%; vertical-align: top; padding-right: 16px; }
    .closing-r { display: table-cell; width: 42%; vertical-align: top; }
    .bank { background: #E2E4E7; border-radius: 6px; padding: 12px 14px; font-size: 10px; }
    .bank-t { font-size: 12px; color: #334155; margin-bottom: 6px; }
    .bank-row { margin-bottom: 2px; }
    .bal-box { border-top: 2px solid #0f172a; border-bottom: 2px solid #0f172a; padding: 10px 0; display: table; width: 100%; font-size: 13.5px; font-weight: 700; color: #0f172a; }
    .bal-box span { display: table-cell; }
    .bal-box span.num { text-align: right; }
  </style>
</head>
<body>
  <div class="hdr">
    <div class="hdr-l">
      <h1>Statement of Account</h1>
      <div class="meta">Period: <strong>${escapeHtml(periodLabel)}</strong> &middot; Generated ${escapeHtml(formatReadableDateOnly(statement.generated_at))}</div>
      <div class="meta">Account Code: <strong>${escapeHtml(statement.client.client_code)}</strong> &middot; Terms: ${escapeHtml(statement.client.payment_terms)}</div>
    </div>
    <div class="hdr-r">
      ${logoDataUri ? `<img src="${logoDataUri}" alt="${escapeHtml(issuerName)}" class="logo-img" />` : ''}
    </div>
  </div>

  <div class="cards">
    <div class="card">
      <div class="card-h">From</div>
      <div class="card-b">${escapeHtml(issuerName)}</div>
      ${addr1 ? `<div>${escapeHtml(addr1)}</div>` : ''}
      ${addr2 ? `<div>${escapeHtml(addr2)}</div>` : ''}
      ${companyVat ? `<div><strong>VAT:</strong> ${escapeHtml(companyVat)}</div>` : ''}
      ${companyEmail ? `<div><strong>Email:</strong> ${escapeHtml(companyEmail)}</div>` : ''}
      ${companyPhone ? `<div><strong>Phone:</strong> ${escapeHtml(companyPhone)}</div>` : ''}
    </div>
    <div class="card">
      <div class="card-h">Statement To</div>
      <div class="card-b">${escapeHtml(statement.client.name)}</div>
      ${statement.client.billing_address ? `<div>${escapeHtml(statement.client.billing_address)}</div>` : ''}
      ${statement.client.tax_id ? `<div><strong>VAT / PIN:</strong> ${escapeHtml(statement.client.tax_id)}</div>` : ''}
      ${statement.client.email ? `<div><strong>Email:</strong> ${escapeHtml(statement.client.email)}</div>` : ''}
      ${statement.client.phone && statement.client.phone !== 'N/A' ? `<div><strong>Phone:</strong> ${escapeHtml(statement.client.phone)}</div>` : ''}
    </div>
  </div>

  <div class="kpis">
    <div class="kpi">
      <div class="kpi-l">Total Invoiced</div>
      <div class="kpi-v">${escapeHtml(formatCurrencyForPdf(statement.totals.total_invoiced, currency))}</div>
    </div>
    <div class="kpi">
      <div class="kpi-l">Total Paid</div>
      <div class="kpi-v paid">${escapeHtml(formatCurrencyForPdf(statement.totals.total_paid, currency))}</div>
    </div>
    <div class="kpi">
      <div class="kpi-l">Overdue (${escapeHtml(statement.totals.overdue_invoice_count)})</div>
      <div class="kpi-v">${escapeHtml(formatCurrencyForPdf(statement.totals.overdue_amount, currency))}</div>
    </div>
    <div class="kpi">
      <div class="kpi-l">Balance Due</div>
      <div class="kpi-v due">${escapeHtml(formatCurrencyForPdf(statement.totals.balance_due, currency))}</div>
    </div>
  </div>

  <table>
    <thead>
      <tr>
        <th style="width:82px;">Date</th>
        <th style="width:110px;">Reference</th>
        <th>Description</th>
        <th class="num" style="width:94px;">Invoiced</th>
        <th class="num" style="width:94px;">Paid</th>
        <th class="num" style="width:102px;">Balance</th>
      </tr>
    </thead>
    <tbody>
      ${openingRowHtml}
      ${rowsHtml}
    </tbody>
  </table>

  <div class="closing">
    <div class="closing-l">
      ${
        hasBankDetails
          ? `<div class="bank">
          <div class="bank-t">Payment / Bank Details</div>
          ${bankAccountName ? `<div class="bank-row"><strong>Account Name:</strong> ${escapeHtml(bankAccountName)}</div>` : ''}
          ${bankAccountNumber ? `<div class="bank-row"><strong>Account Number:</strong> <span class="mono">${escapeHtml(bankAccountNumber)}</span></div>` : ''}
          ${bankSwiftCode ? `<div class="bank-row"><strong>SWIFT Code:</strong> <span class="mono">${escapeHtml(bankSwiftCode)}</span></div>` : ''}
          ${bankName ? `<div class="bank-row"><strong>Bank:</strong> ${escapeHtml(bankName)}</div>` : ''}
          ${bankBranch ? `<div class="bank-row"><strong>Branch:</strong> ${escapeHtml(bankBranch)}</div>` : ''}
        </div>`
          : ''
      }
    </div>
    <div class="closing-r">
      <div class="bal-box">
        <span>Closing Balance Due</span>
        <span class="num">${escapeHtml(formatCurrencyForPdf(statement.totals.balance_due, currency))}</span>
      </div>
      <div style="font-size:9.5px;color:#64748b;margin-top:6px;">
        ${statement.totals.unpaid_invoice_count} unpaid invoice${statement.totals.unpaid_invoice_count === 1 ? '' : 's'} &middot; All amounts in ${escapeHtml(currency)}
      </div>
    </div>
  </div>
</body>
</html>`;
}

export interface JobcardPdfInput {
  jobcard_number: string;
  ticket_number: string;
  ticket_code?: string | null;
  ticket_title: string;
  ticket_priority?: string;
  ticket_category?: string;
  client_name: string;
  site_name: string;
  site_address?: string;
  asset_name?: string | null;
  technician_name?: string | null;
  status: string;
  scheduled_start?: string | null;
  scheduled_end?: string | null;
  hours_logged: number;
  checklist: Array<{ id?: string; label: string; done: boolean }>;
  diagnosis: string;
  work_summary: string;
  technician_notes: string;
  parts: Array<{
    sku?: string;
    item_name?: string;
    quantity: number;
    unit?: string;
    status: string;
    serial_numbers?: string;
  }>;
  client_signoff_name?: string | null;
  client_signoff_at?: string | null;
  client_signature_data?: string | null;
  updated_at?: string | null;
}

export function isValidPngSignatureDataUri(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed.startsWith('data:image/png;base64,')) return false;
  if (trimmed.length > 250_000) return false;
  const payload = trimmed.slice('data:image/png;base64,'.length);
  return payload.length > 0 && /^[A-Za-z0-9+/=]+$/.test(payload);
}

export function buildJobcardPdfHtml(
  data: JobcardPdfInput,
  settings: AppSettingsRecord,
): string {
  const issuerName =
    settings.company_legal_name?.trim() ||
    (settings.company_name === 'Codexict CRM'
      ? 'Codexict Solutions Ltd'
      : settings.company_name);
  const logoDataUri = getEmbeddedLogoDataUri(settings);
  const ticketRef = data.ticket_code || data.ticket_number;
  const totalChecks = data.checklist.length;
  const doneChecks = data.checklist.filter((c) => c.done).length;
  const validSignature = isValidPngSignatureDataUri(data.client_signature_data)
    ? data.client_signature_data.trim()
    : null;

  const checklistRows =
    data.checklist.length === 0
      ? `<tr><td colspan="2" style="color:#64748b;text-align:center;padding:10px;">No checklist items recorded.</td></tr>`
      : data.checklist
          .map(
            (item) => `
          <tr>
            <td style="width:46px;text-align:center;font-weight:700;color:${item.done ? '#047857' : '#64748b'};">${item.done ? '&#10003;' : '&#9744;'}</td>
            <td>${escapeHtml(item.label)}</td>
          </tr>`,
          )
          .join('');

  const partsRows =
    data.parts.length === 0
      ? `<tr><td colspan="5" style="color:#64748b;text-align:center;padding:10px;">No parts reserved or issued.</td></tr>`
      : data.parts
          .map(
            (part) => `
          <tr>
            <td class="mono">${escapeHtml(part.sku || '—')}</td>
            <td>${escapeHtml(part.item_name || 'Part')}</td>
            <td style="text-align:center;">${escapeHtml(part.quantity)} ${escapeHtml(part.unit || '')}</td>
            <td>${escapeHtml(part.status)}</td>
            <td class="mono">${escapeHtml(part.serial_numbers || '—')}</td>
          </tr>`,
          )
          .join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Jobcard ${escapeHtml(data.jobcard_number)}</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 8px 6px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      font-size: 10.5px;
      color: #1e293b;
      line-height: 1.45;
    }
    .hdr { display: table; width: 100%; margin-bottom: 16px; border-bottom: 2px solid #0f172a; padding-bottom: 10px; }
    .hdr-l { display: table-cell; vertical-align: top; width: 65%; }
    .hdr-r { display: table-cell; vertical-align: top; width: 35%; text-align: right; }
    h1 { margin: 0 0 3px 0; font-size: 22px; font-weight: 600; color: #0f172a; }
    .meta { color: #64748b; font-size: 10px; }
    .logo-img { height: 46px; width: auto; max-width: 185px; object-fit: contain; }
    .cards { display: table; width: 100%; table-layout: fixed; border-spacing: 10px 0; margin: 0 -10px 14px -10px; }
    .card { display: table-cell; width: 50%; vertical-align: top; background: #f1f5f9; border: 1px solid #cbd5e1; border-radius: 6px; padding: 10px 12px; }
    .card-t { font-size: 9px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; color: #475569; margin-bottom: 4px; }
    .card-row { margin-bottom: 2px; font-size: 10px; }
    .section-title { font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em; color: #0f172a; margin: 14px 0 6px 0; }
    table { width: 100%; border-collapse: collapse; font-size: 10px; }
    thead tr { background: #2D3540; color: #ffffff; }
    th { text-align: left; padding: 6px 8px; font-weight: 600; }
    td { padding: 6px 8px; border-bottom: 1px solid #e2e8f0; vertical-align: top; }
    tbody tr:nth-child(even) { background: #f8fafc; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 9.5px; }
    .notes-box { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 6px; padding: 9px 11px; margin-bottom: 10px; }
    .notes-label { font-size: 9px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; color: #64748b; margin-bottom: 3px; }
    .notes-val { color: #0f172a; white-space: pre-wrap; }
    .signoff-box { margin-top: 16px; border: 1px solid #cbd5e1; border-radius: 6px; padding: 12px 14px; background: #ffffff; display: table; width: 100%; }
    .signoff-l { display: table-cell; vertical-align: top; width: 55%; padding-right: 12px; }
    .signoff-r { display: table-cell; vertical-align: top; width: 45%; text-align: right; }
    .sig-frame { display: inline-block; border: 1px dashed #94a3b8; border-radius: 4px; background: #f8fafc; padding: 6px; min-width: 210px; min-height: 78px; text-align: center; }
    .sig-img { max-height: 66px; max-width: 220px; object-fit: contain; display: block; margin: 0 auto; }
    .footer { margin-top: 16px; padding-top: 8px; border-top: 1px solid #e2e8f0; font-size: 9px; color: #64748b; text-align: center; }
  </style>
</head>
<body>
  <div class="hdr">
    <div class="hdr-l">
      <h1>Field Service Jobcard</h1>
      <div class="meta">Jobcard <strong>${escapeHtml(data.jobcard_number)}</strong> &middot; Ticket <strong>${escapeHtml(ticketRef)}</strong> &middot; Status: <strong>${escapeHtml(data.status)}</strong></div>
      <div class="meta">${escapeHtml(data.ticket_title)}</div>
    </div>
    <div class="hdr-r">
      ${logoDataUri ? `<img src="${logoDataUri}" alt="${escapeHtml(issuerName)}" class="logo-img" />` : `<div style="font-weight:700;font-size:13px;color:#0f172a;">${escapeHtml(issuerName)}</div>`}
    </div>
  </div>

  <div class="cards">
    <div class="card">
      <div class="card-t">Client &amp; Site</div>
      <div class="card-row"><strong>${escapeHtml(data.client_name)}</strong></div>
      <div class="card-row">${escapeHtml(data.site_name)}</div>
      ${data.site_address ? `<div class="card-row" style="color:#475569;">${escapeHtml(data.site_address)}</div>` : ''}
      ${data.asset_name ? `<div class="card-row"><strong>Asset:</strong> ${escapeHtml(data.asset_name)}</div>` : ''}
    </div>
    <div class="card">
      <div class="card-t">Dispatch Details</div>
      <div class="card-row"><strong>Technician:</strong> ${escapeHtml(data.technician_name || 'Unassigned')}</div>
      <div class="card-row"><strong>Category / Priority:</strong> ${escapeHtml(data.ticket_category || 'Support')} &middot; ${escapeHtml(data.ticket_priority || 'Medium')}</div>
      <div class="card-row"><strong>Hours Logged:</strong> ${escapeHtml(Number(data.hours_logged || 0).toFixed(1))}h</div>
      <div class="card-row"><strong>Updated:</strong> ${escapeHtml(formatReadableDateOnly(data.updated_at))}</div>
    </div>
  </div>

  <div class="section-title">Checklist (${doneChecks}/${totalChecks} completed)</div>
  <table>
    <thead>
      <tr>
        <th style="width:46px;text-align:center;">Done</th>
        <th>Task</th>
      </tr>
    </thead>
    <tbody>${checklistRows}</tbody>
  </table>

  <div class="section-title">Service Findings &amp; Work Performed</div>
  <div class="notes-box">
    <div class="notes-label">Root-Cause Diagnosis</div>
    <div class="notes-val">${escapeHtml(data.diagnosis || '—')}</div>
  </div>
  <div class="notes-box">
    <div class="notes-label">Work Summary</div>
    <div class="notes-val">${escapeHtml(data.work_summary || '—')}</div>
  </div>
  ${
    data.technician_notes
      ? `<div class="notes-box">
          <div class="notes-label">Technician Field Notes</div>
          <div class="notes-val">${escapeHtml(data.technician_notes)}</div>
        </div>`
      : ''
  }

  <div class="section-title">Parts Reserved &amp; Issued</div>
  <table>
    <thead>
      <tr>
        <th style="width:90px;">SKU</th>
        <th>Item</th>
        <th style="width:74px;text-align:center;">Qty</th>
        <th style="width:82px;">Status</th>
        <th>Serial Numbers</th>
      </tr>
    </thead>
    <tbody>${partsRows}</tbody>
  </table>

  <div class="signoff-box">
    <div class="signoff-l">
      <div class="card-t">Client Acceptance &amp; Sign-Off</div>
      <div class="card-row"><strong>Authorized Name:</strong> ${escapeHtml(data.client_signoff_name || 'Pending')}</div>
      <div class="card-row"><strong>Signed At:</strong> ${escapeHtml(data.client_signoff_at ? formatReadableDateOnly(data.client_signoff_at) : '—')}</div>
      <div class="card-row" style="margin-top:8px;color:#64748b;font-size:9px;">
        By signing, the client confirms the service work listed above was completed at the specified site.
      </div>
    </div>
    <div class="signoff-r">
      <div class="card-t" style="text-align:right;">Signature</div>
      <div class="sig-frame">
        ${
          validSignature
            ? `<img src="${validSignature}" alt="Client Signature" class="sig-img" />`
            : `<div style="color:#94a3b8;font-size:9px;padding-top:26px;">No signature captured</div>`
        }
      </div>
    </div>
  </div>

  <div class="footer">
    ${escapeHtml(issuerName)}${settings.company_phone ? ` &middot; ${escapeHtml(settings.company_phone)}` : ''}${settings.company_email ? ` &middot; ${escapeHtml(settings.company_email)}` : ''}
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
