import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Building2,
  ClipboardCheck,
  FileSpreadsheet,
  LayoutDashboard,
  Menu,
  Package,
  ShieldCheck,
  UserCog,
  X,
} from 'lucide-react';
import { apiFetch, getAuthToken, getWebSocketUrl, switchDemoRole } from './lib/api.ts';
import { AuthModal } from './components/AuthModal.tsx';
import { OverviewView } from './components/OverviewView.tsx';
import { TicketsJobcardsView } from './components/TicketsJobcardsView.tsx';
import { ClientsSitesView } from './components/ClientsSitesView.tsx';
import { InventoryView } from './components/InventoryView.tsx';
import { BillingPaymentsView } from './components/BillingPaymentsView.tsx';
import { AmcNotificationsView } from './components/AmcNotificationsView.tsx';
import type {
  AmcContractRecord,
  AssetRecord,
  ClientRecord,
  DashboardSummary,
  InboundEmailConfigStatus,
  InboundEmailRecord,
  InvoiceRecord,
  JobcardRecord,
  NotificationLogRecord,
  PaymentRecord,
  QuoteRecord,
  RestockDraftRecord,
  SiteRecord,
  StockItemRecord,
  StockMovementRecord,
  TicketRecord,
  UserAccount,
} from '../shared/types.ts';

type TabKey = 'overview' | 'tickets' | 'clients' | 'inventory' | 'billing' | 'amc';

