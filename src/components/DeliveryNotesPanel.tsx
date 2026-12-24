import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Mail,
  PenTool,
  Plus,
  Printer,
  Search,
  Trash2,
  Truck,
  X,
} from 'lucide-react';
import { apiFetch, getAuthToken } from '../lib/api.ts';
import { SignaturePad } from './SignaturePad.tsx';
import type {
  ClientRecord,
  DeliveryNoteRecord,
  DeliveryNoteStatus,
  InvoiceRecord,
  SiteRecord,
  StockItemRecord,
  UserAccount,
} from '../../shared/types.ts';

interface DeliveryNotesPanelProps {
  user: UserAccount;
  clients: ClientRecord[];
  stockItems: StockItemRecord[];
  sites?: SiteRecord[];
  invoices?: InvoiceRecord[];
  refreshSignal?: number;
}

const STATUS_BADGE: Record<DeliveryNoteStatus, string> = {
  Draft: 'bg-slate-100 text-slate-700',
  Dispatched: 'bg-blue-50 text-blue-700',
  Delivered: 'bg-amber-50 text-amber-800',
  Signed: 'bg-emerald-50 text-emerald-700',
  Cancelled: 'bg-red-50 text-red-700',
};

interface DraftLine {
  stock_item_id: string;
  description: string;
  serial_numbers: string;
  unit: string;
  qty_ordered: string;
  qty_delivered: string;
}

