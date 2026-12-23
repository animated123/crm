import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AtSign, Hash, Pin, Send, Ticket } from 'lucide-react';
import { apiFetch, formatTimestamp } from '../lib/api.ts';
import type {
  TeamChannel,
  TeamMentionRecord,
  TeamMessageRecord,
  TicketRecord,
  UserAccount,
} from '../../shared/types.ts';

interface StaffOption {
  id: number;
  name: string;
  email: string;
  role: string;
  specialty: string;
}

interface TeamChatViewProps {
  user: UserAccount;
  tickets: TicketRecord[];
  onOpenTicket: (ticketId: number) => void;
  onMentionsRead: () => void;
  refreshSignal: number;
}

const CHANNELS: Array<{ key: TeamChannel; label: string; desc: string }> = [
  { key: 'shift-handover', label: 'shift-handover', desc: 'Daily handovers, open escalations & overnight notes' },
  { key: 'field-ops', label: 'field-ops', desc: 'Live dispatch, site access & parts coordination' },
  { key: 'general', label: 'general', desc: 'All-staff updates and announcements' },
  { key: 'billing', label: 'billing', desc: 'Invoice clarifications, quotes & payment follow-ups' },
];

export const TeamChatView: React.FC<TeamChatViewProps> = ({
  user,
  tickets,
  onOpenTicket,
  onMentionsRead,
  refreshSignal,
}) => {
  const [channel, setChannel] = useState<TeamChannel>('shift-handover');
  const [messages, setMessages] = useState<TeamMessageRecord[]>([]);
  const [staff, setStaff] = useState<StaffOption[]>([]);
  const [unreadMentions, setUnreadMentions] = useState<TeamMentionRecord[]>([]);
  const [body, setBody] = useState('');
  const [shiftLabel, setShiftLabel] = useState('');
  const [linkedTicketId, setLinkedTicketId] = useState('');
  const [pinOnPost, setPinOnPost] = useState(false);
  const [pinnedOnly, setPinnedOnly] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const canPin = user.role === 'Admin' || user.role === 'Dispatcher';

  const loadMessages = useCallback(async () => {
    try {
      const qs = new URLSearchParams({ channel });
      if (pinnedOnly) qs.set('pinned', 'true');
      const res = await apiFetch<{ items: TeamMessageRecord[] }>(`/team/messages?${qs.toString()}`);
      setMessages(res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load channel messages');
    }
  }, [channel, pinnedOnly]);

  const loadMentionsAndStaff = useCallback(async () => {
    try {
      const [staffRes, mentionRes] = await Promise.all([
        apiFetch<{ items: StaffOption[] }>('/team/staff'),
        apiFetch<{ count: number; items: TeamMentionRecord[] }>('/team/mentions/unread'),
      ]);
      setStaff(staffRes.items);
      setUnreadMentions(mentionRes.items);
    } catch {
      // non-fatal
    }
  }, []);

  useEffect(() => {
    void loadMessages();
  }, [loadMessages, refreshSignal]);

  useEffect(() => {
    void loadMentionsAndStaff();
  }, [loadMentionsAndStaff, refreshSignal]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, channel]);

  async function handleMarkMentionsRead() {
    await apiFetch('/team/mentions/mark-read', { method: 'POST' });
    setUnreadMentions([]);
    onMentionsRead();
  }

  function handleBodyChange(next: string) {
    setBody(next);
    const m = next.match(/(?:^|\s)@([a-zA-Z0-9._-]{0,25})$/);
    if (m) {
      setMentionQuery(m[1].toLowerCase());
    } else {
      setMentionQuery(null);
    }
  }

  function insertMention(member: StaffOption) {
    const handle = member.email.split('@')[0].toLowerCase();
    setBody((prev) => prev.replace(/@([a-zA-Z0-9._-]{0,25})$/, `@${handle} `));
    setMentionQuery(null);
  }

  const mentionMatches =
    mentionQuery === null
      ? []
      : staff
          .filter((s) => s.id !== user.id)
          .filter((s) => {
            const q = mentionQuery;
            return (
              !q ||
              s.name.toLowerCase().includes(q) ||
              s.email.toLowerCase().includes(q)
            );
          })
          .slice(0, 6);

  async function handleSend(e: React.FormEvent) {
    e.preventDefault();
    if (!body.trim()) return;
    setSending(true);
    setError(null);
    try {
      await apiFetch('/team/messages', {
        method: 'POST',
        body: JSON.stringify({
          channel,
          body: body.trim(),
          ticket_id: linkedTicketId ? Number(linkedTicketId) : null,
          shift_label: channel === 'shift-handover' ? shiftLabel.trim() : '',
          pinned: canPin && pinOnPost,
        }),
      });
      setBody('');
      setLinkedTicketId('');
      setPinOnPost(false);
      setMentionQuery(null);
      await loadMessages();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to send message');
    } finally {
      setSending(false);
    }
  }

  async function handleTogglePin(msgId: number, currentPinned: number) {
    await apiFetch(`/team/messages/${msgId}/pin`, {
      method: 'PATCH',
      body: JSON.stringify({ pinned: !currentPinned }),
    });
    await loadMessages();
  }

  const activeChannelMeta = CHANNELS.find((c) => c.key === channel)!;

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-[260px_1fr]">
      {/* Channels & Unread @Mentions Sidebar */}
      <div className="space-y-4">
        <div className="rounded-xl border border-slate-200 bg-white p-3">
          <div className="mb-2 px-2 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
            Internal Channels
          </div>
          <div className="space-y-1">
            {CHANNELS.map((c) => (
              <button
                key={c.key}
                type="button"
                onClick={() => setChannel(c.key)}
                className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium transition-colors ${
                  channel === c.key
                    ? 'bg-blue-50 text-blue-700'
                    : 'text-slate-700 hover:bg-slate-50'
                }`}
              >
                <Hash className="h-3.5 w-3.5 shrink-0 opacity-70" />
                <span className="truncate">{c.label}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-3">
          <div className="mb-2 flex items-center justify-between px-1">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              <AtSign className="h-3.5 w-3.5" />
              Your @Mentions ({unreadMentions.length})
            </span>
            {unreadMentions.length > 0 && (
              <button
                type="button"
                onClick={() => void handleMarkMentionsRead()}
                className="text-[11px] font-medium text-blue-700 hover:underline"
              >
                Clear
              </button>
            )}
          </div>
          {unreadMentions.length === 0 ? (
            <div className="px-1 py-2 text-xs text-slate-400">You&apos;re all caught up.</div>
          ) : (
            <div className="space-y-2 max-h-60 overflow-y-auto">
              {unreadMentions.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => {
                    if (m.ticket_id) {
                      onOpenTicket(m.ticket_id);
                    } else if (CHANNELS.some((c) => c.key === m.channel)) {
                      setChannel(m.channel as TeamChannel);
                    }
                  }}
                  className="w-full rounded-lg border border-blue-100 bg-blue-50/50 p-2 text-left text-[11px] hover:bg-blue-50"
                >
                  <div className="font-semibold text-slate-900">
                    {m.actor_name} ·{' '}
                    <span className="font-mono text-blue-700">
                      {m.source_type === 'ticket_note'
                        ? m.ticket_code || `Ticket #${m.ticket_id}`
                        : `#${m.channel}`}
                    </span>
                  </div>
                  <div className="mt-0.5 line-clamp-2 text-slate-600">{m.excerpt}</div>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Main Feed */}
      <div className="flex h-[calc(100vh-11rem)] min-h-[520px] flex-col overflow-hidden rounded-xl border border-slate-200 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-5 py-3.5">
          <div>
            <div className="flex items-center gap-1.5 font-display text-sm font-semibold text-slate-900">
              <Hash className="h-4 w-4 text-slate-400" />
              {activeChannelMeta.label}
            </div>
            <p className="text-xs text-slate-500">{activeChannelMeta.desc}</p>
          </div>
          <button
            type="button"
            onClick={() => setPinnedOnly((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium ${
              pinnedOnly
                ? 'border-amber-300 bg-amber-50 text-amber-800'
                : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
            }`}
          >
            <Pin className="h-3.5 w-3.5" />
            {pinnedOnly ? 'Showing Pinned' : 'Pinned Only'}
          </button>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto bg-slate-50/40 p-5">
          {messages.length === 0 && (
            <div className="rounded-xl border border-dashed border-slate-200 bg-white p-8 text-center text-xs text-slate-500">
              No messages in #{channel} yet. Use <span className="font-mono font-semibold">@name</span> to notify a teammate directly.
            </div>
          )}
          {messages.map((msg) => (
            <div
              key={msg.id}
              className={`rounded-xl border p-3.5 ${
                msg.pinned
                  ? 'border-amber-200 bg-amber-50/50'
                  : 'border-slate-200 bg-white'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-semibold text-slate-900">{msg.author_name}</span>
                  <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
                    {msg.author_role}
                  </span>
                  {msg.shift_label && (
                    <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-semibold text-blue-700">
                      {msg.shift_label}
                    </span>
                  )}
                  {msg.pinned ? (
                    <span className="inline-flex items-center gap-1 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
                      <Pin className="h-2.5 w-2.5" />
                      Pinned Handover
                    </span>
                  ) : null}
                  <span className="font-mono text-[10px] text-slate-400">
                    {formatTimestamp(msg.created_at)}
                  </span>
                </div>
                {canPin && (
                  <button
                    type="button"
                    onClick={() => void handleTogglePin(msg.id, msg.pinned)}
                    className="text-[11px] font-medium text-slate-500 hover:text-amber-700"
                  >
                    {msg.pinned ? 'Unpin' : 'Pin'}
                  </button>
                )}
              </div>
              <p className="mt-2 whitespace-pre-wrap text-xs leading-relaxed text-slate-800">
                {msg.body}
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                {msg.ticket_id && (
                  <button
                    type="button"
                    onClick={() => onOpenTicket(msg.ticket_id!)}
                    className="inline-flex items-center gap-1 rounded border border-blue-200 bg-blue-50 px-2 py-0.5 font-mono text-[10px] font-semibold text-blue-700 hover:bg-blue-100"
                  >
                    <Ticket className="h-3 w-3" />
                    {msg.ticket_code || msg.ticket_number || `Ticket #${msg.ticket_id}`}
                  </button>
                )}
                {msg.mentions && msg.mentions.length > 0 && (
                  <span className="text-[10px] text-slate-500">
                    Notified: {msg.mentions.map((m) => `@${m.name}`).join(', ')}
                  </span>
                )}
              </div>
            </div>
          ))}
          <div ref={bottomRef} />
        </div>

        <form onSubmit={handleSend} className="relative border-t border-slate-200 bg-white p-4 space-y-2.5">
          {mentionMatches.length > 0 && (
            <div className="absolute bottom-full left-4 z-20 mb-1 w-64 overflow-hidden rounded-lg border border-slate-200 bg-white shadow-lg">
              {mentionMatches.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => insertMention(m)}
                  className="flex w-full items-center justify-between px-3 py-2 text-left text-xs hover:bg-blue-50"
                >
                  <span className="font-medium text-slate-900">{m.name}</span>
                  <span className="font-mono text-[10px] text-slate-500">
                    @{m.email.split('@')[0]}
                  </span>
                </button>
              ))}
            </div>
          )}

          {error && (
            <div className="rounded-lg bg-red-50 px-3 py-1.5 text-xs text-red-700">{error}</div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            {channel === 'shift-handover' && (
              <input
                type="text"
                value={shiftLabel}
                onChange={(e) => setShiftLabel(e.target.value)}
                placeholder="Shift (e.g. Day → Night)"
                className="w-40 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
              />
            )}
            <select
              value={linkedTicketId}
              onChange={(e) => setLinkedTicketId(e.target.value)}
              className="max-w-[240px] rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700"
            >
              <option value="">Link ticket (optional)</option>
              {tickets.slice(0, 60).map((t) => (
                <option key={t.id} value={t.id}>
                  {t.ticket_code || t.ticket_number} — {t.title.slice(0, 38)}
                </option>
              ))}
            </select>
            {canPin && (
              <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer">
                <input
                  type="checkbox"
                  checked={pinOnPost}
                  onChange={(e) => setPinOnPost(e.target.checked)}
                />
                Pin note
              </label>
            )}
          </div>

          <div className="flex items-end gap-2">
            <textarea
              rows={2}
              value={body}
              onChange={(e) => handleBodyChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && mentionMatches.length === 0) {
                  e.preventDefault();
                  void handleSend(e as unknown as React.FormEvent);
                }
              }}
              placeholder={`Message #${channel}... type @ to mention a teammate`}
              className="flex-1 resize-none rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
            />
            <button
              type="submit"
              disabled={sending || !body.trim()}
              className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-blue-700 px-4 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-50"
            >
              <Send className="h-3.5 w-3.5" />
              Post
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
