import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Building2,
  ClipboardCheck,
  FileSpreadsheet,
  Package,
  Receipt,
  Search,
  X,
} from 'lucide-react';
import { formatCurrency } from '../lib/api.ts';
import type {
  ClientRecord,
  InvoiceRecord,
  ProjectRecord,
  QuoteRecord,
  StockItemRecord,
  TicketRecord,
  UserAccount,
} from '../../shared/types.ts';

export type SearchResultAction =
  | { kind: 'ticket'; id: number }
  | { kind: 'client'; id: number }
  | { kind: 'invoice'; id: number }
  | { kind: 'quote'; id: number }
  | { kind: 'project'; id: number }
  | { kind: 'stock'; id: number };

interface SearchEntry {
  key: string;
  group: 'Tickets' | 'Clients' | 'Invoices' | 'Quotes' | 'Projects' | 'Inventory';
  title: string;
  subtitle: string;
  meta: string;
  searchText: string;
  action: SearchResultAction;
}

interface GlobalSearchModalProps {
  open: boolean;
  user: UserAccount;
  tickets: TicketRecord[];
  clients: ClientRecord[];
  invoices: InvoiceRecord[];
  quotes: QuoteRecord[];
  projects: ProjectRecord[];
  stockItems: StockItemRecord[];
  onClose: () => void;
  onSelect: (action: SearchResultAction) => void;
}