export default function App() {
  const [user, setUser] = useState<UserAccount | null>(null);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<TabKey>('overview');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [selectedTicketId, setSelectedTicketId] = useState<number | null>(null);
  const [wsConnected, setWsConnected] = useState(false);
  const [loading, setLoading] = useState(true);
  const [apiError, setApiError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Domain state
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [clients, setClients] = useState<ClientRecord[]>([]);
  const [sites, setSites] = useState<SiteRecord[]>([]);
  const [assets, setAssets] = useState<AssetRecord[]>([]);
  const [amcs, setAmcs] = useState<AmcContractRecord[]>([]);
  const [stockItems, setStockItems] = useState<StockItemRecord[]>([]);
  const [movements, setMovements] = useState<StockMovementRecord[]>([]);
  const [restockDrafts, setRestockDrafts] = useState<RestockDraftRecord[]>([]);
  const [quotes, setQuotes] = useState<QuoteRecord[]>([]);
  const [invoices, setInvoices] = useState<InvoiceRecord[]>([]);
  const [payments, setPayments] = useState<PaymentRecord[]>([]);
  const [tickets, setTickets] = useState<TicketRecord[]>([]);
  const [jobcards, setJobcards] = useState<JobcardRecord[]>([]);
  const [technicians, setTechnicians] = useState<UserAccount[]>([]);
  const [notifications, setNotifications] = useState<NotificationLogRecord[]>([]);
  const [inboundEmails, setInboundEmails] = useState<InboundEmailRecord[]>([]);
  const [inboundConfig, setInboundConfig] = useState<InboundEmailConfigStatus | null>(null);

  const wsRef = useRef<WebSocket | null>(null);

  // Live 1-second tick for SLA cutoff countdowns
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const loadWorkspaceData = useCallback(async (currentUser: UserAccount) => {
    const isClient = currentUser.role === 'Client';
    const isTech = currentUser.role === 'Technician';

    const requests: Promise<unknown>[] = [
      apiFetch<DashboardSummary>('/dashboard/summary').then(setSummary),
      apiFetch<{ items: ClientRecord[] }>('/clients').then((r) => setClients(r.items)),
      apiFetch<{ items: SiteRecord[] }>('/sites').then((r) => setSites(r.items)),
      apiFetch<{ items: AssetRecord[] }>('/assets').then((r) => setAssets(r.items)),
      apiFetch<{ items: AmcContractRecord[] }>('/amc').then((r) => setAmcs(r.items)),
      apiFetch<{ items: TicketRecord[] }>('/tickets').then((r) => setTickets(r.items)),
      apiFetch<{ items: JobcardRecord[] }>('/jobcards').then((r) => setJobcards(r.items)),
      apiFetch<{ items: UserAccount[] }>('/users/technicians').then((r) =>
        setTechnicians(r.items),
      ),
      apiFetch<{ items: NotificationLogRecord[] }>('/notifications').then((r) =>
        setNotifications(r.items),
      ),
      apiFetch<{ items: InboundEmailRecord[]; config: InboundEmailConfigStatus }>(
        '/inbound-email',
      ).then((r) => {
        setInboundEmails(r.items);
        setInboundConfig(r.config);
      }),
    ];

    if (!isClient) {
      requests.push(
        apiFetch<{ items: StockItemRecord[] }>('/stock').then((r) => setStockItems(r.items)),
        apiFetch<{ items: StockMovementRecord[] }>('/stock/movements').then((r) =>
          setMovements(r.items),
        ),
      );
    } else {
      setStockItems([]);
      setMovements([]);
    }

    if (!isClient && !isTech) {
      requests.push(
        apiFetch<{ items: RestockDraftRecord[] }>('/stock/restock-drafts').then((r) =>
          setRestockDrafts(r.items),
        ),
      );
    } else {
      setRestockDrafts([]);
    }

    if (!isTech) {
      requests.push(
        apiFetch<{ items: QuoteRecord[] }>('/quotes').then((r) => setQuotes(r.items)),
        apiFetch<{ items: InvoiceRecord[] }>('/invoices').then((r) => setInvoices(r.items)),
        apiFetch<{ items: PaymentRecord[] }>('/payments').then((r) => setPayments(r.items)),
      );
    } else {
      setQuotes([]);
      setInvoices([]);
      setPayments([]);
    }

    await Promise.all(requests);
  }, []);

  const bootstrapSession = useCallback(async () => {
    setLoading(true);
    setApiError(null);
    try {
      const res = await switchDemoRole('Admin');
      setUser(res.user);
      await loadWorkspaceData(res.user);
    } catch (err) {
      setApiError(
        err instanceof Error
          ? err.message
          : 'Unable to reach FieldGrid backend API.',
      );
    } finally {
      setLoading(false);
    }
  }, [loadWorkspaceData]);

  // Bootstrap initial Admin demo session in memory
  useEffect(() => {
    void bootstrapSession();
  }, [bootstrapSession]);

  // Authenticated WebSocket listener for real-time updates
  useEffect(() => {
    const token = getAuthToken();
    if (!user || !token) return;

    let ws: WebSocket | null = null;
    try {
      ws = new WebSocket(getWebSocketUrl(token));
      wsRef.current = ws;

      ws.onopen = () => setWsConnected(true);
      ws.onclose = () => setWsConnected(false);
      ws.onerror = () => setWsConnected(false);
      ws.onmessage = () => {
        void loadWorkspaceData(user);
      };
    } catch {
      setWsConnected(false);
    }

    return () => {
      if (ws) ws.close();
      wsRef.current = null;
    };
  }, [user, loadWorkspaceData]);

  const handleUserChange = useCallback(
    async (nextUser: UserAccount) => {
      setUser(nextUser);
      setSelectedTicketId(null);
      setActiveTab('overview');
      setLoading(true);
      try {
        await loadWorkspaceData(nextUser);
      } finally {
        setLoading(false);
      }
    },
    [loadWorkspaceData],
  );

  const navItems = useMemo(() => {
    if (!user) return [];
    const items: Array<{ key: TabKey; label: string; icon: React.ReactNode }> = [
      { key: 'overview', label: 'Overview', icon: <LayoutDashboard className="h-4 w-4" /> },
      {
        key: 'tickets',
        label: user.role === 'Technician' ? 'My Jobcards & Tickets' : 'Tickets & Jobcards',
        icon: <ClipboardCheck className="h-4 w-4" />,
      },
      {
        key: 'clients',
        label: user.role === 'Client' ? 'Sites & Asset Registry' : 'Clients & Sites',
        icon: <Building2 className="h-4 w-4" />,
      },
    ];

    if (user.role !== 'Client') {
      items.push({
        key: 'inventory',
        label: 'Stock & Inventory',
        icon: <Package className="h-4 w-4" />,
      });
    }
    if (user.role !== 'Technician') {
      items.push({
        key: 'billing',
        label: 'Quotes, Invoices & Pay',
        icon: <FileSpreadsheet className="h-4 w-4" />,
      });
    }
    items.push({
      key: 'amc',
      label: user.role === 'Client' ? 'AMC & Email Logs' : 'AMC & Notifications',
      icon: <ShieldCheck className="h-4 w-4" />,
    });
    return items;
  }, [user]);

  const activeNavLabel = navItems.find((n) => n.key === activeTab)?.label || 'Overview';

  async function handleGenerateRestockFromOverview() {
    await apiFetch('/stock/restock-drafts/generate', { method: 'POST' });
    if (user) await loadWorkspaceData(user);
    setActiveTab('inventory');
  }

  return (
    <div className="flex min-h-screen bg-[#F8FAFC] text-[#0F172A]">
      {/* Desktop Sidebar */}
      <aside className="no-print hidden w-64 shrink-0 flex-col border-r border-slate-200 bg-white lg:flex">
        <div className="flex h-16 items-center border-b border-slate-200 px-6">
          <span className="font-display text-lg font-bold tracking-tight text-slate-900">
            FieldGrid
          </span>
        </div>

        <nav className="flex-1 space-y-1 p-3">
          {navItems.map((item) => {
            const active = activeTab === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => setActiveTab(item.key)}
                className={`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-xs font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-blue-700 text-white'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                {item.icon}
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>

        {/* Role & User Switcher Footer */}
        {user && (
          <div className="border-t border-slate-200 p-4">
            <div className="flex items-center gap-3">
              {user.avatar_url ? (
                <img
                  src={user.avatar_url}
                  alt={user.name}
                  referrerPolicy="no-referrer"
                  className="h-9 w-9 rounded-full object-cover border border-slate-200"
                />
              ) : (
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-slate-900 font-display text-xs font-semibold text-white">
                  {user.name
                    .split(' ')
                    .map((n) => n[0])
                    .join('')
                    .slice(0, 2)}
                </div>
              )}
              <div className="min-w-0 flex-1">
                <div className="truncate text-xs font-semibold text-slate-900">{user.name}</div>
                <div className="text-[11px] text-slate-500">{user.role}</div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setAuthModalOpen(true)}
              className="mt-3 flex w-full items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              <UserCog className="h-3.5 w-3.5" />
              Switch Role / Sign In
            </button>
          </div>
        )}
      </aside>

      {/* Mobile Drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-slate-900/40"
            onClick={() => setMobileNavOpen(false)}
          />
          <aside className="relative flex w-64 flex-col bg-white">
            <div className="flex h-16 items-center justify-between border-b border-slate-200 px-5">
              <span className="font-display text-lg font-bold text-slate-900">FieldGrid</span>
              <button type="button" onClick={() => setMobileNavOpen(false)}>
                <X className="h-5 w-5 text-slate-500" />
              </button>
            </div>
            <nav className="flex-1 space-y-1 p-3">
              {navItems.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => {
                    setActiveTab(item.key);
                    setMobileNavOpen(false);
                  }}
                  className={`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-xs font-medium ${
                    activeTab === item.key
                      ? 'bg-blue-700 text-white'
                      : 'text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  {item.icon}
                  <span>{item.label}</span>
                </button>
              ))}
            </nav>
            {user && (
              <div className="border-t border-slate-200 p-4">
                <button
                  type="button"
                  onClick={() => {
                    setMobileNavOpen(false);
                    setAuthModalOpen(true);
                  }}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-medium text-slate-800"
                >
                  Switch Role ({user.role})
                </button>
              </div>
            )}
          </aside>
        </div>
      )}

      {/* Main Content Viewport */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top Header Contract: Breadcrumbs on left, 1 primary CTA on right */}
        <header className="no-print flex h-16 items-center justify-between gap-4 border-b border-slate-200 bg-white px-5 lg:px-8">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-100 lg:hidden"
              aria-label="Open navigation"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="flex items-center gap-2 text-xs text-slate-500 truncate">
              <span className="font-medium text-slate-700">FieldGrid</span>
              <span aria-hidden="true">/</span>
              <span className="font-semibold text-slate-900 truncate">{activeNavLabel}</span>
              {wsConnected && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="inline-flex items-center gap-1.5 text-[11px] text-emerald-700 whitespace-nowrap">
                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-600" />
                    Live Sync
                  </span>
                </>
              )}
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {user && (
              <button
                type="button"
                onClick={() => {
                  setActiveTab('tickets');
                }}
                className="rounded-lg bg-blue-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap shrink-0"
              >
                {user.role === 'Client' ? 'Support Portal' : 'Dispatch Console'}
              </button>
            )}
          </div>
        </header>

        <main className="mx-auto w-full max-w-[1400px] flex-1 p-5 lg:p-8">
          {loading ? (
            <div className="space-y-4">
              <div className="h-24 animate-pulse rounded-xl border border-slate-200 bg-white" />
              <div className="h-80 animate-pulse rounded-xl border border-slate-200 bg-white" />
            </div>
          ) : !user ? (
            <div className="mx-auto max-w-xl rounded-xl border border-red-200 bg-white p-6">
              <h2 className="font-display text-base font-semibold text-slate-900">
                Backend API Unavailable
              </h2>
              <p className="mt-2 text-xs leading-relaxed text-slate-600">
                {apiError || 'Unable to connect to the FieldGrid backend API.'}
              </p>
              <div className="mt-4 flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => void bootstrapSession()}
                  className="rounded-lg bg-blue-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-800"
                >
                  Retry Connection
                </button>
                <button
                  type="button"
                  onClick={() => setAuthModalOpen(true)}
                  className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  Open Sign-In Dialog
                </button>
              </div>
            </div>
          ) : (
            <>
              {activeTab === 'overview' && (
                <OverviewView
                  user={user}
                  summary={summary}
                  tickets={tickets}
                  stockItems={stockItems}
                  amcs={amcs}
                  notifications={notifications}
                  nowMs={nowMs}
                  onNavigateTab={(t) => setActiveTab(t as TabKey)}
                  onOpenTicket={(id) => {
                    setSelectedTicketId(id);
                    setActiveTab('tickets');
                  }}
                  onGenerateRestock={() => void handleGenerateRestockFromOverview()}
                />
              )}

              {activeTab === 'tickets' && (
                <TicketsJobcardsView
                  user={user}
                  tickets={tickets}
                  jobcards={jobcards}
                  clients={clients}
                  sites={sites}
                  assets={assets}
                  stockItems={stockItems}
                  technicians={technicians}
                  selectedTicketId={selectedTicketId}
                  onSelectTicketId={setSelectedTicketId}
                  nowMs={nowMs}
                  onRefreshAll={() => loadWorkspaceData(user)}
                />
              )}

              {activeTab === 'clients' && (
                <ClientsSitesView
                  user={user}
                  clients={clients}
                  onRefreshAll={() => loadWorkspaceData(user)}
                  onOpenTicket={(id) => {
                    setSelectedTicketId(id);
                    setActiveTab('tickets');
                  }}
                />
              )}

              {activeTab === 'inventory' && user.role !== 'Client' && (
                <InventoryView
                  user={user}
                  stockItems={stockItems}
                  movements={movements}
                  restockDrafts={restockDrafts}
                  onRefreshAll={() => loadWorkspaceData(user)}
                />
              )}

              {activeTab === 'billing' && user.role !== 'Technician' && (
                <BillingPaymentsView
                  user={user}
                  clients={clients}
                  sites={sites}
                  stockItems={stockItems}
                  quotes={quotes}
                  invoices={invoices}
                  payments={payments}
                  onRefreshAll={() => loadWorkspaceData(user)}
                />
              )}

              {activeTab === 'amc' && (
                <AmcNotificationsView
                  user={user}
                  amcs={amcs}
                  notifications={notifications}
                  inboundEmails={inboundEmails}
                  inboundConfig={inboundConfig}
                  clients={clients}
                  sites={sites}
                  onOpenTicket={(id) => {
                    setSelectedTicketId(id);
                    setActiveTab('tickets');
                  }}
                  onRefreshAll={() => loadWorkspaceData(user)}
                />
              )}
            </>
          )}
        </main>
      </div>

      <AuthModal
        open={authModalOpen}
        onClose={() => setAuthModalOpen(false)}
        onAuthenticated={(u) => void handleUserChange(u)}
      />
    </div>
  );
}
