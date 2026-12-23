import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  Camera,
  CheckSquare,
  Clock,
  Download,
  FileDown,
  Lock,
  Mail,
  Maximize2,
  MessageSquare,
  Minimize2,
  Package,
  Paperclip,
  Plus,
  Send,
  Square,
  UserCheck,
  X,
} from 'lucide-react';
import {
  apiFetch,
  downloadAuthenticatedFile,
  formatTimestamp,
  getSlaCountdown,
} from '../lib/api.ts';
import { SignaturePad } from './SignaturePad.tsx';
import type {
  AssetRecord,
  ClientRecord,
  JobcardRecord,
  NotificationLogRecord,
  SiteRecord,
  StockItemRecord,
  TicketMessageRecord,
  TicketRecord,
  TicketStatus,
  TicketTimelineRecord,
  UserAccount,
} from '../../shared/types.ts';

interface TicketsJobcardsViewProps {
  user: UserAccount;
  tickets: TicketRecord[];
  jobcards: JobcardRecord[];
  clients: ClientRecord[];
  sites: SiteRecord[];
  assets: AssetRecord[];
  stockItems: StockItemRecord[];
  technicians: UserAccount[];
  selectedTicketId: number | null;
  onSelectTicketId: (id: number | null) => void;
  nowMs: number;
  onRefreshAll: () => Promise<void>;
}

const TICKET_STATUSES: TicketStatus[] = [
  'New',
  'Assigned',
  'En Route / In Progress',
  'Awaiting Parts / On Hold',
  'Completed',
  'Closed',
];

