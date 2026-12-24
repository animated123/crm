import React, { useState } from 'react';
import { Inbox, Mail, Plus, RefreshCw, Send, ShieldCheck, X } from 'lucide-react';
import { apiFetch, formatCurrency, formatDateOnly, formatTimestamp } from '../lib/api.ts';
import type {
  AmcContractRecord,
  ClientRecord,
  InboundEmailConfigStatus,
  InboundEmailRecord,
  NotificationLogRecord,
  SiteRecord,
  UserAccount,
} from '../../shared/types.ts';

interface AmcNotificationsViewProps {
  user: UserAccount;
  amcs: AmcContractRecord[];
  notifications: NotificationLogRecord[];
  inboundEmails: InboundEmailRecord[];
  inboundConfig: InboundEmailConfigStatus | null;
  clients: ClientRecord[];
  sites: SiteRecord[];
  onOpenTicket: (ticketId: number) => void;
  onRefreshAll: () => Promise<void>;
}

export const AmcNotificationsView: React.FC<AmcNotificationsViewProps> = ({
  user,
  amcs,
  notifications,
  inboundEmails,
  inboundConfig,
  clients,
  sites,
  onOpenTicket,
  onRefreshAll,
}) => {
  const [subTab, setSubTab] = useState<'amc' | 'inbound' | 'emails'>('inbound');
  const [createOpen, setCreateOpen] = useState(false);
  const [testEmailOpen, setTestEmailOpen] = useState(false);
  const [polling, setPolling] = useState(false);
  const [pollFeedback, setPollFeedback] = useState<string | null>(null);
  const [testForm, setTestForm] = useState({
    from: user.role === 'Client' ? user.email : 'it-ops@meridianlogistics.co.ke',
    fromName: user.role === 'Client' ? user.name : 'Grace Wanjiku',
    to: inboundConfig?.helpdesk_email || 'helpdesk@codexict.co.ke',
    subject: 'Urgent: Warehouse Switch Offline in Loading Bay 3',
    bodyText:
      'Hi Codex ICT Helpdesk, our loading bay switch went offline 10 minutes ago and barcode scanners cannot reach the server. Please dispatch urgently.',
  });
  const [submittingTest, setSubmittingTest] = useState(false);
  const [form, setForm] = useState({
    client_id: clients[0] ? String(clients[0].id) : '',
    site_id: '',
    title: '',
    tier: 'Silver Business',
    start_date: new Date().toISOString().slice(0, 10),
    end_date: new Date(Date.now() + 365 * 86_400_000).toISOString().slice(0, 10),
    included_hours: '60',
    included_visits: '12',
    annual_fee: '3200',
    notes: '',
  });

  const canManage = user.role === 'Admin' || user.role === 'Dispatcher';

  async function handleRenewAmc(m: AmcContractRecord) {
    const nextEnd = new Date(new Date(m.end_date).getTime() + 365 * 86_400_000)
      .toISOString()
      .slice(0, 10);
    await apiFetch(`/amc/${m.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'Active', end_date: nextEnd }),
    });
    await onRefreshAll();
  }

  async function handleLogVisit(m: AmcContractRecord) {
    await apiFetch(`/amc/${m.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ add_hours: 2, add_visit: true }),
    });
    await onRefreshAll();
  }

  async function handleCreateAmc(e: React.FormEvent) {
    e.preventDefault();
    await apiFetch('/amc', {
      method: 'POST',
      body: JSON.stringify({
        ...form,
        client_id: Number(form.client_id),
        site_id: form.site_id ? Number(form.site_id) : null,
        included_hours: Number(form.included_hours),
        included_visits: Number(form.included_visits),
        annual_fee: Number(form.annual_fee),
      }),
    });
    setCreateOpen(false);
    setForm((p) => ({ ...p, title: '', notes: '' }));
    await onRefreshAll();
  }

  const clientSites = sites.filter((s) => String(s.client_id) === form.client_id);

  async function handlePollImap() {
    setPolling(true);
    setPollFeedback(null);
    try {
      const res = await apiFetch<{ polled: boolean; processedCount: number; error: string | null }>(
        '/inbound-email/poll',
        { method: 'POST' },
      );
      if (!res.polled) {
        setPollFeedback(
          'IMAP credentials are not set yet. Configure HELPDESK_IMAP_* in Secrets or send via /api/inbound-email/webhook.',
        );
      } else if (res.error) {
        setPollFeedback(`IMAP poll error: ${res.error}`);
      } else {
        setPollFeedback(`IMAP poll complete (${res.processedCount} new email(s) ingested).`);
        await onRefreshAll();
      }
    } finally {
      setPolling(false);
    }
  }

  async function handleSendTestEmail(e: React.FormEvent) {
    e.preventDefault();
    setSubmittingTest(true);
    setPollFeedback(null);
    try {
      const res = await apiFetch<{ item: InboundEmailRecord }>('/inbound-email/test', {
        method: 'POST',
        body: JSON.stringify(testForm),
      });
      setTestEmailOpen(false);
      setPollFeedback(
        res.item.ticket_number
          ? `Processed email to ${testForm.to}: ${res.item.action_taken} (${res.item.ticket_number}).`
          : `Email logged as ${res.item.action_taken}.`,
      );
      await onRefreshAll();
    } finally {
      setSubmittingTest(false);
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
        <div className="inline-flex flex-wrap rounded-lg border border-slate-200 bg-slate-100 p-1">
          <button
            type="button"
            onClick={() => setSubTab('amc')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap ${
              subTab === 'amc'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            AMC Contracts ({amcs.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('inbound')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap ${
              subTab === 'inbound'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Inbox className="h-3.5 w-3.5" />
            Inbound Helpdesk ({inboundEmails.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('emails')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap ${
              subTab === 'emails'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Mail className="h-3.5 w-3.5" />
            Email Dispatch Log ({notifications.length})
          </button>
        </div>

        <div className="flex items-center gap-2">
          {subTab === 'inbound' && (
            <>
              {canManage && (
                <button
                  type="button"
                  disabled={polling}
                  onClick={() => void handlePollImap()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${polling ? 'animate-spin' : ''}`} />
                  Check IMAP Inbox
                </button>
              )}
              <button
                type="button"
                onClick={() => setTestEmailOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap"
              >
                <Send className="h-3.5 w-3.5" />
                Send Test Email to Helpdesk
              </button>
            </>
          )}

          {canManage && subTab === 'amc' && (
            <button
              type="button"
              onClick={() => {
                const firstClient = clients[0] ? String(clients[0].id) : '';
                setForm((p) => ({ ...p, client_id: firstClient, site_id: '' }));
                setCreateOpen(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap"
            >
              <Plus className="h-3.5 w-3.5" />
              New AMC Contract
            </button>
          )}
        </div>
      </div>

      {subTab === 'amc' && (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {amcs.map((m) => {
            const hrsPct = Math.min(100, Math.round((m.used_hours / Math.max(1, m.included_hours)) * 100));
            const visPct = Math.min(100, Math.round((m.used_visits / Math.max(1, m.included_visits)) * 100));
            return (
              <div key={m.id} className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-5">
                <div>
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-mono font-semibold text-slate-900">
                      {m.contract_number}
                    </span>
                    <span
                      className={`font-medium ${
                        m.status === 'Expiring Soon'
                          ? 'text-amber-700'
                          : m.status === 'Expired'
                            ? 'text-red-600'
                            : 'text-emerald-700'
                      }`}
                    >
                      {m.status}
                    </span>
                  </div>
                  <h3 className="mt-1.5 font-display text-sm font-semibold text-slate-900">
                    {m.title}
                  </h3>
                  <div className="mt-0.5 text-xs text-slate-600">
                    {m.client_name}
                    {m.site_name ? ` · ${m.site_name}` : ''}
                  </div>
                  <div className="mt-1 font-mono text-[11px] text-slate-500">
                    {m.tier} · {formatDateOnly(m.start_date)} to {formatDateOnly(m.end_date)}
                  </div>

                  <div className="mt-4 space-y-3">
                    <div>
                      <div className="mb-1 flex justify-between font-mono text-[11px] text-slate-700 tabular-nums">
                        <span>Support Hours Used</span>
                        <span>
                          {m.used_hours} / {m.included_hours}h
                        </span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                        <div
                          className="h-full bg-blue-700"
                          style={{ width: `${hrsPct}%` }}
                        />
                      </div>
                    </div>

                    <div>
                      <div className="mb-1 flex justify-between font-mono text-[11px] text-slate-700 tabular-nums">
                        <span>Preventive Visits</span>
                        <span>
                          {m.used_visits} / {m.included_visits} visits
                        </span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                        <div
                          className="h-full bg-emerald-600"
                          style={{ width: `${visPct}%` }}
                        />
                      </div>
                    </div>
                  </div>
                </div>

                <div className="mt-5 flex items-center justify-between border-t border-slate-100 pt-3.5 text-xs">
                  <span className="font-mono font-semibold text-slate-900 tabular-nums">
                    {formatCurrency(m.annual_fee)}/yr
                  </span>
                  {canManage && (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleLogVisit(m)}
                        className="rounded border border-slate-300 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                      >
                        +2h Visit
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleRenewAmc(m)}
                        className="inline-flex items-center gap-1 rounded bg-blue-700 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-blue-800"
                      >
                        <RefreshCw className="h-3 w-3" />
                        Renew
                      </button>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {subTab === 'inbound' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-4 rounded-xl border border-slate-200 bg-white p-5 sm:grid-cols-3">
            <div>
              <div className="text-xs font-medium text-slate-500">Helpdesk &amp; Reply-To Domain</div>
              <div className="mt-1 font-mono text-sm font-semibold text-slate-900">
                {inboundConfig?.helpdesk_email || 'helpdesk@codexict.co.ke'}
              </div>
              <div className="mt-1 font-mono text-[11px] text-slate-600">
                Reply-To: support+TKT-XXXX@{inboundConfig?.receiving_domain || 'codexict.co.ke'}
              </div>
              <div className="mt-1 text-xs text-slate-500">
                {inboundConfig?.resend_api_configured
                  ? 'Outbound & receiving email service connected'
                  : 'Outbound email service not configured'}
              </div>
            </div>
            <div>
              <div className="text-xs font-medium text-slate-500">Inbound Email Webhook</div>
              <div className="mt-1 font-mono text-xs font-semibold text-blue-700 break-all">
                POST {inboundConfig?.resend_webhook_url || 'https://crm.codexict.co.ke/api/webhooks/resend-inbound'}
              </div>
              <div className="mt-1 text-xs text-slate-600">
                {inboundConfig?.resend_webhook_configured
                  ? 'Raw-body signature verification active'
                  : 'Webhook signing secret not configured'}
              </div>
              <div className="mt-1 font-mono text-[11px] text-slate-400 break-all">
                Fallback: POST {inboundConfig?.webhook_url || 'https://crm.codexict.co.ke/api/webhooks/inbound-email'}
              </div>
            </div>
            <div>
              <div className="text-xs font-medium text-slate-500">Direct IMAP Mailbox Poller</div>
              <div className="mt-1 font-mono text-xs font-semibold text-slate-900">
                {inboundConfig?.imap_configured ? 'Active (30s interval)' : 'Awaiting HELPDESK_IMAP_* Secrets'}
              </div>
              <div className="mt-1 text-xs text-slate-600">
                {inboundConfig?.last_polled_at
                  ? `Last checked ${formatTimestamp(inboundConfig.last_polled_at)}`
                  : 'Polls unseen messages in INBOX automatically once configured'}
              </div>
            </div>
          </div>

          {pollFeedback && (
            <div className="rounded-lg border border-blue-200 bg-blue-50 px-4 py-2.5 text-xs font-medium text-blue-900">
              {pollFeedback}
            </div>
          )}

          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 font-medium text-slate-500">
                  <th className="px-5 py-2.5">Received</th>
                  <th className="px-4 py-2.5">From</th>
                  <th className="px-4 py-2.5">Subject &amp; Excerpt</th>
                  <th className="px-4 py-2.5">Matched Client</th>
                  <th className="px-4 py-2.5">Channel</th>
                  <th className="px-5 py-2.5 text-right">Ticket Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {inboundEmails.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-5 py-8 text-center text-slate-500">
                      No inbound emails processed yet.
                    </td>
                  </tr>
                ) : (
                  inboundEmails.map((ie) => (
                    <tr key={ie.id} className="hover:bg-slate-50">
                      <td className="px-5 py-3 align-top font-mono text-[11px] text-slate-500 tabular-nums whitespace-nowrap">
                        {formatTimestamp(ie.created_at)}
                      </td>
                      <td className="px-4 py-3 align-top">
                        <div className="font-medium text-slate-900">{ie.from_name || ie.from_email}</div>
                        <div className="font-mono text-[11px] text-slate-500">{ie.from_email}</div>
                      </td>
                      <td className="px-4 py-3 align-top">
                        <div className="font-medium text-slate-900">{ie.subject}</div>
                        <div className="mt-0.5 line-clamp-2 max-w-md text-[11px] text-slate-500">
                          {ie.body_text}
                        </div>
                      </td>
                      <td className="px-4 py-3 align-top text-slate-700">
                        {ie.matched_client_name || '—'}
                      </td>
                      <td className="px-4 py-3 align-top font-mono text-[11px] text-slate-600">
                        {ie.source_channel}
                      </td>
                      <td className="px-5 py-3 text-right align-top">
                        <div
                          className={`font-medium ${
                            ie.action_taken === 'Ticket Created'
                              ? 'text-emerald-700'
                              : ie.action_taken === 'Reply Appended'
                                ? 'text-blue-700'
                                : 'text-slate-500'
                          }`}
                        >
                          {ie.action_taken}
                        </div>
                        {ie.ticket_id && ie.ticket_number && (
                          <button
                            type="button"
                            onClick={() => onOpenTicket(ie.ticket_id!)}
                            className="mt-0.5 font-mono text-[11px] font-semibold text-blue-700 hover:underline"
                          >
                            Open {ie.ticket_number}
                          </button>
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

      {subTab === 'emails' && (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 font-medium text-slate-500">
                <th className="px-5 py-2.5">Timestamp</th>
                <th className="px-4 py-2.5">Ticket</th>
                <th className="px-4 py-2.5">Event</th>
                <th className="px-4 py-2.5">Recipient</th>
                <th className="px-4 py-2.5">Subject &amp; Preview</th>
                <th className="px-5 py-2.5 text-right">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {notifications.map((n) => (
                <tr key={n.id} className="hover:bg-slate-50">
                  <td className="px-5 py-3 align-top font-mono text-[11px] text-slate-500 tabular-nums whitespace-nowrap">
                    {formatTimestamp(n.created_at)}
                  </td>
                  <td className="px-4 py-3 align-top font-mono font-medium text-slate-900">
                    {n.ticket_number || '—'}
                  </td>
                  <td className="px-4 py-3 align-top font-mono text-[11px] text-slate-700">
                    {n.event_type}
                  </td>
                  <td className="px-4 py-3 align-top">
                    <div className="font-medium text-slate-800">{n.recipient_name}</div>
                    <div className="text-[11px] text-slate-500">{n.recipient_email}</div>
                  </td>
                  <td className="px-4 py-3 align-top">
                    <div className="font-medium text-slate-900">{n.subject}</div>
                    <div className="mt-0.5 line-clamp-2 max-w-md text-[11px] text-slate-500">
                      {n.body_preview}
                    </div>
                  </td>
                  <td className="px-5 py-3 text-right align-top">
                    <div
                      className={`font-medium ${
                        n.delivery_status === 'Failed'
                          ? 'text-red-600'
                          : n.delivery_status === 'Delivered'
                            ? 'text-emerald-700'
                            : 'text-slate-600'
                      }`}
                    >
                      {n.delivery_status}
                    </div>
                    <div className="text-[11px] text-slate-400">{n.provider}</div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {createOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4">
          <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <h3 className="font-display text-base font-semibold text-slate-900">
                Create AMC Contract
              </h3>
              <button type="button" onClick={() => setCreateOpen(false)}>
                <X className="h-4 w-4 text-slate-400" />
              </button>
            </div>
            <form onSubmit={handleCreateAmc} className="space-y-3 p-6 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Client</label>
                  <select
                    required
                    value={form.client_id}
                    onChange={(e) => setForm({ ...form, client_id: e.target.value, site_id: '' })}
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
                  <label className="mb-1 block font-medium text-slate-700">Site (Optional)</label>
                  <select
                    value={form.site_id}
                    onChange={(e) => setForm({ ...form, site_id: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2"
                  >
                    <option value="">All Client Sites</option>
                    {clientSites.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div>
                <label className="mb-1 block font-medium text-slate-700">Contract Title</label>
                <input
                  required
                  value={form.title}
                  onChange={(e) => setForm({ ...form, title: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="mb-1 block font-medium text-slate-700">SLA Tier</label>
                  <select
                    value={form.tier}
                    onChange={(e) => setForm({ ...form, tier: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2"
                  >
                    <option value="Gold 24/7">Gold 24/7</option>
                    <option value="Silver Business">Silver Business</option>
                    <option value="Preventive Quarterly">Preventive Quarterly</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Start Date</label>
                  <input
                    type="date"
                    required
                    value={form.start_date}
                    onChange={(e) => setForm({ ...form, start_date: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">End Date</label>
                  <input
                    type="date"
                    required
                    value={form.end_date}
                    onChange={(e) => setForm({ ...form, end_date: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
                  />
                </div>
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Included Hours</label>
                  <input
                    type="number"
                    value={form.included_hours}
                    onChange={(e) => setForm({ ...form, included_hours: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Included Visits</label>
                  <input
                    type="number"
                    value={form.included_visits}
                    onChange={(e) => setForm({ ...form, included_visits: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Annual Fee ($)</label>
                  <input
                    type="number"
                    value={form.annual_fee}
                    onChange={(e) => setForm({ ...form, annual_fee: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setCreateOpen(false)}
                  className="rounded-lg border border-slate-200 px-4 py-2 font-medium text-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="rounded-lg bg-blue-700 px-4 py-2 font-medium text-white hover:bg-blue-800"
                >
                  Save Contract
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {testEmailOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4">
          <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <div>
                <h3 className="font-display text-base font-semibold text-slate-900">
                  Simulate Email to helpdesk@codexict.co.ke
                </h3>
                <p className="text-xs text-slate-500">
                  Runs the live inbound email-to-ticket parser, client matcher, and confirmation reply
                </p>
              </div>
              <button type="button" onClick={() => setTestEmailOpen(false)}>
                <X className="h-4 w-4 text-slate-400" />
              </button>
            </div>
            <form onSubmit={handleSendTestEmail} className="space-y-3 p-6 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-medium text-slate-700">From Email</label>
                  <input
                    type="email"
                    required
                    disabled={user.role === 'Client'}
                    value={testForm.from}
                    onChange={(e) => setTestForm({ ...testForm, from: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Sender Name</label>
                  <input
                    required
                    disabled={user.role === 'Client'}
                    value={testForm.fromName}
                    onChange={(e) => setTestForm({ ...testForm, fromName: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block font-medium text-slate-700">To (Helpdesk Inbox)</label>
                <input
                  type="email"
                  required
                  value={testForm.to}
                  onChange={(e) => setTestForm({ ...testForm, to: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 font-mono"
                />
              </div>
              <div>
                <label className="mb-1 block font-medium text-slate-700">Email Subject</label>
                <input
                  required
                  value={testForm.subject}
                  onChange={(e) => setTestForm({ ...testForm, subject: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>
              <div>
                <label className="mb-1 block font-medium text-slate-700">Email Body</label>
                <textarea
                  rows={4}
                  required
                  value={testForm.bodyText}
                  onChange={(e) => setTestForm({ ...testForm, bodyText: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setTestEmailOpen(false)}
                  className="rounded-lg border border-slate-200 px-4 py-2 font-medium text-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submittingTest}
                  className="rounded-lg bg-blue-700 px-4 py-2 font-medium text-white hover:bg-blue-800 disabled:opacity-50"
                >
                  {submittingTest ? 'Ingesting...' : 'Send & Auto-Create Ticket'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
