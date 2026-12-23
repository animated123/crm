import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  Building2,
  FileText,
  HardDrive,
  MapPin,
  Maximize2,
  Minimize2,
  Pencil,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import { apiFetch, formatCurrency, formatDateOnly } from '../lib/api.ts';
import { ClientStatementModal } from './ClientStatementModal.tsx';
import type {
  AmcContractRecord,
  AssetRecord,
  BillingProfile,
  ClientRecord,
  InvoiceRecord,
  QuoteRecord,
  SiteRecord,
  TicketRecord,
  UserAccount,
} from '../../shared/types.ts';

interface ClientsSitesViewProps {
  user: UserAccount;
  clients: ClientRecord[];
  selectedClientIdExternal?: number | null;
  billingProfile?: BillingProfile;
  companyName?: string;
  apdfConfigured?: boolean;
  onRefreshAll: () => Promise<void>;
  onOpenTicket: (ticketId: number) => void;
}

export const ClientsSitesView: React.FC<ClientsSitesViewProps> = ({
  user,
  clients,
  selectedClientIdExternal = null,
  billingProfile,
  companyName,
  apdfConfigured = false,
  onRefreshAll,
  onOpenTicket,
}) => {
  const [selectedClientId, setSelectedClientId] = useState<number | null>(
    selectedClientIdExternal ?? clients[0]?.id ?? null,
  );
  const [statementOpen, setStatementOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [profile, setProfile] = useState<{
    client: ClientRecord;
    sites: SiteRecord[];
    assets: AssetRecord[];
    amcs: AmcContractRecord[];
    tickets: TicketRecord[];
    quotes: QuoteRecord[];
    invoices: InvoiceRecord[];
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [fullPageMode, setFullPageMode] = useState(false);

  // Modals
  const [clientModal, setClientModal] = useState(false);
  const [editingClientId, setEditingClientId] = useState<number | null>(null);
  const [deleteConfirmClient, setDeleteConfirmClient] = useState<ClientRecord | null>(null);
  const [clientActionError, setClientActionError] = useState('');
  const [savingClient, setSavingClient] = useState(false);
  const [siteModal, setSiteModal] = useState(false);
  const [assetModal, setAssetModal] = useState(false);

  // Forms
  const [cForm, setCForm] = useState({
    type: 'Corporate' as 'Corporate' | 'Individual',
    name: '',
    contact_person: '',
    email: '',
    phone: '',
    tax_id: '',
    billing_address: '',
    payment_terms: 'Net 15',
    notes: '',
  });
  const [sForm, setSForm] = useState({
    name: '',
    branch_code: '',
    address: '',
    city: 'Nairobi',
    site_contact: '',
    site_phone: '',
    access_notes: '',
  });
  const [aForm, setAForm] = useState({
    site_id: '',
    name: '',
    category: 'Networking',
    brand_model: '',
    serial_number: '',
    mac_address: '',
    ip_address: '',
    install_date: new Date().toISOString().slice(0, 10),
    warranty_expiry: '',
    notes: '',
  });

  const canEdit = user.role === 'Admin' || user.role === 'Dispatcher';
  const canAddAsset = canEdit || user.role === 'Technician';

  useEffect(() => {
    if (clients.length === 0) {
      setSelectedClientId(null);
      setProfile(null);
      setFullPageMode(false);
      return;
    }
    if (!selectedClientId || !clients.some((c) => c.id === selectedClientId)) {
      setSelectedClientId(clients[0].id);
    }
  }, [clients, selectedClientId]);

  useEffect(() => {
    if (selectedClientIdExternal && clients.some((c) => c.id === selectedClientIdExternal)) {
      setSelectedClientId(selectedClientIdExternal);
    }
  }, [selectedClientIdExternal, clients]);

  useEffect(() => {
    if (selectedClientId) {
      void loadClientProfile(selectedClientId);
    }
  }, [selectedClientId]);

  async function loadClientProfile(id: number) {
    setLoading(true);
    try {
      const data = await apiFetch<NonNullable<typeof profile>>(`/clients/${id}`);
      setProfile(data);
      if (data.sites.length > 0) {
        setAForm((prev) => ({ ...prev, site_id: String(data.sites[0].id) }));
      }
    } finally {
      setLoading(false);
    }
  }

  function openNewClientModal() {
    setEditingClientId(null);
    setClientActionError('');
    setCForm({
      type: 'Corporate',
      name: '',
      contact_person: '',
      email: '',
      phone: '',
      tax_id: '',
      billing_address: '',
      payment_terms: 'Net 15',
      notes: '',
    });
    setClientModal(true);
  }

  function openEditClientModal(client: ClientRecord) {
    setEditingClientId(client.id);
    setClientActionError('');
    setCForm({
      type: client.type,
      name: client.name,
      contact_person: client.contact_person,
      email: client.email,
      phone: client.phone,
      tax_id: client.tax_id || '',
      billing_address: client.billing_address || '',
      payment_terms: client.payment_terms || 'Net 15',
      notes: client.notes || '',
    });
    setClientModal(true);
  }

  async function handleSaveClient(e: React.FormEvent) {
    e.preventDefault();
    setSavingClient(true);
    setClientActionError('');
    try {
      if (editingClientId) {
        await apiFetch<{ item: ClientRecord }>(`/clients/${editingClientId}`, {
          method: 'PATCH',
          body: JSON.stringify(cForm),
        });
        setClientModal(false);
        await onRefreshAll();
        await loadClientProfile(editingClientId);
      } else {
        const res = await apiFetch<{ item: ClientRecord }>('/clients', {
          method: 'POST',
          body: JSON.stringify(cForm),
        });
        setClientModal(false);
        await onRefreshAll();
        setSelectedClientId(res.item.id);
      }
    } catch (err) {
      setClientActionError(err instanceof Error ? err.message : 'Unable to save client.');
    } finally {
      setSavingClient(false);
    }
  }

  async function handleConfirmDeleteClient() {
    if (!deleteConfirmClient) return;
    setSavingClient(true);
    setClientActionError('');
    const deletedId = deleteConfirmClient.id;
    try {
      await apiFetch(`/clients/${deletedId}`, { method: 'DELETE' });
      setDeleteConfirmClient(null);
      setProfile(null);
      const remaining = clients.filter((c) => c.id !== deletedId);
      setSelectedClientId(remaining[0]?.id ?? null);
      await onRefreshAll();
    } catch (err) {
      setClientActionError(err instanceof Error ? err.message : 'Unable to delete client.');
    } finally {
      setSavingClient(false);
    }
  }

  async function handleCreateSite(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedClientId) return;
    await apiFetch('/sites', {
      method: 'POST',
      body: JSON.stringify({ ...sForm, client_id: selectedClientId }),
    });
    setSiteModal(false);
    setSForm({
      name: '',
      branch_code: '',
      address: '',
      city: 'Nairobi',
      site_contact: '',
      site_phone: '',
      access_notes: '',
    });
    await onRefreshAll();
    await loadClientProfile(selectedClientId);
  }

  async function handleCreateAsset(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedClientId) return;
    await apiFetch('/assets', {
      method: 'POST',
      body: JSON.stringify({ ...aForm, client_id: selectedClientId, site_id: Number(aForm.site_id) }),
    });
    setAssetModal(false);
    setAForm((prev) => ({
      ...prev,
      name: '',
      brand_model: '',
      serial_number: '',
      mac_address: '',
      ip_address: '',
      notes: '',
    }));
    await onRefreshAll();
    await loadClientProfile(selectedClientId);
  }

  const filteredClients = clients.filter((c) => {
    const q = search.trim().toLowerCase();
    return (
      !q ||
      `${c.client_code} ${c.name} ${c.contact_person} ${c.email}`.toLowerCase().includes(q)
    );
  });

  const isFullPage = fullPageMode && Boolean(selectedClientId);

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
      {/* Left Directory */}
      {!isFullPage && (
        <div className="rounded-xl border border-slate-200 bg-white lg:col-span-4">
          <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3.5">
            <div>
              <h2 className="font-display text-sm font-semibold text-slate-900">
                Clients ({filteredClients.length})
              </h2>
              <p className="text-[11px] text-slate-400">Double-click a client for full page</p>
            </div>
            {canEdit && (
              <button
                type="button"
                onClick={openNewClientModal}
                className="inline-flex items-center gap-1 rounded-lg bg-blue-700 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap"
              >
                <Plus className="h-3.5 w-3.5" />
                Add Client
              </button>
            )}
          </div>
          <div className="border-b border-slate-200 p-3">
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search name, code, contact..."
              className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs focus:border-blue-600 focus:outline-none"
            />
          </div>
          <div className="divide-y divide-slate-100">
            {filteredClients.map((c) => {
              const active = selectedClientId === c.id;
              return (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setSelectedClientId(c.id)}
                  onDoubleClick={() => {
                    setSelectedClientId(c.id);
                    setFullPageMode(true);
                  }}
                  title="Click to preview · Double-click to open full page"
                  className={`block w-full px-4 py-3.5 text-left transition-colors ${
                    active ? 'bg-blue-50/70' : 'hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-xs font-semibold text-slate-900">{c.name}</span>
                    <span className="font-mono text-[11px] text-slate-500">{c.client_code}</span>
                  </div>
                  <div className="mt-1 text-xs text-slate-600">
                    {c.type} · {c.contact_person}
                  </div>
                  <div className="mt-1 font-mono text-[11px] text-slate-500 tabular-nums">
                    {c.site_count ?? 0} sites · {c.asset_count ?? 0} assets · {c.open_ticket_count ?? 0} open tickets
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Right Client Workspace */}
      <div className={`space-y-6 ${isFullPage ? 'lg:col-span-12' : 'lg:col-span-8'}`}>
        {isFullPage && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-5 py-3">
            <button
              type="button"
              onClick={() => setFullPageMode(false)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Back to Clients List
            </button>
            {profile && (
              <span className="font-mono text-xs text-slate-500">
                {profile.client.client_code} · {profile.client.name}
              </span>
            )}
          </div>
        )}
        {loading || !profile ? (
          <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-xs text-slate-500">
            Select a client to inspect sites, asset registry, and linked records.
          </div>
        ) : (
          <>
            {/* Client Summary Header */}
            <section className="rounded-xl border border-slate-200 bg-white p-5">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <div className="flex items-center gap-2 text-xs text-slate-500">
                    <Building2 className="h-3.5 w-3.5" />
                    <span className="font-mono">{profile.client.client_code}</span>
                    <span aria-hidden="true">·</span>
                    <span>{profile.client.type} Account</span>
                    <span aria-hidden="true">·</span>
                    <span>Terms: {profile.client.payment_terms}</span>
                  </div>
                  <h2 className="mt-1 font-display text-lg font-semibold text-slate-900">
                    {profile.client.name}
                  </h2>
                  <p className="mt-1 text-xs text-slate-600">{profile.client.billing_address}</p>
                  {profile.client.notes && (
                    <p className="mt-1 text-[11px] text-slate-500">{profile.client.notes}</p>
                  )}
                </div>
                <div className="flex flex-col items-end gap-2.5 text-right text-xs text-slate-600">
                  <div>
                    <div className="font-medium text-slate-900">{profile.client.contact_person}</div>
                    <div>{profile.client.email}</div>
                    <div className="font-mono">{profile.client.phone}</div>
                    {profile.client.tax_id && (
                      <div className="mt-1 font-mono text-[11px] text-slate-500">
                        Tax ID: {profile.client.tax_id}
                      </div>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    {user.role !== 'Technician' && (
                      <button
                        type="button"
                        onClick={() => setStatementOpen(true)}
                        className="inline-flex items-center gap-1 rounded-lg border border-blue-300 bg-blue-50 px-2.5 py-1.5 text-[11px] font-medium text-blue-800 hover:bg-blue-100 whitespace-nowrap"
                      >
                        <FileText className="h-3 w-3" />
                        Statement
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setFullPageMode((v) => !v)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                    >
                      {isFullPage ? (
                        <>
                          <Minimize2 className="h-3 w-3" />
                          Split View
                        </>
                      ) : (
                        <>
                          <Maximize2 className="h-3 w-3" />
                          Full Page
                        </>
                      )}
                    </button>
                    {canEdit && (
                      <>
                        <button
                          type="button"
                          onClick={() => openEditClientModal(profile.client)}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                        >
                          <Pencil className="h-3 w-3" />
                          Edit Client
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setClientActionError('');
                            setDeleteConfirmClient(profile.client);
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-red-700 hover:bg-red-50 whitespace-nowrap"
                        >
                          <Trash2 className="h-3 w-3" />
                          Delete
                        </button>
                      </>
                    )}
                  </div>
                </div>
              </div>
            </section>

            {/* Sites / Branches */}
            <section className="rounded-xl border border-slate-200 bg-white">
              <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
                <div className="flex items-center gap-2">
                  <MapPin className="h-4 w-4 text-slate-500" />
                  <h3 className="font-display text-sm font-semibold text-slate-900">
                    Physical Sites &amp; Branches ({profile.sites.length})
                  </h3>
                </div>
                {canEdit && (
                  <button
                    type="button"
                    onClick={() => setSiteModal(true)}
                    className="text-xs font-medium text-blue-700 hover:text-blue-800 whitespace-nowrap"
                  >
                    + Add Site
                  </button>
                )}
              </div>
              <div className="divide-y divide-slate-100">
                {profile.sites.map((s) => (
                  <div key={s.id} className="flex flex-col justify-between gap-2 px-5 py-3.5 sm:flex-row">
                    <div>
                      <div className="flex items-center gap-2 text-xs font-semibold text-slate-900">
                        <span>{s.name}</span>
                        {s.branch_code && (
                          <span className="font-mono text-[11px] font-normal text-slate-500">
                            ({s.branch_code})
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 text-xs text-slate-600">
                        {s.address}, {s.city}
                      </div>
                      {s.access_notes && (
                        <div className="mt-1 text-[11px] text-slate-500">
                          Access: {s.access_notes}
                        </div>
                      )}
                    </div>
                    <div className="text-left text-xs text-slate-600 sm:text-right">
                      <div>{s.site_contact || '—'}</div>
                      <div className="font-mono">{s.site_phone}</div>
                    </div>
                  </div>
                ))}
              </div>
            </section>

            {/* Site Asset Registry */}
            <section className="rounded-xl border border-slate-200 bg-white">
              <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
                <div className="flex items-center gap-2">
                  <HardDrive className="h-4 w-4 text-slate-500" />
                  <h3 className="font-display text-sm font-semibold text-slate-900">
                    Installed Asset Registry ({profile.assets.length})
                  </h3>
                </div>
                {canAddAsset && profile.sites.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setAssetModal(true)}
                    className="text-xs font-medium text-blue-700 hover:text-blue-800 whitespace-nowrap"
                  >
                    + Register Asset
                  </button>
                )}
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/70 font-medium text-slate-500">
                      <th className="px-5 py-2.5">Asset &amp; Model</th>
                      <th className="px-4 py-2.5">Site</th>
                      <th className="px-4 py-2.5">Serial / MAC / IP</th>
                      <th className="px-4 py-2.5">Warranty</th>
                      <th className="px-5 py-2.5 text-right">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {profile.assets.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="px-5 py-8 text-center text-slate-500">
                          No hardware assets registered for this client yet.
                        </td>
                      </tr>
                    ) : (
                      profile.assets.map((a) => (
                        <tr key={a.id} className="hover:bg-slate-50">
                          <td className="px-5 py-3 align-top">
                            <div className="font-medium text-slate-900">{a.name}</div>
                            <div className="text-[11px] text-slate-500">
                              {a.category} · {a.brand_model}
                            </div>
                          </td>
                          <td className="px-4 py-3 align-top text-slate-700">{a.site_name}</td>
                          <td className="px-4 py-3 align-top font-mono text-[11px] text-slate-600">
                            <div>SN: {a.serial_number || '—'}</div>
                            <div>
                              {a.ip_address ? `IP: ${a.ip_address}` : ''}
                              {a.mac_address ? ` · ${a.mac_address}` : ''}
                            </div>
                          </td>
                          <td className="px-4 py-3 align-top font-mono text-[11px] text-slate-600">
                            {formatDateOnly(a.warranty_expiry)}
                          </td>
                          <td className="px-5 py-3 text-right align-top">
                            <span
                              className={`font-medium ${
                                a.status === 'Active'
                                  ? 'text-emerald-700'
                                  : a.status === 'Maintenance'
                                    ? 'text-amber-700'
                                    : 'text-slate-500'
                              }`}
                            >
                              {a.status}
                            </span>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </section>

            {/* Linked Tickets & Invoices */}
            <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
              <section className="rounded-xl border border-slate-200 bg-white">
                <div className="border-b border-slate-200 px-5 py-3.5">
                  <h3 className="font-display text-sm font-semibold text-slate-900">
                    Linked Tickets ({profile.tickets.length})
                  </h3>
                </div>
                <div className="divide-y divide-slate-100">
                  {profile.tickets.length === 0 ? (
                    <div className="p-5 text-xs text-slate-500">No tickets logged.</div>
                  ) : (
                    profile.tickets.map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => onOpenTicket(t.id)}
                        className="flex w-full items-center justify-between px-5 py-3 text-left text-xs hover:bg-slate-50"
                      >
                        <div className="min-w-0 pr-3">
                          <div className="font-mono font-medium text-slate-900">
                            {t.ticket_number}
                          </div>
                          <div className="truncate text-slate-700">{t.title}</div>
                        </div>
                        <span className="shrink-0 text-slate-600">{t.status}</span>
                      </button>
                    ))
                  )}
                </div>
              </section>

              <section className="rounded-xl border border-slate-200 bg-white">
                <div className="border-b border-slate-200 px-5 py-3.5">
                  <h3 className="font-display text-sm font-semibold text-slate-900">
                    Invoices &amp; AMC Contracts
                  </h3>
                </div>
                <div className="divide-y divide-slate-100">
                  {profile.invoices.map((inv) => (
                    <div key={inv.id} className="flex items-center justify-between px-5 py-3 text-xs">
                      <div>
                        <div className="font-mono font-medium text-slate-900">
                          {inv.invoice_number}
                        </div>
                        <div className="text-slate-600">{inv.status}</div>
                      </div>
                      <div className="text-right font-mono tabular-nums">
                        <div className="font-medium text-slate-900">
                          {formatCurrency(inv.total_amount)}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          Due {formatCurrency(inv.balance_due)}
                        </div>
                      </div>
                    </div>
                  ))}
                  {profile.amcs.map((m) => (
                    <div key={m.id} className="flex items-center justify-between px-5 py-3 text-xs">
                      <div>
                        <div className="font-mono font-medium text-slate-900">
                          {m.contract_number}
                        </div>
                        <div className="text-slate-600">{m.tier}</div>
                      </div>
                      <div className="text-right text-[11px] text-slate-600">
                        <div>{m.status}</div>
                        <div>Ends {formatDateOnly(m.end_date)}</div>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            </div>
          </>
        )}
      </div>

      {/* Add / Edit Client Modal */}
      {clientModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4">
          <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <h3 className="font-display text-base font-semibold text-slate-900">
                {editingClientId ? 'Edit Client Account' : 'Add New Client'}
              </h3>
              <button type="button" onClick={() => setClientModal(false)}>
                <X className="h-4 w-4 text-slate-400" />
              </button>
            </div>
            <form onSubmit={handleSaveClient} className="space-y-3 p-6 text-xs">
              {clientActionError && (
                <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-red-800">
                  {clientActionError}
                </div>
              )}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Client Type</label>
                  <select
                    value={cForm.type}
                    onChange={(e) =>
                      setCForm({ ...cForm, type: e.target.value as 'Corporate' | 'Individual' })
                    }
                    className="w-full rounded-lg border border-slate-300 px-3 py-2"
                  >
                    <option value="Corporate">Corporate</option>
                    <option value="Individual">Individual</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Payment Terms</label>
                  <select
                    value={cForm.payment_terms}
                    onChange={(e) => setCForm({ ...cForm, payment_terms: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2"
                  >
                    <option value="Due on Receipt">Due on Receipt</option>
                    <option value="Net 15">Net 15</option>
                    <option value="Net 30">Net 30</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="mb-1 block font-medium text-slate-700">Company / Full Name</label>
                <input
                  required
                  value={cForm.name}
                  onChange={(e) => setCForm({ ...cForm, name: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Primary Contact</label>
                  <input
                    required
                    value={cForm.contact_person}
                    onChange={(e) => setCForm({ ...cForm, contact_person: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Tax / VAT ID</label>
                  <input
                    value={cForm.tax_id}
                    onChange={(e) => setCForm({ ...cForm, tax_id: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Email</label>
                  <input
                    type="email"
                    required
                    value={cForm.email}
                    onChange={(e) => setCForm({ ...cForm, email: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Phone</label>
                  <input
                    required
                    value={cForm.phone}
                    onChange={(e) => setCForm({ ...cForm, phone: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block font-medium text-slate-700">Billing Address</label>
                <input
                  value={cForm.billing_address}
                  onChange={(e) => setCForm({ ...cForm, billing_address: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>
              <div>
                <label className="mb-1 block font-medium text-slate-700">Notes</label>
                <textarea
                  rows={2}
                  value={cForm.notes}
                  onChange={(e) => setCForm({ ...cForm, notes: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setClientModal(false)}
                  className="rounded-lg border border-slate-200 px-4 py-2 font-medium text-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingClient}
                  className="rounded-lg bg-blue-700 px-4 py-2 font-medium text-white hover:bg-blue-800 disabled:opacity-50"
                >
                  {savingClient ? 'Saving...' : editingClientId ? 'Update Client' : 'Save Client'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Client Confirmation Modal */}
      {deleteConfirmClient && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4">
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <h3 className="font-display text-base font-semibold text-slate-900">Delete Client</h3>
              <button type="button" onClick={() => setDeleteConfirmClient(null)}>
                <X className="h-4 w-4 text-slate-400" />
              </button>
            </div>
            <div className="space-y-4 p-6 text-xs text-slate-600">
              {clientActionError && (
                <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-red-800">
                  {clientActionError}
                </div>
              )}
              <p>
                Are you sure you want to permanently delete{' '}
                <span className="font-semibold text-slate-900">{deleteConfirmClient.name}</span> (
                <span className="font-mono">{deleteConfirmClient.client_code}</span>)?
              </p>
              <p className="text-slate-500">
                All linked sites, registered assets, tickets, jobcards, quotes, invoices, and projects
                for this client will also be removed.
              </p>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setDeleteConfirmClient(null)}
                  className="rounded-lg border border-slate-200 px-4 py-2 font-medium text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={savingClient}
                  onClick={() => void handleConfirmDeleteClient()}
                  className="rounded-lg bg-red-600 px-4 py-2 font-medium text-white hover:bg-red-700 disabled:opacity-50"
                >
                  {savingClient ? 'Deleting...' : 'Delete Client'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Add Site Modal */}
      {siteModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4">
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <h3 className="font-display text-base font-semibold text-slate-900">
                Add Physical Site / Branch
              </h3>
              <button type="button" onClick={() => setSiteModal(false)}>
                <X className="h-4 w-4 text-slate-400" />
              </button>
            </div>
            <form onSubmit={handleCreateSite} className="space-y-3 p-6 text-xs">
              <div className="grid grid-cols-3 gap-3">
                <div className="col-span-2">
                  <label className="mb-1 block font-medium text-slate-700">Site Name</label>
                  <input
                    required
                    value={sForm.name}
                    onChange={(e) => setSForm({ ...sForm, name: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Branch Code</label>
                  <input
                    value={sForm.branch_code}
                    onChange={(e) => setSForm({ ...sForm, branch_code: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block font-medium text-slate-700">Street Address</label>
                <input
                  required
                  value={sForm.address}
                  onChange={(e) => setSForm({ ...sForm, address: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Site Contact</label>
                  <input
                    value={sForm.site_contact}
                    onChange={(e) => setSForm({ ...sForm, site_contact: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Site Phone</label>
                  <input
                    value={sForm.site_phone}
                    onChange={(e) => setSForm({ ...sForm, site_phone: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block font-medium text-slate-700">Access Notes</label>
                <input
                  value={sForm.access_notes}
                  onChange={(e) => setSForm({ ...sForm, access_notes: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setSiteModal(false)}
                  className="rounded-lg border border-slate-200 px-4 py-2 font-medium text-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="rounded-lg bg-blue-700 px-4 py-2 font-medium text-white hover:bg-blue-800"
                >
                  Save Site
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Register Asset Modal */}
      {assetModal && profile && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4">
          <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <h3 className="font-display text-base font-semibold text-slate-900">
                Register Site ICT Asset
              </h3>
              <button type="button" onClick={() => setAssetModal(false)}>
                <X className="h-4 w-4 text-slate-400" />
              </button>
            </div>
            <form onSubmit={handleCreateAsset} className="space-y-3 p-6 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Site</label>
                  <select
                    required
                    value={aForm.site_id}
                    onChange={(e) => setAForm({ ...aForm, site_id: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2"
                  >
                    {profile.sites.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Category</label>
                  <select
                    value={aForm.category}
                    onChange={(e) => setAForm({ ...aForm, category: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2"
                  >
                    <option value="Networking">Networking</option>
                    <option value="Security / CCTV">Security / CCTV</option>
                    <option value="Server & Storage">Server &amp; Storage</option>
                    <option value="Power & UPS">Power &amp; UPS</option>
                    <option value="VoIP & Telephony">VoIP &amp; Telephony</option>
                    <option value="Access Control">Access Control</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Equipment Name</label>
                  <input
                    required
                    value={aForm.name}
                    onChange={(e) => setAForm({ ...aForm, name: e.target.value })}
                    placeholder="e.g. Core Switch SW-02"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Brand / Model</label>
                  <input
                    value={aForm.brand_model}
                    onChange={(e) => setAForm({ ...aForm, brand_model: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2"
                  />
                </div>
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Serial Number</label>
                  <input
                    value={aForm.serial_number}
                    onChange={(e) => setAForm({ ...aForm, serial_number: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">MAC Address</label>
                  <input
                    value={aForm.mac_address}
                    onChange={(e) => setAForm({ ...aForm, mac_address: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">IP Address</label>
                  <input
                    value={aForm.ip_address}
                    onChange={(e) => setAForm({ ...aForm, ip_address: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Install Date</label>
                  <input
                    type="date"
                    value={aForm.install_date}
                    onChange={(e) => setAForm({ ...aForm, install_date: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Warranty Expiry</label>
                  <input
                    type="date"
                    value={aForm.warranty_expiry}
                    onChange={(e) => setAForm({ ...aForm, warranty_expiry: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setAssetModal(false)}
                  className="rounded-lg border border-slate-200 px-4 py-2 font-medium text-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="rounded-lg bg-blue-700 px-4 py-2 font-medium text-white hover:bg-blue-800"
                >
                  Save Asset
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ClientStatementModal
        open={statementOpen}
        clientId={profile?.client.id ?? null}
        clientName={profile?.client.name}
        canEmail={canEdit}
        apdfConfigured={apdfConfigured}
        billingProfile={billingProfile}
        companyName={companyName}
        onClose={() => setStatementOpen(false)}
      />
    </div>
  );
};
