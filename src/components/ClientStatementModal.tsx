import React, { useCallback, useEffect, useState } from 'react';
import {
  FileDown,
  Loader2,
  Mail,
  Printer,
  Send,
  X,
} from 'lucide-react';
import {
  apiFetch,
  downloadAuthenticatedFile,
  formatCurrency,
  formatDateOnly,
} from '../lib/api.ts';
import type { BillingProfile, ClientStatementData } from '../../shared/types.ts';

interface ClientStatementModalProps {
  open: boolean;
  clientId: number | null;
  clientName?: string;
  canEmail: boolean;
  apdfConfigured?: boolean;
  billingProfile?: BillingProfile;
  companyName?: string;
  onClose: () => void;
  onSuccess?: (message: string) => void;
}

export const ClientStatementModal: React.FC<ClientStatementModalProps> = ({
  open,
  clientId,
  clientName,
  canEmail,
  apdfConfigured = false,
  billingProfile,
  companyName = 'Codexict Solutions Ltd',
  onClose,
  onSuccess,
}) => {
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [statement, setStatement] = useState<ClientStatementData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [showEmailForm, setShowEmailForm] = useState(false);
  const [emailTo, setEmailTo] = useState('');
  const [emailCc, setEmailCc] = useState('');
  const [emailMessage, setEmailMessage] = useState('');
  const [sendingEmail, setSendingEmail] = useState(false);

  const loadStatement = useCallback(async () => {
    if (!open || !clientId) return;
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (startDate) qs.set('start_date', startDate);
      if (endDate) qs.set('end_date', endDate);
      const query = qs.toString() ? `?${qs.toString()}` : '';
      const data = await apiFetch<ClientStatementData>(`/clients/${clientId}/statement${query}`);
      setStatement(data);
      setEmailTo((prev) => prev || data.client.email || '');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load client statement.');
    } finally {
      setLoading(false);
    }
  }, [open, clientId, startDate, endDate]);

  useEffect(() => {
    if (open && clientId) {
      void loadStatement();
    } else {
      setStatement(null);
      setShowEmailForm(false);
      setNotice(null);
      setError(null);
      setEmailTo('');
      setEmailCc('');
      setEmailMessage('');
    }
  }, [open, clientId, loadStatement]);

  if (!open || !clientId) return null;

  const issuerName =
    billingProfile?.company_legal_name?.trim() ||
    (companyName === 'Codexict CRM' ? 'Codexict Solutions Ltd' : companyName);
  const logoSrc = billingProfile?.invoice_logo_url || '/images/Logo_new.png';

  async function handleDownloadPdf() {
    if (!statement) return;
    setDownloadingPdf(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (startDate) qs.set('start_date', startDate);
      if (endDate) qs.set('end_date', endDate);
      const query = qs.toString() ? `?${qs.toString()}` : '';
      const safeCode = statement.client.client_code.replace(/[^a-zA-Z0-9._-]/g, '_');
      await downloadAuthenticatedFile(
        `/clients/${clientId}/statement/pdf${query}`,
        `Statement-${safeCode}.pdf`,
      );
      setNotice(`Downloaded Statement-${safeCode}.pdf.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to download statement PDF.');
    } finally {
      setDownloadingPdf(false);
    }
  }

  async function handleSendEmail(e: React.FormEvent) {
    e.preventDefault();
    if (!statement) return;
    setSendingEmail(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch<{
        pdf_attached: boolean;
        recipient_email: string;
        warning?: string;
      }>(`/clients/${clientId}/statement/email`, {
        method: 'POST',
        body: JSON.stringify({
          recipient_email: emailTo.trim(),
          cc: emailCc.trim() || null,
          message: emailMessage.trim() || undefined,
          start_date: startDate || null,
          end_date: endDate || null,
        }),
      });
      const msg = res.warning
        ? `Statement sent to ${res.recipient_email}. ${res.warning}`
        : `Statement emailed to ${res.recipient_email}${res.pdf_attached ? ' with PDF attached' : ''}.`;
      setNotice(msg);
      setShowEmailForm(false);
      onSuccess?.(msg);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to email client statement.');
    } finally {
      setSendingEmail(false);
    }
  }

  function handlePrint() {
    window.print();
  }

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-900/50 p-4 sm:p-6 print:static print:bg-white print:p-0">
      <div className="w-full max-w-4xl rounded-xl border border-slate-200 bg-white shadow-xl print:max-w-none print:rounded-none print:border-0 print:shadow-none">
        {/* Toolbar */}
        <div className="no-print flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-3.5">
          <div>
            <h3 className="font-display text-sm font-semibold text-slate-900">
              Statement of Account — {statement?.client.name || clientName || 'Client'}
            </h3>
            <p className="text-[11px] text-slate-500">
              Chronological invoices, completed payments, and running balance
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handlePrint}
              disabled={!statement}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              <Printer className="h-3.5 w-3.5" />
              Print
            </button>
            <button
              type="button"
              onClick={() => void handleDownloadPdf()}
              disabled={!statement || downloadingPdf}
              className="inline-flex items-center gap-1.5 rounded-lg border border-blue-300 bg-blue-50 px-2.5 py-1.5 text-xs font-medium text-blue-800 hover:bg-blue-100 disabled:opacity-50"
            >
              {downloadingPdf ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <FileDown className="h-3.5 w-3.5" />
              )}
              {downloadingPdf ? 'Generating...' : 'Download PDF'}
            </button>
            {canEmail && (
              <button
                type="button"
                onClick={() => setShowEmailForm((v) => !v)}
                disabled={!statement}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-50"
              >
                <Mail className="h-3.5 w-3.5" />
                Email Statement
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close statement"
              className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Date Filter Row */}
        <div className="no-print flex flex-wrap items-end gap-3 border-b border-slate-200 bg-slate-50/70 px-5 py-3">
          <div>
            <label className="mb-1 block text-[11px] font-medium text-slate-600">From Date</label>
            <input
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-blue-600 focus:outline-none"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-medium text-slate-600">To Date</label>
            <input
              type="date"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-blue-600 focus:outline-none"
            />
          </div>
          {(startDate || endDate) && (
            <button
              type="button"
              onClick={() => {
                setStartDate('');
                setEndDate('');
              }}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100"
            >
              Clear Range
            </button>
          )}
          <div className="ml-auto text-[11px] text-slate-500">
            {apdfConfigured ? 'PDF download & attachment ready' : 'Print view ready · Enable PDF engine for PDF files'}
          </div>
        </div>

        {/* Inline Email Composer */}
        {showEmailForm && canEmail && statement && (
          <form
            onSubmit={handleSendEmail}
            className="no-print space-y-3 border-b border-blue-200 bg-blue-50/60 px-5 py-4"
          >
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-[11px] font-medium text-slate-700">
                  Recipient Email
                </label>
                <input
                  type="email"
                  required
                  value={emailTo}
                  onChange={(e) => setEmailTo(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs focus:border-blue-600 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-slate-700">
                  CC (optional)
                </label>
                <input
                  type="text"
                  value={emailCc}
                  onChange={(e) => setEmailCc(e.target.value)}
                  placeholder="accounts@company.com"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs focus:border-blue-600 focus:outline-none"
                />
              </div>
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-slate-700">
                Cover Message (optional)
              </label>
              <textarea
                rows={2}
                value={emailMessage}
                onChange={(e) => setEmailMessage(e.target.value)}
                placeholder="Please review your current account statement and let us know if you have any questions."
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs focus:border-blue-600 focus:outline-none"
              />
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowEmailForm(false)}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={sendingEmail}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-50"
              >
                {sendingEmail ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                {sendingEmail ? 'Sending...' : 'Send Statement'}
              </button>
            </div>
          </form>
        )}

        {error && (
          <div className="no-print border-b border-red-200 bg-red-50 px-5 py-2.5 text-xs font-medium text-red-700">
            {error}
          </div>
        )}
        {notice && (
          <div className="no-print border-b border-emerald-200 bg-emerald-50 px-5 py-2.5 text-xs font-medium text-emerald-800">
            {notice}
          </div>
        )}

        {/* Printable Statement Body */}
        <div className="p-6 sm:p-8 print:p-2">
          {loading ? (
            <div className="flex items-center justify-center py-14 text-xs text-slate-500">
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              Loading statement...
            </div>
          ) : !statement ? (
            <div className="py-12 text-center text-xs text-slate-500">No statement loaded.</div>
          ) : (
            <div className="space-y-6">
              {/* Header */}
              <div className="flex flex-wrap items-start justify-between gap-4 border-b-2 border-slate-900 pb-4">
                <div>
                  <h2 className="font-display text-2xl font-medium tracking-tight text-slate-900">
                    Statement of Account
                  </h2>
                  <p className="mt-1 text-xs text-slate-500">
                    Period:{' '}
                    <span className="font-semibold text-slate-800">
                      {startDate && endDate
                        ? `${startDate} to ${endDate}`
                        : startDate
                          ? `From ${startDate}`
                          : endDate
                            ? `Up to ${endDate}`
                            : 'All Activity'}
                    </span>{' '}
                    · Generated {formatDateOnly(statement.generated_at)}
                  </p>
                  <p className="mt-0.5 font-mono text-[11px] text-slate-500">
                    {statement.client.client_code} · Terms: {statement.client.payment_terms}
                  </p>
                </div>
                <img
                  src={logoSrc}
                  alt={issuerName}
                  className="h-12 w-auto max-w-[190px] object-contain"
                />
              </div>

              {/* Parties */}
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="rounded-lg bg-slate-100 p-4 text-xs text-slate-700">
                  <div className="mb-1 text-[11px] font-medium uppercase tracking-wide text-slate-500">
                    From
                  </div>
                  <div className="font-semibold text-slate-900">{issuerName}</div>
                  {billingProfile?.company_address_line1 && <div>{billingProfile.company_address_line1}</div>}
                  {billingProfile?.company_address_line2 && <div>{billingProfile.company_address_line2}</div>}
                  {billingProfile?.company_vat_number && (
                    <div className="mt-1">VAT: {billingProfile.company_vat_number}</div>
                  )}
                  {billingProfile?.company_email && <div>{billingProfile.company_email}</div>}
                  {billingProfile?.company_phone && <div>{billingProfile.company_phone}</div>}
                </div>
                <div className="rounded-lg bg-slate-100 p-4 text-xs text-slate-700">
                  <div className="mb-1 text-[11px] font-medium uppercase tracking-wide text-slate-500">
                    Statement To
                  </div>
                  <div className="font-semibold text-slate-900">{statement.client.name}</div>
                  {statement.client.billing_address && <div>{statement.client.billing_address}</div>}
                  {statement.client.tax_id && <div className="mt-1">VAT / PIN: {statement.client.tax_id}</div>}
                  {statement.client.email && <div>{statement.client.email}</div>}
                  {statement.client.phone && statement.client.phone !== 'N/A' && (
                    <div className="font-mono">{statement.client.phone}</div>
                  )}
                </div>
              </div>

              {/* Summary Strip */}
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                  <div className="text-[11px] font-medium text-slate-500">Total Invoiced</div>
                  <div className="mt-1 font-mono text-sm font-bold text-slate-900 tabular-nums">
                    {formatCurrency(statement.totals.total_invoiced)}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                  <div className="text-[11px] font-medium text-slate-500">Total Paid</div>
                  <div className="mt-1 font-mono text-sm font-bold text-emerald-700 tabular-nums">
                    {formatCurrency(statement.totals.total_paid)}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                  <div className="text-[11px] font-medium text-slate-500">
                    Overdue ({statement.totals.overdue_invoice_count})
                  </div>
                  <div className="mt-1 font-mono text-sm font-bold text-slate-900 tabular-nums">
                    {formatCurrency(statement.totals.overdue_amount)}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                  <div className="text-[11px] font-medium text-slate-500">Balance Due</div>
                  <div
                    className={`mt-1 font-mono text-sm font-bold tabular-nums ${
                      statement.totals.balance_due > 0.01 ? 'text-red-700' : 'text-emerald-700'
                    }`}
                  >
                    {formatCurrency(statement.totals.balance_due)}
                  </div>
                </div>
              </div>

              {/* Ledger Table */}
              <div className="overflow-x-auto rounded-lg border border-slate-200">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="bg-slate-800 text-white">
                      <th className="px-3.5 py-2.5 font-semibold">Date</th>
                      <th className="px-3.5 py-2.5 font-semibold">Reference</th>
                      <th className="px-3.5 py-2.5 font-semibold">Description</th>
                      <th className="px-3.5 py-2.5 text-right font-semibold">Invoiced</th>
                      <th className="px-3.5 py-2.5 text-right font-semibold">Paid</th>
                      <th className="px-3.5 py-2.5 text-right font-semibold">Balance</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {startDate && (
                      <tr className="bg-slate-50 font-medium text-slate-800">
                        <td className="px-3.5 py-2.5 font-mono">{startDate}</td>
                        <td className="px-3.5 py-2.5">—</td>
                        <td className="px-3.5 py-2.5">Opening Balance</td>
                        <td className="px-3.5 py-2.5 text-right">—</td>
                        <td className="px-3.5 py-2.5 text-right">—</td>
                        <td className="px-3.5 py-2.5 text-right font-mono tabular-nums">
                          {formatCurrency(statement.opening_balance)}
                        </td>
                      </tr>
                    )}
                    {statement.lines.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                          No invoices or payments recorded for this period.
                        </td>
                      </tr>
                    ) : (
                      statement.lines.map((line) => (
                        <tr key={line.id} className="hover:bg-slate-50/70">
                          <td className="px-3.5 py-2.5 font-mono whitespace-nowrap text-slate-600">
                            {formatDateOnly(line.date)}
                          </td>
                          <td className="px-3.5 py-2.5 font-mono font-semibold whitespace-nowrap text-slate-900">
                            {line.reference}
                          </td>
                          <td className="px-3.5 py-2.5 text-slate-800">
                            <div>{line.description}</div>
                            <div className="text-[11px] text-slate-500">
                              {line.type === 'invoice'
                                ? `Invoice${line.due_date ? ` · Due ${formatDateOnly(line.due_date)}` : ''}${line.status ? ` · ${line.status}` : ''}`
                                : 'Payment Received'}
                            </div>
                          </td>
                          <td className="px-3.5 py-2.5 text-right font-mono whitespace-nowrap tabular-nums text-slate-900">
                            {line.debit > 0 ? formatCurrency(line.debit) : '—'}
                          </td>
                          <td className="px-3.5 py-2.5 text-right font-mono whitespace-nowrap tabular-nums text-emerald-700">
                            {line.credit > 0 ? formatCurrency(line.credit) : '—'}
                          </td>
                          <td className="px-3.5 py-2.5 text-right font-mono font-semibold whitespace-nowrap tabular-nums text-slate-900">
                            {formatCurrency(line.running_balance)}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>

              {/* Footer / Closing Balance */}
              <div className="flex flex-wrap items-start justify-between gap-4 pt-2">
                <div className="rounded-lg bg-slate-100 p-4 text-xs text-slate-700 sm:min-w-[280px]">
                  <div className="mb-1.5 font-medium text-slate-900">Payment / Bank Details</div>
                  {billingProfile?.bank_account_name && (
                    <div>
                      <span className="font-semibold">Account Name:</span>{' '}
                      {billingProfile.bank_account_name}
                    </div>
                  )}
                  {billingProfile?.bank_account_number && (
                    <div>
                      <span className="font-semibold">Account Number:</span>{' '}
                      <span className="font-mono">{billingProfile.bank_account_number}</span>
                    </div>
                  )}
                  {billingProfile?.bank_name && (
                    <div>
                      <span className="font-semibold">Bank:</span> {billingProfile.bank_name}
                      {billingProfile.bank_branch ? ` (${billingProfile.bank_branch})` : ''}
                    </div>
                  )}
                  {billingProfile?.bank_swift_code && (
                    <div>
                      <span className="font-semibold">SWIFT:</span>{' '}
                      <span className="font-mono">{billingProfile.bank_swift_code}</span>
                    </div>
                  )}
                </div>
                <div className="min-w-[240px] flex-1 sm:max-w-xs">
                  <div className="flex items-center justify-between border-y-2 border-slate-900 py-2.5 text-sm font-bold text-slate-900">
                    <span>Closing Balance Due</span>
                    <span className="font-mono tabular-nums">
                      {formatCurrency(statement.totals.balance_due)}
                    </span>
                  </div>
                  <div className="mt-1.5 text-right text-[11px] text-slate-500">
                    {statement.totals.unpaid_invoice_count} unpaid invoice
                    {statement.totals.unpaid_invoice_count === 1 ? '' : 's'}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