export const TicketsJobcardsView: React.FC<TicketsJobcardsViewProps> = ({
  user,
  tickets,
  jobcards,
  clients,
  sites,
  assets,
  stockItems,
  technicians,
  selectedTicketId,
  onSelectTicketId,
  nowMs,
  onRefreshAll,
}) => {
  const [subTab, setSubTab] = useState<'tickets' | 'jobcards'>(
    user.role === 'Technician' ? 'jobcards' : 'tickets',
  );
  const [filterMode, setFilterMode] = useState<'all' | 'active' | 'overdue' | 'completed' | 'mine'>(
    user.role === 'Technician' ? 'mine' : 'all',
  );
  const [search, setSearch] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [fullPageMode, setFullPageMode] = useState(false);

  useEffect(() => {
    if (!selectedTicketId) {
      setFullPageMode(false);
    }
  }, [selectedTicketId]);

  // Selected Ticket Full Detail State
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailData, setDetailData] = useState<{
    ticket: TicketRecord;
    jobcard: JobcardRecord | null;
    timeline: TicketTimelineRecord[];
    notifications: NotificationLogRecord[];
    messages: TicketMessageRecord[];
  } | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Unified conversation composer state
  const [replyBody, setReplyBody] = useState('');
  const [replyIsInternal, setReplyIsInternal] = useState(false);
  const [replySending, setReplySending] = useState(false);
  const [expandedRawIds, setExpandedRawIds] = useState<Record<number, boolean>>({});

  // Jobcard editable local buffers
  const [diagnosis, setDiagnosis] = useState('');
  const [workSummary, setWorkSummary] = useState('');
  const [techNotes, setTechNotes] = useState('');
  const [hoursLogged, setHoursLogged] = useState('0');
  const [signoffName, setSignoffName] = useState('');
  const [signatureData, setSignatureData] = useState<string | null>(null);

  // Part allocation state
  const [partStockId, setPartStockId] = useState<string>('');
  const [partQty, setPartQty] = useState('1');
  const [partMode, setPartMode] = useState<'Reserved' | 'Issued'>('Reserved');
  const [partSerial, setPartSerial] = useState('');

  // Photo attachment state
  const [photoPhase, setPhotoPhase] = useState<'before' | 'after'>('after');
  const [photoCaption, setPhotoCaption] = useState('');

  // Create Ticket modal state
  const [newClientId, setNewClientId] = useState<string>(
    user.role === 'Client' && user.client_id ? String(user.client_id) : '',
  );
  const [newSiteId, setNewSiteId] = useState<string>('');
  const [newAssetId, setNewAssetId] = useState<string>('');
  const [newTitle, setNewTitle] = useState('');
  const [newDescription, setNewDescription] = useState('');
  const [newCategory, setNewCategory] = useState<'Support' | 'Installation' | 'Maintenance' | 'Emergency'>('Support');
  const [newPriority, setNewPriority] = useState<'Low' | 'Medium' | 'High' | 'Critical'>('High');
  const [newTechId, setNewTechId] = useState<string>('');
  const [newCutoffHours, setNewCutoffHours] = useState('4');

  const isClient = user.role === 'Client';

  useEffect(() => {
    if (selectedTicketId) {
      void loadTicketDetail(selectedTicketId);
    } else {
      setDetailData(null);
    }
  }, [selectedTicketId]);

  async function loadTicketDetail(ticketId: number) {
    setDetailLoading(true);
    setActionError(null);
    try {
      const data = await apiFetch<{
        ticket: TicketRecord;
        jobcard: JobcardRecord | null;
        timeline: TicketTimelineRecord[];
        notifications: NotificationLogRecord[];
        messages: TicketMessageRecord[];
      }>(`/tickets/${ticketId}`);
      setDetailData(data);
      if (data.jobcard) {
        setDiagnosis(data.jobcard.diagnosis || '');
        setWorkSummary(data.jobcard.work_summary || '');
        setTechNotes(data.jobcard.technician_notes || '');
        setHoursLogged(String(data.jobcard.hours_logged ?? 0));
        setSignoffName(data.jobcard.client_signoff_name || '');
        setSignatureData(data.jobcard.client_signature_data || null);
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to load ticket');
    } finally {
      setDetailLoading(false);
    }
  }

  async function handleSendThreadMessage(e: React.FormEvent) {
    e.preventDefault();
    if (!detailData || !replyBody.trim()) return;
    setReplySending(true);
    setActionError(null);
    try {
      await apiFetch(`/tickets/${detailData.ticket.id}/messages`, {
        method: 'POST',
        body: JSON.stringify({
          body_text: replyBody.trim(),
          is_internal: !isClient && replyIsInternal,
          direction: !isClient && replyIsInternal ? 'internal_note' : undefined,
        }),
      });
      setReplyBody('');
      await onRefreshAll();
      await loadTicketDetail(detailData.ticket.id);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to send reply');
    } finally {
      setReplySending(false);
    }
  }

  async function handleCreateTicket(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setActionError(null);
    try {
      const cutoffIso = new Date(
        Date.now() + Math.max(1, Number(newCutoffHours || 4)) * 3600_000,
      ).toISOString();
      const created = await apiFetch<{ id: number }>('/tickets', {
        method: 'POST',
        body: JSON.stringify({
          client_id: Number(newClientId),
          site_id: Number(newSiteId),
          asset_id: newAssetId ? Number(newAssetId) : null,
          title: newTitle,
          description: newDescription,
          category: newCategory,
          priority: newPriority,
          assigned_tech_id: newTechId ? Number(newTechId) : null,
          sla_cutoff_at: cutoffIso,
          create_jobcard: true,
        }),
      });
      setCreateOpen(false);
      setNewTitle('');
      setNewDescription('');
      await onRefreshAll();
      onSelectTicketId(created.id);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to create ticket');
    } finally {
      setSaving(false);
    }
  }

  async function handleTicketPatch(updates: {
    status?: string;
    assigned_tech_id?: number | null;
    priority?: string;
  }) {
    if (!detailData) return;
    setSaving(true);
    setActionError(null);
    try {
      await apiFetch(`/tickets/${detailData.ticket.id}`, {
        method: 'PATCH',
        body: JSON.stringify(updates),
      });
      await onRefreshAll();
      await loadTicketDetail(detailData.ticket.id);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Update failed');
    } finally {
      setSaving(false);
    }
  }

  async function handleJobcardSave(overrideStatus?: string) {
    if (!detailData?.jobcard) return;
    setSaving(true);
    setActionError(null);
    try {
      await apiFetch(`/jobcards/${detailData.jobcard.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          status: overrideStatus || detailData.jobcard.status,
          diagnosis,
          work_summary: workSummary,
          technician_notes: techNotes,
          hours_logged: Number(hoursLogged || 0),
          client_signoff_name: signoffName.trim() || null,
          client_signature_data: signatureData,
        }),
      });
      await onRefreshAll();
      await loadTicketDetail(detailData.ticket.id);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to save jobcard');
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleChecklist(itemId: string) {
    if (!detailData?.jobcard || isClient) return;
    const updatedChecklist = detailData.jobcard.checklist.map((c) =>
      c.id === itemId ? { ...c, done: !c.done } : c,
    );
    await apiFetch(`/jobcards/${detailData.jobcard.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ checklist: updatedChecklist }),
    });
    await loadTicketDetail(detailData.ticket.id);
  }

  async function handleSetAllChecklist(done: boolean) {
    if (!detailData?.jobcard || isClient) return;
    setSaving(true);
    try {
      const updatedChecklist = detailData.jobcard.checklist.map((c) => ({ ...c, done }));
      await apiFetch(`/jobcards/${detailData.jobcard.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ checklist: updatedChecklist }),
      });
      await loadTicketDetail(detailData.ticket.id);
    } finally {
      setSaving(false);
    }
  }

  async function handleAddPart(e: React.FormEvent) {
    e.preventDefault();
    if (!detailData?.jobcard || !partStockId) return;
    setSaving(true);
    setActionError(null);
    try {
      await apiFetch(`/jobcards/${detailData.jobcard.id}/parts`, {
        method: 'POST',
        body: JSON.stringify({
          stock_item_id: Number(partStockId),
          quantity: Number(partQty || 1),
          mode: partMode,
          serial_numbers: partSerial,
        }),
      });
      setPartSerial('');
      setPartQty('1');
      await onRefreshAll();
      await loadTicketDetail(detailData.ticket.id);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Part allocation failed');
    } finally {
      setSaving(false);
    }
  }

  async function handlePartStatusChange(partId: number, status: 'Issued' | 'Returned') {
    if (!detailData?.jobcard) return;
    setSaving(true);
    try {
      await apiFetch(`/jobcards/${detailData.jobcard.id}/parts/${partId}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      await onRefreshAll();
      await loadTicketDetail(detailData.ticket.id);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to update part status');
    } finally {
      setSaving(false);
    }
  }

  function handlePhotoUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file || !detailData?.jobcard) return;
    const reader = new FileReader();
    reader.onload = async () => {
      const dataUrl = String(reader.result || '');
      const nextPhotos = [
        ...detailData.jobcard!.photos,
        {
          id: `ph-${Date.now()}`,
          phase: photoPhase,
          url: dataUrl,
          caption: photoCaption.trim() || `${photoPhase === 'before' ? 'Before' : 'After'} field photo`,
          timestamp: new Date().toISOString(),
        },
      ];
      setSaving(true);
      try {
        await apiFetch(`/jobcards/${detailData.jobcard!.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ photos: nextPhotos }),
        });
        setPhotoCaption('');
        await loadTicketDetail(detailData.ticket.id);
      } finally {
        setSaving(false);
      }
    };
    reader.readAsDataURL(file);
  }

  const filteredTickets = tickets.filter((t) => {
    const q = search.trim().toLowerCase();
    if (
      q &&
      !`${t.ticket_number} ${t.ticket_code || ''} ${t.title} ${t.client_name} ${t.site_name}`
        .toLowerCase()
        .includes(q)
    ) {
      return false;
    }
    if (filterMode === 'mine') return t.assigned_tech_id === user.id;
    if (filterMode === 'active') return t.status !== 'Completed' && t.status !== 'Closed';
    if (filterMode === 'overdue') {
      return (
        t.status !== 'Completed' &&
        t.status !== 'Closed' &&
        new Date(t.sla_cutoff_at).getTime() < nowMs
      );
    }
    if (filterMode === 'completed') return t.status === 'Completed' || t.status === 'Closed';
    return true;
  });

  const filteredJobcards = jobcards.filter((j) => {
    const q = search.trim().toLowerCase();
    if (
      q &&
      !`${j.jobcard_number} ${j.ticket_number} ${j.ticket_title} ${j.client_name}`
        .toLowerCase()
        .includes(q)
    ) {
      return false;
    }
    if (filterMode === 'mine') return j.technician_id === user.id;
    if (filterMode === 'active') return j.status !== 'Completed' && j.status !== 'Closed';
    if (filterMode === 'overdue') {
      return (
        j.status !== 'Completed' &&
        j.status !== 'Closed' &&
        new Date(j.cutoff_at).getTime() < nowMs
      );
    }
    if (filterMode === 'completed') return j.status === 'Completed' || j.status === 'Closed';
    return true;
  });

  const availableSitesForModal = sites.filter(
    (s) => !newClientId || s.client_id === Number(newClientId),
  );
  const availableAssetsForModal = assets.filter(
    (a) => !newSiteId || a.site_id === Number(newSiteId),
  );

  const isFullPage = fullPageMode && Boolean(selectedTicketId);

  return (
    <div className="space-y-5">
      {/* Toolbar or Full-Page Back Bar */}
      {isFullPage ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-5 py-3">
          <button
            type="button"
            onClick={() => setFullPageMode(false)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to {subTab === 'tickets' ? 'Tickets Queue' : 'Field Jobcards'}
          </button>
          {detailData && (
            <span className="font-mono text-xs text-slate-500">
              {detailData.ticket.ticket_code || detailData.ticket.ticket_number} · {detailData.ticket.title}
            </span>
          )}
        </div>
      ) : (
        <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
          <div className="flex flex-wrap items-center gap-3">
            <div className="inline-flex rounded-lg border border-slate-200 bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => setSubTab('tickets')}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  subTab === 'tickets'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Tickets Queue ({tickets.length})
              </button>
              <button
                type="button"
                onClick={() => setSubTab('jobcards')}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  subTab === 'jobcards'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Field Jobcards ({jobcards.length})
              </button>
            </div>

            <div className="inline-flex rounded-lg border border-slate-200 bg-slate-100 p-1">
              {(['all', ...(user.role === 'Technician' ? (['mine'] as const) : []), 'active', 'overdue', 'completed'] as const).map(
                (f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setFilterMode(f)}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium capitalize transition-colors whitespace-nowrap shrink-0 ${
                      filterMode === f
                        ? 'bg-white text-slate-900 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {f === 'mine' ? 'Assigned to Me' : f}
                  </button>
                ),
              )}
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search ticket, client, site..."
              className="w-56 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
            />
            <button
              type="button"
              onClick={() => {
                const firstClient =
                  user.role === 'Client' && user.client_id
                    ? String(user.client_id)
                    : clients[0]
                      ? String(clients[0].id)
                      : '';
                setNewClientId(firstClient);
                const firstSite = sites.find((s) => String(s.client_id) === firstClient);
                setNewSiteId(firstSite ? String(firstSite.id) : '');
                setNewAssetId('');
                setCreateOpen(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap shrink-0"
            >
              <Plus className="h-3.5 w-3.5" />
              {isClient ? 'Request Support' : 'New Ticket'}
            </button>
          </div>
        </div>
      )}

      {/* Main Split: List + Inspector */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {!isFullPage && (
        <div
          className={`rounded-xl border border-slate-200 bg-white ${
            selectedTicketId ? 'lg:col-span-5' : 'lg:col-span-12'
          }`}
        >
          {subTab === 'tickets' ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                    <th className="px-4 py-2.5">Ticket</th>
                    <th className="px-4 py-2.5">Client &amp; Site</th>
                    {!selectedTicketId && <th className="px-4 py-2.5">Technician</th>}
                    <th className="px-4 py-2.5">Status</th>
                    <th className="px-4 py-2.5 text-right">SLA Cutoff</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredTickets.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-4 py-10 text-center text-xs text-slate-500">
                        No tickets match your current filter.
                      </td>
                    </tr>
                  ) : (
                    filteredTickets.map((t) => {
                      const sla = getSlaCountdown(t.sla_cutoff_at, t.status, nowMs);
                      const active = selectedTicketId === t.id;
                      return (
                        <tr
                          key={t.id}
                          onClick={() => onSelectTicketId(t.id)}
                          onDoubleClick={() => {
                            onSelectTicketId(t.id);
                            setFullPageMode(true);
                          }}
                          title="Click to inspect · Double-click to open full page"
                          className={`cursor-pointer transition-colors ${
                            active ? 'bg-blue-50/60' : 'hover:bg-slate-50'
                          }`}
                        >
                          <td className="px-4 py-3 align-top">
                            <div className="flex items-center gap-2">
                              <span className="font-mono text-xs font-semibold text-slate-900">
                                {t.ticket_number}
                              </span>
                              {t.jobcard_number && (
                                <span className="font-mono text-[11px] text-slate-500">
                                  · {t.jobcard_number}
                                </span>
                              )}
                            </div>
                            <div className="mt-0.5 line-clamp-1 text-xs font-medium text-slate-800">
                              {t.title}
                            </div>
                          </td>
                          <td className="px-4 py-3 align-top">
                            <div className="text-xs font-medium text-slate-800">{t.client_name}</div>
                            <div className="text-[11px] text-slate-500">{t.site_name}</div>
                          </td>
                          {!selectedTicketId && (
                            <td className="px-4 py-3 align-top text-xs text-slate-700">
                              {t.assigned_tech_name || 'Unassigned'}
                            </td>
                          )}
                          <td className="px-4 py-3 align-top">
                            <div className="text-xs font-medium text-slate-800">{t.status}</div>
                            <div className="text-[11px] text-slate-500">{t.priority}</div>
                          </td>
                          <td className="px-4 py-3 text-right align-top">
                            <span
                              className={`font-mono text-xs font-medium tabular-nums ${
                                sla.state === 'overdue'
                                  ? 'text-red-600'
                                  : sla.state === 'warning'
                                    ? 'text-amber-700'
                                    : sla.state === 'closed'
                                      ? 'text-emerald-700'
                                      : 'text-slate-700'
                              }`}
                            >
                              {sla.label}
                            </span>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                    <th className="px-4 py-2.5">Jobcard</th>
                    <th className="px-4 py-2.5">Client &amp; Site</th>
                    {!selectedTicketId && <th className="px-4 py-2.5">Technician</th>}
                    <th className="px-4 py-2.5">Status</th>
                    <th className="px-4 py-2.5 text-right">Cutoff</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredJobcards.map((j) => {
                    const sla = getSlaCountdown(j.cutoff_at, j.status, nowMs);
                    const active = selectedTicketId === j.ticket_id;
                    return (
                      <tr
                        key={j.id}
                        onClick={() => onSelectTicketId(j.ticket_id)}
                        onDoubleClick={() => {
                          onSelectTicketId(j.ticket_id);
                          setFullPageMode(true);
                        }}
                        title="Click to inspect · Double-click to open full page"
                        className={`cursor-pointer transition-colors ${
                          active ? 'bg-blue-50/60' : 'hover:bg-slate-50'
                        }`}
                      >
                        <td className="px-4 py-3 align-top">
                          <div className="font-mono text-xs font-semibold text-slate-900">
                            {j.jobcard_number}
                          </div>
                          <div className="mt-0.5 line-clamp-1 text-xs text-slate-700">
                            {j.ticket_title}
                          </div>
                        </td>
                        <td className="px-4 py-3 align-top">
                          <div className="text-xs font-medium text-slate-800">{j.client_name}</div>
                          <div className="text-[11px] text-slate-500">{j.site_name}</div>
                        </td>
                        {!selectedTicketId && (
                          <td className="px-4 py-3 align-top text-xs text-slate-700">
                            {j.technician_name || 'Unassigned'}
                          </td>
                        )}
                        <td className="px-4 py-3 align-top text-xs font-medium text-slate-800">
                          {j.status}
                        </td>
                        <td className="px-4 py-3 text-right align-top font-mono text-xs tabular-nums">
                          <span
                            className={
                              sla.state === 'overdue'
                                ? 'text-red-600'
                                : sla.state === 'warning'
                                  ? 'text-amber-700'
                                  : sla.state === 'closed'
                                    ? 'text-emerald-700'
                                    : 'text-slate-700'
                            }
                          >
                            {sla.label}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
        )}

        {/* Selected Ticket & Jobcard Inspector */}
        {selectedTicketId && (
          <div
            className={`rounded-xl border border-slate-200 bg-white ${
              isFullPage ? 'lg:col-span-12' : 'lg:col-span-7'
            }`}
          >
            {detailLoading || !detailData ? (
              <div className="p-8 text-center text-xs text-slate-500">
                Loading ticket, jobcard, and notification history...
              </div>
            ) : (
              <div className="divide-y divide-slate-200">
                {/* Header */}
                <div className="flex items-start justify-between gap-4 p-5">
                  <div>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                      <span className="font-mono font-semibold text-slate-900">
                        {detailData.ticket.ticket_code || detailData.ticket.ticket_number}
                      </span>
                      {detailData.ticket.ticket_code &&
                        detailData.ticket.ticket_code !== detailData.ticket.ticket_number && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono text-slate-600">
                              {detailData.ticket.ticket_number}
                            </span>
                          </>
                        )}
                      {detailData.jobcard && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono text-slate-700">
                            {detailData.jobcard.jobcard_number}
                          </span>
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                      <span>{detailData.ticket.category}</span>
                      <span aria-hidden="true">·</span>
                      <span>Priority: {detailData.ticket.priority}</span>
                    </div>
                    <h3 className="mt-1 font-display text-base font-semibold text-slate-900">
                      {detailData.ticket.title}
                    </h3>
                    <p className="mt-1 text-xs text-slate-600">{detailData.ticket.description}</p>
                    <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-slate-500">
                      <span>{detailData.ticket.client_name}</span>
                      <span aria-hidden="true">/</span>
                      <span>{detailData.ticket.site_name}</span>
                      {detailData.ticket.asset_name && (
                        <>
                          <span aria-hidden="true">/</span>
                          <span className="font-mono">{detailData.ticket.asset_name}</span>
                        </>
                      )}
                      {(detailData.ticket.requester_email || detailData.ticket.client_email) && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono text-[11px] text-slate-500">
                            Requester: {detailData.ticket.requester_email || detailData.ticket.client_email}
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => setFullPageMode((v) => !v)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-50"
                      title={isFullPage ? 'Return to split view' : 'Open full page'}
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
                    <button
                      type="button"
                      onClick={() => {
                        setFullPageMode(false);
                        onSelectTicketId(null);
                      }}
                      className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                      aria-label="Close inspector"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                </div>

                {/* SLA & Dispatch Controls */}
                <div className="flex flex-wrap items-center justify-between gap-4 bg-slate-50/70 px-5 py-3.5">
                  <div className="flex items-center gap-2 font-mono text-xs tabular-nums">
                    <Clock className="h-3.5 w-3.5 text-slate-500" />
                    <span className="text-slate-600">
                      Cutoff: {formatTimestamp(detailData.ticket.sla_cutoff_at)}
                    </span>
                    <span aria-hidden="true">·</span>
                    {(() => {
                      const sla = getSlaCountdown(
                        detailData.ticket.sla_cutoff_at,
                        detailData.ticket.status,
                        nowMs,
                      );
                      return (
                        <span
                          className={`font-semibold ${
                            sla.state === 'overdue'
                              ? 'text-red-600'
                              : sla.state === 'warning'
                                ? 'text-amber-700'
                                : 'text-emerald-700'
                          }`}
                        >
                          {sla.label}
                        </span>
                      );
                    })()}
                  </div>

                  {!isClient && (
                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        value={detailData.ticket.assigned_tech_id || ''}
                        disabled={saving}
                        onChange={(e) =>
                          void handleTicketPatch({
                            assigned_tech_id: e.target.value ? Number(e.target.value) : null,
                            status:
                              detailData.ticket.status === 'New' && e.target.value
                                ? 'Assigned'
                                : detailData.ticket.status,
                          })
                        }
                        className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800"
                      >
                        <option value="">Unassigned Technician</option>
                        {technicians.map((tech) => (
                          <option key={tech.id} value={tech.id}>
                            {tech.name} ({tech.role})
                          </option>
                        ))}
                      </select>

                      <select
                        value={detailData.ticket.status}
                        disabled={saving}
                        onChange={(e) => void handleTicketPatch({ status: e.target.value })}
                        className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-900"
                      >
                        {TICKET_STATUSES.map((st) => (
                          <option key={st} value={st}>
                            {st}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>

                {actionError && (
                  <div className="bg-red-50 px-5 py-2.5 text-xs font-medium text-red-700">
                    {actionError}
                  </div>
                )}

                {/* Jobcard Execution Details */}
                {detailData.jobcard && (() => {
                  const totalChecks = detailData.jobcard.checklist.length;
                  const doneChecks = detailData.jobcard.checklist.filter((c) => c.done).length;
                  const pctChecks = totalChecks > 0 ? Math.round((doneChecks / totalChecks) * 100) : 0;
                  const allDone = totalChecks > 0 && doneChecks === totalChecks;
                  return (
                  <div className="space-y-5 p-4 sm:p-5">
                    <div className="space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h4 className="font-display text-xs font-semibold uppercase tracking-wide text-slate-500">
                          Jobcard Checklist ({detailData.jobcard.jobcard_number})
                        </h4>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-xs text-slate-600 tabular-nums">
                            {doneChecks}/{totalChecks} done · {detailData.jobcard.hours_logged}h
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              void downloadAuthenticatedFile(
                                `/jobcards/${detailData.jobcard!.id}/pdf`,
                                `Jobcard-${detailData.jobcard!.jobcard_number}.pdf`,
                              ).catch((err) =>
                                setActionError(
                                  err instanceof Error
                                    ? err.message
                                    : 'Unable to download jobcard PDF',
                                ),
                              )
                            }
                            className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50/70 px-2.5 py-1 text-[11px] font-medium text-blue-700 hover:bg-blue-100"
                          >
                            <FileDown className="h-3.5 w-3.5" />
                            Jobcard PDF
                          </button>
                          {!isClient && totalChecks > 0 && (
                            <button
                              type="button"
                              disabled={saving}
                              onClick={() => void handleSetAllChecklist(!allDone)}
                              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                            >
                              {allDone ? 'Reset All' : 'Check All'}
                            </button>
                          )}
                        </div>
                      </div>
                      <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
                        <div
                          className={`h-full transition-all duration-200 ${
                            allDone ? 'bg-emerald-600' : 'bg-blue-600'
                          }`}
                          style={{ width: `${pctChecks}%` }}
                        />
                      </div>
                    </div>

                    {/* Interactive Checklist — 44px touch targets for mobile field use */}
                    <div className="space-y-2">
                      {detailData.jobcard.checklist.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          disabled={isClient}
                          onClick={() => void handleToggleChecklist(item.id)}
                          className={`flex min-h-[44px] w-full items-center gap-3 rounded-xl border px-3.5 py-2.5 text-left text-xs transition-colors active:scale-[0.99] disabled:cursor-default ${
                            item.done
                              ? 'border-emerald-200 bg-emerald-50/50 hover:bg-emerald-50'
                              : 'border-slate-200 bg-white hover:bg-slate-50'
                          }`}
                        >
                          {item.done ? (
                            <CheckSquare className="h-5 w-5 shrink-0 text-emerald-600" />
                          ) : (
                            <Square className="h-5 w-5 shrink-0 text-slate-400" />
                          )}
                          <span
                            className={`leading-snug ${
                              item.done ? 'text-slate-500 line-through' : 'font-medium text-slate-800'
                            }`}
                          >
                            {item.label}
                          </span>
                        </button>
                      ))}
                    </div>

                    {/* Diagnosis, Work Summary & Quick Sign-off */}
                    {!isClient ? (
                      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                        <div>
                          <label className="mb-1 block text-xs font-medium text-slate-600">
                            Diagnosis
                          </label>
                          <textarea
                            rows={2}
                            value={diagnosis}
                            onChange={(e) => setDiagnosis(e.target.value)}
                            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-xs font-medium text-slate-600">
                            Work Summary
                          </label>
                          <textarea
                            rows={2}
                            value={workSummary}
                            onChange={(e) => setWorkSummary(e.target.value)}
                            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-xs font-medium text-slate-600">
                            Technician Notes
                          </label>
                          <input
                            type="text"
                            value={techNotes}
                            onChange={(e) => setTechNotes(e.target.value)}
                            className="min-h-[40px] w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                          />
                        </div>
                        <div className="grid grid-cols-2 gap-2.5">
                          <div>
                            <label className="mb-1 block text-xs font-medium text-slate-600">
                              Hours Logged
                            </label>
                            <input
                              type="number"
                              step="0.5"
                              min="0"
                              value={hoursLogged}
                              onChange={(e) => setHoursLogged(e.target.value)}
                              className="min-h-[40px] w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                            />
                          </div>
                          <div>
                            <label className="mb-1 block text-xs font-medium text-slate-600">
                              Client Sign-Off Name
                            </label>
                            <input
                              type="text"
                              value={signoffName}
                              onChange={(e) => setSignoffName(e.target.value)}
                              placeholder="Authorized contact"
                              className="min-h-[40px] w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                            />
                          </div>
                        </div>

                        <div className="sm:col-span-2">
                          <SignaturePad
                            value={signatureData}
                            onChange={setSignatureData}
                            disabled={saving}
                          />
                        </div>

                        {/* Sticky-friendly Mobile Sign-Off Action Bar */}
                        <div className="flex flex-col-reverse gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3 sm:col-span-2 sm:flex-row sm:items-center sm:justify-between">
                          <div className="text-[11px] text-slate-600">
                            {detailData.jobcard.client_signoff_name
                              ? `Signed off by ${detailData.jobcard.client_signoff_name}`
                              : signoffName.trim()
                                ? `Ready to sign off as ${signoffName.trim()}`
                                : 'Enter client contact name above to record sign-off'}
                          </div>
                          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                            <button
                              type="button"
                              disabled={saving}
                              onClick={() => void handleJobcardSave()}
                              className="min-h-[44px] rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 sm:min-h-[36px] sm:py-1.5"
                            >
                              Save Notes
                            </button>
                            {detailData.jobcard.status !== 'Completed' && (
                              <button
                                type="button"
                                disabled={saving}
                                onClick={() => void handleJobcardSave('Completed')}
                                className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg bg-emerald-700 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50 sm:min-h-[36px] sm:py-1.5"
                              >
                                <UserCheck className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
                                Complete &amp; Sign Off
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700">
                        <div>
                          <span className="font-medium text-slate-900">Diagnosis:</span>{' '}
                          {detailData.jobcard.diagnosis || 'Inspection in progress'}
                        </div>
                        {detailData.jobcard.work_summary && (
                          <div className="mt-1">
                            <span className="font-medium text-slate-900">Work Summary:</span>{' '}
                            {detailData.jobcard.work_summary}
                          </div>
                        )}
                        {detailData.jobcard.client_signoff_name && (
                          <div className="mt-1 text-emerald-700">
                            Signed off by {detailData.jobcard.client_signoff_name} on{' '}
                            {formatTimestamp(detailData.jobcard.client_signoff_at)}
                          </div>
                        )}
                        {detailData.jobcard.client_signature_data &&
                          detailData.jobcard.client_signature_data.startsWith(
                            'data:image/png;base64,',
                          ) && (
                            <div className="mt-2">
                              <img
                                src={detailData.jobcard.client_signature_data}
                                alt="Client signature"
                                className="h-20 w-auto rounded border border-slate-200 bg-white p-1"
                              />
                            </div>
                          )}
                      </div>
                    )}

                    {/* Parts Used / Reserved from Stock */}
                    <div className="border-t border-slate-200 pt-4">
                      <div className="mb-2 flex items-center gap-2 text-xs font-semibold text-slate-800">
                        <Package className="h-3.5 w-3.5 text-slate-500" />
                        Parts Reserved &amp; Issued
                      </div>
                      <div className="space-y-1.5">
                        {(detailData.jobcard.parts || []).length === 0 ? (
                          <div className="text-xs text-slate-500">
                            No stock parts allocated to this jobcard yet.
                          </div>
                        ) : (
                          detailData.jobcard.parts!.map((p) => (
                            <div
                              key={p.id}
                              className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2 text-xs"
                            >
                              <div>
                                <span className="font-mono font-medium text-slate-900">{p.sku}</span>{' '}
                                <span className="text-slate-700">{p.item_name}</span>
                                <div className="font-mono text-[11px] text-slate-500">
                                  Qty: {p.quantity} · Status: {p.status}
                                  {p.serial_numbers ? ` · SN: ${p.serial_numbers}` : ''}
                                </div>
                              </div>
                              {!isClient && p.status === 'Reserved' && (
                                <div className="flex items-center gap-2">
                                  <button
                                    type="button"
                                    onClick={() => void handlePartStatusChange(p.id, 'Issued')}
                                    className="rounded border border-emerald-300 bg-emerald-50 px-2 py-1 text-[11px] font-medium text-emerald-800 hover:bg-emerald-100"
                                  >
                                    Issue
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void handlePartStatusChange(p.id, 'Returned')}
                                    className="rounded border border-slate-300 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                                  >
                                    Return
                                  </button>
                                </div>
                              )}
                            </div>
                          ))
                        )}
                      </div>

                      {!isClient && (
                        <form onSubmit={handleAddPart} className="mt-3 flex flex-wrap items-center gap-2">
                          <select
                            required
                            value={partStockId}
                            onChange={(e) => setPartStockId(e.target.value)}
                            className="min-w-[180px] flex-1 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-slate-800"
                          >
                            <option value="">Select inventory SKU...</option>
                            {stockItems.map((s) => (
                              <option key={s.id} value={s.id}>
                                {s.sku} — {s.name} ({s.qty_on_hand - s.qty_reserved} avail)
                              </option>
                            ))}
                          </select>
                          <input
                            type="number"
                            min="1"
                            value={partQty}
                            onChange={(e) => setPartQty(e.target.value)}
                            className="w-16 rounded-lg border border-slate-300 px-2 py-1.5 font-mono text-xs"
                          />
                          <select
                            value={partMode}
                            onChange={(e) => setPartMode(e.target.value as 'Reserved' | 'Issued')}
                            className="rounded-lg border border-slate-300 px-2 py-1.5 text-xs"
                          >
                            <option value="Reserved">Reserve</option>
                            <option value="Issued">Issue Now</option>
                          </select>
                          <input
                            type="text"
                            value={partSerial}
                            onChange={(e) => setPartSerial(e.target.value)}
                            placeholder="Serial/Batch"
                            className="w-28 rounded-lg border border-slate-300 px-2 py-1.5 font-mono text-xs"
                          />
                          <button
                            type="submit"
                            disabled={saving}
                            className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 whitespace-nowrap"
                          >
                            Allocate
                          </button>
                        </form>
                      )}
                    </div>

                    {/* Before / After Field Photos */}
                    <div className="border-t border-slate-200 pt-4">
                      <div className="mb-2 flex items-center justify-between">
                        <div className="flex items-center gap-2 text-xs font-semibold text-slate-800">
                          <Camera className="h-3.5 w-3.5 text-slate-500" />
                          Before &amp; After Site Photos
                        </div>
                      </div>
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        {detailData.jobcard.photos.map((ph) => (
                          <div
                            key={ph.id}
                            className="overflow-hidden rounded-lg border border-slate-200 bg-slate-50"
                          >
                            <img
                              src={ph.url}
                              alt={ph.caption}
                              referrerPolicy="no-referrer"
                              className="h-36 w-full object-cover"
                            />
                            <div className="px-3 py-2">
                              <div className="text-[11px] font-semibold uppercase text-slate-600">
                                {ph.phase} · {formatTimestamp(ph.timestamp)}
                              </div>
                              <div className="text-xs text-slate-800">{ph.caption}</div>
                            </div>
                          </div>
                        ))}
                      </div>
                      {!isClient && (
                        <div className="mt-3 flex flex-wrap items-center gap-2">
                          <select
                            value={photoPhase}
                            onChange={(e) => setPhotoPhase(e.target.value as 'before' | 'after')}
                            className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
                          >
                            <option value="before">Before Photo</option>
                            <option value="after">After Photo</option>
                          </select>
                          <input
                            type="text"
                            value={photoCaption}
                            onChange={(e) => setPhotoCaption(e.target.value)}
                            placeholder="Photo caption..."
                            className="flex-1 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
                          />
                          <label className="cursor-pointer rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50">
                            Attach Photo
                            <input
                              type="file"
                              accept="image/*"
                              onChange={handlePhotoUpload}
                              className="hidden"
                            />
                          </label>
                        </div>
                      )}
                    </div>
                  </div>
                  );
                })()}

                {/* Unified Conversation Thread & Direct Reply Composer */}
                <div className="space-y-4 p-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h4 className="flex items-center gap-1.5 font-display text-xs font-semibold uppercase tracking-wide text-slate-500">
                      <MessageSquare className="h-3.5 w-3.5" />
                      Unified Conversation Thread ({detailData.messages.length})
                    </h4>
                    <span className="font-mono text-[11px] text-slate-500">
                      Reply-To:{' '}
                      {detailData.ticket.reply_to_address ||
                        `support+${detailData.ticket.ticket_code || detailData.ticket.ticket_number}@codexict.co.ke`}
                    </span>
                  </div>

                  {detailData.messages.length === 0 ? (
                    <div className="rounded-lg border border-slate-200 bg-slate-50/70 px-4 py-4 text-xs text-slate-500">
                      No email replies or notes recorded on this thread yet. Send a message below to start the conversation.
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {detailData.messages.map((msg) => {
                        const isInternalNote =
                          msg.direction === 'internal_note' || msg.is_internal === 1;
                        const isInbound = msg.direction === 'inbound';
                        const hasQuotedDiff =
                          Boolean(msg.body_text) &&
                          Boolean(msg.stripped_reply_text) &&
                          msg.body_text.trim() !== msg.stripped_reply_text.trim();
                        const showRaw = Boolean(expandedRawIds[msg.id]);

                        return (
                          <div
                            key={msg.id}
                            className={`rounded-lg border p-3.5 text-xs ${
                              isInternalNote
                                ? 'border-amber-200 bg-amber-50/60'
                                : isInbound
                                  ? 'border-blue-200 bg-blue-50/40'
                                  : 'border-slate-200 bg-white'
                            }`}
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-2">
                                {isInternalNote && (
                                  <Lock className="h-3.5 w-3.5 text-amber-700" aria-hidden="true" />
                                )}
                                <span className="font-semibold text-slate-900">
                                  {msg.sender_name || msg.sender_email}
                                </span>
                                <span className="font-mono text-[11px] text-slate-500">
                                  {msg.sender_email}
                                </span>
                                <span aria-hidden="true" className="text-slate-300">
                                  ·
                                </span>
                                <span
                                  className={`font-medium ${
                                    isInternalNote
                                      ? 'text-amber-800'
                                      : isInbound
                                        ? 'text-blue-700'
                                        : 'text-emerald-700'
                                  }`}
                                >
                                  {isInternalNote
                                    ? 'Internal Tech Note'
                                    : isInbound
                                      ? 'Inbound Client Email'
                                      : 'Outbound Email'}
                                </span>
                              </div>
                              <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                                {formatTimestamp(msg.created_at)}
                              </span>
                            </div>

                            {msg.subject && (
                              <div className="mt-1 font-medium text-slate-700">{msg.subject}</div>
                            )}

                            <div className="mt-2 whitespace-pre-wrap leading-relaxed text-slate-800">
                              {showRaw ? msg.body_text : msg.stripped_reply_text || msg.body_text}
                            </div>

                            {hasQuotedDiff && (
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedRawIds((prev) => ({
                                    ...prev,
                                    [msg.id]: !prev[msg.id],
                                  }))
                                }
                                className="mt-2 font-mono text-[11px] font-medium text-blue-700 hover:underline"
                              >
                                {showRaw ? 'Hide quoted history' : 'Show full quoted email'}
                              </button>
                            )}

                            {msg.attachments && msg.attachments.length > 0 && (
                              <div className="mt-2.5 flex flex-wrap gap-2">
                                {msg.attachments.map((att, idx) =>
                                  att.url && att.url.startsWith('/api/') ? (
                                    <button
                                      key={`${msg.id}-att-${idx}`}
                                      type="button"
                                      onClick={() => {
                                        void downloadAuthenticatedFile(att.url!, att.name).catch(
                                          (err) =>
                                            setActionError(
                                              err instanceof Error
                                                ? err.message
                                                : 'Attachment download failed',
                                            ),
                                        );
                                      }}
                                      className="inline-flex items-center gap-1.5 rounded border border-slate-300 bg-white px-2 py-1 font-mono text-[11px] text-blue-700 hover:border-blue-400 hover:bg-blue-50/50"
                                    >
                                      <Paperclip className="h-3 w-3 text-slate-400" />
                                      <span>{att.name}</span>
                                      {att.size ? (
                                        <span className="text-slate-400">
                                          ({Math.max(1, Math.round(att.size / 1024))} KB)
                                        </span>
                                      ) : null}
                                      <Download className="h-3 w-3 text-blue-600" />
                                    </button>
                                  ) : (
                                    <div
                                      key={`${msg.id}-att-${idx}`}
                                      className="inline-flex items-center gap-1.5 rounded border border-slate-200 bg-white px-2 py-1 font-mono text-[11px] text-slate-700"
                                    >
                                      <Paperclip className="h-3 w-3 text-slate-400" />
                                      <span>{att.name}</span>
                                      {att.size ? (
                                        <span className="text-slate-400">
                                          ({Math.max(1, Math.round(att.size / 1024))} KB)
                                        </span>
                                      ) : null}
                                    </div>
                                  ),
                                )}
                              </div>
                            )}

                            {(msg.message_id_header || msg.in_reply_to_header) && (
                              <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 border-t border-slate-200/70 pt-1.5 font-mono text-[10px] text-slate-400">
                                {msg.message_id_header && (
                                  <span>Msg-ID: {msg.message_id_header}</span>
                                )}
                                {msg.in_reply_to_header && (
                                  <span>In-Reply-To: {msg.in_reply_to_header}</span>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* Direct Reply / Internal Note Form */}
                  <form
                    onSubmit={handleSendThreadMessage}
                    className="space-y-2.5 rounded-lg border border-slate-200 bg-slate-50/70 p-3.5"
                  >
                    {!isClient && (
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5 text-xs">
                          <button
                            type="button"
                            onClick={() => setReplyIsInternal(false)}
                            className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                              !replyIsInternal
                                ? 'bg-blue-700 text-white'
                                : 'text-slate-600 hover:text-slate-900'
                            }`}
                          >
                            Email Reply to Client
                          </button>
                          <button
                            type="button"
                            onClick={() => setReplyIsInternal(true)}
                            className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition-colors ${
                              replyIsInternal
                                ? 'bg-amber-600 text-white'
                                : 'text-slate-600 hover:text-slate-900'
                            }`}
                          >
                            <Lock className="h-3 w-3" />
                            Internal Tech Note
                          </button>
                        </div>
                        <span className="font-mono text-[11px] text-slate-500">
                          {replyIsInternal
                            ? 'Staff-only note (hidden from client)'
                            : `Sends threaded email with [${detailData.ticket.ticket_code || detailData.ticket.ticket_number}]`}
                        </span>
                      </div>
                    )}

                    <textarea
                      rows={3}
                      required
                      value={replyBody}
                      onChange={(e) => setReplyBody(e.target.value)}
                      placeholder={
                        !isClient && replyIsInternal
                          ? 'Write an internal technician handoff or diagnostic note...'
                          : isClient
                            ? 'Reply to the support engineer on this ticket...'
                            : `Reply to ${detailData.ticket.requester_email || detailData.ticket.client_email || 'client'} (preserves In-Reply-To & References headers)...`
                      }
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                    />

                    <div className="flex items-center justify-between gap-3">
                      <span className="text-[11px] text-slate-500">
                        {isClient
                          ? 'Your reply notifies the assigned technician immediately.'
                          : replyIsInternal
                            ? 'Logged on internal thread & timeline only.'
                            : `Reply-To set to ${detailData.ticket.reply_to_address || `support+${detailData.ticket.ticket_code || detailData.ticket.ticket_number}@codexict.co.ke`}`}
                      </span>
                      <button
                        type="submit"
                        disabled={replySending || !replyBody.trim()}
                        className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-medium text-white disabled:opacity-50 whitespace-nowrap ${
                          !isClient && replyIsInternal
                            ? 'bg-amber-700 hover:bg-amber-800'
                            : 'bg-blue-700 hover:bg-blue-800'
                        }`}
                      >
                        <Send className="h-3.5 w-3.5" />
                        {replySending
                          ? 'Sending...'
                          : !isClient && replyIsInternal
                            ? 'Save Internal Note'
                            : 'Send Threaded Reply'}
                      </button>
                    </div>
                  </form>
                </div>

                {/* Ticket Timeline & Automated Email Notification Log */}
                <div className="grid grid-cols-1 divide-y divide-slate-200 md:grid-cols-2 md:divide-x md:divide-y-0">
                  <div className="p-5">
                    <h4 className="mb-3 font-display text-xs font-semibold uppercase tracking-wide text-slate-500">
                      Timeline &amp; Audit History
                    </h4>
                    <div className="space-y-3">
                      {detailData.timeline.map((ev) => (
                        <div key={ev.id} className="text-xs">
                          <div className="flex items-center justify-between text-[11px] text-slate-500">
                            <span className="font-medium text-slate-700">
                              {ev.actor_name} ({ev.actor_role})
                            </span>
                            <span className="font-mono tabular-nums">
                              {formatTimestamp(ev.created_at)}
                            </span>
                          </div>
                          <div className="mt-0.5 text-slate-800">{ev.summary}</div>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="p-5">
                    <h4 className="mb-3 flex items-center gap-1.5 font-display text-xs font-semibold uppercase tracking-wide text-slate-500">
                      <Mail className="h-3.5 w-3.5" />
                      Email Notification Log
                    </h4>
                    <div className="space-y-3">
                      {detailData.notifications.length === 0 ? (
                        <div className="text-xs text-slate-500">No emails dispatched yet.</div>
                      ) : (
                        detailData.notifications.map((n) => (
                          <div key={n.id} className="text-xs">
                            <div className="flex items-center justify-between text-[11px]">
                              <span className="font-mono font-medium text-slate-700">
                                {n.event_type}
                              </span>
                              <span
                                className={
                                  n.delivery_status === 'Failed'
                                    ? 'text-red-600'
                                    : 'text-emerald-700'
                                }
                              >
                                {n.delivery_status}
                              </span>
                            </div>
                            <div className="mt-0.5 font-medium text-slate-900">{n.subject}</div>
                            <div className="text-[11px] text-slate-500">
                              To {n.recipient_email} · {formatTimestamp(n.created_at)}
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Create Ticket Modal */}
      {createOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4">
          <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <h3 className="font-display text-base font-semibold text-slate-900">
                {isClient ? 'Submit Support Ticket' : 'Create Ticket & Schedule Jobcard'}
              </h3>
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleCreateTicket} className="space-y-4 p-6">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">Client</label>
                  <select
                    required
                    disabled={isClient}
                    value={newClientId}
                    onChange={(e) => {
                      setNewClientId(e.target.value);
                      const firstSite = sites.find((s) => String(s.client_id) === e.target.value);
                      setNewSiteId(firstSite ? String(firstSite.id) : '');
                      setNewAssetId('');
                    }}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900"
                  >
                    <option value="">Select client...</option>
                    {clients.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">Site / Branch</label>
                  <select
                    required
                    value={newSiteId}
                    onChange={(e) => {
                      setNewSiteId(e.target.value);
                      setNewAssetId('');
                    }}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900"
                  >
                    <option value="">Select site...</option>
                    {availableSitesForModal.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  Linked Asset (Optional)
                </label>
                <select
                  value={newAssetId}
                  onChange={(e) => setNewAssetId(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900"
                >
                  <option value="">No specific asset</option>
                  {availableAssetsForModal.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({a.serial_number || a.brand_model})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Issue / Work Title</label>
                <input
                  type="text"
                  required
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  placeholder="e.g. Core switch PoE failure on Floor 3"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Description</label>
                <textarea
                  rows={3}
                  value={newDescription}
                  onChange={(e) => setNewDescription(e.target.value)}
                  placeholder="Describe symptoms, scope, or site access details..."
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900"
                />
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">Category</label>
                  <select
                    value={newCategory}
                    onChange={(e) =>
                      setNewCategory(
                        e.target.value as 'Support' | 'Installation' | 'Maintenance' | 'Emergency',
                      )
                    }
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-2 text-xs"
                  >
                    <option value="Support">Support</option>
                    <option value="Installation">Installation</option>
                    <option value="Maintenance">Maintenance</option>
                    <option value="Emergency">Emergency</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">Priority</label>
                  <select
                    value={newPriority}
                    onChange={(e) =>
                      setNewPriority(e.target.value as 'Low' | 'Medium' | 'High' | 'Critical')
                    }
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-2 text-xs"
                  >
                    <option value="Low">Low</option>
                    <option value="Medium">Medium</option>
                    <option value="High">High</option>
                    <option value="Critical">Critical</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">
                    Cutoff (Hours)
                  </label>
                  <input
                    type="number"
                    min="1"
                    max="168"
                    value={newCutoffHours}
                    onChange={(e) => setNewCutoffHours(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-2 font-mono text-xs"
                  />
                </div>
              </div>

              {!isClient && (
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">
                    Assign Technician (auto-schedules jobcard &amp; sends email)
                  </label>
                  <select
                    value={newTechId}
                    onChange={(e) => setNewTechId(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                  >
                    <option value="">Assign later</option>
                    {technicians.map((tech) => (
                      <option key={tech.id} value={tech.id}>
                        {tech.name} — {tech.specialty}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setCreateOpen(false)}
                  className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-50"
                >
                  {saving ? 'Creating...' : 'Create Ticket'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
