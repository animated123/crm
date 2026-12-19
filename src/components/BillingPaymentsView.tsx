import React, { useCallback, useEffect, useRef, useState } from 'react';
import PaystackPop from '@paystack/inline-js';
import {
  Check,
  CheckCircle2,
  CreditCard,
  ExternalLink,
  FileDown,
  FileText,
  Plus,
  Printer,
  RefreshCw,
  Search,
  ShieldCheck,
  Smartphone,
  Trash2,
  X,
} from 'lucide-react';
import { apiFetch, formatCurrency, formatDateOnly, formatTimestamp } from '../lib/api.ts';
import type {
  ClientRecord,
  CommercialLineItem,
  InvoiceRecord,
  PaymentRecord,
  PaystackConfigStatus,
  PaystackTransactionRecord,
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
  paystackNotice?: { type: 'ok' | 'err' | 'info'; text: string } | null;
  onDismissPaystackNotice?: () => void;
  onOpenPaystackSettings?: () => void;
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
  paystackNotice = null,
  onDismissPaystackNotice,
  onOpenPaystackSettings,
  onRefreshAll,
}) => {
  const [subTab, setSubTab] = useState<'invoices' | 'quotes' | 'payments'>('invoices');
  const [builderMode, setBuilderMode] = useState<'quote' | 'invoice' | null>(null);
  const [printDoc, setPrintDoc] = useState<{
    kind: 'Quote' | 'Invoice';
    data: QuoteRecord | InvoiceRecord;
  } | null>(null);
  const [payModalInvoice, setPayModalInvoice] = useState<InvoiceRecord | null>(null);
  const [paystackModalInvoice, setPaystackModalInvoice] = useState<InvoiceRecord | null>(null);
  const [manualMpesaInvoice, setManualMpesaInvoice] = useState<InvoiceRecord | null>(null);
  const [manualMpesaCode, setManualMpesaCode] = useState('');
  const [manualMpesaAmount, setManualMpesaAmount] = useState('');
  const [manualMpesaPhone, setManualMpesaPhone] = useState('');
  const [manualMpesaPendingTxId, setManualMpesaPendingTxId] = useState<number | null>(null);
  const [manualMpesaNotes, setManualMpesaNotes] = useState('');
  const [manualMpesaBusy, setManualMpesaBusy] = useState(false);
  const [manualMpesaError, setManualMpesaError] = useState<string | null>(null);
  const [localSuccess, setLocalSuccess] = useState<string | null>(null);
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
  const [itemSearchQuery, setItemSearchQuery] = useState('');
  const [itemSearchOpen, setItemSearchOpen] = useState(false);
  const [activeRowSuggestIdx, setActiveRowSuggestIdx] = useState<number | null>(null);

  // Payment form state
  const [payMethod, setPayMethod] = useState<
    'Bank Transfer' | 'Mobile Money' | 'Card Gateway' | 'Cash'
  >('Bank Transfer');
  const [payRef, setPayRef] = useState('');
  const [payAmount, setPayAmount] = useState('');
  const [payNotes, setPayNotes] = useState('');

  // Paystack gateway checkout state
  const [paystackStatus, setPaystackStatus] = useState<PaystackConfigStatus | null>(null);
  const [paystackTxs, setPaystackTxs] = useState<PaystackTransactionRecord[]>([]);
  const [psMode, setPsMode] = useState<'checkout' | 'mpesa'>('mpesa');
  const [psChannel, setPsChannel] = useState<
    'All Channels' | 'Mobile Money' | 'Card Gateway' | 'Bank Transfer'
  >('All Channels');
  const [psAmount, setPsAmount] = useState('');
  const [psEmail, setPsEmail] = useState('');
  const [psPhone, setPsPhone] = useState('');
  const [psBusy, setPsBusy] = useState(false);
  const [verifyingRef, setVerifyingRef] = useState<string | null>(null);
  const [psNotice, setPsNotice] = useState<{
    type: 'ok' | 'err' | 'info';
    text: string;
  } | null>(null);
  const [psSession, setPsSession] = useState<{
    reference: string;
    access_code: string;
    authorization_url: string;
    amount: number;
    currency: string;
    channel: string;
    customer_email: string;
  } | null>(null);
  const [mpesaSession, setMpesaSession] = useState<{
    reference: string;
    status: string;
    display_text: string;
    amount: number;
    currency: string;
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
    setItemSearchQuery('');
    setItemSearchOpen(false);
    setActiveRowSuggestIdx(null);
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

  function filterStockSuggestions(query: string): StockItemRecord[] {
    const q = query.trim().toLowerCase();
    const matches = q
      ? stockItems.filter((s) =>
          `${s.sku} ${s.name} ${s.category} ${s.supplier_name}`.toLowerCase().includes(q),
        )
      : stockItems;
    return matches.slice(0, 8);
  }

  function addStockSuggestionItem(sku: StockItemRecord) {
    setDocItems((prev) => [
      ...prev,
      {
        stock_item_id: sku.id,
        item_type: 'Stock',
        description: sku.name,
        quantity: 1,
        unit_price: sku.selling_price,
        line_total: sku.selling_price,
      },
    ]);
    setItemSearchQuery('');
    setItemSearchOpen(false);
  }

  function addCustomSearchItem(description: string) {
    const text = description.trim();
    if (!text) return;
    setDocItems((prev) => [
      ...prev,
      {
        stock_item_id: null,
        item_type: 'Service',
        description: text,
        quantity: 1,
        unit_price: 0,
        line_total: 0,
      },
    ]);
    setItemSearchQuery('');
    setItemSearchOpen(false);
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

  const loadPaystackData = useCallback(async () => {
    try {
      const [statusRes, txRes] = await Promise.all([
        apiFetch<{ status: PaystackConfigStatus }>('/payments/paystack/status'),
        apiFetch<{ items: PaystackTransactionRecord[] }>('/payments/paystack/transactions'),
      ]);
      setPaystackStatus(statusRes.status);
      setPaystackTxs(txRes.items || []);
    } catch {
      // Non-fatal if status temporarily unreachable
    }
  }, []);

  useEffect(() => {
    void loadPaystackData();
  }, [loadPaystackData, payments.length]);

  const handleVerifyPaystackRef = useCallback(
    async (reference: string, silentPending = false) => {
      setVerifyingRef(reference);
      try {
        const res = await apiFetch<{
          status: 'Success' | 'Pending' | 'Failed';
          alreadySettled?: boolean;
          gateway_response: string;
        }>('/payments/paystack/verify', {
          method: 'POST',
          body: JSON.stringify({ reference }),
        });

        await loadPaystackData();

        if (res.status === 'Success') {
          setPsNotice({
            type: 'ok',
            text: res.alreadySettled
              ? `Payment ${reference} was already verified and settled.`
              : `Payment ${reference} verified via Paystack and recorded on the invoice.`,
          });
          setMpesaSession(null);
          setPsSession(null);
          await onRefreshAll();
        } else if (res.status === 'Failed') {
          setPsNotice({
            type: 'err',
            text: `Paystack reported payment failed: ${res.gateway_response || 'Declined'}`,
          });
          setMpesaSession(null);
        } else if (!silentPending) {
          setPsNotice({
            type: 'info',
            text: `Payment ${reference} is still pending (${res.gateway_response || 'awaiting confirmation'}).`,
          });
        }
        return res.status;
      } catch (err) {
        if (!silentPending) {
          setPsNotice({
            type: 'err',
            text: err instanceof Error ? err.message : 'Unable to verify Paystack transaction.',
          });
        }
        return null;
      } finally {
        setVerifyingRef(null);
      }
    },
    [loadPaystackData, onRefreshAll],
  );

  // Automatic status check while waiting for M-Pesa STK PIN confirmation
  useEffect(() => {
    if (!paystackModalInvoice || !mpesaSession?.reference) return;
    let attempts = 0;
    const timer = window.setInterval(() => {
      attempts += 1;
      if (attempts > 10) {
        window.clearInterval(timer);
        return;
      }
      void handleVerifyPaystackRef(mpesaSession.reference, true);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [paystackModalInvoice, mpesaSession?.reference, handleVerifyPaystackRef]);

  function openPaystackModal(inv: InvoiceRecord, mode: 'mpesa' | 'checkout' = 'mpesa') {
    const client = clients.find((c) => c.id === inv.client_id);
    setPaystackModalInvoice(inv);
    setPsMode(mode);
    setPsChannel('All Channels');
    setPsAmount(String(inv.balance_due));
    setPsEmail(client?.email || user.email || '');
    setPsPhone(client?.phone || user.phone || '');
    setPsSession(null);
    setMpesaSession(null);
    setPsNotice(null);
    void loadPaystackData();
  }

  async function handleInitializePaystackCheckout(e: React.FormEvent) {
    e.preventDefault();
    if (!paystackModalInvoice) return;
    setPsBusy(true);
    setPsNotice(null);
    try {
      const callbackUrl = `${window.location.origin}${window.location.pathname}`;
      const res = await apiFetch<{
        transaction: {
          reference: string;
          access_code: string;
          authorization_url: string;
          amount: number;
          currency: string;
          channel: string;
          customer_email: string;
        };
      }>('/payments/paystack/initialize', {
        method: 'POST',
        body: JSON.stringify({
          invoice_id: paystackModalInvoice.id,
          amount: Number(psAmount),
          channel: psChannel,
          email: psEmail.trim(),
          callback_url: callbackUrl,
        }),
      });

      const tx = res.transaction;
      setPsSession(tx);
      setMpesaSession(null);
      void loadPaystackData();

      try {
        const paystack = new PaystackPop();
        paystack.resumeTransaction(tx.access_code, {
          onSuccess: (result) => {
            setPsNotice({
              type: 'info',
              text: `Checkout completed (${result.reference}). Verifying with Paystack...`,
            });
            void handleVerifyPaystackRef(result.reference || tx.reference);
          },
          onCancel: () => {
            setPsNotice({
              type: 'info',
              text: 'Paystack popup closed. You can resume checkout, use the hosted link, or verify payment status below.',
            });
          },
          onError: (err) => {
            setPsNotice({
              type: 'err',
              text: err?.message || 'Paystack popup failed to load. Try the hosted checkout link below.',
            });
          },
        });
      } catch {
        setPsNotice({
          type: 'info',
          text: 'Checkout session initialized. Continue via the Hosted Paystack Page link below.',
        });
      }
    } catch (err) {
      setPsNotice({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to start Paystack checkout.',
      });
    } finally {
      setPsBusy(false);
    }
  }

  async function handleSendMpesaStk(e: React.FormEvent) {
    e.preventDefault();
    if (!paystackModalInvoice) return;
    setPsBusy(true);
    setPsNotice(null);
    try {
      const res = await apiFetch<{
        charge: {
          reference: string;
          status: string;
          display_text: string;
          amount: number;
          currency: string;
        };
      }>('/payments/paystack/charge-mpesa', {
        method: 'POST',
        body: JSON.stringify({
          invoice_id: paystackModalInvoice.id,
          amount: Number(psAmount),
          phone: psPhone.trim(),
          email: psEmail.trim(),
        }),
      });
      setMpesaSession(res.charge);
      setPsSession(null);
      setPsNotice({
        type: 'info',
        text: res.charge.display_text,
      });
      void loadPaystackData();
    } catch (err) {
      setPsNotice({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to trigger M-Pesa STK prompt.',
      });
    } finally {
      setPsBusy(false);
    }
  }

  function openManualMpesaModal(inv: InvoiceRecord, pendingTx?: PaystackTransactionRecord) {
    const client = clients.find((c) => c.id === inv.client_id);
    const invoicePendingList = paystackTxs.filter(
      (tx) => tx.invoice_id === inv.id && tx.status === 'Pending',
    );
    const chosenPending = pendingTx || invoicePendingList[0] || null;
    setManualMpesaInvoice(inv);
    setManualMpesaPendingTxId(chosenPending ? chosenPending.id : null);
    setManualMpesaAmount(String(chosenPending ? chosenPending.amount : inv.balance_due));
    setManualMpesaCode('');
    setManualMpesaPhone(client?.phone || '');
    setManualMpesaNotes('');
    setManualMpesaError(null);
    void loadPaystackData();
  }

  async function handleSubmitManualMpesaVerify(e: React.FormEvent) {
    e.preventDefault();
    if (!manualMpesaInvoice) return;
    setManualMpesaBusy(true);
    setManualMpesaError(null);
    try {
      const res = await apiFetch<{
        alreadySettled: boolean;
        matchedPending: boolean;
        payment: PaymentRecord;
        invoice: InvoiceRecord;
      }>('/payments/mpesa/manual-verify', {
        method: 'POST',
        body: JSON.stringify({
          invoice_id: manualMpesaInvoice.id,
          mpesa_code: manualMpesaCode.trim().toUpperCase(),
          amount: Number(manualMpesaAmount),
          phone: manualMpesaPhone.trim(),
          pending_transaction_id: manualMpesaPendingTxId,
          notes: manualMpesaNotes.trim(),
        }),
      });
      await Promise.all([loadPaystackData(), onRefreshAll()]);
      setLocalSuccess(
        res.alreadySettled
          ? `M-Pesa code ${manualMpesaCode.trim().toUpperCase()} was already verified on ${manualMpesaInvoice.invoice_number}.`
          : `Verified M-Pesa deposit ${res.payment.reference} (${formatCurrency(res.payment.amount)}) on ${manualMpesaInvoice.invoice_number}.${res.matchedPending ? ' Pending M-Pesa deposit matched and settled.' : ''}`,
      );
      setManualMpesaInvoice(null);
    } catch (err) {
      setManualMpesaError(
        err instanceof Error ? err.message : 'Unable to verify M-Pesa confirmation code.',
      );
    } finally {
      setManualMpesaBusy(false);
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

      {paystackNotice && (
        <div
          className={`no-print flex items-center justify-between gap-3 rounded-lg border px-4 py-2.5 text-xs font-medium ${
            paystackNotice.type === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : paystackNotice.type === 'err'
                ? 'border-red-200 bg-red-50 text-red-700'
                : 'border-blue-200 bg-blue-50 text-blue-800'
          }`}
        >
          <span>{paystackNotice.text}</span>
          {onDismissPaystackNotice && (
            <button
              type="button"
              onClick={onDismissPaystackNotice}
              className="rounded p-0.5 hover:bg-black/5"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      )}

      {localSuccess && (
        <div className="no-print flex items-center justify-between gap-3 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-medium text-emerald-800">
          <span>{localSuccess}</span>
          <button
            type="button"
            onClick={() => setLocalSuccess(null)}
            className="rounded p-0.5 hover:bg-black/5"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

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
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              setPayModalInvoice(inv);
                              setPayAmount(String(inv.balance_due));
                              setPayRef(`TXN-${Date.now().toString().slice(-6)}`);
                            }}
                            className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                          >
                            <CreditCard className="h-3 w-3" />
                            Record Pay
                          </button>
                          <button
                            type="button"
                            onClick={() => openManualMpesaModal(inv)}
                            className="inline-flex items-center gap-1 rounded border border-emerald-300 bg-emerald-50 px-2 py-1 text-[11px] font-medium text-emerald-800 hover:bg-emerald-100 whitespace-nowrap"
                          >
                            <CheckCircle2 className="h-3 w-3" />
                            Verify M-Pesa
                          </button>
                        </>
                      )}
                      {inv.balance_due > 0 && (
                        <button
                          type="button"
                          onClick={() => openPaystackModal(inv, 'mpesa')}
                          className="inline-flex items-center gap-1 rounded bg-emerald-700 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-emerald-800 whitespace-nowrap"
                        >
                          <Smartphone className="h-3 w-3" />
                          Pay Now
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

      {/* Payments & Paystack Logs */}
      {subTab === 'payments' && (
        <div className="no-print space-y-5">
          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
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
                {payments.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-5 py-8 text-center text-slate-400">
                      No completed payment receipts recorded yet.
                    </td>
                  </tr>
                ) : (
                  payments.map((p) => (
                    <tr key={p.id} className="hover:bg-slate-50">
                      <td className="px-5 py-3 font-mono font-semibold text-slate-900">
                        {p.receipt_number}
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-mono font-medium text-slate-800">
                          {p.invoice_number}
                        </div>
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
                  ))
                )}
              </tbody>
            </table>
          </div>

          {/* Paystack Checkout & M-Pesa Attempts */}
          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3">
              <div>
                <h4 className="font-display text-xs font-semibold uppercase tracking-wide text-slate-700">
                  Paystack Gateway Sessions &amp; M-Pesa Attempts
                </h4>
                <p className="text-[11px] text-slate-500">
                  Live checkout initializations, STK push prompts, and verified webhook settlements.
                </p>
              </div>
              <button
                type="button"
                onClick={() => void loadPaystackData()}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
              >
                <RefreshCw className="h-3 w-3" />
                Refresh
              </button>
            </div>
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 font-medium text-slate-500">
                  <th className="px-5 py-2.5">Reference</th>
                  <th className="px-4 py-2.5">Invoice &amp; Client</th>
                  <th className="px-4 py-2.5">Channel</th>
                  <th className="px-4 py-2.5">Gateway Status</th>
                  <th className="px-4 py-2.5">Timestamp</th>
                  <th className="px-4 py-2.5 text-right">Amount</th>
                  <th className="px-5 py-2.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {paystackTxs.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-5 py-8 text-center text-slate-400">
                      No Paystack checkout attempts logged yet. Click &ldquo;Paystack&rdquo; on any open invoice to begin.
                    </td>
                  </tr>
                ) : (
                  paystackTxs.map((tx) => (
                    <tr key={tx.id} className="hover:bg-slate-50">
                      <td className="px-5 py-3">
                        <div className="font-mono font-semibold text-slate-900">
                          {tx.reference}
                        </div>
                        <div className="text-[11px] text-slate-500">{tx.customer_email || '—'}</div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-mono font-medium text-slate-800">
                          {tx.invoice_number || `INV #${tx.invoice_id}`}
                        </div>
                        <div className="text-[11px] text-slate-500">{tx.client_name || ''}</div>
                      </td>
                      <td className="px-4 py-3 text-slate-700">{tx.channel}</td>
                      <td className="px-4 py-3">
                        <span
                          className={`font-semibold ${
                            tx.status === 'Success'
                              ? 'text-emerald-700'
                              : tx.status === 'Failed' || tx.status === 'Abandoned'
                                ? 'text-red-600'
                                : 'text-amber-700'
                          }`}
                        >
                          {tx.status}
                        </span>
                        {tx.gateway_response && (
                          <div className="max-w-[220px] truncate text-[11px] text-slate-500">
                            {tx.gateway_response}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 font-mono text-[11px] text-slate-500">
                        {formatTimestamp(tx.paid_at || tx.created_at)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-semibold text-slate-900 tabular-nums">
                        {tx.currency} {Number(tx.amount).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </td>
                      <td className="px-5 py-3 text-right">
                        {tx.status === 'Pending' ? (
                          <div className="inline-flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              disabled={verifyingRef === tx.reference}
                              onClick={() => void handleVerifyPaystackRef(tx.reference)}
                              className="inline-flex items-center gap-1 rounded border border-blue-300 bg-blue-50 px-2.5 py-1 text-[11px] font-medium text-blue-800 hover:bg-blue-100 disabled:opacity-50 whitespace-nowrap"
                            >
                              <RefreshCw
                                className={`h-3 w-3 ${verifyingRef === tx.reference ? 'animate-spin' : ''}`}
                              />
                              {verifyingRef === tx.reference ? 'Verifying...' : 'Verify'}
                            </button>
                            {canManage && (
                              <button
                                type="button"
                                onClick={() => {
                                  const matchedInv = invoices.find((i) => i.id === tx.invoice_id);
                                  if (matchedInv) openManualMpesaModal(matchedInv, tx);
                                }}
                                className="inline-flex items-center gap-1 rounded border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-[11px] font-medium text-emerald-800 hover:bg-emerald-100 whitespace-nowrap"
                              >
                                <CheckCircle2 className="h-3 w-3" />
                                Match Code
                              </button>
                            )}
                          </div>
                        ) : (
                          <span className="text-[11px] text-slate-400">
                            {tx.payment_id ? 'Settled' : '—'}
                          </span>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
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

              {/* Line Items + Stock Search Bar */}
              <div>
                <div className="mb-2 flex items-center justify-between">
                  <span className="font-semibold text-slate-800">Line Items ({docItems.length})</span>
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

                {/* Searchable Add-Item Bar with Bottom Stock Suggestions */}
                <div className="relative mb-3">
                  <div className="relative">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                    <input
                      type="text"
                      value={itemSearchQuery}
                      onFocus={() => setItemSearchOpen(true)}
                      onBlur={() => {
                        window.setTimeout(() => setItemSearchOpen(false), 160);
                      }}
                      onChange={(e) => {
                        setItemSearchQuery(e.target.value);
                        setItemSearchOpen(true);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          const matches = filterStockSuggestions(itemSearchQuery);
                          if (matches.length > 0 && itemSearchQuery.trim()) {
                            addStockSuggestionItem(matches[0]);
                          } else if (itemSearchQuery.trim()) {
                            addCustomSearchItem(itemSearchQuery);
                          }
                        } else if (e.key === 'Escape') {
                          setItemSearchOpen(false);
                        }
                      }}
                      placeholder="Search stock by SKU or name, or write a custom item..."
                      className="w-full rounded-lg border border-slate-300 bg-slate-50/70 py-2 pl-9 pr-8 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:bg-white focus:outline-none"
                    />
                    {itemSearchQuery && (
                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                          setItemSearchQuery('');
                          setItemSearchOpen(true);
                        }}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                        aria-label="Clear item search"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>

                  {itemSearchOpen && (
                    <div className="absolute left-0 right-0 top-full z-30 mt-1 max-h-60 overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-lg">
                      <div className="border-b border-slate-100 bg-slate-50 px-3 py-1.5 text-[11px] font-medium text-slate-500">
                        Stock Suggestions ({filterStockSuggestions(itemSearchQuery).length})
                      </div>
                      {filterStockSuggestions(itemSearchQuery).length === 0 ? (
                        <div className="px-3 py-3 text-[11px] text-slate-500">
                          {stockItems.length === 0
                            ? 'No stock items in inventory yet.'
                            : `No stock SKU matches "${itemSearchQuery}".`}
                        </div>
                      ) : (
                        <div className="divide-y divide-slate-100">
                          {filterStockSuggestions(itemSearchQuery).map((s) => {
                            const avail = s.qty_on_hand - s.qty_reserved;
                            return (
                              <button
                                key={s.id}
                                type="button"
                                onMouseDown={(e) => {
                                  e.preventDefault();
                                  addStockSuggestionItem(s);
                                }}
                                className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left transition-colors hover:bg-blue-50/70"
                              >
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center gap-2">
                                    <span className="font-mono text-[11px] font-semibold text-blue-700">
                                      {s.sku}
                                    </span>
                                    <span className="truncate font-medium text-slate-900">
                                      {s.name}
                                    </span>
                                  </div>
                                  <div className="text-[11px] text-slate-500">
                                    {s.category} · Avail: {avail} {s.unit}
                                  </div>
                                </div>
                                <div className="shrink-0 font-mono text-xs font-semibold text-slate-900 tabular-nums">
                                  {formatCurrency(s.selling_price)}
                                </div>
                              </button>
                            );
                          })}
                        </div>
                      )}
                      {itemSearchQuery.trim() && (
                        <button
                          type="button"
                          onMouseDown={(e) => {
                            e.preventDefault();
                            addCustomSearchItem(itemSearchQuery);
                          }}
                          className="flex w-full items-center justify-between border-t border-slate-200 bg-slate-50/80 px-3 py-2 text-left text-xs font-medium text-blue-700 hover:bg-blue-50"
                        >
                          <span>+ Add &ldquo;{itemSearchQuery.trim()}&rdquo; as custom item</span>
                          <span className="text-[11px] text-slate-500">Custom</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>

                <div className="space-y-2">
                  {docItems.map((it, idx) => {
                    const rowSuggestions =
                      activeRowSuggestIdx === idx ? filterStockSuggestions(it.description) : [];
                    const linkedSku =
                      it.stock_item_id != null
                        ? stockItems.find((s) => s.id === it.stock_item_id)
                        : undefined;
                    return (
                      <div
                        key={idx}
                        className="grid grid-cols-12 items-start gap-2 rounded-lg border border-slate-200 p-2"
                      >
                        <div className="relative col-span-5">
                          <input
                            required
                            value={it.description}
                            onFocus={() => setActiveRowSuggestIdx(idx)}
                            onBlur={() => {
                              window.setTimeout(() => {
                                setActiveRowSuggestIdx((curr) => (curr === idx ? null : curr));
                              }, 160);
                            }}
                            onChange={(e) => {
                              const nextDesc = e.target.value;
                              const stillLinked =
                                linkedSku && linkedSku.name === nextDesc ? it.stock_item_id : null;
                              updateLineItem(idx, {
                                description: nextDesc,
                                stock_item_id: stillLinked,
                                item_type: stillLinked ? 'Stock' : 'Service',
                              });
                              setActiveRowSuggestIdx(idx);
                            }}
                            placeholder="Write item or search stock..."
                            className="w-full rounded border border-slate-300 px-2 py-1.5 text-xs focus:border-blue-600 focus:outline-none"
                          />
                          <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-slate-500">
                            {linkedSku ? (
                              <span className="font-mono text-emerald-700">
                                Stock: {linkedSku.sku} ({linkedSku.qty_on_hand - linkedSku.qty_reserved} avail)
                              </span>
                            ) : (
                              <span>Custom / Service line</span>
                            )}
                          </div>

                          {activeRowSuggestIdx === idx && rowSuggestions.length > 0 && (
                            <div className="absolute left-0 right-0 top-9 z-30 max-h-48 overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-lg">
                              <div className="border-b border-slate-100 bg-slate-50 px-2.5 py-1 text-[10px] font-medium text-slate-500">
                                Stock Matches
                              </div>
                              {rowSuggestions.map((s) => (
                                <button
                                  key={s.id}
                                  type="button"
                                  onMouseDown={(e) => {
                                    e.preventDefault();
                                    updateLineItem(idx, {
                                      stock_item_id: s.id,
                                      item_type: 'Stock',
                                      description: s.name,
                                      unit_price: s.selling_price,
                                    });
                                    setActiveRowSuggestIdx(null);
                                  }}
                                  className="flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-[11px] hover:bg-blue-50/70"
                                >
                                  <span className="truncate">
                                    <span className="font-mono font-semibold text-blue-700">
                                      {s.sku}
                                    </span>{' '}
                                    — {s.name}
                                  </span>
                                  <span className="shrink-0 font-mono text-slate-700 tabular-nums">
                                    {formatCurrency(s.selling_price)}
                                  </span>
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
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
                        <div className="col-span-2 pt-1.5 text-right font-mono font-medium tabular-nums">
                          {formatCurrency(it.quantity * it.unit_price)}
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            setDocItems((p) => (p.length > 1 ? p.filter((_, i) => i !== idx) : p))
                          }
                          className="col-span-1 flex justify-end pt-2 text-slate-400 hover:text-red-600"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    );
                  })}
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

          const invoiceData =
            printDoc.kind === 'Invoice'
              ? invoices.find((i) => i.id === printDoc.data.id) || (printDoc.data as InvoiceRecord)
              : null;

          const verifiedMpesaRows = (() => {
            if (!invoiceData) return [];
            const invPayments =
              invoiceData.payments && invoiceData.payments.length > 0
                ? invoiceData.payments
                : payments.filter((p) => p.invoice_id === invoiceData.id);
            const invPaystackTxs = paystackTxs.filter(
              (tx) =>
                tx.invoice_id === invoiceData.id &&
                tx.status === 'Success' &&
                (tx.channel.toLowerCase().includes('mobile') ||
                  tx.channel.toLowerCase().includes('mpesa')),
            );

            const txByPaymentId = new Map<number, PaystackTransactionRecord>();
            const txByRef = new Map<string, PaystackTransactionRecord>();
            for (const tx of invPaystackTxs) {
              if (tx.payment_id) txByPaymentId.set(tx.payment_id, tx);
              txByRef.set(tx.reference, tx);
            }

            const seenRefs = new Set<string>();
            const rows: Array<{
              key: string;
              receiptNumber: string;
              reference: string;
              channelLabel: string;
              paidAt: string;
              verificationNote: string;
              amount: number;
            }> = [];

            for (const p of invPayments) {
              if (p.status !== 'Completed') continue;
              const linkedTx = txByPaymentId.get(p.id) || txByRef.get(p.reference);
              const isMpesa =
                p.method === 'Mobile Money' ||
                Boolean(linkedTx) ||
                p.notes.toLowerCase().includes('mpesa') ||
                p.notes.toLowerCase().includes('mobile_money');
              if (!isMpesa) continue;
              seenRefs.add(p.reference);
              rows.push({
                key: `pay-${p.id}`,
                receiptNumber: p.receipt_number,
                reference: p.reference,
                channelLabel: linkedTx ? 'M-Pesa (Paystack)' : 'M-Pesa',
                paidAt: linkedTx?.paid_at || p.payment_date || p.created_at,
                verificationNote:
                  linkedTx?.gateway_response || p.notes || `Verified (${p.recorded_by})`,
                amount: p.amount,
              });
            }

            for (const tx of invPaystackTxs) {
              if (seenRefs.has(tx.reference)) continue;
              rows.push({
                key: `tx-${tx.id}`,
                receiptNumber: tx.payment_id ? `#${tx.payment_id}` : 'Verified',
                reference: tx.reference,
                channelLabel: 'M-Pesa (Paystack)',
                paidAt: tx.paid_at || tx.updated_at || tx.created_at,
                verificationNote: tx.gateway_response || 'Approved',
                amount: tx.amount,
              });
            }

            return rows.sort(
              (a, b) => new Date(b.paidAt).getTime() - new Date(a.paidAt).getTime(),
            );
          })();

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
                  <div className="flex flex-wrap items-center gap-2">
                    {printDoc.kind === 'Invoice' &&
                      'balance_due' in printDoc.data &&
                      printDoc.data.balance_due > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            const invData = printDoc.data as InvoiceRecord;
                            setPrintDoc(null);
                            openPaystackModal(invData, 'mpesa');
                          }}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-800 whitespace-nowrap"
                        >
                          <Smartphone className="h-3.5 w-3.5" />
                          Pay Now
                        </button>
                      )}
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

                  {printDoc.kind === 'Invoice' &&
                    invoiceData &&
                    invoiceData.balance_due > 0 && (() => {
                      const pendingMpesaCount = paystackTxs.filter(
                        (tx) => tx.invoice_id === invoiceData.id && tx.status === 'Pending',
                      ).length;
                      return (
                        <div className="no-print flex flex-wrap items-center justify-between gap-3 rounded-lg border border-emerald-200 bg-emerald-50/70 px-4 py-3">
                          <div>
                            <div className="font-semibold text-emerald-950">
                              Pay Invoice via M-Pesa
                            </div>
                            <div className="text-[11px] text-emerald-800">
                              Send an instant M-Pesa STK prompt or match a confirmation code to settle{' '}
                              {formatCurrency(invoiceData.balance_due)}.
                              {pendingMpesaCount > 0 && (
                                <span className="ml-1 font-semibold text-amber-800">
                                  ({pendingMpesaCount} pending M-Pesa deposit
                                  {pendingMpesaCount > 1 ? 's' : ''})
                                </span>
                              )}
                            </div>
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            {canManage && (
                              <button
                                type="button"
                                onClick={() => openManualMpesaModal(invoiceData)}
                                className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-white px-3 py-2 text-xs font-semibold text-emerald-800 hover:bg-emerald-50 whitespace-nowrap"
                              >
                                <CheckCircle2 className="h-3.5 w-3.5" />
                                Verify M-Pesa Code
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                setPrintDoc(null);
                                openPaystackModal(invoiceData, 'mpesa');
                              }}
                              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-800 whitespace-nowrap"
                            >
                              <Smartphone className="h-3.5 w-3.5" />
                              Pay Now
                            </button>
                          </div>
                        </div>
                      );
                    })()}

                  {printDoc.kind === 'Invoice' && (
                    <div className="rounded-lg border border-slate-200 overflow-hidden">
                      <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-3.5 py-2">
                        <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-700">
                          <Smartphone className="h-3.5 w-3.5 text-emerald-700" />
                          Verified M-Pesa Transaction History ({verifiedMpesaRows.length})
                        </div>
                        {verifiedMpesaRows.length > 0 && (
                          <div className="font-mono text-[11px] font-semibold text-emerald-700 tabular-nums">
                            Total Verified:{' '}
                            {formatCurrency(
                              verifiedMpesaRows.reduce((sum, r) => sum + Number(r.amount || 0), 0),
                            )}
                          </div>
                        )}
                      </div>
                      <table className="w-full border-collapse text-left text-[11px]">
                        <thead>
                          <tr className="border-b border-slate-200 bg-white text-slate-500">
                            <th className="px-3.5 py-2 font-medium">Receipt &amp; Reference</th>
                            <th className="px-3 py-2 font-medium">Channel</th>
                            <th className="px-3 py-2 font-medium">Paid At</th>
                            <th className="px-3 py-2 font-medium">Status</th>
                            <th className="px-3.5 py-2 text-right font-medium">Amount</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 bg-white">
                          {verifiedMpesaRows.length === 0 ? (
                            <tr>
                              <td
                                colSpan={5}
                                className="px-3.5 py-4 text-center text-slate-400"
                              >
                                No verified M-Pesa payments recorded for this invoice yet.
                              </td>
                            </tr>
                          ) : (
                            verifiedMpesaRows.map((row) => (
                              <tr key={row.key}>
                                <td className="px-3.5 py-2 align-top">
                                  <div className="font-mono font-semibold text-slate-900">
                                    {row.receiptNumber}
                                  </div>
                                  <div className="font-mono text-[10px] text-slate-500">
                                    {row.reference}
                                  </div>
                                </td>
                                <td className="px-3 py-2 align-top text-slate-700">
                                  {row.channelLabel}
                                </td>
                                <td className="px-3 py-2 align-top font-mono text-slate-600 tabular-nums">
                                  {formatTimestamp(row.paidAt)}
                                </td>
                                <td className="px-3 py-2 align-top">
                                  <span className="font-semibold text-emerald-700">Verified</span>
                                  {row.verificationNote && (
                                    <div className="max-w-[180px] truncate text-[10px] text-slate-500">
                                      {row.verificationNote}
                                    </div>
                                  )}
                                </td>
                                <td className="px-3.5 py-2 text-right align-top font-mono font-semibold text-emerald-700 tabular-nums">
                                  {formatCurrency(row.amount)}
                                </td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                  )}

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

      {/* Paystack Checkout & M-Pesa STK Modal */}
      {paystackModalInvoice && (
        <div className="no-print fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-slate-900/45 p-4">
          <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="font-display text-base font-semibold text-slate-900">
                    {psMode === 'mpesa' ? 'M-Pesa Payment Prompt' : 'Online Card & Bank Checkout'}
                  </h3>
                  <span
                    className={`rounded px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                      paystackStatus?.mode === 'live'
                        ? 'bg-emerald-100 text-emerald-800'
                        : paystackStatus?.mode === 'test'
                          ? 'bg-blue-100 text-blue-800'
                          : 'bg-amber-100 text-amber-800'
                    }`}
                  >
                    {paystackStatus?.mode === 'live'
                      ? 'Live'
                      : paystackStatus?.mode === 'test'
                        ? 'Test Mode'
                        : 'Not Configured'}
                  </span>
                </div>
                <p className="mt-0.5 font-mono text-xs text-slate-500">
                  {paystackModalInvoice.invoice_number} &middot; {paystackModalInvoice.client_name} &middot; Balance{' '}
                  {formatCurrency(paystackModalInvoice.balance_due)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPaystackModalInvoice(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-4 p-6 text-xs">
              {paystackStatus && !paystackStatus.configured && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-3.5 text-amber-900">
                  <div className="font-semibold">M-Pesa Gateway Not Configured</div>
                  <p className="mt-1 text-[11px] leading-relaxed text-amber-800">
                    Add <code className="font-mono font-semibold">PAYSTACK_SECRET_KEY</code> to your server environment secrets to activate live M-Pesa STK prompts, card, and bank payments.
                  </p>
                  {user.role === 'Admin' && onOpenPaystackSettings && (
                    <button
                      type="button"
                      onClick={() => {
                        setPaystackModalInvoice(null);
                        onOpenPaystackSettings();
                      }}
                      className="mt-2 rounded border border-amber-300 bg-white px-2.5 py-1 text-[11px] font-medium text-amber-900 hover:bg-amber-100"
                    >
                      Open Payment Settings
                    </button>
                  )}
                </div>
              )}

              {/* Payment Flow Mode Switcher */}
              <div className="grid grid-cols-2 gap-2 rounded-lg border border-slate-200 bg-slate-100 p-1">
                <button
                  type="button"
                  onClick={() => {
                    setPsMode('mpesa');
                    setPsNotice(null);
                  }}
                  className={`flex items-center justify-center gap-1.5 rounded-md px-3 py-2 text-xs font-medium transition-colors ${
                    psMode === 'mpesa'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Smartphone className="h-3.5 w-3.5" />
                  M-Pesa STK Push
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPsMode('checkout');
                    setPsNotice(null);
                  }}
                  className={`flex items-center justify-center gap-1.5 rounded-md px-3 py-2 text-xs font-medium transition-colors ${
                    psMode === 'checkout'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <CreditCard className="h-3.5 w-3.5" />
                  Card &amp; Bank Checkout
                </button>
              </div>

              {psNotice && (
                <div
                  className={`rounded-lg border px-3.5 py-2.5 text-xs ${
                    psNotice.type === 'ok'
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                      : psNotice.type === 'err'
                        ? 'border-red-200 bg-red-50 text-red-700'
                        : 'border-blue-200 bg-blue-50 text-blue-800'
                  }`}
                >
                  {psNotice.text}
                </div>
              )}

              {psMode === 'checkout' ? (
                <form onSubmit={handleInitializePaystackCheckout} className="space-y-3">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block font-medium text-slate-700">
                        Allowed Paystack Channels
                      </label>
                      <select
                        value={psChannel}
                        onChange={(e) =>
                          setPsChannel(
                            e.target.value as
                              | 'All Channels'
                              | 'Mobile Money'
                              | 'Card Gateway'
                              | 'Bank Transfer',
                          )
                        }
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-slate-900 focus:border-blue-600 focus:outline-none"
                      >
                        <option value="All Channels">All Channels (M-Pesa, Card, Bank)</option>
                        <option value="Mobile Money">M-Pesa / Mobile Money</option>
                        <option value="Card Gateway">Visa / Mastercard</option>
                        <option value="Bank Transfer">Bank Transfer</option>
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block font-medium text-slate-700">
                        Amount ({paystackStatus?.currency || 'KES'})
                      </label>
                      <input
                        type="number"
                        step="0.01"
                        min="1"
                        max={paystackModalInvoice.balance_due}
                        required
                        value={psAmount}
                        onChange={(e) => setPsAmount(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-slate-900 focus:border-blue-600 focus:outline-none"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="mb-1 block font-medium text-slate-700">
                      Customer Receipt Email
                    </label>
                    <input
                      type="email"
                      required
                      value={psEmail}
                      onChange={(e) => setPsEmail(e.target.value)}
                      placeholder="billing@client.co.ke"
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-slate-900 focus:border-blue-600 focus:outline-none"
                    />
                  </div>

                  {psSession && (
                    <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-slate-500">Transaction Reference</span>
                        <span className="font-mono font-semibold text-slate-900">
                          {psSession.reference}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <a
                          href={psSession.authorization_url}
                          className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-medium text-slate-800 hover:bg-slate-100"
                        >
                          <ExternalLink className="h-3 w-3" />
                          Open Hosted Paystack Page
                        </a>
                        <button
                          type="button"
                          disabled={verifyingRef === psSession.reference}
                          onClick={() => void handleVerifyPaystackRef(psSession.reference)}
                          className="inline-flex items-center gap-1 rounded border border-blue-300 bg-blue-50 px-2.5 py-1.5 text-[11px] font-medium text-blue-800 hover:bg-blue-100 disabled:opacity-50"
                        >
                          <RefreshCw
                            className={`h-3 w-3 ${
                              verifyingRef === psSession.reference ? 'animate-spin' : ''
                            }`}
                          />
                          Verify Payment Status
                        </button>
                      </div>
                    </div>
                  )}

                  <div className="flex justify-end gap-2 pt-2">
                    <button
                      type="button"
                      onClick={() => setPaystackModalInvoice(null)}
                      className="rounded-lg border border-slate-200 px-4 py-2 font-medium text-slate-700 hover:bg-slate-50"
                    >
                      Close
                    </button>
                    <button
                      type="submit"
                      disabled={psBusy || !paystackStatus?.configured}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-4 py-2 font-medium text-white hover:bg-blue-800 disabled:opacity-50"
                    >
                      <ShieldCheck className="h-3.5 w-3.5" />
                      {psBusy ? 'Initializing...' : 'Open Paystack Checkout'}
                    </button>
                  </div>
                </form>
              ) : (
                <form onSubmit={handleSendMpesaStk} className="space-y-3">
                  {paystackStatus && paystackStatus.currency !== 'KES' && (
                    <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-[11px] text-amber-800">
                      Direct M-Pesa STK Push requires workspace currency to be <code className="font-mono font-semibold">KES</code>. Current currency is {paystackStatus.currency}.
                    </div>
                  )}
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block font-medium text-slate-700">
                        Safaricom M-Pesa Phone
                      </label>
                      <input
                        type="tel"
                        required
                        value={psPhone}
                        onChange={(e) => setPsPhone(e.target.value)}
                        placeholder="0712345678 or +254712345678"
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-slate-900 focus:border-blue-600 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block font-medium text-slate-700">
                        Amount (KES)
                      </label>
                      <input
                        type="number"
                        step="0.01"
                        min="1"
                        max={paystackModalInvoice.balance_due}
                        required
                        value={psAmount}
                        onChange={(e) => setPsAmount(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-slate-900 focus:border-blue-600 focus:outline-none"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="mb-1 block font-medium text-slate-700">
                      Customer Email
                    </label>
                    <input
                      type="email"
                      required
                      value={psEmail}
                      onChange={(e) => setPsEmail(e.target.value)}
                      placeholder="billing@client.co.ke"
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-slate-900 focus:border-blue-600 focus:outline-none"
                    />
                  </div>

                  {mpesaSession && (
                    <div className="space-y-2 rounded-lg border border-emerald-200 bg-emerald-50/60 p-3">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="font-medium text-emerald-900">M-Pesa Reference</span>
                        <span className="font-mono font-semibold text-emerald-950">
                          {mpesaSession.reference}
                        </span>
                      </div>
                      <p className="text-[11px] text-emerald-900">{mpesaSession.display_text}</p>
                      <button
                        type="button"
                        disabled={verifyingRef === mpesaSession.reference}
                        onClick={() => void handleVerifyPaystackRef(mpesaSession.reference)}
                        className="inline-flex items-center gap-1 rounded border border-emerald-300 bg-white px-2.5 py-1.5 text-[11px] font-medium text-emerald-800 hover:bg-emerald-50 disabled:opacity-50"
                      >
                        <RefreshCw
                          className={`h-3 w-3 ${
                            verifyingRef === mpesaSession.reference ? 'animate-spin' : ''
                          }`}
                        />
                        {verifyingRef === mpesaSession.reference
                          ? 'Checking M-Pesa Status...'
                          : 'Check / Verify M-Pesa Payment'}
                      </button>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                    {canManage ? (
                      <button
                        type="button"
                        onClick={() => {
                          const inv = paystackModalInvoice;
                          setPaystackModalInvoice(null);
                          openManualMpesaModal(inv);
                        }}
                        className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-800 hover:underline"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        Match M-Pesa code manually
                      </button>
                    ) : (
                      <span />
                    )}
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setPaystackModalInvoice(null)}
                        className="rounded-lg border border-slate-200 px-4 py-2 font-medium text-slate-700 hover:bg-slate-50"
                      >
                        Close
                      </button>
                      <button
                        type="submit"
                        disabled={
                          psBusy ||
                          !paystackStatus?.configured ||
                          paystackStatus.currency !== 'KES'
                        }
                        className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-4 py-2 font-medium text-white hover:bg-emerald-800 disabled:opacity-50"
                      >
                        <Smartphone className="h-3.5 w-3.5" />
                        {psBusy ? 'Sending STK Prompt...' : 'Send M-Pesa STK Prompt'}
                      </button>
                    </div>
                  </div>
                </form>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Staff Manual M-Pesa Transaction Code Verification Dialog */}
      {manualMpesaInvoice && (() => {
        const pendingForInvoice = paystackTxs.filter(
          (tx) => tx.invoice_id === manualMpesaInvoice.id && tx.status === 'Pending',
        );
        return (
          <div className="no-print fixed inset-0 z-[60] flex items-center justify-center overflow-y-auto bg-slate-900/50 p-4">
            <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white">
              <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
                <div>
                  <div className="flex items-center gap-2">
                    <h3 className="font-display text-base font-semibold text-slate-900">
                      Verify M-Pesa Confirmation Code
                    </h3>
                    <span className="rounded bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-emerald-800">
                      Staff Match
                    </span>
                  </div>
                  <p className="mt-0.5 font-mono text-xs text-slate-500">
                    {manualMpesaInvoice.invoice_number} &middot; {manualMpesaInvoice.client_name} &middot; Balance{' '}
                    {formatCurrency(manualMpesaInvoice.balance_due)}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setManualMpesaInvoice(null)}
                  className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <form onSubmit={handleSubmitManualMpesaVerify} className="space-y-4 p-6 text-xs">
                {manualMpesaError && (
                  <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-700">
                    {manualMpesaError}
                  </div>
                )}

                {pendingForInvoice.length > 0 && (
                  <div className="space-y-2">
                    <label className="block font-medium text-slate-700">
                      Pending M-Pesa Deposits on {manualMpesaInvoice.invoice_number} ({pendingForInvoice.length})
                    </label>
                    <div className="max-h-40 space-y-1.5 overflow-y-auto rounded-lg border border-slate-200 bg-slate-50/70 p-2">
                      {pendingForInvoice.map((tx) => {
                        const selected = manualMpesaPendingTxId === tx.id;
                        return (
                          <button
                            key={tx.id}
                            type="button"
                            onClick={() => {
                              setManualMpesaPendingTxId(tx.id);
                              setManualMpesaAmount(String(tx.amount));
                            }}
                            className={`flex w-full items-center justify-between rounded-lg border px-3 py-2 text-left transition-colors ${
                              selected
                                ? 'border-emerald-600 bg-emerald-50 text-emerald-950'
                                : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                            }`}
                          >
                            <div>
                              <div className="font-mono font-semibold">{tx.reference}</div>
                              <div className="text-[11px] text-slate-500">
                                {tx.channel} &middot; {formatTimestamp(tx.created_at)}
                              </div>
                            </div>
                            <div className="text-right">
                              <div className="font-mono font-semibold text-slate-900">
                                {tx.currency} {Number(tx.amount).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                              </div>
                              <div className="text-[10px] font-semibold text-amber-700">
                                Pending
                              </div>
                            </div>
                          </button>
                        );
                      })}
                      <button
                        type="button"
                        onClick={() => {
                          setManualMpesaPendingTxId(null);
                          setManualMpesaAmount(String(manualMpesaInvoice.balance_due));
                        }}
                        className={`flex w-full items-center justify-between rounded-lg border px-3 py-2 text-left transition-colors ${
                          manualMpesaPendingTxId === null
                            ? 'border-emerald-600 bg-emerald-50 text-emerald-950'
                            : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                        }`}
                      >
                        <span className="font-medium">Direct M-Pesa / Paybill Deposit (unlisted)</span>
                        <span className="font-mono text-[11px]">
                          {formatCurrency(manualMpesaInvoice.balance_due)}
                        </span>
                      </button>
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block font-medium text-slate-700">
                      M-Pesa Confirmation Code
                    </label>
                    <input
                      type="text"
                      required
                      minLength={6}
                      maxLength={64}
                      value={manualMpesaCode}
                      onChange={(e) => setManualMpesaCode(e.target.value.toUpperCase())}
                      placeholder="e.g. SJK84L2M9P"
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono uppercase text-slate-900 focus:border-emerald-600 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block font-medium text-slate-700">
                      Verified Amount ({paystackStatus?.currency || 'KES'})
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      min="1"
                      max={manualMpesaInvoice.balance_due}
                      required
                      value={manualMpesaAmount}
                      onChange={(e) => setManualMpesaAmount(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-slate-900 focus:border-emerald-600 focus:outline-none"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block font-medium text-slate-700">
                      Sender M-Pesa Phone (optional)
                    </label>
                    <input
                      type="tel"
                      value={manualMpesaPhone}
                      onChange={(e) => setManualMpesaPhone(e.target.value)}
                      placeholder="0712345678"
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-slate-900 focus:border-emerald-600 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block font-medium text-slate-700">
                      Verification Notes (optional)
                    </label>
                    <input
                      type="text"
                      value={manualMpesaNotes}
                      onChange={(e) => setManualMpesaNotes(e.target.value)}
                      placeholder="Matched against M-Pesa SMS"
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-slate-900 focus:border-emerald-600 focus:outline-none"
                    />
                  </div>
                </div>

                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setManualMpesaInvoice(null)}
                    className="rounded-lg border border-slate-200 px-4 py-2 font-medium text-slate-700 hover:bg-slate-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={manualMpesaBusy}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-4 py-2 font-medium text-white hover:bg-emerald-800 disabled:opacity-50"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    {manualMpesaBusy ? 'Verifying...' : 'Verify & Match Deposit'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        );
      })()}
    </div>
  );
};
