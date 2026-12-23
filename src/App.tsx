import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Building2,
  Calculator,
  ClipboardCheck,
  FileSpreadsheet,
  LayoutDashboard,
  LogOut,
  Megaphone,
  Menu,
  MessageSquare,
  Package,
  Receipt,
  Search,
  Settings,
  ShieldCheck,
  UserCog,
  X,
} from 'lucide-react';
import {
  apiFetch,
  fetchAuthConfig,
  getAuthToken,
  getWebSocketUrl,
  logoutSession,
  restoreSession,
  setWorkspaceCurrency,
} from './lib/api.ts';
import { signOutFirebase } from './lib/firebase.ts';
import { AuthModal } from './components/AuthModal.tsx';
import { LoginPage } from './components/LoginPage.tsx';
import { OverviewView } from './components/OverviewView.tsx';
import { TicketsJobcardsView } from './components/TicketsJobcardsView.tsx';
import { ClientsSitesView } from './components/ClientsSitesView.tsx';
import { InventoryView } from './components/InventoryView.tsx';
import { BillingPaymentsView } from './components/BillingPaymentsView.tsx';
import { AmcNotificationsView } from './components/AmcNotificationsView.tsx';
import { ProjectCostTrackerView } from './components/ProjectCostTrackerView.tsx';
import { ExpenseManagerView } from './components/ExpenseManagerView.tsx';
import { EmailCampaignsView } from './components/EmailCampaignsView.tsx';
import { SettingsView } from './components/SettingsView.tsx';
import { TeamChatView } from './components/TeamChatView.tsx';
import { GlobalSearchModal, type SearchResultAction } from './components/GlobalSearchModal.tsx';
import type {
  AmcContractRecord,
  AppSettingsRecord,
  AssetRecord,
  BillingProfile,
  ClientRecord,
  DashboardSummary,
  InboundEmailConfigStatus,
  InboundEmailRecord,
  InvoiceRecord,
  JobcardRecord,
  NotificationLogRecord,
  PaymentRecord,
  ProjectRecord,
  QuoteRecord,
  RestockDraftRecord,
  SiteRecord,
  StockItemRecord,
  StockMovementRecord,
  TicketRecord,
  UserAccount,
} from '../shared/types.ts';

type TabKey =
  | 'overview'
  | 'tickets'
  | 'clients'
  | 'inventory'
  | 'projects'
  | 'expenses'
  | 'billing'
  | 'campaigns'
  | 'team'
  | 'amc'
  | 'settings';

