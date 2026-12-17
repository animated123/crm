import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  CreditCard,
  FileDown,
  FileText,
  Plus,
  Printer,
  Trash2,
  Webhook,
  X,
} from 'lucide-react';
import { apiFetch, formatCurrency, formatDateOnly, resolveApiUrl } from '../lib/api.ts';
import type {
  ClientRecord,
  CommercialLineItem,
  InvoiceRecord,
  PaymentRecord,
  QuoteRecord,
  SiteRecord,
  StockItemRecord,
  UserAccount,
} from '../../shared/types.ts';

interface BillingPaymentsViewProps {
  user: UserAccount;
  clients: ClientRecord[];
  sites: SiteRecord[];
  stockItems: StockItemRecord[];
  quotes: QuoteRecord[];
  invoices: InvoiceRecord[];
  payments: PaymentRecord[];
  companyName?: string;
  onRefreshAll: () => Promise<void>;
}

export const BillingPaymentsView: React.FC<BillingPaymentsViewProps> = ({
  user,
  clients,
  sites,
  stockItems,
  quotes,
  invoices,
  payments,
  companyName = 'Codexict CRM',
  onRefreshAll,
}) => {
  const [subTab, setSubTab] = useState<'invoices' | 'quotes' | 'payments'>('invoices');
  const [builderMode, setBuilderMode] = useState<'quote' | 'invoice' | null>(null);
  const [printDoc, setPrintDoc] = useState<{
    kind: 'Quote' | 'Invoice';
    data: QuoteRecord | InvoiceRecord;
  } | null>(null);
  const [payModalInvoice, setPayModalInvoice] = useState<InvoiceRecord | null>(null);
  const [gatewayModalInvoice, setGatewayModalInvoice] = useState<InvoiceRecord | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [printModeHint, setPrintModeHint] = useState<'print' | 'pdf'>('print');
  const printTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (printTimerRef.current !== null) {
        window.clearTimeout(printTimerRef.current);
      }
    };
  }, []);

  function triggerPrintOrPdf(
    kind: 'Quote' | 'Invoice',
    data: QuoteRecord | InvoiceRecord,
    mode: 'print' | 'pdf',
  ) {
    setPrintModeHint(mode);
    setPrintDoc({ kind, data });

    const docRef =
      'invoice_number' in data ? data.invoice_number : data.quote_number;
    const safeClient = (data.client_name || 'Client').replace(/[\\/:*?"<>|]/g, '').trim();
    const prevTitle = document.title;
    const exportTitle = `${docRef}${safeClient ? ` - ${safeClient}` : ''}`;

    if (printTimerRef.current !== null) {
      window.clearTimeout(printTimerRef.current);
    }

    printTimerRef.current = window.setTimeout(() => {
      document.title = exportTitle;
      const restore = () => {
        document.title = prevTitle;
        window.removeEventListener('afterprint', restore);
      };
      window.addEventListener('afterprint', restore);
      window.print();
      window.setTimeout(restore, 1500);
    }, 120);
  }

  // Document builder state
  const [docClientId, setDocClientId] = useState(clients[0] ? String(clients[0].id) : '');
  const [docSiteId, setDocSiteId] = useState('');
  const [docTitle, setDocTitle] = useState('');
  const [docDiscount, setDocDiscount] = useState('0');
  const [docTaxRate, setDocTaxRate] = useState('16');
  const [docTerms, setDocTerms] = useState('Net 15');
  const [docDate, setDocDate] = useState(
    new Date(Date.now() + 15 * 86_400_000).toISOString().slice(0, 10),
  );
  const [docNotes, setDocNotes] = useState('');
  const [docItems, setDocItems] = useState<CommercialLineItem[]>([
    {
      stock_item_id: null,
      item_type: 'Service',
      description: 'Field Engineering & Commissioning',
      quantity: 1,
      unit_price: 250,
      line_total: 250,
    },
  ]);

  // Payment form state
  const [payMethod, setPayMethod] = useState<
    'Bank Transfer' | 'Mobile Money' | 'Card Gateway' | 'Cash'
  >('Bank Transfer');
  const [payRef, setPayRef] = useState('');
  const [payAmount, setPayAmount] = useState('');
  const [payNotes, setPayNotes] = useState('');

  // Gateway webhook checkout state
  const [gwChannel, setGwChannel] = useState<'Mobile Money' | 'Card Gateway'>('Mobile Money');
  const [gwAmount, setGwAmount] = useState('');
  const [gwSession, setGwSession] = useState<{
    sessionRef: string;
    amountDue: number;
    channel: string;
  } | null>(null);

  const canManage = user.role === 'Admin' || user.role === 'Dispatcher';
  const isClient = user.role === 'Client';

  function openBuilder(mode: 'quote' | 'invoice') {
    const firstClient = clients[0]?.id ? String(clients[0].id) : '';
    const firstSite = sites.find((s) => String(s.client_id) === firstClient);
    setDocClientId(firstClient);
    setDocSiteId(firstSite ? String(firstSite.id) : '');
    setDocTitle('');
    setDocDiscount('0');
    setDocItems([
      {
        stock_item_id: null,
        item_type: 'Service',
        description: 'Field Engineering & Commissioning',
        quantity: 1,
        unit_price: 250,
        line_total: 250,
      },
    ]);
    setBuilderMode(mode);
  }

  function updateLineItem(idx: number, patch: Partial<CommercialLineItem>) {
    setDocItems((prev) =>
      prev.map((it, i) => {
        if (i !== idx) return it;
        const merged = { ...it, ...patch };
        merged.line_total = Number((merged.quantity * merged.unit_price).toFixed(2));
        return merged;
      }),
    );
  }

  async function handleSaveDocument(e: React.FormEvent) {
    e.preventDefault();
    if (!builderMode) return;
    setSaving(true);
    setError(null);
    try {
      const endpoint = builderMode === 'quote' ? '/quotes' : '/invoices';
      const payload = {
        client_id: Number(docClientId),
        site_id: Number(docSiteId),
        title: docTitle,
        discount_amount: Number(docDiscount || 0),
        tax_rate: Number(docTaxRate || 0),
        payment_terms: docTerms,
        ...(builderMode === 'quote' ? { valid_until: docDate } : { due_date: docDate }),
        notes: docNotes,
        items: docItems,
      };
      await apiFetch(endpoint, { method: 'POST', body: JSON.stringify(payload) });
      setBuilderMode(null);
      setSubTab(builderMode === 'quote' ? 'quotes' : 'invoices');
      await onRefreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save document');
    } finally {
      setSaving(false);
    }
  }

  async function handleQuoteStatus(id: number, status: 'Sent' | 'Approved' | 'Declined') {
    await apiFetch(`/quotes/${id}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
    await onRefreshAll();
  }

  async function handleConvertQuote(id: number) {
    setSaving(true);
    try {
      await apiFetch(`/quotes/${id}/convert`, { method: 'POST' });
      setSubTab('invoices');
      await onRefreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Conversion failed');
    } finally {
      setSaving(false);
    }
  }

  async function handleRecordPayment(e: React.FormEvent) {
    e.preventDefault();
    if (!payModalInvoice) return;
    setSaving(true);
    setError(null);
    try {
      await apiFetch('/payments', {
        method: 'POST',
        body: JSON.stringify({
          invoice_id: payModalInvoice.id,
          method: payMethod,
          reference: payRef,
          amount: Number(payAmount),
          notes: payNotes,
        }),
      });
      setPayModalInvoice(null);
      setPayRef('');
      setPayNotes('');
      await onRefreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Payment recording failed');
    } finally {
      setSaving(false);
    }
  }

  async function handleInitiateGateway(inv: InvoiceRecord) {
    setGatewayModalInvoice(inv);
    setGwAmount(String(inv.balance_due));
    setGwSession(null);
    const res = await apiFetch<{
      session: { sessionRef: string; amountDue: number; channel: string };
    }>('/payments/initiate', {
      method: 'POST',
      body: JSON.stringify({ invoice_id: inv.id, channel: gwChannel }),
    });
    setGwSession(res.session);
  }

  async function handleSimulateWebhookCallback() {
    if (!gatewayModalInvoice || !gwSession) return;
    setSaving(true);
    try {
      const resp = await fetch(resolveApiUrl('/api/payments/webhook'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          invoiceId: gatewayModalInvoice.id,
          amount: Number(gwAmount || gwSession.amountDue),
          reference: gwSession.sessionRef,
          method: gwChannel,
        }),
      });
      if (!resp.ok) {
        const err = await resp.json().catch(() => ({}));
        throw new Error(err.error || 'Webhook simulation failed');
      }
      setGatewayModalInvoice(null);
      setGwSession(null);
      await onRefreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Webhook failed');
    } finally {
      setSaving(false);
    }
  }

  const builderSites = sites.filter((s) => String(s.client_id) === docClientId);
  const builderSubtotal = docItems.reduce((s, it) => s + it.quantity * it.unit_price, 0);
  const builderTaxable = Math.max(0, builderSubtotal - Number(docDiscount || 0));
  const builderTax = (builderTaxable * Number(docTaxRate || 0)) / 100;
  const builderTotal = builderTaxable + builderTax;

  return (
    <div className="space-y-5">
      {/* Sub-navigation */}
      <div className="no-print flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
        <div className="inline-flex rounded-lg border border-slate-200 bg-slate-100 p-1">
          <button
            type="button"
            onClick={() => setSubTab('invoices')}
            className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap ${
              subTab === 'invoices'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Invoices ({invoices.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('quotes')}
            className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap ${
              subTab === 'quotes'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Quotes ({quotes.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('payments')}
            className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap ${
              subTab === 'payments'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Payments &amp; Receipts ({payments.length})
          </button>
        </div>

        {canManage && (
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => openBuilder('quote')}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap"
            >
              <Plus className="h-3.5 w-3.5" />
              New Quote
            </button>
            <button
              type="button"
              onClick={() => openBuilder('invoice')}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap"
            >
              <Plus className="h-3.5 w-3.5" />
              New Invoice
            </button>
          </div>
        )}
      </div>

      {error && (
        <div className="no-print rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-xs font-medium text-red-700">
          {error}
        </div>
      )}

      {/* Invoices Table */}
      {subTab === 'invoices' && (
        <div className="no-print overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 font-medium text-slate-500">
                <th className="px-5 py-2.5">Invoice</th>
                <th className="px-4 py-2.5">Client &amp; Site</th>
                <th className="px-4 py-2.5">Due Date</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5 text-right">Total</th>
                <th className="px-4 py-2.5 text-right">Balance Due</th>
                <th className="px-5 py-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {invoices.map((inv) => (
                <tr key={inv.id} className="hover:bg-slate-50">
                  <td className="px-5 py-3 align-top">
                    <div className="font-mono font-semibold text-slate-900">
                      {inv.invoice_number}
                    </div>
                    <div className="mt-0.5 max-w-[240px] truncate text-slate-700">{inv.title}</div>
                  </td>
                  <td className="px-4 py-3 align-top">
                    <div className="font-medium text-slate-800">{inv.client_name}</div>
                    <div className="text-[11px] text-slate-500">{inv.site_name}</div>
                  </td>
                  <td className="px-4 py-3 align-top font-mono text-slate-600 tabular-nums">
                    {formatDateOnly(inv.due_date)}
                  </td>
                  <td className="px-4 py-3 align-top">
                    <span
                      className={`font-medium ${
                        inv.status === 'Paid'
                          ? 'text-emerald-700'
                          : inv.status === 'Overdue'
                            ? 'text-red-600'
                            : inv.status === 'Partially Paid'
                              ? 'text-amber-700'
                              : 'text-slate-700'
                      }`}
                    >
                      {inv.status}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-right align-top font-mono tabular-nums text-slate-900">
                    {formatCurrency(inv.total_amount)}
                  </td>
                  <td className="px-4 py-3 text-right align-top font-mono font-semibold tabular-nums text-slate-900">
                    {formatCurrency(inv.balance_due)}
                  </td>
                  <td className="px-5 py-3 text-right align-top">
                    <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setPrintModeHint('print');
                          setPrintDoc({ kind: 'Invoice', data: inv });
                        }}
                        className="inline-flex items-center gap-1 rounded border border-slate-300 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                      >
                        <FileText className="h-3 w-3" />
                        View
                      </button>
                      <button
                        type="button"
                        onClick={() => triggerPrintOrPdf('Invoice', inv, 'print')}
                        title="Print invoice"
                        className="inline-flex items-center gap-1 rounded border border-slate-300 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                      >
                        <Printer className="h-3 w-3" />
                        Print
                      </button>
                      <button
                        type="button"
                        onClick={() => triggerPrintOrPdf('Invoice', inv, 'pdf')}
                        title="Export invoice as PDF"
                        className="inline-flex items-center gap-1 rounded border border-slate-300 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                      >
                        <FileDown className="h-3 w-3" />
                        Export PDF
                      </button>
                      {inv.balance_due > 0 && canManage && (
                        <button
                          type="button"
                          onClick={() => {
                            setPayModalInvoice(inv);
                            setPayAmount(String(inv.balance_due));
                            setPayRef(`TXN-${Date.now().toString().slice(-6)}`);
                          }}
                          className="inline-flex items-center gap-1 rounded bg-emerald-700 px-2 py-1 text-[11px] font-medium text-white hover:bg-emerald-800 whitespace-nowrap"
                        >
                          <CreditCard className="h-3 w-3" />
                          Record Pay
                        </button>
                      )}
                      {inv.balance_due > 0 && (
                        <button
                          type="button"
                          onClick={() => void handleInitiateGateway(inv)}
                          className="inline-flex items-center gap-1 rounded bg-blue-700 px-2 py-1 text-[11px] font-medium text-white hover:bg-blue-800 whitespace-nowrap"
                        >
                          <Webhook className="h-3 w-3" />
                          {isClient ? 'Pay Online' : 'Gateway'}
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Quotes Table */}
      {subTab === 'quotes' && (
        <div className="no-print overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 font-medium text-slate-500">
                <th className="px-5 py-2.5">Quote</th>
                <th className="px-4 py-2.5">Client &amp; Site</th>
                <th className="px-4 py-2.5">Valid Until</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5 text-right">Total</th>
                <th className="px-5 py-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {quotes.map((q) => (
                <tr key={q.id} className="hover:bg-slate-50">
                  <td className="px-5 py-3 align-top">
                    <div className="font-mono font-semibold text-slate-900">{q.quote_number}</div>
                    <div className="mt-0.5 max-w-[260px] truncate text-slate-700">{q.title}</div>
                  </td>
                  <td className="px-4 py-3 align-top">
                    <div className="font-medium text-slate-800">{q.client_name}</div>
                    <div className="text-[11px] text-slate-500">{q.site_name}</div>
                  </td>
                  <td className="px-4 py-3 align-top font-mono text-slate-600 tabular-nums">
                    {formatDateOnly(q.valid_until)}
                  </td>
                  <td className="px-4 py-3 align-top font-medium text-slate-800">{q.status}</td>
                  <td className="px-4 py-3 text-right align-top font-mono font-semibold tabular-nums text-slate-900">
                    {formatCurrency(q.total_amount)}
                  </td>
                  <td className="px-5 py-3 text-right align-top">
                    <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setPrintModeHint('print');
                          setPrintDoc({ kind: 'Quote', data: q });
                        }}
                        className="inline-flex items-center gap-1 rounded border border-slate-300 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                      >
                        <FileText className="h-3 w-3" />
                        Preview
                      </button>
                      <button
                        type="button"
                        onClick={() => triggerPrintOrPdf('Quote', q, 'print')}
                        title="Print quote"
                        className="inline-flex items-center gap-1 rounded border border-slate-300 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                      >
                        <Printer className="h-3 w-3" />
                        Print
                      </button>
                      <button
                        type="button"
                        onClick={() => triggerPrintOrPdf('Quote', q, 'pdf')}
                        title="Export quote as PDF"
                        className="inline-flex items-center gap-1 rounded border border-slate-300 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                      >
                        <FileDown className="h-3 w-3" />
                        Export PDF
                      </button>
                      {q.status === 'Draft' && canManage && (
                        <button
                          type="button"
                          onClick={() => void handleQuoteStatus(q.id, 'Sent')}
                          className="rounded border border-blue-300 bg-blue-50 px-2 py-1 text-[11px] font-medium text-blue-800 whitespace-nowrap"
                        >
                          Mark Sent
                        </button>
                      )}
                      {(q.status === 'Sent' || q.status === 'Draft') && (
                        <button
                          type="button"
                          onClick={() => void handleQuoteStatus(q.id, 'Approved')}
                          className="inline-flex items-center gap-1 rounded border border-emerald-300 bg-emerald-50 px-2 py-1 text-[11px] font-medium text-emerald-800 whitespace-nowrap"
                        >
                          <Check className="h-3 w-3" />
                          Approve
                        </button>
                      )}
                      {q.status === 'Approved' && canManage && !q.converted_invoice_id && (
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => void handleConvertQuote(q.id)}
                          className="rounded bg-blue-700 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-blue-800 whitespace-nowrap"
                        >
                          Convert to Invoice
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Payments Table */}
      {subTab === 'payments' && (
        <div className="no-print overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 font-medium text-slate-500">
                <th className="px-5 py-2.5">Receipt</th>
                <th className="px-4 py-2.5">Invoice &amp; Client</th>
                <th className="px-4 py-2.5">Method &amp; Reference</th>
                <th className="px-4 py-2.5">Date</th>
                <th className="px-4 py-2.5">Recorded By</th>
                <th className="px-5 py-2.5 text-right">Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {payments.map((p) => (
                <tr key={p.id} className="hover:bg-slate-50">
                  <td className="px-5 py-3 font-mono font-semibold text-slate-900">
                    {p.receipt_number}
                  </td>
                  <td className="px-4 py-3">
                    <div className="font-mono font-medium text-slate-800">{p.invoice_number}</div>
                    <div className="text-[11px] text-slate-500">{p.client_name}</div>
                  </td>
                  <td className="px-4 py-3">
                    <div className="text-slate-800">{p.method}</div>
                    <div className="font-mono text-[11px] text-slate-500">{p.reference}</div>
                  </td>
                  <td className="px-4 py-3 font-mono text-slate-600 tabular-nums">
                    {formatDateOnly(p.payment_date)}
                  </td>
                  <td className="px-4 py-3 text-slate-700">{p.recorded_by}</td>
                  <td className="px-5 py-3 text-right font-mono font-semibold text-emerald-700 tabular-nums">
                    {formatCurrency(p.amount)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Quote / Invoice Builder Modal */}
      {builderMode && (
        <div className="no-print fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-slate-900/45 p-4">
          <div className="w-full max-w-2xl rounded-xl border border-slate-200 bg-white">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <h3 className="font-display text-base font-semibold text-slate-900">
                Create {builderMode === 'quote' ? 'Itemized Quote' : 'Itemized Invoice'}
              </h3>
              <button type="button" onClick={() => setBuilderMode(null)}>
                <X className="h-4 w-4 text-slate-400" />
              </button>
            </div>
            <form onSubmit={handleSaveDocument} className="space-y-4 p-6 text-xs">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Client</label>
                  <select
                    required
                    value={docClientId}
                    onChange={(e) => {
                      setDocClientId(e.target.value);
                      const fs = sites.find((s) => String(s.client_id) === e.target.value);
                      setDocSiteId(fs ? String(fs.id) : '');
                    }}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2"
                  >
                    {clients.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Site / Branch</label>
                  <select
                    required
                    value={docSiteId}
                    onChange={(e) => setDocSiteId(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2"
                  >
                    {builderSites.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="mb-1 block font-medium text-slate-700">Document Title</label>
                <input
                  required
                  value={docTitle}
                  onChange={(e) => setDocTitle(e.target.value)}
                  placeholder="e.g. Branch Wi-Fi 6 Upgrade & PoE Cabling"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>

              {/* Line Items */}
              <div>
                <div className="mb-2 flex items-center justify-between">
                  <span className="font-semibold text-slate-800">Line Items</span>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        const firstStock = stockItems[0];
                        setDocItems((p) => [
                          ...p,
                          {
                            stock_item_id: firstStock ? firstStock.id : null,
                            item_type: 'Stock',
                            description: firstStock ? firstStock.name : 'Hardware SKU',
                            quantity: 1,
                            unit_price: firstStock ? firstStock.selling_price : 100,
                            line_total: firstStock ? firstStock.selling_price : 100,
                          },
                        ]);
                      }}
                      className="text-blue-700 hover:underline"
                    >
                      + Add Stock SKU
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setDocItems((p) => [
                          ...p,
                          {
                            stock_item_id: null,
                            item_type: 'Service',
                            description: 'On-Site Labor & Configuration',
                            quantity: 1,
                            unit_price: 150,
                            line_total: 150,
                          },
                        ])
                      }
                      className="text-blue-700 hover:underline"
                    >
                      + Add Custom Service
                    </button>
                  </div>
                </div>
                <div className="space-y-2">
                  {docItems.map((it, idx) => (
                    <div
                      key={idx}
                      className="grid grid-cols-12 items-center gap-2 rounded-lg border border-slate-200 p-2"
                    >
                      {it.item_type === 'Stock' ? (
                        <select
                          value={it.stock_item_id || ''}
                          onChange={(e) => {
                            const sku = stockItems.find((s) => s.id === Number(e.target.value));
                            if (sku) {
                              updateLineItem(idx, {
                                stock_item_id: sku.id,
                                description: sku.name,
                                unit_price: sku.selling_price,
                              });
                            }
                          }}
                          className="col-span-5 rounded border border-slate-300 px-2 py-1.5"
                        >
                          {stockItems.map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.sku} — {s.name}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          required
                          value={it.description}
                          onChange={(e) => updateLineItem(idx, { description: e.target.value })}
                          className="col-span-5 rounded border border-slate-300 px-2 py-1.5"
                        />
                      )}
                      <input
                        type="number"
                        min="1"
                        step="1"
                        value={it.quantity}
                        onChange={(e) =>
                          updateLineItem(idx, { quantity: Math.max(1, Number(e.target.value)) })
                        }
                        className="col-span-2 rounded border border-slate-300 px-2 py-1.5 font-mono"
                      />
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={it.unit_price}
                        onChange={(e) =>
                          updateLineItem(idx, { unit_price: Math.max(0, Number(e.target.value)) })
                        }
                        className="col-span-2 rounded border border-slate-300 px-2 py-1.5 font-mono"
                      />
                      <div className="col-span-2 text-right font-mono font-medium tabular-nums">
                        {formatCurrency(it.quantity * it.unit_price)}
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          setDocItems((p) => (p.length > 1 ? p.filter((_, i) => i !== idx) : p))
                        }
                        className="col-span-1 flex justify-end text-slate-400 hover:text-red-600"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-4 gap-3">
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Discount</label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={docDiscount}
                    onChange={(e) => setDocDiscount(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Tax Rate (%)</label>
                  <input
                    type="number"
                    min="0"
                    step="0.5"
                    value={docTaxRate}
                    onChange={(e) => setDocTaxRate(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Terms</label>
                  <input
                    value={docTerms}
                    onChange={(e) => setDocTerms(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">
                    {builderMode === 'quote' ? 'Valid Until' : 'Due Date'}
                  </label>
                  <input
                    type="date"
                    value={docDate}
                    onChange={(e) => setDocDate(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
                  />
                </div>
              </div>

              <div className="flex items-center justify-between rounded-lg bg-slate-50 px-4 py-3 font-mono tabular-nums">
                <span className="text-slate-600">
                  Subtotal {formatCurrency(builderSubtotal)} · Tax {formatCurrency(builderTax)}
                </span>
                <span className="text-sm font-semibold text-slate-900">
                  Total: {formatCurrency(builderTotal)}
                </span>
              </div>

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setBuilderMode(null)}
                  className="rounded-lg border border-slate-200 px-4 py-2 font-medium text-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-lg bg-blue-700 px-4 py-2 font-medium text-white hover:bg-blue-800"
                >
                  {saving ? 'Saving...' : `Create ${builderMode === 'quote' ? 'Quote' : 'Invoice'}`}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Printable / PDF-Ready Quote & Invoice Preview Modal */}
      {printDoc &&
        (() => {
          const matchedClient = clients.find((c) => c.id === printDoc.data.client_id);
          const docNumber =
            'invoice_number' in printDoc.data
              ? printDoc.data.invoice_number
              : printDoc.data.quote_number;
          const billingAddress =
            ('client_billing_address' in printDoc.data && printDoc.data.client_billing_address) ||
            matchedClient?.billing_address ||
            '';
          const clientTaxId =
            ('client_tax_id' in printDoc.data && printDoc.data.client_tax_id) ||
            matchedClient?.tax_id ||
            '';
          const clientEmail =
            ('client_email' in printDoc.data && printDoc.data.client_email) ||
            matchedClient?.email ||
            '';

          return (
            <div className="print-sheet-wrapper fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-slate-900/50 p-4">
              <div className="print-sheet-card w-full max-w-2xl rounded-xl border border-slate-200 bg-white">
                <div className="no-print flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-6 py-3.5">
                  <div>
                    <div className="text-xs font-medium text-slate-800">
                      {printDoc.kind} {docNumber} &middot; Print &amp; PDF Preview
                    </div>
                    <div className="text-[11px] text-slate-500">
                      {printModeHint === 'pdf'
                        ? 'Choose "Save as PDF" as the printer destination to export your PDF file.'
                        : 'Use Print for paper copies or Export PDF to save via your browser print dialog.'}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => triggerPrintOrPdf(printDoc.kind, printDoc.data, 'print')}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap"
                    >
                      <Printer className="h-3.5 w-3.5" />
                      Print
                    </button>
                    <button
                      type="button"
                      onClick={() => triggerPrintOrPdf(printDoc.kind, printDoc.data, 'pdf')}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap"
                    >
                      <FileDown className="h-3.5 w-3.5" />
                      Export PDF
                    </button>
                    <button
                      type="button"
                      onClick={() => setPrintDoc(null)}
                      aria-label="Close print preview"
                      className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-50"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                </div>

                <div className="print-sheet-body space-y-6 p-8 text-xs">
                  <div className="flex items-start justify-between border-b border-slate-200 pb-5">
                    <div>
                      <div className="font-display text-xl font-bold text-slate-900">
                        {companyName}
                      </div>
                      <div className="mt-1 text-slate-500">
                        ICT Infrastructure &amp; Field Engineering Services
                      </div>
                    </div>
                    <div className="text-right">
                      <div className="font-display text-lg font-bold uppercase text-slate-900">
                        {printDoc.kind}
                      </div>
                      <div className="font-mono text-sm font-semibold text-blue-700">
                        {docNumber}
                      </div>
                      <div className="mt-1 text-slate-500">Status: {printDoc.data.status}</div>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-6">
                    <div className="space-y-0.5">
                      <div className="text-[11px] font-semibold uppercase text-slate-400">
                        Bill To
                      </div>
                      <div className="mt-1 font-semibold text-slate-900">
                        {printDoc.data.client_name}
                      </div>
                      <div className="text-slate-600">Site: {printDoc.data.site_name}</div>
                      {billingAddress && (
                        <div className="text-slate-600">{billingAddress}</div>
                      )}
                      {clientEmail && (
                        <div className="font-mono text-[11px] text-slate-500">{clientEmail}</div>
                      )}
                      {clientTaxId && (
                        <div className="font-mono text-slate-500">Tax ID: {clientTaxId}</div>
                      )}
                    </div>
                    <div className="space-y-0.5 text-right font-mono tabular-nums">
                      <div>Issued: {formatDateOnly(printDoc.data.created_at)}</div>
                      <div>
                        {'due_date' in printDoc.data
                          ? `Due: ${formatDateOnly(printDoc.data.due_date)}`
                          : `Valid Until: ${formatDateOnly(printDoc.data.valid_until)}`}
                      </div>
                      <div>Terms: {printDoc.data.payment_terms}</div>
                    </div>
                  </div>

                  <div className="font-semibold text-slate-900">{printDoc.data.title}</div>

                  <table className="w-full border-collapse text-left">
                    <thead>
                      <tr className="border-y border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-600">
                        <th className="py-2 pr-3">Description</th>
                        <th className="px-3 py-2">Type</th>
                        <th className="px-3 py-2 text-right">Qty</th>
                        <th className="px-3 py-2 text-right">Unit Price</th>
                        <th className="py-2 pl-3 text-right">Line Total</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {(printDoc.data.items || []).map((li, idx) => (
                        <tr key={idx}>
                          <td className="py-2.5 pr-3 text-slate-800">{li.description}</td>
                          <td className="px-3 py-2.5 text-slate-500">{li.item_type}</td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                            {li.quantity}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                            {formatCurrency(li.unit_price)}
                          </td>
                          <td className="py-2.5 pl-3 text-right font-mono font-medium tabular-nums">
                            {formatCurrency(li.line_total)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>

                  <div className="flex justify-end border-t border-slate-200 pt-4">
                    <div className="w-64 space-y-1.5 font-mono tabular-nums">
                      <div className="flex justify-between text-slate-600">
                        <span>Subtotal</span>
                        <span>{formatCurrency(printDoc.data.subtotal)}</span>
                      </div>
                      {printDoc.data.discount_amount > 0 && (
                        <div className="flex justify-between text-slate-600">
                          <span>Discount</span>
                          <span>-{formatCurrency(printDoc.data.discount_amount)}</span>
                        </div>
                      )}
                      <div className="flex justify-between text-slate-600">
                        <span>Tax ({printDoc.data.tax_rate}%)</span>
                        <span>{formatCurrency(printDoc.data.tax_amount)}</span>
                      </div>
                      <div className="flex justify-between border-t border-slate-200 pt-1.5 text-sm font-bold text-slate-900">
                        <span>Total</span>
                        <span>{formatCurrency(printDoc.data.total_amount)}</span>
                      </div>
                      {'amount_paid' in printDoc.data && (
                        <>
                          <div className="flex justify-between text-emerald-700">
                            <span>Paid</span>
                            <span>{formatCurrency(printDoc.data.amount_paid)}</span>
                          </div>
                          <div className="flex justify-between font-bold text-slate-900">
                            <span>Balance Due</span>
                            <span>{formatCurrency(printDoc.data.balance_due)}</span>
                          </div>
                        </>
                      )}
                    </div>
                  </div>

                  {printDoc.data.notes && (
                    <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 text-slate-600">
                      <div className="mb-1 text-[11px] font-semibold uppercase text-slate-400">
                        Notes &amp; Terms
                      </div>
                      <div className="whitespace-pre-wrap">{printDoc.data.notes}</div>
                    </div>
                  )}

                  <div className="flex items-center justify-between border-t border-slate-200 pt-4 text-[11px] text-slate-500">
                    <span>Prepared by {printDoc.data.created_by}</span>
                    <span>Thank you for your business &middot; {companyName}</span>
                  </div>
                </div>
              </div>
            </div>
          );
        })()}

      {/* Manual Record Payment Modal */}
      {payModalInvoice && (
        <div className="no-print fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4">
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <div>
                <h3 className="font-display text-base font-semibold text-slate-900">
                  Record Invoice Payment
                </h3>
                <p className="font-mono text-xs text-slate-500">
                  {payModalInvoice.invoice_number} · Balance{' '}
                  {formatCurrency(payModalInvoice.balance_due)}
                </p>
              </div>
              <button type="button" onClick={() => setPayModalInvoice(null)}>
                <X className="h-4 w-4 text-slate-400" />
              </button>
            </div>
            <form onSubmit={handleRecordPayment} className="space-y-3 p-6 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Payment Method</label>
                  <select
                    value={payMethod}
                    onChange={(e) =>
                      setPayMethod(
                        e.target.value as
                          | 'Bank Transfer'
                          | 'Mobile Money'
                          | 'Card Gateway'
                          | 'Cash',
                      )
                    }
                    className="w-full rounded-lg border border-slate-300 px-3 py-2"
                  >
                    <option value="Bank Transfer">Bank Transfer</option>
                    <option value="Mobile Money">Mobile Money</option>
                    <option value="Card Gateway">Card Gateway</option>
                    <option value="Cash">Cash</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Amount</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0.01"
                    required
                    value={payAmount}
                    onChange={(e) => setPayAmount(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block font-medium text-slate-700">
                  Transaction Reference
                </label>
                <input
                  required
                  value={payRef}
                  onChange={(e) => setPayRef(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
                />
              </div>
              <div>
                <label className="mb-1 block font-medium text-slate-700">Notes</label>
                <input
                  value={payNotes}
                  onChange={(e) => setPayNotes(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setPayModalInvoice(null)}
                  className="rounded-lg border border-slate-200 px-4 py-2 font-medium text-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-lg bg-emerald-700 px-4 py-2 font-medium text-white hover:bg-emerald-800"
                >
                  {saving ? 'Posting...' : 'Post Payment'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Server Payment Gateway & Webhook Callback Modal */}
      {gatewayModalInvoice && (
        <div className="no-print fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4">
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <div>
                <h3 className="font-display text-base font-semibold text-slate-900">
                  Online Payment Gateway &amp; Webhook
                </h3>
                <p className="font-mono text-xs text-slate-500">
                  {gatewayModalInvoice.invoice_number} · Due{' '}
                  {formatCurrency(gatewayModalInvoice.balance_due)}
                </p>
              </div>
              <button type="button" onClick={() => setGatewayModalInvoice(null)}>
                <X className="h-4 w-4 text-slate-400" />
              </button>
            </div>
            <div className="space-y-4 p-6 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Gateway Channel</label>
                  <select
                    value={gwChannel}
                    onChange={(e) =>
                      setGwChannel(e.target.value as 'Mobile Money' | 'Card Gateway')
                    }
                    className="w-full rounded-lg border border-slate-300 px-3 py-2"
                  >
                    <option value="Mobile Money">Mobile Money STK</option>
                    <option value="Card Gateway">Card Gateway</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Amount</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0.01"
                    value={gwAmount}
                    onChange={(e) => setGwAmount(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
                  />
                </div>
              </div>

              {gwSession && (
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 font-mono text-[11px] text-slate-700">
                  <div>Session Ref: {gwSession.sessionRef}</div>
                  <div>Webhook Endpoint: POST /api/payments/webhook</div>
                </div>
              )}

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setGatewayModalInvoice(null)}
                  className="rounded-lg border border-slate-200 px-4 py-2 font-medium text-slate-700"
                >
                  Close
                </button>
                <button
                  type="button"
                  disabled={saving || !gwSession}
                  onClick={() => void handleSimulateWebhookCallback()}
                  className="rounded-lg bg-blue-700 px-4 py-2 font-medium text-white hover:bg-blue-800 disabled:opacity-50"
                >
                  {saving ? 'Settling...' : 'Confirm & Trigger Webhook'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