export const GlobalSearchModal: React.FC<GlobalSearchModalProps> = ({
  open,
  user,
  tickets,
  clients,
  invoices,
  quotes,
  projects,
  stockItems,
  onClose,
  onSelect,
}) => {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIndex(0);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  const entries = useMemo<SearchEntry[]>(() => {
    const list: SearchEntry[] = [];
    for (const t of tickets) {
      list.push({
        key: `ticket-${t.id}`,
        group: 'Tickets',
        title: `${t.ticket_number} · ${t.title}`,
        subtitle: `${t.client_name || 'Client'}${t.site_name ? ` · ${t.site_name}` : ''}`,
        meta: t.status,
        searchText: `${t.ticket_number} ${t.ticket_code || ''} ${t.title} ${t.client_name || ''} ${t.site_name || ''} ${t.assigned_tech_name || ''} ${t.status}`.toLowerCase(),
        action: { kind: 'ticket', id: t.id },
      });
    }
    for (const c of clients) {
      list.push({
        key: `client-${c.id}`,
        group: 'Clients',
        title: c.name,
        subtitle: `${c.client_code} · ${c.contact_person || c.email}`,
        meta: `${c.site_count ?? 0} sites`,
        searchText: `${c.client_code} ${c.name} ${c.contact_person || ''} ${c.email || ''} ${c.phone || ''}`.toLowerCase(),
        action: { kind: 'client', id: c.id },
      });
    }
    if (user.role !== 'Technician') {
      for (const inv of invoices) {
        list.push({
          key: `inv-${inv.id}`,
          group: 'Invoices',
          title: `${inv.invoice_number} · ${inv.title}`,
          subtitle: inv.client_name || 'Client',
          meta: inv.balance_due > 0.01 ? `Due ${formatCurrency(inv.balance_due)}` : 'Paid',
          searchText: `${inv.invoice_number} ${inv.title} ${inv.client_name || ''} ${inv.status}`.toLowerCase(),
          action: { kind: 'invoice', id: inv.id },
        });
      }
      for (const q of quotes) {
        list.push({
          key: `quote-${q.id}`,
          group: 'Quotes',
          title: `${q.quote_number} · ${q.title}`,
          subtitle: q.client_name || 'Client',
          meta: formatCurrency(q.total_amount),
          searchText: `${q.quote_number} ${q.title} ${q.client_name || ''} ${q.status}`.toLowerCase(),
          action: { kind: 'quote', id: q.id },
        });
      }
    }
    if (user.role !== 'Client') {
      for (const p of projects) {
        list.push({
          key: `proj-${p.id}`,
          group: 'Projects',
          title: `${p.project_code} · ${p.title}`,
          subtitle: p.client_name || 'Client',
          meta: p.status,
          searchText: `${p.project_code} ${p.title} ${p.client_name || ''} ${p.status}`.toLowerCase(),
          action: { kind: 'project', id: p.id },
        });
      }
      for (const s of stockItems) {
        list.push({
          key: `stock-${s.id}`,
          group: 'Inventory',
          title: `${s.sku} · ${s.name}`,
          subtitle: s.category,
          meta: `${Math.max(0, s.qty_on_hand - s.qty_reserved)} avail`,
          searchText: `${s.sku} ${s.name} ${s.category} ${s.supplier_name || ''}`.toLowerCase(),
          action: { kind: 'stock', id: s.id },
        });
      }
    }
    return list;
  }, [user.role, tickets, clients, invoices, quotes, projects, stockItems]);

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      return entries.slice(0, 12);
    }
    return entries.filter((item) => item.searchText.includes(q)).slice(0, 20);
  }, [entries, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIndex((prev) => (results.length ? (prev + 1) % results.length : 0));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIndex((prev) =>
          results.length ? (prev - 1 + results.length) % results.length : 0,
        );
      } else if (e.key === 'Enter' && results[activeIndex]) {
        e.preventDefault();
        onSelect(results[activeIndex].action);
        onClose();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, results, activeIndex, onClose, onSelect]);

  if (!open) return null;

  function renderIcon(group: SearchEntry['group']) {
    switch (group) {
      case 'Tickets':
        return <ClipboardCheck className="h-4 w-4 shrink-0 text-blue-600" />;
      case 'Clients':
        return <Building2 className="h-4 w-4 shrink-0 text-slate-600" />;
      case 'Invoices':
      case 'Quotes':
        return <Receipt className="h-4 w-4 shrink-0 text-emerald-600" />;
      case 'Projects':
        return <FileSpreadsheet className="h-4 w-4 shrink-0 text-amber-600" />;
      case 'Inventory':
        return <Package className="h-4 w-4 shrink-0 text-indigo-600" />;
    }
  }

  return (
    <div
      className="no-print fixed inset-0 z-50 flex items-start justify-center bg-slate-900/45 p-4 pt-16 sm:pt-24"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 border-b border-slate-200 px-4 py-3">
          <Search className="h-4 w-4 shrink-0 text-slate-400" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search tickets, clients, invoices, quotes, projects..."
            className="w-full bg-transparent text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none"
          />
          <button
            type="button"
            onClick={onClose}
            aria-label="Close search"
            className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-[380px] overflow-y-auto divide-y divide-slate-100">
          {results.length === 0 ? (
            <div className="px-4 py-10 text-center text-xs text-slate-500">
              No matching records found for “{query}”.
            </div>
          ) : (
            results.map((item, idx) => {
              const active = idx === activeIndex;
              return (
                <button
                  key={item.key}
                  type="button"
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => {
                    onSelect(item.action);
                    onClose();
                  }}
                  className={`flex w-full items-center gap-3 px-4 py-2.5 text-left transition-colors ${
                    active ? 'bg-blue-50' : 'hover:bg-slate-50'
                  }`}
                >
                  {renderIcon(item.group)}
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-semibold text-slate-900">
                      {item.title}
                    </div>
                    <div className="truncate text-[11px] text-slate-500">
                      {item.group} · {item.subtitle}
                    </div>
                  </div>
                  <div className="shrink-0 font-mono text-[11px] text-slate-600 tabular-nums">
                    {item.meta}
                  </div>
                </button>
              );
            })
          )}
        </div>

        <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50 px-4 py-2 text-[11px] text-slate-500">
          <span>Use ↑↓ to move · Enter to open</span>
          <span>Esc to close</span>
        </div>
      </div>
    </div>
  );
};
