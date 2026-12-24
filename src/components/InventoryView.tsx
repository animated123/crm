import React, { useMemo, useState } from 'react';
import { ArrowDownUp, ClipboardList, Download, FileText, Plus, Upload, X } from 'lucide-react';
import { apiFetch, formatCurrency, formatTimestamp } from '../lib/api.ts';
import {
  PurchaseOrdersPanel,
  RmaClaimsPanel,
  SerialUnitsPanel,
  SuppliersPanel,
} from './OperationsProcurementPanels.tsx';
import { DeliveryNotesPanel } from './DeliveryNotesPanel.tsx';
import type {
  AssetRecord,
  ClientRecord,
  RestockDraftRecord,
  StockItemRecord,
  StockMovementRecord,
  UserAccount,
} from '../../shared/types.ts';

interface BulkParsedStockRow {
  lineNumber: number;
  sku: string;
  name: string;
  category: string;
  unit: string;
  unit_cost: number;
  selling_price: number;
  qty_on_hand: number;
  reorder_level: number;
  serial_tracked: boolean;
  supplier_name: string;
  location_bin: string;
  error?: string;
}

function splitDelimitedRow(line: string, delimiter: string): string[] {
  const cells: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      cells.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

function detectDelimiter(sampleLines: string[]): string {
  const candidates = ['\t', '|', ';', ','];
  const first = sampleLines[0] || '';
  let best = ',';
  let bestCount = 0;
  for (const delim of candidates) {
    const count = splitDelimitedRow(first, delim).length - 1;
    if (count > bestCount) {
      bestCount = count;
      best = delim;
    }
  }
  return best;
}

function normalizeHeaderKey(raw: string): string {
  return raw.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_');
}

function parseNumberField(raw: string | undefined, fallback: number): { value: number; ok: boolean } {
  const cleaned = (raw ?? '').trim().replace(/,/g, '');
  if (!cleaned) return { value: fallback, ok: true };
  const n = Number(cleaned);
  return Number.isFinite(n) ? { value: n, ok: true } : { value: fallback, ok: false };
}

function parseBulkStockText(rawText: string): BulkParsedStockRow[] {
  const cleanedText = rawText.replace(/^\uFEFF/, '');
  const rawLines = cleanedText.split(/\r\n|\n|\r/);
  const indexedLines: { lineNumber: number; text: string }[] = [];

  for (let i = 0; i < rawLines.length; i++) {
    const trimmed = rawLines[i].trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    indexedLines.push({ lineNumber: i + 1, text: trimmed });
  }

  if (indexedLines.length === 0) return [];

  const delimiter = detectDelimiter(indexedLines.map((l) => l.text));
  const firstCols = splitDelimitedRow(indexedLines[0].text, delimiter).map(normalizeHeaderKey);

  const HEADER_ALIASES: Record<string, keyof BulkParsedStockRow> = {
    sku: 'sku',
    sku_code: 'sku',
    code: 'sku',
    item_code: 'sku',
    name: 'name',
    item_name: 'name',
    item: 'name',
    title: 'name',
    description: 'name',
    category: 'category',
    cat: 'category',
    unit: 'unit',
    uom: 'unit',
    unit_cost: 'unit_cost',
    cost: 'unit_cost',
    buying_price: 'unit_cost',
    selling_price: 'selling_price',
    sell_price: 'selling_price',
    price: 'selling_price',
    qty_on_hand: 'qty_on_hand',
    qty: 'qty_on_hand',
    quantity: 'qty_on_hand',
    stock: 'qty_on_hand',
    initial_qty: 'qty_on_hand',
    reorder_level: 'reorder_level',
    reorder: 'reorder_level',
    reorder_min: 'reorder_level',
    min_qty: 'reorder_level',
    serial_tracked: 'serial_tracked',
    serial: 'serial_tracked',
    supplier_name: 'supplier_name',
    supplier: 'supplier_name',
    vendor: 'supplier_name',
    location_bin: 'location_bin',
    bin: 'location_bin',
    location: 'location_bin',
  };

  const hasHeader =
    firstCols.some((c) => c === 'sku' || c === 'sku_code' || c === 'item_code') &&
    firstCols.some((c) => c === 'name' || c === 'item_name' || c === 'item' || c === 'description');

  const dataLines = hasHeader ? indexedLines.slice(1) : indexedLines;
  const colMap = new Map<keyof BulkParsedStockRow, number>();

  if (hasHeader) {
    firstCols.forEach((col, idx) => {
      const mapped = HEADER_ALIASES[col];
      if (mapped && !colMap.has(mapped)) {
        colMap.set(mapped, idx);
      }
    });
  } else {
    colMap.set('sku', 0);
    colMap.set('name', 1);
    colMap.set('category', 2);
    colMap.set('unit', 3);
    colMap.set('unit_cost', 4);
    colMap.set('selling_price', 5);
    colMap.set('qty_on_hand', 6);
    colMap.set('reorder_level', 7);
    colMap.set('supplier_name', 8);
    colMap.set('location_bin', 9);
    colMap.set('serial_tracked', 10);
  }

  return dataLines.map(({ lineNumber, text }) => {
    const cols = splitDelimitedRow(text, delimiter);
    const getCol = (key: keyof BulkParsedStockRow) => {
      const idx = colMap.get(key);
      return idx !== undefined ? (cols[idx] ?? '').trim() : '';
    };

    const sku = getCol('sku').toUpperCase();
    const name = getCol('name');
    const category = getCol('category') || 'General';
    const unit = getCol('unit') || 'unit';
    const unitCostRes = parseNumberField(getCol('unit_cost'), 0);
    const sellPriceRes = parseNumberField(getCol('selling_price'), 0);
    const qtyRes = parseNumberField(getCol('qty_on_hand'), 0);
    const reorderRes = parseNumberField(getCol('reorder_level'), 3);
    const serialRaw = getCol('serial_tracked').toLowerCase();
    const serialTracked =
      serialRaw === 'true' || serialRaw === '1' || serialRaw === 'yes' || serialRaw === 'y';
    const supplierName = getCol('supplier_name');
    const locationBin = getCol('location_bin');

    const errors: string[] = [];
    if (!sku) errors.push('Missing SKU');
    if (!name) errors.push('Missing item name');
    if (!unitCostRes.ok || unitCostRes.value < 0) errors.push('Invalid unit cost');
    if (!sellPriceRes.ok || sellPriceRes.value < 0) errors.push('Invalid sell price');
    if (!qtyRes.ok || !Number.isInteger(qtyRes.value) || qtyRes.value < 0) {
      errors.push('Qty must be a whole number ≥ 0');
    }
    if (!reorderRes.ok || !Number.isInteger(reorderRes.value) || reorderRes.value < 0) {
      errors.push('Reorder min must be a whole number ≥ 0');
    }

    return {
      lineNumber,
      sku,
      name,
      category,
      unit,
      unit_cost: unitCostRes.value,
      selling_price: sellPriceRes.value,
      qty_on_hand: qtyRes.value,
      reorder_level: reorderRes.value,
      serial_tracked: serialTracked,
      supplier_name: supplierName,
      location_bin: locationBin,
      error: errors.length > 0 ? errors.join('; ') : undefined,
    };
  });
}

const SAMPLE_BULK_CSV = [
  'sku,name,category,unit,unit_cost,selling_price,qty_on_hand,reorder_level,supplier_name,location_bin,serial_tracked',
  'NET-MTK-RB5009,MikroTik RB5009UG+S+IN Router,Networking,unit,185,260,8,2,Redington ICT Distributors,Rack A-01,true',
  'CAB-CAT6-305M,Cat6 UTP Pure Copper Drum 305m,Fiber & Cabling,box,95,145,12,4,Beldon East Africa,Bay C-02,false',
  'SEC-HIK-4MP,Hikvision 4MP AcuSense Dome Camera,Security / CCTV,unit,68,115,15,5,SecureTech Kenya,Shelf B-04,true',
].join('\n');

interface InventoryViewProps {
  user: UserAccount;
  stockItems: StockItemRecord[];
  movements: StockMovementRecord[];
  restockDrafts: RestockDraftRecord[];
  clients?: ClientRecord[];
  assets?: AssetRecord[];
  onRefreshAll: () => Promise<void>;
}

export const InventoryView: React.FC<InventoryViewProps> = ({
  user,
  stockItems,
  movements,
  restockDrafts,
  clients = [],
  assets = [],
  onRefreshAll,
}) => {
  const [subTab, setSubTab] = useState<
    'catalog' | 'movements' | 'restock' | 'suppliers' | 'purchase_orders' | 'delivery_notes' | 'serials' | 'rma'
  >('catalog');
  const [lowOnly, setLowOnly] = useState(false);
  const [search, setSearch] = useState('');
  const [moveModalItem, setMoveModalItem] = useState<StockItemRecord | null>(null);
  const [newSkuOpen, setNewSkuOpen] = useState(false);
  const [bulkImportOpen, setBulkImportOpen] = useState(false);
  const [bulkText, setBulkText] = useState('');
  const [bulkFileName, setBulkFileName] = useState('');
  const [bulkDuplicateMode, setBulkDuplicateMode] = useState<'skip' | 'restock'>('skip');
  const [bulkSubmitting, setBulkSubmitting] = useState(false);
  const [bulkSuccess, setBulkSuccess] = useState<string | null>(null);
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

  async function handleConvertDraftToPo(draftId: number) {
    setError(null);
    try {
      await apiFetch(`/purchase-orders/from-restock/${draftId}`, { method: 'POST' });
      await onRefreshAll();
      setSubTab('purchase_orders');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to convert restock draft to PO');
    }
  }

  const bulkParsedRows = useMemo(() => parseBulkStockText(bulkText), [bulkText]);
  const bulkValidRows = useMemo(
    () => bulkParsedRows.filter((r) => !r.error),
    [bulkParsedRows],
  );
  const bulkInvalidRows = useMemo(
    () => bulkParsedRows.filter((r) => Boolean(r.error)),
    [bulkParsedRows],
  );

  function handleBulkFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    if (file.size > 2 * 1024 * 1024) {
      setError('Uploaded file exceeds 2 MB limit.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const content = typeof reader.result === 'string' ? reader.result : '';
      setBulkText(content);
      setBulkFileName(file.name);
    };
    reader.onerror = () => {
      setError('Unable to read the selected file.');
    };
    reader.readAsText(file);
    e.target.value = '';
  }

  function handleDownloadSampleCsv() {
    const blob = new Blob([SAMPLE_BULK_CSV], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'codexict-stock-template.csv';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }

  async function handleBulkImportSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (bulkValidRows.length === 0) return;
    setError(null);
    setBulkSuccess(null);
    setBulkSubmitting(true);
    try {
      const res = await apiFetch<{
        ok: boolean;
        created_count: number;
        updated_count: number;
        skipped_count: number;
        total_processed: number;
      }>('/stock/bulk', {
        method: 'POST',
        body: JSON.stringify({
          duplicate_mode: bulkDuplicateMode,
          items: bulkValidRows.map((row) => ({
            sku: row.sku,
            name: row.name,
            category: row.category,
            unit: row.unit,
            unit_cost: row.unit_cost,
            selling_price: row.selling_price,
            qty_on_hand: row.qty_on_hand,
            reorder_level: row.reorder_level,
            serial_tracked: row.serial_tracked,
            supplier_name: row.supplier_name,
            location_bin: row.location_bin,
          })),
        }),
      });
      setBulkImportOpen(false);
      setBulkText('');
      setBulkFileName('');
      setBulkSuccess(
        `Bulk import complete: ${res.created_count} created, ${res.updated_count} restocked, ${res.skipped_count} skipped.`,
      );
      await onRefreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Bulk stock import failed');
    } finally {
      setBulkSubmitting(false);
    }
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
          <div className="inline-flex flex-wrap gap-0.5 rounded-lg border border-slate-200 bg-slate-100 p-1">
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
              onClick={() => setSubTab('serials')}
              className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap ${
                subTab === 'serials'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Serial Units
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
              <>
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
                <button
                  type="button"
                  onClick={() => setSubTab('purchase_orders')}
                  className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap ${
                    subTab === 'purchase_orders'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  POs &amp; GRN
                </button>
                <button
                  type="button"
                  onClick={() => setSubTab('suppliers')}
                  className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap ${
                    subTab === 'suppliers'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Suppliers
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => setSubTab('delivery_notes')}
              className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap ${
                subTab === 'delivery_notes'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Delivery Notes
            </button>
            <button
              type="button"
              onClick={() => setSubTab('rma')}
              className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap ${
                subTab === 'rma'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              RMA / Warranty
            </button>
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
                onClick={() => {
                  setError(null);
                  setBulkImportOpen(true);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap"
              >
                <Upload className="h-3.5 w-3.5" />
                Bulk Import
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

      {bulkSuccess && (
        <div className="flex items-center justify-between rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-medium text-emerald-800">
          <span>{bulkSuccess}</span>
          <button
            type="button"
            onClick={() => setBulkSuccess(null)}
            className="text-emerald-700 hover:text-emerald-900"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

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
                      <>
                        <button
                          type="button"
                          onClick={() => void handleConvertDraftToPo(d.id)}
                          className="rounded-lg bg-blue-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap"
                        >
                          Convert to PO
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDraftStatus(d.id, 'Ordered')}
                          className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap"
                        >
                          Mark Ordered
                        </button>
                      </>
                    )}
                    {d.status !== 'Received' && (
                      <button
                        type="button"
                        onClick={() => void handleDraftStatus(d.id, 'Received')}
                        className="rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-800 whitespace-nowrap"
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

      {subTab === 'suppliers' && canManage && (
        <SuppliersPanel user={user} onRefreshAll={onRefreshAll} />
      )}

      {subTab === 'purchase_orders' && canManage && (
        <PurchaseOrdersPanel user={user} stockItems={stockItems} onRefreshAll={onRefreshAll} />
      )}

      {subTab === 'serials' && (
        <SerialUnitsPanel user={user} stockItems={stockItems} onRefreshAll={onRefreshAll} />
      )}

      {subTab === 'delivery_notes' && (
        <DeliveryNotesPanel
          user={user}
          clients={clients}
          stockItems={stockItems}
        />
      )}

      {subTab === 'rma' && (
        <RmaClaimsPanel
          user={user}
          stockItems={stockItems}
          clients={clients}
          assets={assets}
        />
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

      {/* Bulk Stock Import Modal (CSV / TXT / Text Panel) */}
      {bulkImportOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4">
          <div className="flex max-h-[90vh] w-full max-w-4xl flex-col rounded-xl border border-slate-200 bg-white">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <div>
                <h3 className="font-display text-base font-semibold text-slate-900">
                  Bulk Import Stock (CSV, TXT, or Bulk Text Panel)
                </h3>
                <p className="mt-0.5 text-xs text-slate-500">
                  Upload a .csv or .txt file, or paste comma-, tab-, semicolon-, or pipe-separated rows directly.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setBulkImportOpen(false)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleBulkImportSubmit} className="flex flex-1 flex-col gap-4 overflow-y-auto p-6 text-xs">
              {/* File Upload + Sample CSV Bar */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50/70 p-3.5">
                <div className="flex flex-wrap items-center gap-2.5">
                  <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-white px-3 py-1.5 font-medium text-slate-800 border border-slate-300 hover:bg-slate-100">
                    <Upload className="h-3.5 w-3.5 text-blue-700" />
                    Upload .CSV or .TXT
                    <input
                      type="file"
                      accept=".csv,.txt,text/csv,text/plain"
                      onChange={handleBulkFileSelect}
                      className="sr-only"
                    />
                  </label>
                  <button
                    type="button"
                    onClick={handleDownloadSampleCsv}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-100"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Sample CSV
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setBulkText(SAMPLE_BULK_CSV);
                      setBulkFileName('sample-template.csv');
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-medium text-slate-600 hover:bg-slate-100"
                  >
                    <FileText className="h-3.5 w-3.5" />
                    Fill Example
                  </button>
                  {bulkFileName && (
                    <span className="font-mono text-[11px] text-emerald-700">
                      Loaded: {bulkFileName}
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-3">
                  <span className="font-medium text-slate-600">If SKU exists:</span>
                  <label className="inline-flex items-center gap-1.5 text-slate-700">
                    <input
                      type="radio"
                      name="bulkDuplicateMode"
                      checked={bulkDuplicateMode === 'skip'}
                      onChange={() => setBulkDuplicateMode('skip')}
                    />
                    Skip
                  </label>
                  <label className="inline-flex items-center gap-1.5 text-slate-700">
                    <input
                      type="radio"
                      name="bulkDuplicateMode"
                      checked={bulkDuplicateMode === 'restock'}
                      onChange={() => setBulkDuplicateMode('restock')}
                    />
                    Add Qty (Restock)
                  </label>
                </div>
              </div>

              {/* Bulk Text Panel */}
              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <label className="font-medium text-slate-700">
                    Bulk Stock Text Panel
                  </label>
                  <span className="text-[11px] text-slate-500">
                    Columns: <span className="font-mono">sku, name, category, unit, unit_cost, selling_price, qty_on_hand, reorder_level, supplier_name, location_bin</span>
                  </span>
                </div>
                <textarea
                  rows={6}
                  value={bulkText}
                  onChange={(e) => setBulkText(e.target.value)}
                  placeholder={`Paste CSV, tab-delimited (Excel), or pipe-delimited text:\nNET-SW-08, MikroTik 8-Port PoE Switch, Networking, unit, 95, 145, 6, 2, Redington ICT, Rack A-02\nCAB-CAT6-3M | Cat6 Patch Cord 3m | Fiber & Cabling | pcs | 2.5 | 5 | 40 | 10 | Beldon | Shelf B-01`}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2.5 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none"
                />
              </div>

              {/* Parsed Preview */}
              {bulkParsedRows.length > 0 && (
                <div className="rounded-lg border border-slate-200">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50/70 px-4 py-2.5">
                    <span className="font-medium text-slate-800">
                      Preview ({bulkParsedRows.length} rows detected)
                    </span>
                    <div className="flex items-center gap-3 font-mono text-[11px]">
                      <span className="text-emerald-700">{bulkValidRows.length} ready</span>
                      {bulkInvalidRows.length > 0 && (
                        <span className="text-red-600">{bulkInvalidRows.length} invalid (will be skipped)</span>
                      )}
                    </div>
                  </div>
                  <div className="max-h-56 overflow-auto">
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 bg-white text-[11px] font-medium text-slate-500">
                          <th className="px-3 py-2">Line</th>
                          <th className="px-3 py-2">SKU</th>
                          <th className="px-3 py-2">Item Name</th>
                          <th className="px-3 py-2">Category</th>
                          <th className="px-3 py-2 text-right">Qty</th>
                          <th className="px-3 py-2 text-right">Cost</th>
                          <th className="px-3 py-2 text-right">Sell</th>
                          <th className="px-3 py-2">Validation</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {bulkParsedRows.map((row) => (
                          <tr
                            key={`${row.lineNumber}-${row.sku}`}
                            className={row.error ? 'bg-red-50/60' : 'hover:bg-slate-50'}
                          >
                            <td className="px-3 py-2 font-mono text-slate-500">#{row.lineNumber}</td>
                            <td className="px-3 py-2 font-mono font-semibold text-slate-900">
                              {row.sku || '—'}
                            </td>
                            <td className="px-3 py-2 text-slate-800">{row.name || '—'}</td>
                            <td className="px-3 py-2 text-slate-600">{row.category}</td>
                            <td className="px-3 py-2 text-right font-mono tabular-nums">
                              {row.qty_on_hand} {row.unit}
                            </td>
                            <td className="px-3 py-2 text-right font-mono tabular-nums">
                              {formatCurrency(row.unit_cost)}
                            </td>
                            <td className="px-3 py-2 text-right font-mono tabular-nums">
                              {formatCurrency(row.selling_price)}
                            </td>
                            <td className="px-3 py-2">
                              {row.error ? (
                                <span className="font-medium text-red-600">{row.error}</span>
                              ) : (
                                <span className="font-medium text-emerald-700">Ready</span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {error && (
                <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 font-medium text-red-700">
                  {error}
                </div>
              )}

              <div className="flex items-center justify-between gap-3 border-t border-slate-200 pt-3">
                <button
                  type="button"
                  onClick={() => {
                    setBulkText('');
                    setBulkFileName('');
                  }}
                  disabled={!bulkText}
                  className="text-xs font-medium text-slate-500 hover:text-slate-800 disabled:opacity-40"
                >
                  Clear Text
                </button>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setBulkImportOpen(false)}
                    className="rounded-lg border border-slate-200 px-4 py-2 font-medium text-slate-700 hover:bg-slate-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={bulkSubmitting || bulkValidRows.length === 0}
                    className="rounded-lg bg-blue-700 px-4 py-2 font-medium text-white hover:bg-blue-800 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {bulkSubmitting
                      ? 'Importing...'
                      : `Import ${bulkValidRows.length} Stock Item${bulkValidRows.length === 1 ? '' : 's'}`}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
