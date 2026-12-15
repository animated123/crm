import React, { useState } from 'react';
import { ArrowDownUp, ClipboardList, Plus, X } from 'lucide-react';
import { apiFetch, formatCurrency, formatTimestamp } from '../lib/api.ts';
import type {
  RestockDraftRecord,
  StockItemRecord,
  StockMovementRecord,
  UserAccount,
} from '../../shared/types.ts';

interface InventoryViewProps {
  user: UserAccount;
  stockItems: StockItemRecord[];
  movements: StockMovementRecord[];
  restockDrafts: RestockDraftRecord[];
  onRefreshAll: () => Promise<void>;
}

export const InventoryView: React.FC<InventoryViewProps> = ({
  user,
  stockItems,
  movements,
  restockDrafts,
  onRefreshAll,
}) => {
  const [subTab, setSubTab] = useState<'catalog' | 'movements' | 'restock'>('catalog');
  const [lowOnly, setLowOnly] = useState(false);
  const [search, setSearch] = useState('');
  const [moveModalItem, setMoveModalItem] = useState<StockItemRecord | null>(null);
  const [newSkuOpen, setNewSkuOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Stock Movement Form
  const [moveType, setMoveType] = useState<'Stock In' | 'Adjustment' | 'Issued' | 'Returned'>(
    'Stock In',
  );
  const [moveQty, setMoveQty] = useState('5');
  const [moveRef, setMoveRef] = useState('PO-2026-');
  const [moveSerial, setMoveSerial] = useState('');
  const [moveNotes, setMoveNotes] = useState('');

  // New SKU Form
  const [skuForm, setSkuForm] = useState({
    sku: '',
    name: '',
    category: 'Networking',
    unit: 'unit',
    unit_cost: '50',
    selling_price: '85',
    qty_on_hand: '10',
    reorder_level: '3',
    serial_tracked: true,
    supplier_name: 'Redington ICT Distributors',
    location_bin: 'Rack A-04',
  });

  const canManage = user.role === 'Admin' || user.role === 'Dispatcher';

  async function handleStockMove(e: React.FormEvent) {
    e.preventDefault();
    if (!moveModalItem) return;
    setError(null);
    try {
      await apiFetch(`/stock/${moveModalItem.id}/move`, {
        method: 'POST',
        body: JSON.stringify({
          movement_type: moveType,
          quantity: Number(moveQty),
          reference_type: moveType === 'Stock In' ? 'PO' : 'Manual',
          reference_id: moveRef,
          serial_batch_notes: moveSerial,
          notes: moveNotes,
        }),
      });
      setMoveModalItem(null);
      setMoveSerial('');
      setMoveNotes('');
      await onRefreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Stock movement failed');
    }
  }

  async function handleCreateSku(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await apiFetch('/stock', {
        method: 'POST',
        body: JSON.stringify({
          ...skuForm,
          unit_cost: Number(skuForm.unit_cost),
          selling_price: Number(skuForm.selling_price),
          qty_on_hand: Number(skuForm.qty_on_hand),
          reorder_level: Number(skuForm.reorder_level),
        }),
      });
      setNewSkuOpen(false);
      setSkuForm((p) => ({ ...p, sku: '', name: '' }));
      await onRefreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to add SKU');
    }
  }

  async function handleGenerateDrafts() {
    setError(null);
    try {
      await apiFetch('/stock/restock-drafts/generate', { method: 'POST' });
      setSubTab('restock');
      await onRefreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to generate restock draft');
    }
  }

  async function handleDraftStatus(id: number, status: 'Ordered' | 'Received') {
    await apiFetch(`/stock/restock-drafts/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
    await onRefreshAll();
  }

  const filteredStock = stockItems.filter((item) => {
    const avail = item.qty_on_hand - item.qty_reserved;
    if (lowOnly && avail > item.reorder_level) return false;
    const q = search.trim().toLowerCase();
    if (q && !`${item.sku} ${item.name} ${item.category} ${item.supplier_name}`.toLowerCase().includes(q)) {
      return false;
    }
    return true;
  });

  const lowCount = stockItems.filter(
    (s) => s.qty_on_hand - s.qty_reserved <= s.reorder_level,
  ).length;

  return (
    <div className="space-y-5">
      {/* Header Toolbar */}
      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
        <div className="flex flex-wrap items-center gap-3">
          <div className="inline-flex rounded-lg border border-slate-200 bg-slate-100 p-1">
            <button
              type="button"
              onClick={() => setSubTab('catalog')}
              className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap ${
                subTab === 'catalog'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Stock Catalog ({stockItems.length})
            </button>
            <button
              type="button"
              onClick={() => setSubTab('movements')}
              className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap ${
                subTab === 'movements'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Movement Ledger ({movements.length})
            </button>
            {canManage && (
              <button
                type="button"
                onClick={() => setSubTab('restock')}
                className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap ${
                  subTab === 'restock'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Restock Drafts ({restockDrafts.length})
              </button>
            )}
          </div>

          {subTab === 'catalog' && (
            <button
              type="button"
              onClick={() => setLowOnly((v) => !v)}
              className={`rounded-lg border px-3 py-1.5 text-xs font-medium whitespace-nowrap ${
                lowOnly
                  ? 'border-amber-600 bg-amber-50 text-amber-800'
                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              Low Stock Only ({lowCount})
            </button>
          )}
        </div>

        <div className="flex items-center gap-2.5">
          {subTab === 'catalog' && (
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search SKU, name, supplier..."
              className="w-52 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs"
            />
          )}
          {canManage && (
            <>
              <button
                type="button"
                onClick={() => void handleGenerateDrafts()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap"
              >
                <ClipboardList className="h-3.5 w-3.5" />
                Generate Restock List
              </button>
              <button
                type="button"
                onClick={() => setNewSkuOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap"
              >
                <Plus className="h-3.5 w-3.5" />
                Add SKU
              </button>
            </>
          )}
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-xs font-medium text-red-700">
          {error}
        </div>
      )}

      {subTab === 'catalog' && (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 font-medium text-slate-500">
                <th className="px-5 py-2.5">SKU &amp; Item</th>
                <th className="px-4 py-2.5">Category &amp; Bin</th>
                <th className="px-4 py-2.5 text-right">On Hand</th>
                <th className="px-4 py-2.5 text-right">Reserved</th>
                <th className="px-4 py-2.5 text-right">Available</th>
                <th className="px-4 py-2.5 text-right">Cost / Sell</th>
                <th className="px-5 py-2.5 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredStock.map((item) => {
                const avail = item.qty_on_hand - item.qty_reserved;
                const isLow = avail <= item.reorder_level;
                return (
                  <tr key={item.id} className="hover:bg-slate-50">
                    <td className="px-5 py-3 align-top">
                      <div className="font-mono font-semibold text-slate-900">{item.sku}</div>
                      <div className="mt-0.5 font-medium text-slate-800">{item.name}</div>
                      <div className="text-[11px] text-slate-500">
                        {item.supplier_name} {item.serial_tracked ? '· Serial Tracked' : ''}
                      </div>
                    </td>
                    <td className="px-4 py-3 align-top">
                      <div className="text-slate-800">{item.category}</div>
                      <div className="font-mono text-[11px] text-slate-500">{item.location_bin}</div>
                    </td>
                    <td className="px-4 py-3 text-right align-top font-mono tabular-nums text-slate-800">
                      {item.qty_on_hand} {item.unit}
                    </td>
                    <td className="px-4 py-3 text-right align-top font-mono tabular-nums text-slate-600">
                      {item.qty_reserved}
                    </td>
                    <td className="px-4 py-3 text-right align-top font-mono tabular-nums">
                      <span className={`font-semibold ${isLow ? 'text-amber-700' : 'text-emerald-700'}`}>
                        {avail}
                      </span>
                      <div className="text-[11px] text-slate-400">Min {item.reorder_level}</div>
                    </td>
                    <td className="px-4 py-3 text-right align-top font-mono tabular-nums">
                      <div className="text-slate-900">{formatCurrency(item.selling_price)}</div>
                      <div className="text-[11px] text-slate-500">
                        Cost {formatCurrency(item.unit_cost)}
                      </div>
                    </td>
                    <td className="px-5 py-3 text-right align-top">
                      <button
                        type="button"
                        onClick={() => {
                          setMoveModalItem(item);
                          setMoveType('Stock In');
                          setMoveQty('5');
                        }}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                      >
                        <ArrowDownUp className="h-3 w-3" />
                        Stock In / Adjust
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {subTab === 'movements' && (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 font-medium text-slate-500">
                <th className="px-5 py-2.5">Timestamp</th>
                <th className="px-4 py-2.5">SKU &amp; Item</th>
                <th className="px-4 py-2.5">Type</th>
                <th className="px-4 py-2.5 text-right">Qty</th>
                <th className="px-4 py-2.5">Reference &amp; Serial/Batch</th>
                <th className="px-5 py-2.5">Actor</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {movements.map((m) => (
                <tr key={m.id} className="hover:bg-slate-50">
                  <td className="px-5 py-2.5 font-mono text-[11px] text-slate-500 tabular-nums">
                    {formatTimestamp(m.created_at)}
                  </td>
                  <td className="px-4 py-2.5">
                    <span className="font-mono font-medium text-slate-900">{m.sku}</span>{' '}
                    <span className="text-slate-700">{m.item_name}</span>
                  </td>
                  <td className="px-4 py-2.5 font-medium text-slate-800">{m.movement_type}</td>
                  <td
                    className={`px-4 py-2.5 text-right font-mono font-semibold tabular-nums ${
                      m.quantity > 0 ? 'text-emerald-700' : 'text-slate-800'
                    }`}
                  >
                    {m.quantity > 0 ? `+${m.quantity}` : m.quantity}
                  </td>
                  <td className="px-4 py-2.5">
                    <div className="font-mono text-[11px] text-slate-800">
                      {m.reference_type}: {m.reference_id}
                    </div>
                    {m.serial_batch_notes && (
                      <div className="font-mono text-[11px] text-slate-500">
                        {m.serial_batch_notes}
                      </div>
                    )}
                  </td>
                  <td className="px-5 py-2.5 text-slate-700">{m.performed_by}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {subTab === 'restock' && (
        <div className="space-y-4">
          {restockDrafts.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-xs text-slate-500">
              No supplier restock drafts generated yet. Click &ldquo;Generate Restock List&rdquo; to compile low-stock SKUs by supplier.
            </div>
          ) : (
            restockDrafts.map((d) => (
              <div key={d.id} className="rounded-xl border border-slate-200 bg-white">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-3.5">
                  <div>
                    <div className="flex items-center gap-2 text-xs">
                      <span className="font-mono font-semibold text-slate-900">
                        {d.draft_number}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-medium text-slate-800">{d.supplier_name}</span>
                      <span aria-hidden="true">·</span>
                      <span className="text-slate-600">{d.status}</span>
                    </div>
                    <div className="text-[11px] text-slate-500">
                      Created by {d.created_by} on {formatTimestamp(d.created_at)}
                    </div>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="font-mono text-sm font-semibold text-slate-900 tabular-nums">
                      Est. {formatCurrency(d.total_estimated_cost)}
                    </span>
                    {d.status === 'Draft' && (
                      <button
                        type="button"
                        onClick={() => void handleDraftStatus(d.id, 'Ordered')}
                        className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50"
                      >
                        Mark Ordered
                      </button>
                    )}
                    {d.status !== 'Received' && (
                      <button
                        type="button"
                        onClick={() => void handleDraftStatus(d.id, 'Received')}
                        className="rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-800"
                      >
                        Receive Into Stock
                      </button>
                    )}
                  </div>
                </div>
                <div className="divide-y divide-slate-100">
                  {d.items.map((it) => (
                    <div
                      key={it.stock_item_id}
                      className="flex items-center justify-between px-5 py-2.5 text-xs"
                    >
                      <div>
                        <span className="font-mono font-medium text-slate-900">{it.sku}</span>{' '}
                        <span className="text-slate-700">{it.name}</span>
                      </div>
                      <div className="font-mono text-slate-700 tabular-nums">
                        Order {it.suggested_qty} @ {formatCurrency(it.unit_cost)}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {/* Stock Movement Modal */}
      {moveModalItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4">
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <div>
                <h3 className="font-display text-base font-semibold text-slate-900">
                  Stock Movement
                </h3>
                <p className="font-mono text-xs text-slate-500">
                  {moveModalItem.sku} · {moveModalItem.name}
                </p>
              </div>
              <button type="button" onClick={() => setMoveModalItem(null)}>
                <X className="h-4 w-4 text-slate-400" />
              </button>
            </div>
            <form onSubmit={handleStockMove} className="space-y-3 p-6 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Movement Type</label>
                  <select
                    value={moveType}
                    onChange={(e) =>
                      setMoveType(
                        e.target.value as 'Stock In' | 'Adjustment' | 'Issued' | 'Returned',
                      )
                    }
                    className="w-full rounded-lg border border-slate-300 px-3 py-2"
                  >
                    <option value="Stock In">Stock In (Restock)</option>
                    <option value="Returned">Returned to Shelf</option>
                    <option value="Issued">Manual Issue</option>
                    <option value="Adjustment">Audit Adjustment (+/-)</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Quantity</label>
                  <input
                    type="number"
                    required
                    value={moveQty}
                    onChange={(e) => setMoveQty(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block font-medium text-slate-700">
                  Reference (PO / Invoice / Audit)
                </label>
                <input
                  value={moveRef}
                  onChange={(e) => setMoveRef(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
                />
              </div>
              <div>
                <label className="mb-1 block font-medium text-slate-700">
                  Serial / Batch Numbers
                </label>
                <input
                  value={moveSerial}
                  onChange={(e) => setMoveSerial(e.target.value)}
                  placeholder="Optional serial range or batch code"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
                />
              </div>
              <div>
                <label className="mb-1 block font-medium text-slate-700">Notes</label>
                <input
                  value={moveNotes}
                  onChange={(e) => setMoveNotes(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setMoveModalItem(null)}
                  className="rounded-lg border border-slate-200 px-4 py-2 font-medium text-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="rounded-lg bg-blue-700 px-4 py-2 font-medium text-white hover:bg-blue-800"
                >
                  Record Movement
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* New SKU Modal */}
      {newSkuOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4">
          <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <h3 className="font-display text-base font-semibold text-slate-900">
                Add Inventory SKU
              </h3>
              <button type="button" onClick={() => setNewSkuOpen(false)}>
                <X className="h-4 w-4 text-slate-400" />
              </button>
            </div>
            <form onSubmit={handleCreateSku} className="space-y-3 p-6 text-xs">
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="mb-1 block font-medium text-slate-700">SKU Code</label>
                  <input
                    required
                    value={skuForm.sku}
                    onChange={(e) => setSkuForm({ ...skuForm, sku: e.target.value })}
                    placeholder="NET-SW-24P"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono uppercase"
                  />
                </div>
                <div className="col-span-2">
                  <label className="mb-1 block font-medium text-slate-700">Item Name</label>
                  <input
                    required
                    value={skuForm.name}
                    onChange={(e) => setSkuForm({ ...skuForm, name: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2"
                  />
                </div>
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Category</label>
                  <input
                    required
                    value={skuForm.category}
                    onChange={(e) => setSkuForm({ ...skuForm, category: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Unit</label>
                  <input
                    value={skuForm.unit}
                    onChange={(e) => setSkuForm({ ...skuForm, unit: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Bin Location</label>
                  <input
                    value={skuForm.location_bin}
                    onChange={(e) => setSkuForm({ ...skuForm, location_bin: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
                  />
                </div>
              </div>
              <div className="grid grid-cols-4 gap-3">
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Unit Cost</label>
                  <input
                    type="number"
                    step="0.01"
                    value={skuForm.unit_cost}
                    onChange={(e) => setSkuForm({ ...skuForm, unit_cost: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Sell Price</label>
                  <input
                    type="number"
                    step="0.01"
                    value={skuForm.selling_price}
                    onChange={(e) => setSkuForm({ ...skuForm, selling_price: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Initial Qty</label>
                  <input
                    type="number"
                    value={skuForm.qty_on_hand}
                    onChange={(e) => setSkuForm({ ...skuForm, qty_on_hand: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Reorder Min</label>
                  <input
                    type="number"
                    value={skuForm.reorder_level}
                    onChange={(e) => setSkuForm({ ...skuForm, reorder_level: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block font-medium text-slate-700">Preferred Supplier</label>
                <input
                  value={skuForm.supplier_name}
                  onChange={(e) => setSkuForm({ ...skuForm, supplier_name: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setNewSkuOpen(false)}
                  className="rounded-lg border border-slate-200 px-4 py-2 font-medium text-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="rounded-lg bg-blue-700 px-4 py-2 font-medium text-white hover:bg-blue-800"
                >
                  Create SKU
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
