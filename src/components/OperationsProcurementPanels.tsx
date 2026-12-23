import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Barcode,
  Building2,
  Mail,
  PackageCheck,
  Plus,
  Printer,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import { apiFetch, formatCurrency, formatTimestamp, getAuthToken } from '../lib/api.ts';
import type {
  AssetRecord,
  ClientRecord,
  PurchaseOrderRecord,
  RmaClaimRecord,
  RmaStatus,
  StockItemRecord,
  StockSerialStatus,
  StockSerialUnitRecord,
  SupplierRecord,
  UserAccount,
} from '../../shared/types.ts';

interface CommonProps {
  user: UserAccount;
  stockItems: StockItemRecord[];
  onRefreshAll: () => Promise<void>;
}

const PO_BADGE: Record<string, string> = {
  Draft: 'bg-slate-100 text-slate-700',
  Sent: 'bg-blue-50 text-blue-700',
  'Partially Received': 'bg-amber-50 text-amber-800',
  Received: 'bg-emerald-50 text-emerald-700',
  Cancelled: 'bg-red-50 text-red-700',
};

const SERIAL_BADGE: Record<StockSerialStatus, string> = {
  'In Stock': 'bg-emerald-50 text-emerald-700',
  Reserved: 'bg-blue-50 text-blue-700',
  Issued: 'bg-slate-100 text-slate-700',
  'RMA / Defective': 'bg-red-50 text-red-700',
  Returned: 'bg-amber-50 text-amber-800',
  Decommissioned: 'bg-slate-200 text-slate-600',
};

const RMA_BADGE: Record<RmaStatus, string> = {
  Logged: 'bg-slate-100 text-slate-700',
  'Sent to Vendor': 'bg-blue-50 text-blue-700',
  'Under Repair': 'bg-amber-50 text-amber-800',
  'Replacement Issued': 'bg-indigo-50 text-indigo-700',
  'Returned to Client': 'bg-emerald-50 text-emerald-700',
  Closed: 'bg-emerald-100 text-emerald-800',
  Rejected: 'bg-red-50 text-red-700',
};