export const DeliveryNotesPanel: React.FC<DeliveryNotesPanelProps> = ({
  user,
  clients,
  stockItems,
  sites: sitesProp,
  invoices: invoicesProp,
  refreshSignal = 0,
}) => {
  const [notes, setNotes] = useState<DeliveryNoteRecord[]>([]);
  const [sites, setSites] = useState<SiteRecord[]>(sitesProp || []);
  const [invoices, setInvoices] = useState<InvoiceRecord[]>(invoicesProp || []);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'All' | DeliveryNoteStatus>('All');
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Create modal state
  const [createOpen, setCreateOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [clientId, setClientId] = useState('');
  const [siteId, setSiteId] = useState('');
  const [invoiceId, setInvoiceId] = useState('');
  const [deliveryDate, setDeliveryDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [driverName, setDriverName] = useState('');
  const [vehicleReg, setVehicleReg] = useState('');
  const [recipientName, setRecipientName] = useState('');
  const [recipientPhone, setRecipientPhone] = useState('');
  const [formNotes, setFormNotes] = useState('');
  const [lines, setLines] = useState<DraftLine[]>([
    { stock_item_id: '', description: '', serial_numbers: '', unit: 'unit', qty_ordered: '1', qty_delivered: '1' },
  ]);

  // Preview modal state
  const [preview, setPreview] = useState<{ title: string; html: string } | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  // Sign modal state
  const [signNote, setSignNote] = useState<DeliveryNoteRecord | null>(null);
  const [sigName, setSigName] = useState('');
  const [sigPhone, setSigPhone] = useState('');
  const [sigIdNo, setSigIdNo] = useState('');
  const [sigData, setSigData] = useState<string | null>(null);

  const canCreate = user.role === 'Admin' || user.role === 'Dispatcher' || user.role === 'Technician';
  const canEmail = user.role === 'Admin' || user.role === 'Dispatcher';
  const isAdmin = user.role === 'Admin';

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const reqs: Array<Promise<unknown>> = [
        apiFetch<{ items: DeliveryNoteRecord[] }>('/delivery-notes').then((r) => setNotes(r.items || [])),
      ];
      if (!sitesProp) {
        reqs.push(
          apiFetch<{ items: SiteRecord[] }>('/sites')
            .then((r) => setSites(r.items || []))
            .catch(() => {}),
        );
      }
      if (!invoicesProp && user.role !== 'Technician') {
        reqs.push(
          apiFetch<{ items: InvoiceRecord[] }>('/invoices')
            .then((r) => setInvoices(r.items || []))
            .catch(() => {}),
        );
      }
      await Promise.all(reqs);
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to load delivery notes' });
    } finally {
      setLoading(false);
    }
  }, [sitesProp, invoicesProp, user.role]);

  useEffect(() => {
    void load();
  }, [load, refreshSignal]);

  useEffect(() => {
    if (sitesProp) setSites(sitesProp);
  }, [sitesProp]);

  useEffect(() => {
    if (invoicesProp) setInvoices(invoicesProp);
  }, [invoicesProp]);

  function openCreate() {
    const firstClient = clients[0];
    setClientId(firstClient ? String(firstClient.id) : '');
    const firstSite = firstClient ? sites.find((s) => s.client_id === firstClient.id) : undefined;
    setSiteId(firstSite ? String(firstSite.id) : '');
    setInvoiceId('');
    setDeliveryDate(new Date().toISOString().slice(0, 10));
    setDriverName('');
    setVehicleReg('');
    setRecipientName('');
    setRecipientPhone('');
    setFormNotes('');
    setLines([
      { stock_item_id: '', description: '', serial_numbers: '', unit: 'unit', qty_ordered: '1', qty_delivered: '1' },
    ]);
    setCreateOpen(true);
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setFeedback(null);
    try {
      const res = await apiFetch<{ item: DeliveryNoteRecord }>('/delivery-notes', {
        method: 'POST',
        body: JSON.stringify({
          client_id: Number(clientId),
          site_id: siteId ? Number(siteId) : null,
          invoice_id: invoiceId ? Number(invoiceId) : null,
          delivery_date: deliveryDate,
          driver_name: driverName,
          vehicle_reg: vehicleReg,
          recipient_name: recipientName,
          recipient_phone: recipientPhone,
          notes: formNotes,
          items: lines.map((l) => ({
            stock_item_id: l.stock_item_id ? Number(l.stock_item_id) : null,
            description: l.description,
            serial_numbers: l.serial_numbers,
            unit: l.unit,
            qty_ordered: Number(l.qty_ordered || 1),
            qty_delivered: Number(l.qty_delivered || 1),
          })),
        }),
      });
      setCreateOpen(false);
      setFeedback({ type: 'ok', text: `Created delivery note ${res.item.dnote_number}.` });
      await load();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to create delivery note' });
    } finally {
      setSaving(false);
    }
  }

  async function handleStatus(dn: DeliveryNoteRecord, status: DeliveryNoteStatus) {
    setFeedback(null);
    try {
      await apiFetch(`/delivery-notes/${dn.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      setFeedback({ type: 'ok', text: `${dn.dnote_number} marked ${status}.` });
      await load();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to update status' });
    }
  }

  async function handlePreview(dn: DeliveryNoteRecord) {
    setFeedback(null);
    try {
      const token = getAuthToken();
      const res = await fetch(`/api/delivery-notes/${dn.id}/html`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        credentials: 'include',
      });
      if (!res.ok) throw new Error(`Unable to load delivery note (${res.status})`);
      const html = await res.text();
      setPreview({ title: dn.dnote_number, html });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to preview delivery note' });
    }
  }

  async function handleEmail(dn: DeliveryNoteRecord) {
    setFeedback(null);
    try {
      const client = clients.find((c) => c.id === dn.client_id);
      const res = await apiFetch<{ log: { recipient_email: string; delivery_status: string } }>(
        `/delivery-notes/${dn.id}/email`,
        {
          method: 'POST',
          body: JSON.stringify({ recipient_email: client?.email || '' }),
        },
      );
      setFeedback({
        type: 'ok',
        text: `Emailed ${dn.dnote_number} to ${res.log.recipient_email} (${res.log.delivery_status}).`,
      });
      await load();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to email delivery note' });
    }
  }

  async function handleSaveSignature(e: React.FormEvent) {
    e.preventDefault();
    if (!signNote) return;
    setSaving(true);
    setFeedback(null);
    try {
      await apiFetch(`/delivery-notes/${signNote.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          status: 'Signed',
          recipient_name: sigName.trim(),
          recipient_phone: sigPhone.trim(),
          recipient_id_no: sigIdNo.trim(),
          recipient_signature_data: sigData,
        }),
      });
      setSignNote(null);
      setFeedback({ type: 'ok', text: `Signed delivery confirmation saved for ${signNote.dnote_number}.` });
      await load();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to save signature' });
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(dn: DeliveryNoteRecord) {
    setFeedback(null);
    try {
      await apiFetch(`/delivery-notes/${dn.id}`, { method: 'DELETE' });
      setFeedback({ type: 'ok', text: `Deleted delivery note ${dn.dnote_number}.` });
      await load();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to delete delivery note' });
    }
  }

  const filtered = notes.filter((dn) => {
    if (statusFilter !== 'All' && dn.status !== statusFilter) return false;
    const q = search.trim().toLowerCase();
    if (
      q &&
      !`${dn.dnote_number} ${dn.client_name || ''} ${dn.site_name || ''} ${dn.invoice_number || ''} ${dn.driver_name} ${dn.recipient_name}`
        .toLowerCase()
        .includes(q)
    ) {
      return false;
    }
    return true;
  });

  const clientSites = sites.filter((s) => String(s.client_id) === clientId);
  const clientInvoices = invoices.filter((i) => String(i.client_id) === clientId);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[220px]">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search DNote #, client, invoice, driver..."
              className="w-full rounded-lg border border-slate-300 bg-white py-1.5 pl-9 pr-3 text-xs"
            />
          </div>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as 'All' | DeliveryNoteStatus)}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700"
          >
            <option value="All">All Statuses</option>
            <option value="Draft">Draft</option>
            <option value="Dispatched">Dispatched</option>
            <option value="Delivered">Delivered</option>
            <option value="Signed">Signed</option>
            <option value="Cancelled">Cancelled</option>
          </select>
        </div>

        {canCreate && (
          <button
            type="button"
            onClick={openCreate}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap"
          >
            <Plus className="h-3.5 w-3.5" />
            New Delivery Note
          </button>
        )}
      </div>

      {feedback && (
        <div
          className={`rounded-lg border px-3.5 py-2 text-xs font-medium ${
            feedback.type === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-red-200 bg-red-50 text-red-700'
          }`}
        >
          {feedback.text}
        </div>
      )}

      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50/70 font-medium text-slate-500">
              <tr>
                <th className="px-4 py-2.5">DNote #</th>
                <th className="px-4 py-2.5">Client &amp; Site</th>
                <th className="px-4 py-2.5">Reference</th>
                <th className="px-4 py-2.5">Date</th>
                <th className="px-4 py-2.5">Items</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5">Recipient / Driver</th>
                <th className="px-4 py-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading && (
                <tr>
                  <td colSpan={8} className="px-4 py-8 text-center text-slate-500">
                    Loading delivery notes...
                  </td>
                </tr>
              )}
              {!loading && filtered.length === 0 && (
                <tr>
                  <td colSpan={8} className="px-4 py-10 text-center text-slate-500">
                    No delivery notes yet. Create a standalone DNote or generate one directly from an invoice&apos;s Actions menu.
                  </td>
                </tr>
              )}
              {!loading &&
                filtered.map((dn) => (
                  <tr key={dn.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3 font-mono font-semibold text-slate-900 whitespace-nowrap">
                      {dn.dnote_number}
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-semibold text-slate-900">{dn.client_name || '—'}</div>
                      {dn.site_name && <div className="text-[11px] text-slate-500">{dn.site_name}</div>}
                    </td>
                    <td className="px-4 py-3 font-mono text-[11px] text-slate-600 whitespace-nowrap">
                      {dn.invoice_number || dn.quote_number || dn.jobcard_number || 'Standalone'}
                    </td>
                    <td className="px-4 py-3 font-mono text-[11px] text-slate-700 whitespace-nowrap">
                      {dn.delivery_date}
                    </td>
                    <td className="px-4 py-3 font-mono text-slate-700 whitespace-nowrap">
                      {dn.items.length} item{dn.items.length === 1 ? '' : 's'}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium ${STATUS_BADGE[dn.status]}`}>
                        {dn.status}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-[11px] text-slate-600">
                      <div>{dn.recipient_name || '—'}</div>
                      {(dn.driver_name || dn.vehicle_reg) && (
                        <div className="text-slate-400">
                          {[dn.driver_name, dn.vehicle_reg].filter(Boolean).join(' · ')}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void handlePreview(dn)}
                          className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                          title="Preview / Print"
                        >
                          <Printer className="h-3 w-3" />
                          Print
                        </button>
                        {canCreate && dn.status === 'Draft' && (
                          <button
                            type="button"
                            onClick={() => void handleStatus(dn, 'Dispatched')}
                            className="inline-flex items-center gap-1 rounded border border-blue-200 bg-blue-50 px-2 py-1 text-[11px] font-medium text-blue-700 hover:bg-blue-100"
                          >
                            <Truck className="h-3 w-3" />
                            Dispatch
                          </button>
                        )}
                        {canCreate && (dn.status === 'Dispatched' || dn.status === 'Draft' || dn.status === 'Delivered') && (
                          <button
                            type="button"
                            onClick={() => {
                              setSignNote(dn);
                              setSigName(dn.recipient_name || '');
                              setSigPhone(dn.recipient_phone || '');
                              setSigIdNo(dn.recipient_id_no || '');
                              setSigData(dn.recipient_signature_data || null);
                            }}
                            className="inline-flex items-center gap-1 rounded border border-emerald-200 bg-emerald-50 px-2 py-1 text-[11px] font-medium text-emerald-700 hover:bg-emerald-100"
                          >
                            <PenTool className="h-3 w-3" />
                            Sign
                          </button>
                        )}
                        {canEmail && (
                          <button
                            type="button"
                            onClick={() => void handleEmail(dn)}
                            className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                            title="Email Delivery Note"
                          >
                            <Mail className="h-3 w-3" />
                          </button>
                        )}
                        {isAdmin && (
                          <button
                            type="button"
                            onClick={() => void handleDelete(dn)}
                            className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600"
                            title="Delete Delivery Note"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Create Delivery Note Modal */}
      {createOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            onSubmit={handleCreate}
            className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-xl border border-slate-200 bg-white p-5 space-y-4 shadow-xl text-xs"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="font-display text-sm font-semibold text-slate-900">New Delivery Note (DNote)</h3>
              <button type="button" onClick={() => setCreateOpen(false)} className="text-slate-400 hover:text-slate-700">
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block font-medium text-slate-700">Client *</label>
                <select
                  required
                  value={clientId}
                  onChange={(e) => {
                    setClientId(e.target.value);
                    const fs = sites.find((s) => String(s.client_id) === e.target.value);
                    setSiteId(fs ? String(fs.id) : '');
                    setInvoiceId('');
                  }}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2"
                >
                  <option value="">Select client...</option>
                  {clients.map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block font-medium text-slate-700">Site / Branch</label>
                <select value={siteId} onChange={(e) => setSiteId(e.target.value)} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2">
                  <option value="">No specific site</option>
                  {clientSites.map((s) => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block font-medium text-slate-700">Linked Invoice (optional)</label>
                <select value={invoiceId} onChange={(e) => setInvoiceId(e.target.value)} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2">
                  <option value="">Standalone DNote</option>
                  {clientInvoices.map((inv) => (
                    <option key={inv.id} value={inv.id}>{inv.invoice_number} — {inv.title}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block font-medium text-slate-700">Delivery Date</label>
                <input type="date" required value={deliveryDate} onChange={(e) => setDeliveryDate(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2" />
              </div>
              <input placeholder="Driver / Courier Name" value={driverName} onChange={(e) => setDriverName(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2" />
              <input placeholder="Vehicle Registration" value={vehicleReg} onChange={(e) => setVehicleReg(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 font-mono" />
              <input placeholder="Recipient Name" value={recipientName} onChange={(e) => setRecipientName(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2" />
              <input placeholder="Recipient Phone" value={recipientPhone} onChange={(e) => setRecipientPhone(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2" />
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className="font-semibold text-slate-800">Delivered Items</label>
                <button
                  type="button"
                  onClick={() =>
                    setLines((prev) => [
                      ...prev,
                      { stock_item_id: '', description: '', serial_numbers: '', unit: 'unit', qty_ordered: '1', qty_delivered: '1' },
                    ])
                  }
                  className="inline-flex items-center gap-1 rounded border border-slate-300 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                >
                  <Plus className="h-3 w-3" /> Add Line
                </button>
              </div>
              {lines.map((line, idx) => (
                <div key={idx} className="grid grid-cols-12 gap-2 rounded-lg border border-slate-200 bg-slate-50/70 p-2.5">
                  <select
                    value={line.stock_item_id}
                    onChange={(e) => {
                      const sku = stockItems.find((s) => String(s.id) === e.target.value);
                      setLines((prev) =>
                        prev.map((row, i) =>
                          i === idx
                            ? {
                                ...row,
                                stock_item_id: e.target.value,
                                description: sku ? `${sku.sku} — ${sku.name}` : row.description,
                                unit: sku?.unit || row.unit,
                              }
                            : row,
                        ),
                      );
                    }}
                    className="col-span-12 rounded border border-slate-300 bg-white px-2 py-1.5 sm:col-span-4"
                  >
                    <option value="">Stock SKU (optional)</option>
                    {stockItems.map((s) => (
                      <option key={s.id} value={s.id}>{s.sku} — {s.name}</option>
                    ))}
                  </select>
                  <input
                    required
                    placeholder="Item description *"
                    value={line.description}
                    onChange={(e) =>
                      setLines((prev) => prev.map((row, i) => (i === idx ? { ...row, description: e.target.value } : row)))
                    }
                    className="col-span-12 rounded border border-slate-300 bg-white px-2 py-1.5 sm:col-span-5"
                  />
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    placeholder="Qty"
                    value={line.qty_delivered}
                    onChange={(e) =>
                      setLines((prev) =>
                        prev.map((row, i) =>
                          i === idx ? { ...row, qty_delivered: e.target.value, qty_ordered: e.target.value } : row,
                        ),
                      )
                    }
                    className="col-span-5 rounded border border-slate-300 bg-white px-2 py-1.5 font-mono sm:col-span-2"
                  />
                  <button
                    type="button"
                    disabled={lines.length === 1}
                    onClick={() => setLines((prev) => prev.filter((_, i) => i !== idx))}
                    className="col-span-2 flex items-center justify-center rounded border border-slate-200 bg-white text-slate-400 hover:text-red-600 disabled:opacity-40 sm:col-span-1"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                  <input
                    placeholder="Serial numbers (optional, comma-separated)"
                    value={line.serial_numbers}
                    onChange={(e) =>
                      setLines((prev) => prev.map((row, i) => (i === idx ? { ...row, serial_numbers: e.target.value } : row)))
                    }
                    className="col-span-12 rounded border border-slate-300 bg-white px-2 py-1.5 font-mono text-[11px]"
                  />
                </div>
              ))}
            </div>

            <textarea
              rows={2}
              placeholder="Delivery instructions or notes..."
              value={formNotes}
              onChange={(e) => setFormNotes(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2"
            />

            <div className="flex justify-end gap-2 border-t border-slate-200 pt-3">
              <button type="button" onClick={() => setCreateOpen(false)} className="rounded-lg border border-slate-300 px-3.5 py-2 font-medium text-slate-700">
                Cancel
              </button>
              <button type="submit" disabled={saving} className="rounded-lg bg-blue-700 px-4 py-2 font-medium text-white hover:bg-blue-800 disabled:opacity-50">
                {saving ? 'Creating...' : 'Create Delivery Note'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Sign & Confirm Delivery Modal */}
      {signNote && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            onSubmit={handleSaveSignature}
            className="w-full max-w-lg rounded-xl border border-slate-200 bg-white p-5 space-y-3 shadow-xl text-xs"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="font-display text-sm font-semibold text-slate-900">
                Confirm Receipt &amp; Sign — {signNote.dnote_number}
              </h3>
              <button type="button" onClick={() => setSignNote(null)} className="text-slate-400 hover:text-slate-700">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <input required placeholder="Recipient Full Name *" value={sigName} onChange={(e) => setSigName(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 sm:col-span-2" />
              <input placeholder="Phone Number" value={sigPhone} onChange={(e) => setSigPhone(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2" />
              <input placeholder="ID / Staff Badge #" value={sigIdNo} onChange={(e) => setSigIdNo(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2" />
            </div>
            <div>
              <label className="mb-1 block font-medium text-slate-700">Recipient Signature</label>
              <SignaturePad value={sigData} onChange={setSigData} />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setSignNote(null)} className="rounded-lg border border-slate-300 px-3.5 py-2 font-medium text-slate-700">
                Cancel
              </button>
              <button type="submit" disabled={saving || !sigData} className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-4 py-2 font-medium text-white hover:bg-emerald-800 disabled:opacity-50">
                <CheckCircle2 className="h-3.5 w-3.5" />
                {saving ? 'Saving...' : 'Save Signed DNote'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Printable Preview Modal (no window.open) */}
      {preview && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 p-4">
          <div className="flex w-full max-w-4xl flex-col rounded-xl border border-slate-200 bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3">
              <h3 className="font-display text-sm font-semibold text-slate-900">
                Delivery Note Preview — {preview.title}
              </h3>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => iframeRef.current?.contentWindow?.print()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-800"
                >
                  <Printer className="h-3.5 w-3.5" />
                  Print / Save PDF
                </button>
                <button
                  type="button"
                  onClick={() => setPreview(null)}
                  className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <div className="p-4">
              <iframe
                ref={iframeRef}
                title={`DNote Preview ${preview.title}`}
                srcDoc={preview.html}
                sandbox="allow-same-origin allow-modals"
                className="h-[70vh] w-full rounded-lg border border-slate-200 bg-white"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