export default function App() {
  const [user, setUser] = useState<UserAccount | null>(null);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<TabKey>('overview');
  const [settingsNavIntent, setSettingsNavIntent] = useState<{
    subTab?: 'general' | 'users' | 'audit' | 'firebase' | 'resend' | 'paystack' | 'templates';
    templateKey?: 'campaign';
  }>({});
  const [paystackReturnNotice, setPaystackReturnNotice] = useState<{
    type: 'ok' | 'err' | 'info';
    text: string;
  } | null>(null);
  const paystackHandledRef = useRef<string | null>(null);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [selectedTicketId, setSelectedTicketId] = useState<number | null>(null);
  const [selectedClientId, setSelectedClientId] = useState<number | null>(null);
  const [wsConnected, setWsConnected] = useState(false);
  const [loading, setLoading] = useState(true);
  const [apiError, setApiError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [portalTitle, setPortalTitle] = useState('ISMP');
  const [companyName, setCompanyName] = useState('Codexict Solutions Ltd');
  const [billingProfile, setBillingProfile] = useState<BillingProfile | undefined>(undefined);
  const [apdfConfigured, setApdfConfigured] = useState<boolean>(false);
  const [googleAuthEnabled, setGoogleAuthEnabled] = useState(true);
  const [needsAdminSetup, setNeedsAdminSetup] = useState(false);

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
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [unreadMentions, setUnreadMentions] = useState(0);
  const [teamRefreshSignal, setTeamRefreshSignal] = useState(0);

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
        apiFetch<{ items: ProjectRecord[] }>('/projects').then((r) => setProjects(r.items)),
        apiFetch<{ items: unknown[] }>('/team/mentions/unread')
          .then((r) => setUnreadMentions(Array.isArray(r.items) ? r.items.length : 0))
          .catch(() => {}),
      );
    } else {
      setStockItems([]);
      setMovements([]);
      setProjects([]);
      setUnreadMentions(0);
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

  const bootstrapAppConfig = useCallback(async () => {
    setLoading(true);
    setApiError(null);
    try {
      const cfg = await fetchAuthConfig();
      if (cfg.support_portal_title) setPortalTitle(cfg.support_portal_title);
      if (cfg.company_name) setCompanyName(cfg.company_name);
      if (cfg.default_currency) setWorkspaceCurrency(cfg.default_currency);
      if (cfg.billing_profile) setBillingProfile(cfg.billing_profile);
      setApdfConfigured(Boolean(cfg.apdf_configured));
      setGoogleAuthEnabled(cfg.google_auth_enabled);
      setNeedsAdminSetup(Boolean(cfg.needs_admin_setup));

      const restored = await restoreSession();
      if (restored?.user) {
        setUser(restored.user);
        await loadWorkspaceData(restored.user);
      }
    } catch (err) {
      setApiError(
        err instanceof Error
          ? err.message
          : 'Unable to reach Codexict CRM backend API.',
      );
    } finally {
      setLoading(false);
    }
  }, [loadWorkspaceData]);

  // Load public workspace branding, currency (KSh), and SSO config on startup
  useEffect(() => {
    void bootstrapAppConfig();
  }, [bootstrapAppConfig]);

  // Verify Paystack hosted-checkout redirect returns (?reference=... or ?trxref=...)
  useEffect(() => {
    if (!user || user.role === 'Technician') return;
    const params = new URLSearchParams(window.location.search);
    const ref = (params.get('reference') || params.get('trxref') || '').trim();
    if (!ref || paystackHandledRef.current === ref) return;
    paystackHandledRef.current = ref;

    params.delete('reference');
    params.delete('trxref');
    const qs = params.toString();
    const cleanUrl = `${window.location.pathname}${qs ? `?${qs}` : ''}${window.location.hash}`;
    window.history.replaceState({}, '', cleanUrl);
    setActiveTab('billing');

    void (async () => {
      try {
        const res = await apiFetch<{
          status: 'Success' | 'Pending' | 'Failed';
          alreadySettled?: boolean;
          gateway_response: string;
        }>('/payments/paystack/verify', {
          method: 'POST',
          body: JSON.stringify({ reference: ref }),
        });

        if (res.status === 'Success') {
          setPaystackReturnNotice({
            type: 'ok',
            text: res.alreadySettled
              ? `Paystack payment ${ref} was already verified and applied.`
              : `Paystack payment ${ref} verified and recorded successfully.`,
          });
          await loadWorkspaceData(user);
        } else if (res.status === 'Failed') {
          setPaystackReturnNotice({
            type: 'err',
            text: `Paystack payment ${ref} failed: ${res.gateway_response || 'Declined'}`,
          });
        } else {
          setPaystackReturnNotice({
            type: 'info',
            text: `Paystack payment ${ref} is still pending (${res.gateway_response || 'awaiting confirmation'}).`,
          });
        }
      } catch (err) {
        setPaystackReturnNotice({
          type: 'err',
          text: err instanceof Error ? err.message : `Unable to verify Paystack payment ${ref}.`,
        });
      }
    })();
  }, [user, loadWorkspaceData]);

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
      ws.onmessage = (ev) => {
        try {
          const parsed = typeof ev.data === 'string' ? (JSON.parse(ev.data) as { event?: string }) : null;
          if (parsed?.event === 'team:message' || parsed?.event === 'team:mention') {
            setTeamRefreshSignal((n) => n + 1);
            if (user.role !== 'Client') {
              void apiFetch<{ items: unknown[] }>('/team/mentions/unread')
                .then((r) => setUnreadMentions(Array.isArray(r.items) ? r.items.length : 0))
                .catch(() => {});
            }
            return;
          }
        } catch {
          // Fall through to full refresh for non-JSON frames
        }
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

  const handleSignOut = useCallback(() => {
    void logoutSession();
    void signOutFirebase().catch(() => {});
    setUser(null);
    setWsConnected(false);
    setSelectedTicketId(null);
    setActiveTab('overview');
    setSummary(null);
    setClients([]);
    setSites([]);
    setAssets([]);
    setAmcs([]);
    setStockItems([]);
    setMovements([]);
    setRestockDrafts([]);
    setQuotes([]);
    setInvoices([]);
    setPayments([]);
    setTickets([]);
    setJobcards([]);
    setTechnicians([]);
    setNotifications([]);
    setInboundEmails([]);
    setProjects([]);
    setUnreadMentions(0);
  }, []);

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
      items.push(
        {
          key: 'inventory',
          label: 'Stock & Inventory',
          icon: <Package className="h-4 w-4" />,
        },
        {
          key: 'projects',
          label: 'Project Costs',
          icon: <Calculator className="h-4 w-4" />,
        },
      );
    }
    if (user.role !== 'Technician') {
      items.push({
        key: 'billing',
        label: 'Quotes, Invoices & Pay',
        icon: <FileSpreadsheet className="h-4 w-4" />,
      });
    }
    if (user.role === 'Admin' || user.role === 'Dispatcher') {
      items.push(
        {
          key: 'expenses',
          label: 'Expense Manager',
          icon: <Receipt className="h-4 w-4" />,
        },
        {
          key: 'campaigns',
          label: 'Email Campaigns',
          icon: <Megaphone className="h-4 w-4" />,
        },
      );
    }
    if (user.role !== 'Client') {
      items.push({
        key: 'team',
        label: 'Team Chat',
        icon: <MessageSquare className="h-4 w-4" />,
      });
    }
    items.push({
      key: 'amc',
      label: user.role === 'Client' ? 'AMC & Email Logs' : 'AMC & Notifications',
      icon: <ShieldCheck className="h-4 w-4" />,
    });
    if (user.role === 'Admin') {
      items.push({
        key: 'settings',
        label: 'Settings',
        icon: <Settings className="h-4 w-4" />,
      });
    }
    return items;
  }, [user]);

  const activeNavLabel = navItems.find((n) => n.key === activeTab)?.label || 'Overview';

  function handleSettingsUpdated(next: AppSettingsRecord, nextBillingProfile?: BillingProfile) {
    if (next.support_portal_title) {
      setPortalTitle(next.support_portal_title);
    }
    if (next.company_name) {
      setCompanyName(next.company_name);
    }
    if (next.default_currency) {
      setWorkspaceCurrency(next.default_currency);
    }
    if (nextBillingProfile) {
      setBillingProfile(nextBillingProfile);
    }
    setGoogleAuthEnabled(next.google_auth_enabled);
  }

  async function handleGenerateRestockFromOverview() {
    await apiFetch('/stock/restock-drafts/generate', { method: 'POST' });
    if (user) await loadWorkspaceData(user);
    setActiveTab('inventory');
  }

  useEffect(() => {
    if (!user) return;
    function onKeyDown(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen((prev) => !prev);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [user]);

  function handleSearchSelect(action: SearchResultAction) {
    switch (action.kind) {
      case 'ticket':
        setSelectedTicketId(action.id);
        setActiveTab('tickets');
        break;
      case 'client':
        setSelectedClientId(action.id);
        setActiveTab('clients');
        break;
      case 'invoice':
      case 'quote':
        setActiveTab('billing');
        break;
      case 'project':
        setActiveTab('projects');
        break;
      case 'stock':
        setActiveTab('inventory');
        break;
    }
  }

  if (loading && !user) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F8FAFC] p-6">
        <div className="w-full max-w-md space-y-4">
          <div className="h-12 animate-pulse rounded-xl border border-slate-200 bg-white" />
          <div className="h-72 animate-pulse rounded-xl border border-slate-200 bg-white" />
        </div>
      </div>
    );
  }

  if (!user && apiError) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F8FAFC] p-6">
        <div className="w-full max-w-md rounded-xl border border-red-200 bg-white p-6">
          <h2 className="font-display text-base font-semibold text-slate-900">
            Backend API Unavailable
          </h2>
          <p className="mt-2 text-xs leading-relaxed text-slate-600">
            {apiError || 'Unable to connect to the Codexict CRM backend API.'}
          </p>
          <div className="mt-4 flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => void bootstrapAppConfig()}
              className="rounded-lg bg-blue-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-800"
            >
              Retry Connection
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <LoginPage
        portalTitle={portalTitle}
        companyName={companyName}
        googleEnabled={googleAuthEnabled}
        needsAdminSetup={needsAdminSetup}
        onAuthenticated={(u) => {
          setNeedsAdminSetup(false);
          void handleUserChange(u);
        }}
      />
    );
  }

  return (
    <div className="flex min-h-screen bg-[#F8FAFC] text-[#0F172A]">
      {/* Desktop Sidebar */}
      <aside className="no-print hidden w-64 shrink-0 flex-col border-r border-slate-200 bg-white lg:flex">
        <div className="flex h-16 items-center gap-2.5 border-b border-slate-200 px-5">
          <img
            src="/assets/aistudio/ISMP_logo_2_956d0cb7.jpeg"
            alt="ISMP"
            className="h-8 w-8 shrink-0 rounded-lg object-cover border border-slate-200"
          />
          <div className="min-w-0 leading-tight">
            <div className="truncate font-display text-sm font-bold tracking-tight text-slate-900">
              {portalTitle}
            </div>
            <div className="truncate text-[10px] font-medium text-slate-500">
              {companyName}
            </div>
          </div>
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
                <span className="flex-1 truncate">{item.label}</span>
                {item.key === 'team' && unreadMentions > 0 && (
                  <span
                    className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold tabular-nums ${
                      active ? 'bg-white text-blue-700' : 'bg-red-600 text-white'
                    }`}
                  >
                    {unreadMentions}
                  </span>
                )}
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
            <div className="mt-3 flex items-center gap-2">
              <button
                type="button"
                onClick={() => setAuthModalOpen(true)}
                className="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
              >
                <UserCog className="h-3.5 w-3.5" />
                Switch Account
              </button>
              <button
                type="button"
                onClick={handleSignOut}
                title="Sign out"
                aria-label="Sign out"
                className="flex items-center justify-center rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
              >
                <LogOut className="h-3.5 w-3.5" />
              </button>
            </div>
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
              <div className="flex min-w-0 items-center gap-2.5">
                <img
                  src="/assets/aistudio/ISMP_logo_2_956d0cb7.jpeg"
                  alt="ISMP"
                  className="h-7 w-7 shrink-0 rounded-lg object-cover border border-slate-200"
                />
                <span className="truncate font-display text-sm font-bold text-slate-900">
                  {portalTitle}
                </span>
              </div>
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
                  <span className="flex-1">{item.label}</span>
                  {item.key === 'team' && unreadMentions > 0 && (
                    <span
                      className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold tabular-nums ${
                        activeTab === item.key ? 'bg-white text-blue-700' : 'bg-red-600 text-white'
                      }`}
                    >
                      {unreadMentions}
                    </span>
                  )}
                </button>
              ))}
            </nav>
            {user && (
              <div className="space-y-2 border-t border-slate-200 p-4">
                <button
                  type="button"
                  onClick={() => {
                    setMobileNavOpen(false);
                    setAuthModalOpen(true);
                  }}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-medium text-slate-800"
                >
                  Switch Account ({user.role})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMobileNavOpen(false);
                    handleSignOut();
                  }}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  Sign Out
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
              <span className="font-medium text-slate-700">{portalTitle}</span>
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

          <div className="flex items-center gap-2.5 shrink-0">
            {user && (
              <>
                <button
                  type="button"
                  onClick={() => setSearchOpen(true)}
                  aria-label="Global search"
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-600 transition-colors hover:border-slate-300 hover:bg-slate-100 hover:text-slate-900"
                >
                  <Search className="h-3.5 w-3.5 text-slate-400" />
                  <span className="hidden sm:inline">Search...</span>
                  <kbd className="hidden rounded border border-slate-300 bg-white px-1.5 py-0.5 font-mono text-[10px] text-slate-500 md:inline">
                    ⌘K
                  </kbd>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setActiveTab('tickets');
                  }}
                  className="rounded-lg bg-blue-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap shrink-0"
                >
                  {user.role === 'Client' ? 'Support Portal' : 'Dispatch Console'}
                </button>
              </>
            )}
          </div>
        </header>

        <main className="mx-auto w-full max-w-[1400px] flex-1 p-5 lg:p-8">
          {loading ? (
            <div className="space-y-4">
              <div className="h-24 animate-pulse rounded-xl border border-slate-200 bg-white" />
              <div className="h-80 animate-pulse rounded-xl border border-slate-200 bg-white" />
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
                  selectedClientIdExternal={selectedClientId}
                  billingProfile={billingProfile}
                  companyName={companyName}
                  apdfConfigured={apdfConfigured}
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
                  clients={clients}
                  assets={assets}
                  onRefreshAll={() => loadWorkspaceData(user)}
                />
              )}

              {activeTab === 'projects' && user.role !== 'Client' && (
                <ProjectCostTrackerView
                  user={user}
                  projects={projects}
                  clients={clients}
                  sites={sites}
                  quotes={quotes}
                  invoices={invoices}
                  stockItems={stockItems}
                  staffUsers={technicians}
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
                  companyName={companyName}
                  billingProfile={billingProfile}
                  apdfConfigured={apdfConfigured}
                  paystackNotice={paystackReturnNotice}
                  onDismissPaystackNotice={() => setPaystackReturnNotice(null)}
                  onOpenPaystackSettings={
                    user.role === 'Admin'
                      ? () => {
                          setSettingsNavIntent({ subTab: 'paystack' });
                          setActiveTab('settings');
                        }
                      : undefined
                  }
                  onRefreshAll={() => loadWorkspaceData(user)}
                />
              )}

              {activeTab === 'expenses' &&
                (user.role === 'Admin' || user.role === 'Dispatcher') && (
                  <ExpenseManagerView
                    user={user}
                    projects={projects}
                    onRefreshAll={() => loadWorkspaceData(user)}
                  />
                )}

              {activeTab === 'campaigns' &&
                (user.role === 'Admin' || user.role === 'Dispatcher') && (
                  <EmailCampaignsView
                    user={user}
                    clients={clients}
                    companyName={companyName}
                    onNavigateSettings={() => {
                      setSettingsNavIntent({ subTab: 'templates', templateKey: 'campaign' });
                      setActiveTab('settings');
                    }}
                    onRefreshAll={() => loadWorkspaceData(user)}
                  />
                )}

              {activeTab === 'team' && user.role !== 'Client' && (
                <TeamChatView
                  user={user}
                  tickets={tickets}
                  onOpenTicket={(id) => {
                    setSelectedTicketId(id);
                    setActiveTab('tickets');
                  }}
                  onMentionsRead={() => setUnreadMentions(0)}
                  refreshSignal={teamRefreshSignal}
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

              {activeTab === 'settings' && user.role === 'Admin' && (
                <SettingsView
                  currentUser={user}
                  clients={clients}
                  initialSubTab={settingsNavIntent.subTab}
                  initialTemplateKey={settingsNavIntent.templateKey}
                  onSettingsUpdated={handleSettingsUpdated}
                  onUserUpdated={(updatedUser) => void handleUserChange(updatedUser)}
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

      {user && (
        <GlobalSearchModal
          open={searchOpen}
          user={user}
          tickets={tickets}
          clients={clients}
          invoices={invoices}
          quotes={quotes}
          projects={projects}
          stockItems={stockItems}
          onClose={() => setSearchOpen(false)}
          onSelect={handleSearchSelect}
        />
      )}
    </div>
  );
}