// ── 1. Suppliers Directory Panel ────────────────────────────────────────────
export const SuppliersPanel: React.FC<{ user: UserAccount; onRefreshAll: () => Promise<void> }> = ({
  user,
  onRefreshAll,
}) => {
  const [suppliers, setSuppliers] = useState<SupplierRecord[]>([]);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<SupplierRecord | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({
    name: '',
    contact_person: '',
    email: '',
    phone: '',
    address: '',
    tax_id: '',
    payment_terms: 'Net 30',
    lead_time_days: '7',
    notes: '',
  });
  const canManage = user.role === 'Admin' || user.role === 'Dispatcher';

  const load = useCallback(async () => {
    const res = await apiFetch<{ items: SupplierRecord[] }>('/suppliers');
    setSuppliers(res.items);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  function openNew() {
    setEditing(null);
    setForm({
      name: '',
      contact_person: '',
      email: '',
      phone: '',
      address: '',
      tax_id: '',
      payment_terms: 'Net 30',
      lead_time_days: '7',
      notes: '',
    });
    setModalOpen(true);
  }

  function openEdit(s: SupplierRecord) {
    setEditing(s);
    setForm({
      name: s.name,
      contact_person: s.contact_person,
      email: s.email,
      phone: s.phone,
      address: s.address,
      tax_id: s.tax_id,
      payment_terms: s.payment_terms,
      lead_time_days: String(s.lead_time_days),
      notes: s.notes,
    });
    setModalOpen(true);
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await apiFetch(editing ? `/suppliers/${editing.id}` : '/suppliers', {
        method: editing ? 'PATCH' : 'POST',
        body: JSON.stringify({ ...form, lead_time_days: Number(form.lead_time_days || 7) }),
      });
      setModalOpen(false);
      await load();
      await onRefreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save supplier');
    }
  }

  async function handleDelete(id: number) {
    try {
      await apiFetch(`/suppliers/${id}`, { method: 'DELETE' });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete supplier');
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-semibold text-slate-700">
          <Building2 className="h-4 w-4 text-slate-400" />
          Approved Vendors &amp; Distributors ({suppliers.length})
        </div>
        {canManage && (
          <button
            type="button"
            onClick={openNew}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-800"
          >
            <Plus className="h-3.5 w-3.5" />
            Add Supplier
          </button>
        )}
      </div>

      {error && <div className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">{error}</div>}

      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-2.5">Code</th>
                <th className="px-4 py-2.5">Supplier</th>
                <th className="px-4 py-2.5">Contact</th>
                <th className="px-4 py-2.5">Terms / Lead</th>
                <th className="px-4 py-2.5">POs</th>
                <th className="px-4 py-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {suppliers.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                    No suppliers registered yet. Add vendors to issue Purchase Orders and track RMAs.
                  </td>
                </tr>
              )}
              {suppliers.map((s) => (
                <tr key={s.id} className="hover:bg-slate-50">
                  <td className="px-4 py-2.5 font-mono text-[11px] text-slate-600">{s.supplier_code}</td>
                  <td className="px-4 py-2.5">
                    <div className="font-semibold text-slate-900">{s.name}</div>
                    {s.tax_id && <div className="text-[11px] text-slate-500">PIN: {s.tax_id}</div>}
                  </td>
                  <td className="px-4 py-2.5 text-slate-700">
                    <div>{s.contact_person || '—'}</div>
                    <div className="text-[11px] text-slate-500">
                      {[s.email, s.phone].filter(Boolean).join(' · ') || '—'}
                    </div>
                  </td>
                  <td className="px-4 py-2.5 text-slate-700">
                    {s.payment_terms} · {s.lead_time_days}d lead
                  </td>
                  <td className="px-4 py-2.5 font-mono text-slate-700">{s.po_count ?? 0}</td>
                  <td className="px-4 py-2.5 text-right whitespace-nowrap">
                    {canManage && (
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => openEdit(s)}
                          className="rounded border border-slate-300 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                        >
                          Edit
                        </button>
                        {user.role === 'Admin' && (
                          <button
                            type="button"
                            onClick={() => void handleDelete(s.id)}
                            className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600"
                            title="Delete supplier"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            onSubmit={handleSave}
            className="w-full max-w-lg rounded-xl border border-slate-200 bg-white p-5 space-y-3 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display text-sm font-semibold text-slate-900">
                {editing ? 'Edit Supplier' : 'New Supplier'}
              </h3>
              <button type="button" onClick={() => setModalOpen(false)} className="text-slate-400 hover:text-slate-700">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <input required placeholder="Vendor / Distributor Name *" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-xs sm:col-span-2" />
              <input placeholder="Contact Person" value={form.contact_person} onChange={(e) => setForm({ ...form, contact_person: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-xs" />
              <input type="email" placeholder="Orders Email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-xs" />
              <input placeholder="Phone" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-xs" />
              <input placeholder="Tax ID / KRA PIN" value={form.tax_id} onChange={(e) => setForm({ ...form, tax_id: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-xs" />
              <input placeholder="Payment Terms (e.g. Net 30)" value={form.payment_terms} onChange={(e) => setForm({ ...form, payment_terms: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-xs" />
              <input type="number" min="0" placeholder="Lead Time (days)" value={form.lead_time_days} onChange={(e) => setForm({ ...form, lead_time_days: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-xs" />
              <input placeholder="Address" value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-xs sm:col-span-2" />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setModalOpen(false)} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700">
                Cancel
              </button>
              <button type="submit" className="rounded-lg bg-blue-700 px-4 py-1.5 text-xs font-medium text-white hover:bg-blue-800">
                Save Supplier
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};

// ── 2. Purchase Orders & Goods Received Notes (GRN) Panel ───────────────────
export const PurchaseOrdersPanel: React.FC<CommonProps> = ({ user, stockItems, onRefreshAll }) => {
  const [pos, setPos] = useState<PurchaseOrderRecord[]>([]);
  const [suppliers, setSuppliers] = useState<SupplierRecord[]>([]);
  const [newPoOpen, setNewPoOpen] = useState(false);
  const [grnPo, setGrnPo] = useState<PurchaseOrderRecord | null>(null);
  const [grnQtys, setGrnQtys] = useState<Record<number, string>>({});
  const [grnSerials, setGrnSerials] = useState<Record<number, string>>({});
  const [grnDeliveryRef, setGrnDeliveryRef] = useState('');
  const [poPreview, setPoPreview] = useState<{ title: string; html: string } | null>(null);
  const poIframeRef = useRef<HTMLIFrameElement | null>(null);
  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [poForm, setPoForm] = useState({
    supplier_id: '',
    supplier_name: '',
    expected_date: '',
    notes: '',
    stock_item_id: '',
    description: '',
    qty_ordered: '5',
    unit_cost: '0',
  });

  const canManage = user.role === 'Admin' || user.role === 'Dispatcher';

  const load = useCallback(async () => {
    const [poRes, supRes] = await Promise.all([
      apiFetch<{ items: PurchaseOrderRecord[] }>('/purchase-orders'),
      apiFetch<{ items: SupplierRecord[] }>('/suppliers'),
    ]);
    setPos(poRes.items);
    setSuppliers(supRes.items);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleCreatePo(e: React.FormEvent) {
    e.preventDefault();
    setMsg(null);
    const chosenSku = stockItems.find((s) => String(s.id) === poForm.stock_item_id);
    try {
      await apiFetch('/purchase-orders', {
        method: 'POST',
        body: JSON.stringify({
          supplier_id: poForm.supplier_id ? Number(poForm.supplier_id) : null,
          supplier_name: poForm.supplier_name,
          expected_date: poForm.expected_date,
          notes: poForm.notes,
          items: [
            {
              stock_item_id: chosenSku ? chosenSku.id : null,
              description: poForm.description || (chosenSku ? `${chosenSku.sku} — ${chosenSku.name}` : ''),
              qty_ordered: Number(poForm.qty_ordered || 1),
              unit_cost: Number(poForm.unit_cost || chosenSku?.unit_cost || 0),
            },
          ],
        }),
      });
      setNewPoOpen(false);
      await load();
      await onRefreshAll();
      setMsg({ type: 'ok', text: 'Purchase order created.' });
    } catch (err) {
      setMsg({ type: 'err', text: err instanceof Error ? err.message : 'Unable to create PO' });
    }
  }

  async function handleEmailPo(po: PurchaseOrderRecord) {
    setMsg(null);
    try {
      const res = await apiFetch<{ log: { delivery_status: string; recipient_email: string } }>(
        `/purchase-orders/${po.id}/email`,
        {
          method: 'POST',
          body: JSON.stringify({ recipient_email: po.supplier_email || '' }),
        },
      );
      await load();
      setMsg({
        type: 'ok',
        text: `PO ${po.po_number} emailed to ${res.log.recipient_email} (${res.log.delivery_status}).`,
      });
    } catch (err) {
      setMsg({ type: 'err', text: err instanceof Error ? err.message : 'Unable to email PO' });
    }
  }

  async function handlePrintPo(po: PurchaseOrderRecord) {
    setMsg(null);
    try {
      const token = getAuthToken();
      const res = await fetch(`/api/purchase-orders/${po.id}/html`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        credentials: 'include',
      });
      if (!res.ok) {
        throw new Error(`Unable to load printable PO (${res.status})`);
      }
      const html = await res.text();
      setPoPreview({ title: po.po_number, html });
    } catch (err) {
      setMsg({ type: 'err', text: err instanceof Error ? err.message : 'Unable to load PO preview' });
    }
  }

  function openGrn(po: PurchaseOrderRecord) {
    const q: Record<number, string> = {};
    const s: Record<number, string> = {};
    for (const item of po.items) {
      const rem = Math.max(0, Number(item.qty_ordered) - Number(item.qty_received));
      q[item.id] = String(rem);
      s[item.id] = '';
    }
    setGrnQtys(q);
    setGrnSerials(s);
    setGrnDeliveryRef('');
    setGrnPo(po);
  }

  async function handleSubmitGrn(e: React.FormEvent) {
    e.preventDefault();
    if (!grnPo) return;
    setMsg(null);
    const items = grnPo.items
      .map((item) => ({
        po_item_id: item.id,
        qty_received: Number(grnQtys[item.id] || 0),
        serial_numbers: grnSerials[item.id] || '',
      }))
      .filter((i) => i.qty_received > 0);
    try {
      const res = await apiFetch<{ grnNumber: string; nextPoStatus: string; serialsAdded: number }>(
        `/purchase-orders/${grnPo.id}/grn`,
        {
          method: 'POST',
          body: JSON.stringify({ delivery_note_ref: grnDeliveryRef, items }),
        },
      );
      setGrnPo(null);
      await load();
      await onRefreshAll();
      setMsg({
        type: 'ok',
        text: `Recorded ${res.grnNumber} (${res.nextPoStatus}${res.serialsAdded ? `, ${res.serialsAdded} serials added` : ''}).`,
      });
    } catch (err) {
      setMsg({ type: 'err', text: err instanceof Error ? err.message : 'Unable to receive goods' });
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-semibold text-slate-700">
          <PackageCheck className="h-4 w-4 text-slate-400" />
          Purchase Orders &amp; Goods Received Notes ({pos.length})
        </div>
        {canManage && (
          <button
            type="button"
            onClick={() => setNewPoOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-800"
          >
            <Plus className="h-3.5 w-3.5" />
            New Purchase Order
          </button>
        )}
      </div>

      {msg && (
        <div
          className={`rounded-lg border px-3 py-2 text-xs ${
            msg.type === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-red-200 bg-red-50 text-red-700'
          }`}
        >
          {msg.text}
        </div>
      )}

      <div className="space-y-3">
        {pos.length === 0 && (
          <div className="rounded-xl border border-dashed border-slate-200 bg-white p-8 text-center text-xs text-slate-500">
            No purchase orders yet. Create one here or convert a Restock Draft directly into a PO.
          </div>
        )}
        {pos.map((po) => (
          <div key={po.id} className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-sm font-semibold text-slate-900">{po.po_number}</span>
                  <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${PO_BADGE[po.status] || 'bg-slate-100 text-slate-700'}`}>
                    {po.status}
                  </span>
                </div>
                <div className="mt-1 text-xs text-slate-600">
                  Supplier: <strong className="text-slate-900">{po.supplier_name}</strong>
                  {po.expected_date ? ` · Expected ${po.expected_date}` : ''}
                  {po.emailed_at ? ` · Emailed ${formatTimestamp(po.emailed_at)}` : ''}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-sm font-semibold text-slate-900 tabular-nums">
                  {formatCurrency(po.total_amount)}
                </span>
                <button
                  type="button"
                  onClick={() => handlePrintPo(po)}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                >
                  <Printer className="h-3 w-3" />
                  Print
                </button>
                {canManage && (
                  <>
                    <button
                      type="button"
                      onClick={() => void handleEmailPo(po)}
                      className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1 text-[11px] font-medium text-blue-700 hover:bg-blue-100"
                    >
                      <Mail className="h-3 w-3" />
                      Email PO
                    </button>
                    {po.status !== 'Received' && po.status !== 'Cancelled' && (
                      <button
                        type="button"
                        onClick={() => openGrn(po)}
                        className="inline-flex items-center gap-1 rounded-lg bg-emerald-700 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-emerald-800"
                      >
                        <PackageCheck className="h-3 w-3" />
                        Receive Goods (GRN)
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>

            <div className="overflow-x-auto rounded-lg border border-slate-100">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-[10px] font-semibold uppercase text-slate-500">
                  <tr>
                    <th className="px-3 py-2">Item</th>
                    <th className="px-3 py-2 text-right">Ordered</th>
                    <th className="px-3 py-2 text-right">Received</th>
                    <th className="px-3 py-2 text-right">Unit Cost</th>
                    <th className="px-3 py-2 text-right">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {po.items.map((it) => (
                    <tr key={it.id}>
                      <td className="px-3 py-1.5 text-slate-800">{it.description}</td>
                      <td className="px-3 py-1.5 text-right font-mono tabular-nums">{it.qty_ordered}</td>
                      <td className="px-3 py-1.5 text-right font-mono tabular-nums text-emerald-700">{it.qty_received}</td>
                      <td className="px-3 py-1.5 text-right font-mono tabular-nums">{formatCurrency(it.unit_cost)}</td>
                      <td className="px-3 py-1.5 text-right font-mono tabular-nums font-medium">{formatCurrency(it.line_total)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {po.grns && po.grns.length > 0 && (
              <div className="flex flex-wrap gap-2 text-[11px] text-slate-600">
                <span className="font-semibold text-slate-700">GRNs:</span>
                {po.grns.map((g) => (
                  <span key={g.id} className="rounded border border-emerald-200 bg-emerald-50 px-2 py-0.5 font-mono text-emerald-800">
                    {g.grn_number} ({g.received_date})
                  </span>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>

      {newPoOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form onSubmit={handleCreatePo} className="w-full max-w-lg rounded-xl border border-slate-200 bg-white p-5 space-y-3 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-sm font-semibold text-slate-900">New Purchase Order</h3>
              <button type="button" onClick={() => setNewPoOpen(false)} className="text-slate-400 hover:text-slate-700">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <select value={poForm.supplier_id} onChange={(e) => setPoForm({ ...poForm, supplier_id: e.target.value })} className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs sm:col-span-2">
                <option value="">Select supplier (or enter name below)</option>
                {suppliers.map((s) => (
                  <option key={s.id} value={s.id}>{s.name} ({s.supplier_code})</option>
                ))}
              </select>
              {!poForm.supplier_id && (
                <input placeholder="Supplier Name" value={poForm.supplier_name} onChange={(e) => setPoForm({ ...poForm, supplier_name: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-xs sm:col-span-2" />
              )}
              <select value={poForm.stock_item_id} onChange={(e) => {
                const item = stockItems.find((s) => String(s.id) === e.target.value);
                setPoForm({
                  ...poForm,
                  stock_item_id: e.target.value,
                  description: item ? `${item.sku} — ${item.name}` : poForm.description,
                  unit_cost: item ? String(item.unit_cost) : poForm.unit_cost,
                });
              }} className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs sm:col-span-2">
                <option value="">Link stock SKU (optional)</option>
                {stockItems.map((s) => (
                  <option key={s.id} value={s.id}>{s.sku} — {s.name}</option>
                ))}
              </select>
              <input required placeholder="Line Item Description" value={poForm.description} onChange={(e) => setPoForm({ ...poForm, description: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-xs sm:col-span-2" />
              <input type="number" min="1" placeholder="Qty Ordered" value={poForm.qty_ordered} onChange={(e) => setPoForm({ ...poForm, qty_ordered: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-xs" />
              <input type="number" min="0" step="0.01" placeholder="Unit Cost" value={poForm.unit_cost} onChange={(e) => setPoForm({ ...poForm, unit_cost: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-xs" />
              <input type="date" value={poForm.expected_date} onChange={(e) => setPoForm({ ...poForm, expected_date: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-xs sm:col-span-2" />
              <textarea rows={2} placeholder="Notes / Delivery instructions" value={poForm.notes} onChange={(e) => setPoForm({ ...poForm, notes: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-xs sm:col-span-2" />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setNewPoOpen(false)} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700">Cancel</button>
              <button type="submit" className="rounded-lg bg-blue-700 px-4 py-1.5 text-xs font-medium text-white hover:bg-blue-800">Create PO</button>
            </div>
          </form>
        </div>
      )}

      {grnPo && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form onSubmit={handleSubmitGrn} className="w-full max-w-2xl rounded-xl border border-slate-200 bg-white p-5 space-y-3 shadow-xl max-h-[85vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-sm font-semibold text-slate-900">
                Receive Goods (GRN) — {grnPo.po_number}
              </h3>
              <button type="button" onClick={() => setGrnPo(null)} className="text-slate-400 hover:text-slate-700">
                <X className="h-4 w-4" />
              </button>
            </div>
            <input
              placeholder="Supplier Delivery Note / Waybill Ref"
              value={grnDeliveryRef}
              onChange={(e) => setGrnDeliveryRef(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
            />
            <div className="space-y-3">
              {grnPo.items.map((item) => {
                const remaining = Math.max(0, Number(item.qty_ordered) - Number(item.qty_received));
                return (
                  <div key={item.id} className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-slate-900">{item.description}</span>
                      <span className="font-mono text-slate-500">Remaining: {remaining}</span>
                    </div>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                      <input
                        type="number"
                        min="0"
                        value={grnQtys[item.id] ?? '0'}
                        onChange={(e) => setGrnQtys({ ...grnQtys, [item.id]: e.target.value })}
                        placeholder="Qty Received"
                        className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                      />
                      <input
                        value={grnSerials[item.id] ?? ''}
                        onChange={(e) => setGrnSerials({ ...grnSerials, [item.id]: e.target.value })}
                        placeholder="Optional serials (comma or space separated)"
                        className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs sm:col-span-2"
                      />
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setGrnPo(null)} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700">Cancel</button>
              <button type="submit" className="rounded-lg bg-emerald-700 px-4 py-1.5 text-xs font-medium text-white hover:bg-emerald-800">Record GRN &amp; Update Stock</button>
            </div>
          </form>
        </div>
      )}

      {poPreview && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 p-4">
          <div className="flex w-full max-w-4xl flex-col rounded-xl border border-slate-200 bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3">
              <h3 className="font-display text-sm font-semibold text-slate-900">
                Purchase Order Preview — {poPreview.title}
              </h3>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => poIframeRef.current?.contentWindow?.print()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-800"
                >
                  <Printer className="h-3.5 w-3.5" />
                  Print / Save PDF
                </button>
                <button
                  type="button"
                  onClick={() => setPoPreview(null)}
                  className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                  aria-label="Close preview"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <div className="p-4">
              <iframe
                ref={poIframeRef}
                title={`PO Preview ${poPreview.title}`}
                srcDoc={poPreview.html}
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

// ── 3. Warehouse Serial Number Tracking Panel ───────────────────────────────
export const SerialUnitsPanel: React.FC<CommonProps> = ({ user, stockItems, onRefreshAll }) => {
  const [units, setUnits] = useState<StockSerialUnitRecord[]>([]);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [modalOpen, setModalOpen] = useState(false);
  const [form, setForm] = useState({
    stock_item_id: '',
    serial_numbers: '',
    mac_address: '',
    warranty_expiry: '',
    increment_qty_on_hand: false,
  });
  const [feedback, setFeedback] = useState<string | null>(null);
  const canManage = user.role === 'Admin' || user.role === 'Dispatcher';

  const load = useCallback(async () => {
    const qs = new URLSearchParams();
    if (search.trim()) qs.set('search', search.trim());
    if (statusFilter !== 'all') qs.set('status', statusFilter);
    const res = await apiFetch<{ items: StockSerialUnitRecord[] }>(`/stock/serials?${qs.toString()}`);
    setUnits(res.items);
  }, [search, statusFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleRegister(e: React.FormEvent) {
    e.preventDefault();
    if (!form.stock_item_id) return;
    const res = await apiFetch<{ added: number; duplicates: string[] }>(
      `/stock/${form.stock_item_id}/serials`,
      {
        method: 'POST',
        body: JSON.stringify(form),
      },
    );
    setModalOpen(false);
    setForm((p) => ({ ...p, serial_numbers: '', mac_address: '' }));
    setFeedback(
      `Registered ${res.added} serial unit(s)${res.duplicates.length ? ` (${res.duplicates.length} duplicate skipped)` : ''}.`,
    );
    await load();
    if (form.increment_qty_on_hand) await onRefreshAll();
  }

  async function handleStatusChange(serialId: number, status: StockSerialStatus) {
    await apiFetch(`/stock/serials/${serialId}`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
    await load();
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 mr-2">
            <Barcode className="h-4 w-4 text-slate-400" />
            Serialized Warehouse Units ({units.length})
          </div>
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search serial, MAC, SKU, client..."
            className="w-56 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
          />
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
          >
            <option value="all">All Statuses</option>
            {(['In Stock', 'Reserved', 'Issued', 'RMA / Defective', 'Returned', 'Decommissioned'] as StockSerialStatus[]).map((st) => (
              <option key={st} value={st}>{st}</option>
            ))}
          </select>
        </div>
        {canManage && (
          <button
            type="button"
            onClick={() => setModalOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-800"
          >
            <Plus className="h-3.5 w-3.5" />
            Register Serials
          </button>
        )}
      </div>

      {feedback && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
          {feedback}
        </div>
      )}

      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-2.5">Serial Number</th>
                <th className="px-4 py-2.5">SKU / Item</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5">Source PO / Supplier</th>
                <th className="px-4 py-2.5">Warranty</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {units.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-4 py-8 text-center text-slate-500">
                    No serialized units registered yet. Add serial numbers directly or receive them via a GRN.
                  </td>
                </tr>
              )}
              {units.map((u) => (
                <tr key={u.id} className="hover:bg-slate-50">
                  <td className="px-4 py-2.5">
                    <div className="font-mono font-semibold text-slate-900">{u.serial_number}</div>
                    {u.mac_address && <div className="font-mono text-[10px] text-slate-500">MAC: {u.mac_address}</div>}
                  </td>
                  <td className="px-4 py-2.5">
                    <div className="font-medium text-slate-800">{u.item_name}</div>
                    <div className="font-mono text-[10px] text-slate-500">{u.sku}</div>
                  </td>
                  <td className="px-4 py-2.5">
                    <select
                      value={u.status}
                      onChange={(e) => void handleStatusChange(u.id, e.target.value as StockSerialStatus)}
                      className={`rounded-full border-0 px-2.5 py-0.5 text-[11px] font-medium ${SERIAL_BADGE[u.status]}`}
                    >
                      {(['In Stock', 'Reserved', 'Issued', 'RMA / Defective', 'Returned', 'Decommissioned'] as StockSerialStatus[]).map((st) => (
                        <option key={st} value={st}>{st}</option>
                      ))}
                    </select>
                  </td>
                  <td className="px-4 py-2.5 text-slate-600">
                    {u.po_number || 'Manual'} {u.supplier_name ? `· ${u.supplier_name}` : ''}
                  </td>
                  <td className="px-4 py-2.5 font-mono text-[11px] text-slate-600">
                    {u.warranty_expiry || '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form onSubmit={handleRegister} className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-5 space-y-3 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-sm font-semibold text-slate-900">Register Serialized Units</h3>
              <button type="button" onClick={() => setModalOpen(false)} className="text-slate-400 hover:text-slate-700"><X className="h-4 w-4" /></button>
            </div>
            <select required value={form.stock_item_id} onChange={(e) => setForm({ ...form, stock_item_id: e.target.value })} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs">
              <option value="">Select Stock SKU *</option>
              {stockItems.map((s) => (
                <option key={s.id} value={s.id}>{s.sku} — {s.name}</option>
              ))}
            </select>
            <textarea
              required
              rows={4}
              placeholder="Paste one serial number per line (or comma-separated)"
              value={form.serial_numbers}
              onChange={(e) => setForm({ ...form, serial_numbers: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs"
            />
            <div className="grid grid-cols-2 gap-2">
              <input placeholder="MAC (single unit)" value={form.mac_address} onChange={(e) => setForm({ ...form, mac_address: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs" />
              <input type="date" value={form.warranty_expiry} onChange={(e) => setForm({ ...form, warranty_expiry: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-xs" />
            </div>
            <label className="flex items-center gap-2 text-xs text-slate-700">
              <input type="checkbox" checked={form.increment_qty_on_hand} onChange={(e) => setForm({ ...form, increment_qty_on_hand: e.target.checked })} />
              Also increment stock Qty on Hand for added units
            </label>
            <div className="flex justify-end gap-2 pt-1">
              <button type="button" onClick={() => setModalOpen(false)} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700">Cancel</button>
              <button type="submit" className="rounded-lg bg-blue-700 px-4 py-1.5 text-xs font-medium text-white hover:bg-blue-800">Register Units</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};

// ── 4. RMA / Warranty Claims Tracking Panel ─────────────────────────────────
export const RmaClaimsPanel: React.FC<{
  user: UserAccount;
  clients: ClientRecord[];
  assets: AssetRecord[];
  stockItems: StockItemRecord[];
}> = ({ clients, assets, stockItems }) => {
  const [claims, setClaims] = useState<RmaClaimRecord[]>([]);
  const [suppliers, setSuppliers] = useState<SupplierRecord[]>([]);
  const [modalOpen, setModalOpen] = useState(false);
  const [form, setForm] = useState({
    client_id: '',
    asset_id: '',
    stock_item_id: '',
    supplier_id: '',
    vendor_rma_ref: '',
    serial_number: '',
    loaner_serial_number: '',
    warranty_status: 'Under Warranty',
    expected_return_date: '',
    issue_description: '',
  });

  const load = useCallback(async () => {
    const [rmaRes, supRes] = await Promise.all([
      apiFetch<{ items: RmaClaimRecord[] }>('/rma'),
      apiFetch<{ items: SupplierRecord[] }>('/suppliers'),
    ]);
    setClaims(rmaRes.items);
    setSuppliers(supRes.items);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    await apiFetch('/rma', {
      method: 'POST',
      body: JSON.stringify(form),
    });
    setModalOpen(false);
    setForm({
      client_id: '',
      asset_id: '',
      stock_item_id: '',
      supplier_id: '',
      vendor_rma_ref: '',
      serial_number: '',
      loaner_serial_number: '',
      warranty_status: 'Under Warranty',
      expected_return_date: '',
      issue_description: '',
    });
    await load();
  }

  async function handleStatus(id: number, status: RmaStatus) {
    await apiFetch(`/rma/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
    await load();
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-semibold text-slate-700">
          <RotateCcw className="h-4 w-4 text-slate-400" />
          RMA &amp; Vendor Warranty Claims ({claims.length})
        </div>
        <button
          type="button"
          onClick={() => setModalOpen(true)}
          className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-800"
        >
          <Plus className="h-3.5 w-3.5" />
          Log RMA Claim
        </button>
      </div>

      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-2.5">RMA #</th>
                <th className="px-4 py-2.5">Faulty Unit / Client</th>
                <th className="px-4 py-2.5">Vendor / Ref</th>
                <th className="px-4 py-2.5">Loaner Unit</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5">ETA / Return</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {claims.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                    No RMA or warranty claims logged yet.
                  </td>
                </tr>
              )}
              {claims.map((c) => (
                <tr key={c.id} className="hover:bg-slate-50">
                  <td className="px-4 py-2.5">
                    <div className="font-mono font-semibold text-slate-900">{c.rma_number}</div>
                    <div className="text-[10px] text-slate-500">{c.warranty_status}</div>
                  </td>
                  <td className="px-4 py-2.5">
                    <div className="font-mono text-slate-900">{c.serial_number || '—'}</div>
                    <div className="text-[11px] text-slate-600">{c.client_name || c.stock_item_name || 'Warehouse'}</div>
                    <div className="line-clamp-1 text-[10px] text-slate-500">{c.issue_description}</div>
                  </td>
                  <td className="px-4 py-2.5 text-slate-700">
                    <div>{c.supplier_name || '—'}</div>
                    {c.vendor_rma_ref && <div className="font-mono text-[10px] text-slate-500">Ref: {c.vendor_rma_ref}</div>}
                  </td>
                  <td className="px-4 py-2.5 font-mono text-[11px] text-slate-600">
                    {c.loaner_serial_number || '—'}
                  </td>
                  <td className="px-4 py-2.5">
                    <select
                      value={c.status}
                      onChange={(e) => void handleStatus(c.id, e.target.value as RmaStatus)}
                      className={`rounded-full border-0 px-2.5 py-0.5 text-[11px] font-medium ${RMA_BADGE[c.status]}`}
                    >
                      {(['Logged', 'Sent to Vendor', 'Under Repair', 'Replacement Issued', 'Returned to Client', 'Closed', 'Rejected'] as RmaStatus[]).map((st) => (
                        <option key={st} value={st}>{st}</option>
                      ))}
                    </select>
                  </td>
                  <td className="px-4 py-2.5 font-mono text-[11px] text-slate-600 whitespace-nowrap">
                    {c.returned_date ? `Returned ${c.returned_date}` : c.expected_return_date ? `ETA ${c.expected_return_date}` : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form onSubmit={handleCreate} className="w-full max-w-lg rounded-xl border border-slate-200 bg-white p-5 space-y-3 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-sm font-semibold text-slate-900">Log RMA / Warranty Claim</h3>
              <button type="button" onClick={() => setModalOpen(false)} className="text-slate-400 hover:text-slate-700"><X className="h-4 w-4" /></button>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <select value={form.client_id} onChange={(e) => setForm({ ...form, client_id: e.target.value })} className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs">
                <option value="">Client (optional)</option>
                {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
              <select value={form.supplier_id} onChange={(e) => setForm({ ...form, supplier_id: e.target.value })} className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs">
                <option value="">Vendor / Supplier</option>
                {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
              <select value={form.asset_id} onChange={(e) => {
                const a = assets.find((x) => String(x.id) === e.target.value);
                setForm({ ...form, asset_id: e.target.value, serial_number: a?.serial_number || form.serial_number });
              }} className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs">
                <option value="">Client Asset (optional)</option>
                {assets.map((a) => <option key={a.id} value={a.id}>{a.name} ({a.serial_number || 'no SN'})</option>)}
              </select>
              <select value={form.stock_item_id} onChange={(e) => setForm({ ...form, stock_item_id: e.target.value })} className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs">
                <option value="">Stock SKU (optional)</option>
                {stockItems.map((s) => <option key={s.id} value={s.id}>{s.sku} — {s.name}</option>)}
              </select>
              <input placeholder="Faulty Unit Serial #" value={form.serial_number} onChange={(e) => setForm({ ...form, serial_number: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs" />
              <input placeholder="Vendor RMA Ref #" value={form.vendor_rma_ref} onChange={(e) => setForm({ ...form, vendor_rma_ref: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs" />
              <input placeholder="Loaner / Swap Unit Serial #" value={form.loaner_serial_number} onChange={(e) => setForm({ ...form, loaner_serial_number: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs" />
              <select value={form.warranty_status} onChange={(e) => setForm({ ...form, warranty_status: e.target.value })} className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs">
                <option value="Under Warranty">Under Warranty</option>
                <option value="Extended / AMC">Extended / AMC</option>
                <option value="Out of Warranty">Out of Warranty</option>
                <option value="Unknown">Unknown</option>
              </select>
              <input type="date" value={form.expected_return_date} onChange={(e) => setForm({ ...form, expected_return_date: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-xs sm:col-span-2" />
              <textarea required rows={3} placeholder="Describe the hardware fault and troubleshooting done *" value={form.issue_description} onChange={(e) => setForm({ ...form, issue_description: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-xs sm:col-span-2" />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setModalOpen(false)} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700">Cancel</button>
              <button type="submit" className="rounded-lg bg-blue-700 px-4 py-1.5 text-xs font-medium text-white hover:bg-blue-800">Create RMA</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
