import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  Code2,
  Eye,
  Mail,
  RotateCcw,
  Send,
  Settings,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { apiFetch, formatDateOnly, formatTimestamp } from '../lib/api.ts';
import type {
  CampaignAudienceFilter,
  ClientRecord,
  EmailCampaignRecord,
  EmailTemplateRecord,
  UserAccount,
} from '../../shared/types.ts';

interface EmailCampaignsViewProps {
  user: UserAccount;
  clients: ClientRecord[];
  companyName: string;
  onNavigateSettings?: () => void;
  onRefreshAll: () => Promise<void>;
}

function escapeClientPreviewHtml(val: string): string {
  return val
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/\r?\n/g, '<br />');
}

export const EmailCampaignsView: React.FC<EmailCampaignsViewProps> = ({
  user,
  clients,
  companyName,
  onNavigateSettings,
  onRefreshAll,
}) => {
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [campaigns, setCampaigns] = useState<EmailCampaignRecord[]>([]);
  const [campaignTemplate, setCampaignTemplate] = useState<EmailTemplateRecord | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Composer state
  const [audienceFilter, setAudienceFilter] = useState<CampaignAudienceFilter>('all');
  const [selectedClientIds, setSelectedClientIds] = useState<number[]>([]);
  const [clientSearch, setClientSearch] = useState('');
  const [title, setTitle] = useState('');
  const [subject, setSubject] = useState('');
  const [bodyText, setBodyText] = useState('');
  const [ctaLabel, setCtaLabel] = useState('');
  const [ctaUrl, setCtaUrl] = useState('');
  const [useCustomHtml, setUseCustomHtml] = useState(false);
  const [customHtml, setCustomHtml] = useState('');
  const [previewClientId, setPreviewClientId] = useState<string>('');
  const [serverPreviewHtml, setServerPreviewHtml] = useState<string | null>(null);
  const [serverPreviewSubject, setServerPreviewSubject] = useState<string>('');

  // Modals
  const [confirmSendOpen, setConfirmSendOpen] = useState(false);
  const [inspectCampaign, setInspectCampaign] = useState<EmailCampaignRecord | null>(null);
  const [inspectLoading, setInspectLoading] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<EmailCampaignRecord | null>(null);

  const loadCampaigns = useCallback(async () => {
    setLoading(true);
    try {
      const resp = await apiFetch<{
        items: EmailCampaignRecord[];
        template: EmailTemplateRecord;
      }>('/campaigns');
      setCampaigns(resp.items || []);
      setCampaignTemplate(resp.template || null);
      setCustomHtml((prev) => prev || resp.template?.html_template || '');
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to load email campaigns.',
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadCampaigns();
  }, [loadCampaigns]);

  useEffect(() => {
    if (!previewClientId && clients[0]) {
      setPreviewClientId(String(clients[0].id));
    }
  }, [clients, previewClientId]);

  const eligibleClients = useMemo(() => {
    return clients.filter((c) => {
      const em = String(c.email || '').trim().toLowerCase();
      return em.includes('@');
    });
  }, [clients]);

  const targetedClients = useMemo(() => {
    const selectedSet = new Set(selectedClientIds);
    const matches = eligibleClients.filter((c) => {
      if (audienceFilter === 'Corporate') return c.type === 'Corporate';
      if (audienceFilter === 'Individual') return c.type === 'Individual';
      if (audienceFilter === 'selected') return selectedSet.has(c.id);
      return true;
    });
    const seen = new Set<string>();
    return matches.filter((c) => {
      const em = c.email.trim().toLowerCase();
      if (seen.has(em)) return false;
      seen.add(em);
      return true;
    });
  }, [eligibleClients, audienceFilter, selectedClientIds]);

  const filteredPickerClients = useMemo(() => {
    const q = clientSearch.trim().toLowerCase();
    if (!q) return eligibleClients;
    return eligibleClients.filter((c) =>
      `${c.name} ${c.contact_person} ${c.email} ${c.type}`.toLowerCase().includes(q),
    );
  }, [eligibleClients, clientSearch]);

  const previewClient = useMemo(() => {
    const picked = clients.find((c) => String(c.id) === previewClientId);
    return picked || targetedClients[0] || clients[0] || null;
  }, [clients, previewClientId, targetedClients]);

  // Debounced server preview so HTML rendering matches server-side output identically
  useEffect(() => {
    if (!campaignTemplate) return;
    const handle = window.setTimeout(async () => {
      try {
        const res = await apiFetch<{ subject: string; html: string; text: string }>(
          '/campaigns/preview',
          {
            method: 'POST',
            body: JSON.stringify({
              title: title.trim() || 'Client Announcement',
              subject: subject.trim() || title.trim() || `${companyName} Client Update`,
              body_text:
                bodyText.trim() ||
                'Your campaign message content will appear here for each targeted client.',
              cta_label: ctaLabel.trim(),
              cta_url: ctaUrl.trim(),
              custom_html: useCustomHtml ? customHtml : '',
              sample_client_id: previewClient ? previewClient.id : null,
            }),
          },
        );
        setServerPreviewHtml(res.html);
        setServerPreviewSubject(res.subject);
      } catch {
        // Fallback handled below cleanly
      }
    }, 180);
    return () => window.clearTimeout(handle);
  }, [
    campaignTemplate,
    title,
    subject,
    bodyText,
    ctaLabel,
    ctaUrl,
    useCustomHtml,
    customHtml,
    previewClient,
    companyName,
  ]);

  const fallbackPreview = useMemo(() => {
    const rawHtml = (useCustomHtml ? customHtml : campaignTemplate?.html_template) || '';
    const safeUrl =
      /^https?:\/\//i.test(ctaUrl.trim()) || ctaUrl.trim().startsWith('mailto:')
        ? ctaUrl.trim()
        : '';
    const prepared = safeUrl
      ? rawHtml
      : rawHtml.replace(/<tr[^>]*data-cta-row[^>]*>[\s\S]*?<\/tr>/gi, '');

    const vars: Record<string, string> = {
      company_name: companyName || 'Codexict CRM',
      campaign_title: title.trim() || 'Client Announcement',
      campaign_subject: subject.trim() || title.trim() || `${companyName} Update`,
      campaign_body:
        bodyText.trim() ||
        'Your campaign message content will appear here for each targeted client.',
      cta_label: ctaLabel.trim() || 'Open Portal',
      cta_url: safeUrl,
      client_name: previewClient?.name || 'Valued Client Organization',
      contact_name: previewClient?.contact_person || previewClient?.name || 'Client Contact',
      support_email: 'support@codexict.co.ke',
    };

    const html = prepared.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_m, k) =>
      escapeClientPreviewHtml(vars[k] ?? ''),
    );
    return {
      subject: vars.campaign_subject,
      html,
    };
  }, [
    useCustomHtml,
    customHtml,
    campaignTemplate,
    ctaUrl,
    ctaLabel,
    companyName,
    title,
    subject,
    bodyText,
    previewClient,
  ]);

  function toggleClientSelection(clientId: number) {
    setSelectedClientIds((prev) =>
      prev.includes(clientId) ? prev.filter((id) => id !== clientId) : [...prev, clientId],
    );
  }

  function handleOpenSendConfirm(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    if (!title.trim() || !subject.trim() || (!bodyText.trim() && !(useCustomHtml && customHtml.trim()))) {
      setFeedback({
        type: 'err',
        text: 'Campaign headline, email subject, and message body are required.',
      });
      return;
    }
    if (targetedClients.length === 0) {
      setFeedback({
        type: 'err',
        text: 'No clients with valid email addresses match your audience selection.',
      });
      return;
    }
    setConfirmSendOpen(true);
  }

  async function handleConfirmBroadcast() {
    setSending(true);
    setFeedback(null);
    try {
      const resp = await apiFetch<{ item: EmailCampaignRecord }>('/campaigns/send', {
        method: 'POST',
        body: JSON.stringify({
          title: title.trim(),
          subject: subject.trim(),
          body_text: bodyText.trim(),
          cta_label: ctaLabel.trim(),
          cta_url: ctaUrl.trim(),
          custom_html: useCustomHtml ? customHtml : '',
          audience_filter: audienceFilter,
          client_ids: audienceFilter === 'selected' ? selectedClientIds : [],
        }),
      });
      setConfirmSendOpen(false);
      setTitle('');
      setSubject('');
      setBodyText('');
      setCtaLabel('');
      setCtaUrl('');
      setUseCustomHtml(false);
      if (campaignTemplate) {
        setCustomHtml(campaignTemplate.html_template);
      }
      await loadCampaigns();
      await onRefreshAll();
      setFeedback({
        type: resp.item.failed_count > 0 && resp.item.sent_count === 0 ? 'err' : 'ok',
        text: `Campaign ${resp.item.campaign_code} broadcast complete: ${resp.item.sent_count} of ${resp.item.total_recipients} emails dispatched${resp.item.failed_count > 0 ? ` (${resp.item.failed_count} failed)` : ''}.`,
      });
    } catch (err) {
      setConfirmSendOpen(false);
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Campaign broadcast failed.',
      });
    } finally {
      setSending(false);
    }
  }

  async function handleInspectCampaign(camp: EmailCampaignRecord) {
    setInspectCampaign(camp);
    setInspectLoading(true);
    try {
      const res = await apiFetch<{ item: EmailCampaignRecord }>(`/campaigns/${camp.id}`);
      setInspectCampaign(res.item);
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to load recipient delivery log.',
      });
    } finally {
      setInspectLoading(false);
    }
  }

  function handleReuseCampaign(camp: EmailCampaignRecord) {
    setTitle(camp.title);
    setSubject(camp.subject);
    setBodyText(camp.body_text);
    setCtaLabel(camp.cta_label || '');
    setCtaUrl(camp.cta_url || '');
    if (camp.html_override) {
      setUseCustomHtml(true);
      setCustomHtml(camp.html_override);
    } else {
      setUseCustomHtml(false);
    }
    setAudienceFilter(camp.audience_filter);
    if (camp.audience_filter === 'selected') {
      setSelectedClientIds(camp.recipient_client_ids || []);
    }
    setFeedback({
      type: 'ok',
      text: `Loaded ${camp.campaign_code} into the campaign composer for editing.`,
    });
  }

  async function handleConfirmDeleteCampaign() {
    if (!deleteTarget) return;
    setSending(true);
    try {
      await apiFetch(`/campaigns/${deleteTarget.id}`, { method: 'DELETE' });
      const deletedCode = deleteTarget.campaign_code;
      setDeleteTarget(null);
      if (inspectCampaign?.id === deleteTarget.id) setInspectCampaign(null);
      await loadCampaigns();
      setFeedback({ type: 'ok', text: `Deleted campaign record ${deletedCode}.` });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to delete campaign.',
      });
    } finally {
      setSending(false);
    }
  }

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="h-24 animate-pulse rounded-xl border border-slate-200 bg-white" />
        <div className="h-96 animate-pulse rounded-xl border border-slate-200 bg-white" />
      </div>
    );
  }

  const effectivePreviewHtml = serverPreviewHtml ?? fallbackPreview.html;
  const effectivePreviewSubject = serverPreviewSubject || fallbackPreview.subject;

  return (
    <div className="space-y-6">
      {/* Header Toolbar */}
      <div className="flex flex-col justify-between gap-3 rounded-xl border border-slate-200 bg-white px-5 py-4 sm:flex-row sm:items-center">
        <div>
          <h2 className="font-display text-base font-semibold text-slate-900">
            Client Email Campaigns
          </h2>
          <p className="mt-0.5 text-xs text-slate-500">
            Broadcast personalized HTML announcements, maintenance notices, or service updates using your Campaign template.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600">
          <span className="tabular-nums">
            <strong className="font-semibold text-slate-900">{eligibleClients.length}</strong> reachable clients
          </span>
          <span aria-hidden="true">·</span>
          <span className="tabular-nums">
            <strong className="font-semibold text-slate-900">{campaigns.length}</strong> sent campaigns
          </span>
          {user.role === 'Admin' && onNavigateSettings && (
            <button
              type="button"
              onClick={onNavigateSettings}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              <Settings className="h-3.5 w-3.5" />
              Edit Campaign Template
            </button>
          )}
        </div>
      </div>

      {feedback && (
        <div
          className={`rounded-lg border px-4 py-2.5 text-xs font-medium ${
            feedback.type === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
              : 'border-red-200 bg-red-50 text-red-900'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* Composer + Live Preview Split */}
      <div className="grid grid-cols-1 items-stretch gap-5 lg:grid-cols-12">
        {/* Left: Campaign Composer */}
        <form
          onSubmit={handleOpenSendConfirm}
          className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-5 lg:col-span-6"
        >
          <div className="space-y-4">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div className="flex items-center gap-2">
                <Mail className="h-4 w-4 text-blue-700" />
                <h3 className="font-display text-sm font-semibold text-slate-900">
                  Compose Broadcast
                </h3>
              </div>
              <span className="text-xs text-slate-500 tabular-nums">
                {targetedClients.length} selected {targetedClients.length === 1 ? 'client' : 'clients'}
              </span>
            </div>

            {/* Audience Selector */}
            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-700">
                Target Client Audience
              </label>
              <div className="inline-flex flex-wrap rounded-lg border border-slate-200 bg-slate-100 p-1">
                {(
                  [
                    { key: 'all', label: `All Clients (${eligibleClients.length})` },
                    {
                      key: 'Corporate',
                      label: `Corporate (${eligibleClients.filter((c) => c.type === 'Corporate').length})`,
                    },
                    {
                      key: 'Individual',
                      label: `Individual (${eligibleClients.filter((c) => c.type === 'Individual').length})`,
                    },
                    { key: 'selected', label: `Pick Specific (${selectedClientIds.length})` },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => setAudienceFilter(opt.key)}
                    className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      audienceFilter === opt.key
                        ? 'bg-white text-slate-900 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Specific Client Picker */}
            {audienceFilter === 'selected' && (
              <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <input
                    type="text"
                    value={clientSearch}
                    onChange={(e) => setClientSearch(e.target.value)}
                    placeholder="Filter clients by name or email..."
                    className="flex-1 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                  />
                  <div className="flex items-center gap-2 text-xs">
                    <button
                      type="button"
                      onClick={() => setSelectedClientIds(eligibleClients.map((c) => c.id))}
                      className="font-medium text-blue-700 hover:underline whitespace-nowrap"
                    >
                      Select All
                    </button>
                    <span aria-hidden="true" className="text-slate-300">
                      /
                    </span>
                    <button
                      type="button"
                      onClick={() => setSelectedClientIds([])}
                      className="font-medium text-slate-600 hover:underline whitespace-nowrap"
                    >
                      Clear
                    </button>
                  </div>
                </div>
                <div className="max-h-36 space-y-1 overflow-y-auto pr-1">
                  {filteredPickerClients.length === 0 ? (
                    <div className="py-2 text-center text-xs text-slate-500">
                      No matching clients with email addresses.
                    </div>
                  ) : (
                    filteredPickerClients.map((c) => {
                      const checked = selectedClientIds.includes(c.id);
                      return (
                        <label
                          key={c.id}
                          className="flex cursor-pointer items-center justify-between rounded-md px-2 py-1.5 text-xs hover:bg-white"
                        >
                          <span className="flex items-center gap-2 truncate">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleClientSelection(c.id)}
                              className="h-3.5 w-3.5 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                            />
                            <span className="truncate font-medium text-slate-800">{c.name}</span>
                          </span>
                          <span className="ml-2 shrink-0 font-mono text-[11px] text-slate-500">
                            {c.email}
                          </span>
                        </label>
                      );
                    })
                  )}
                </div>
              </div>
            )}

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                Campaign Headline (rendered inside email banner)
              </label>
              <input
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Scheduled Fiber Core Maintenance & Uptime Notice"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                Email Subject Line
              </label>
              <input
                type="text"
                required
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder={`e.g. ${companyName}: Important Service Notice for {{client_name}}`}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                Campaign Message Body
              </label>
              <textarea
                rows={5}
                required={!useCustomHtml}
                value={bodyText}
                onChange={(e) => setBodyText(e.target.value)}
                placeholder="Write your announcement or promotional message here. Each client automatically receives a personalized greeting (Hello {{contact_name}})..."
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs leading-relaxed text-slate-900 focus:border-blue-600 focus:outline-none"
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  CTA Button Label (Optional)
                </label>
                <input
                  type="text"
                  value={ctaLabel}
                  onChange={(e) => setCtaLabel(e.target.value)}
                  placeholder="e.g. View Portal"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  CTA Destination URL (Optional)
                </label>
                <input
                  type="url"
                  value={ctaUrl}
                  onChange={(e) => setCtaUrl(e.target.value)}
                  placeholder="https://..."
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                />
              </div>
            </div>

            {/* Optional Per-Campaign HTML Override */}
            <div className="border-t border-slate-200 pt-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700">
                  <input
                    type="checkbox"
                    checked={useCustomHtml}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setUseCustomHtml(next);
                      if (next && !customHtml && campaignTemplate) {
                        setCustomHtml(campaignTemplate.html_template);
                      }
                    }}
                    className="h-3.5 w-3.5 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                  />
                  <Code2 className="h-3.5 w-3.5 text-slate-500" />
                  Customize HTML layout for this campaign only
                </label>
                {useCustomHtml && campaignTemplate && (
                  <button
                    type="button"
                    onClick={() => setCustomHtml(campaignTemplate.html_template)}
                    className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900 whitespace-nowrap"
                  >
                    <RotateCcw className="h-3 w-3" />
                    Reset to Campaign Template
                  </button>
                )}
              </div>

              {useCustomHtml && (
                <textarea
                  rows={8}
                  value={customHtml}
                  onChange={(e) => setCustomHtml(e.target.value)}
                  spellCheck={false}
                  className="mt-2.5 w-full rounded-lg border border-slate-300 bg-slate-950 p-3 font-mono text-[11px] leading-relaxed text-slate-100 focus:border-blue-600 focus:outline-none"
                />
              )}
            </div>
          </div>

          <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-4">
            <div className="text-xs text-slate-500">
              Template:{' '}
              <span className="font-medium text-slate-800">
                {useCustomHtml ? 'Custom Campaign HTML' : campaignTemplate?.name || 'Campaign Broadcast'}
              </span>
            </div>
            <button
              type="submit"
              disabled={sending || targetedClients.length === 0}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Send className="h-3.5 w-3.5" />
              Broadcast to {targetedClients.length}{' '}
              {targetedClients.length === 1 ? 'Client' : 'Clients'}
            </button>
          </div>
        </form>

        {/* Right: Live Sandboxed Preview */}
        <div className="flex flex-col rounded-xl border border-slate-200 bg-white p-5 lg:col-span-6">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
            <div className="flex items-center gap-2">
              <Eye className="h-4 w-4 text-slate-600" />
              <h3 className="font-display text-sm font-semibold text-slate-900">
                Live Client Preview
              </h3>
            </div>
            {clients.length > 0 && (
              <select
                value={previewClient ? String(previewClient.id) : ''}
                onChange={(e) => setPreviewClientId(e.target.value)}
                aria-label="Preview personalization for client"
                className="max-w-[220px] rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-800 focus:border-blue-600 focus:outline-none"
              >
                {clients.map((c) => (
                  <option key={c.id} value={c.id}>
                    Preview as: {c.name}
                  </option>
                ))}
              </select>
            )}
          </div>

          <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs">
            <div className="text-slate-500">
              Subject:{' '}
              <span className="font-semibold text-slate-900">{effectivePreviewSubject}</span>
            </div>
            {previewClient && (
              <div className="mt-0.5 text-[11px] text-slate-500">
                To: {previewClient.contact_person || previewClient.name} &lt;{previewClient.email}&gt;
              </div>
            )}
          </div>

          <iframe
            title="Campaign email preview"
            sandbox=""
            srcDoc={effectivePreviewHtml}
            className="mt-3 min-h-[480px] w-full flex-1 rounded-lg border border-slate-200 bg-slate-100"
          />
        </div>
      </div>

      {/* Campaign History Table */}
      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Users className="h-4 w-4 text-slate-600" />
            <h3 className="font-display text-sm font-semibold text-slate-900">
              Broadcast History &amp; Delivery Audit
            </h3>
          </div>
          <span className="text-xs text-slate-500 tabular-nums">{campaigns.length} campaigns</span>
        </div>

        {campaigns.length === 0 ? (
          <div className="px-6 py-10 text-center">
            <p className="text-xs font-medium text-slate-700">No email campaigns sent yet.</p>
            <p className="mt-1 text-xs text-slate-500">
              Use the composer above to broadcast your first announcement or update to clients.
            </p>
          </div>
        ) : (
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 font-medium text-slate-500">
                <th className="px-5 py-2.5">Campaign</th>
                <th className="px-4 py-2.5">Email Subject</th>
                <th className="px-4 py-2.5">Audience</th>
                <th className="px-4 py-2.5 text-right">Delivery</th>
                <th className="px-4 py-2.5">Sent By</th>
                <th className="px-4 py-2.5">Date</th>
                <th className="px-5 py-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {campaigns.map((camp) => (
                <tr key={camp.id} className="hover:bg-slate-50">
                  <td className="px-5 py-3 align-top">
                    <div className="font-mono font-semibold text-slate-900">
                      {camp.campaign_code}
                    </div>
                    <div className="mt-0.5 max-w-[240px] truncate text-slate-700">{camp.title}</div>
                  </td>
                  <td className="px-4 py-3 align-top">
                    <div className="max-w-[260px] truncate font-medium text-slate-800">
                      {camp.subject}
                    </div>
                  </td>
                  <td className="px-4 py-3 align-top text-slate-600">
                    {camp.audience_filter === 'all'
                      ? 'All Clients'
                      : camp.audience_filter === 'selected'
                        ? 'Selected Clients'
                        : `${camp.audience_filter} Clients`}
                  </td>
                  <td className="px-4 py-3 text-right align-top font-mono tabular-nums">
                    <span
                      className={`font-semibold ${
                        camp.status === 'Failed'
                          ? 'text-red-600'
                          : camp.status === 'Partial'
                            ? 'text-amber-700'
                            : 'text-emerald-700'
                      }`}
                    >
                      {camp.sent_count}/{camp.total_recipients}
                    </span>
                    <div className="text-[11px] text-slate-500">{camp.status}</div>
                  </td>
                  <td className="px-4 py-3 align-top text-slate-700">{camp.created_by}</td>
                  <td className="px-4 py-3 align-top font-mono text-slate-600 tabular-nums">
                    {formatDateOnly(camp.created_at)}
                  </td>
                  <td className="px-5 py-3 text-right align-top">
                    <div className="inline-flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleInspectCampaign(camp)}
                        className="rounded border border-slate-300 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                      >
                        Recipients
                      </button>
                      <button
                        type="button"
                        onClick={() => handleReuseCampaign(camp)}
                        className="rounded border border-slate-300 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                      >
                        Reuse
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeleteTarget(camp)}
                        aria-label={`Delete ${camp.campaign_code}`}
                        className="rounded border border-slate-200 p-1 text-slate-400 hover:border-red-200 hover:text-red-600"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* Broadcast Confirmation Modal */}
      {confirmSendOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <h3 className="font-display text-base font-semibold text-slate-900">
                Confirm Campaign Broadcast
              </h3>
              <button
                type="button"
                onClick={() => setConfirmSendOpen(false)}
                className="rounded p-1 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-3 p-6 text-xs">
              <p className="leading-relaxed text-slate-600">
                You are about to broadcast this email campaign to{' '}
                <strong className="font-semibold text-slate-900">
                  {targetedClients.length}{' '}
                  {targetedClients.length === 1 ? 'client' : 'clients'}
                </strong>
                .
              </p>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-1">
                <div className="text-slate-500">
                  Headline: <span className="font-medium text-slate-900">{title}</span>
                </div>
                <div className="text-slate-500">
                  Subject: <span className="font-medium text-slate-900">{subject}</span>
                </div>
              </div>
              <div className="max-h-36 overflow-y-auto rounded-lg border border-slate-200 divide-y divide-slate-100">
                {targetedClients.map((c) => (
                  <div key={c.id} className="flex items-center justify-between px-3 py-1.5">
                    <span className="truncate font-medium text-slate-800">{c.name}</span>
                    <span className="ml-2 shrink-0 font-mono text-[11px] text-slate-500">
                      {c.email}
                    </span>
                  </div>
                ))}
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  disabled={sending}
                  onClick={() => setConfirmSendOpen(false)}
                  className="rounded-lg border border-slate-200 px-4 py-2 font-medium text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={sending}
                  onClick={() => void handleConfirmBroadcast()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-4 py-2 font-medium text-white hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap"
                >
                  <Check className="h-3.5 w-3.5" />
                  {sending ? 'Broadcasting...' : 'Confirm & Send Now'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Inspect Recipients Modal */}
      {inspectCampaign && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="max-h-[85vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-slate-200 bg-white">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <div>
                <h3 className="font-display text-base font-semibold text-slate-900">
                  {inspectCampaign.campaign_code} &middot; {inspectCampaign.title}
                </h3>
                <p className="mt-0.5 text-xs text-slate-500">
                  Subject: {inspectCampaign.subject} &middot; Sent{' '}
                  {formatTimestamp(inspectCampaign.created_at)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setInspectCampaign(null)}
                className="rounded p-1 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-6">
              {inspectLoading ? (
                <div className="h-32 animate-pulse rounded-lg border border-slate-200 bg-slate-50" />
              ) : (
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 font-medium text-slate-500">
                      <th className="px-3 py-2">Client</th>
                      <th className="px-3 py-2">Recipient Email</th>
                      <th className="px-3 py-2">Provider</th>
                      <th className="px-3 py-2 text-right">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {(inspectCampaign.recipients || []).map((r) => (
                      <tr key={r.id}>
                        <td className="px-3 py-2 font-medium text-slate-800">{r.client_name}</td>
                        <td className="px-3 py-2 font-mono text-slate-600">{r.recipient_email}</td>
                        <td className="px-3 py-2 text-slate-600">{r.provider}</td>
                        <td className="px-3 py-2 text-right">
                          <span
                            className={`font-medium ${
                              r.delivery_status === 'Failed'
                                ? 'text-red-600'
                                : r.delivery_status === 'Delivered'
                                  ? 'text-emerald-700'
                                  : 'text-slate-700'
                            }`}
                          >
                            {r.delivery_status}
                          </span>
                          {r.error_message && (
                            <div className="text-[11px] text-red-600">{r.error_message}</div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Delete Campaign Confirmation Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-sm rounded-xl border border-slate-200 bg-white p-6 text-xs">
            <h3 className="font-display text-base font-semibold text-slate-900">
              Delete Campaign {deleteTarget.campaign_code}?
            </h3>
            <p className="mt-2 text-slate-600">
              This removes the broadcast record and recipient delivery history for &ldquo;
              {deleteTarget.title}&rdquo;.
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                disabled={sending}
                onClick={() => setDeleteTarget(null)}
                className="rounded-lg border border-slate-200 px-3.5 py-2 font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={sending}
                onClick={() => void handleConfirmDeleteCampaign()}
                className="rounded-lg bg-red-600 px-3.5 py-2 font-medium text-white hover:bg-red-700 disabled:opacity-50"
              >
                {sending ? 'Deleting...' : 'Delete Campaign'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
