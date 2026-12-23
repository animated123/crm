import crypto from 'node:crypto';
import nodemailer from 'nodemailer';
import { Resend } from 'resend';
import { db } from '../db.ts';
import { broadcastEvent } from '../realtime.ts';
import { getAppSettings } from './settingsService.ts';
import type { NotificationLogRecord } from '../../shared/types.ts';

export function getSupportFromAddress(): string {
  const settings = getAppSettings();
  return (
    settings.resend_from_email?.trim() ||
    process.env.RESEND_FROM_EMAIL?.trim() ||
    process.env.SMTP_FROM?.trim() ||
    process.env.HELPDESK_EMAIL?.trim() ||
    'helpdesk@codexict.co.ke'
  );
}

function formatFromHeader(raw: string, fallbackDisplayName: string): string {
  const cleaned = String(raw || '').trim().replace(/[\r\n]/g, '');
  if (!cleaned) return '';
  if (cleaned.includes('<') && cleaned.includes('>')) {
    return cleaned;
  }
  return `${fallbackDisplayName} <${cleaned}>`;
}

export function getBillingFromAddress(): string {
  const settings = getAppSettings();
  const raw =
    settings.billing_from_email?.trim() ||
    process.env.BILLING_FROM_EMAIL?.trim() ||
    'billing@clients.codexict.co.ke';
  return formatFromHeader(raw, 'Codexict Billing');
}

export function getNotificationsFromAddress(): string {
  const settings = getAppSettings();
  const raw =
    settings.notifications_from_email?.trim() ||
    process.env.NOTIFICATIONS_FROM_EMAIL?.trim() ||
    'notifications@clients.codexict.co.ke';
  return formatFromHeader(raw, 'Codexict Notifications');
}

export function getReceivingDomain(): string {
  const settings = getAppSettings();
  if (settings.resend_receiving_domain?.trim()) {
    return settings.resend_receiving_domain.trim().toLowerCase();
  }
  const explicit = process.env.RESEND_RECEIVING_DOMAIN?.trim();
  if (explicit) return explicit.toLowerCase();
  const helpdesk = (process.env.HELPDESK_EMAIL || 'helpdesk@codexict.co.ke').trim().toLowerCase();
  return helpdesk.split('@')[1] || 'codexict.co.ke';
}

export function buildTicketReplyTo(ticketCode: string): string {
  return `support+${ticketCode}@${getReceivingDomain()}`;
}

export interface EmailAttachment {
  filename: string;
  content: Buffer;
  contentType?: string;
}

export interface EmailDispatchInput {
  ticketId: number | null;
  ticketCode?: string | null;
  clientId?: number | null;
  recipientEmail: string;
  recipientName: string;
  cc?: string | string[] | null;
  eventType: string;
  subject: string;
  bodyText: string;
  html?: string;
  attachments?: EmailAttachment[];
  fromAddress?: string;
  replyTo?: string;
  messageId?: string;
  inReplyTo?: string;
  references?: string[];
}

export interface EmailDispatchResult extends NotificationLogRecord {
  message_id_header: string;
  resend_email_id: string | null;
}

export async function dispatchTicketNotification(
  input: EmailDispatchInput,
): Promise<EmailDispatchResult> {
  const now = new Date().toISOString();
  let provider = 'ServerMail (Local Log)';
  let deliveryStatus: 'Delivered' | 'Queued' | 'Simulated' | 'Failed' = 'Simulated';
  let errorMessage: string | null = null;
  let resendEmailId: string | null = null;

  const smtpHost = process.env.SMTP_HOST?.trim();
  const smtpPort = Number(process.env.SMTP_PORT || 587);
  const smtpUser = process.env.SMTP_USER?.trim();
  const smtpPass = process.env.SMTP_PASS?.trim();
  const isHelpdeskEvent =
    input.eventType.startsWith('TICKET_') ||
    input.eventType === 'RESEND_SETTINGS_TEST' ||
    (input.eventType.startsWith('TEMPLATE_TEST_') &&
      input.eventType !== 'TEMPLATE_TEST_CAMPAIGN');
  const fromAddress =
    input.fromAddress?.trim() ||
    (isHelpdeskEvent ? getSupportFromAddress() : getNotificationsFromAddress());
  const receivingDomain = getReceivingDomain();
  const resendKey = process.env.RESEND_API_KEY?.trim();

  // Resolve ticketCode if ticketId is supplied
  let resolvedTicketCode = input.ticketCode?.trim() || '';
  if (!resolvedTicketCode && input.ticketId) {
    const tRow = db
      .prepare('SELECT ticket_code, ticket_number FROM tickets WHERE id = ?')
      .get(input.ticketId) as { ticket_code: string | null; ticket_number: string } | undefined;
    resolvedTicketCode = tRow?.ticket_code || tRow?.ticket_number || '';
  }

  const rawReplyTo =
    input.replyTo || (resolvedTicketCode ? buildTicketReplyTo(resolvedTicketCode) : undefined);
  const effectiveReplyTo = rawReplyTo
    ? rawReplyTo.match(/<\s*([^<>\s]+)\s*>/)?.[1] || rawReplyTo.trim()
    : undefined;

  const effectiveMessageId =
    input.messageId?.trim() ||
    `<fg-${input.ticketId ?? 'sys'}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}@${receivingDomain}>`;

  const headers: Record<string, string> = {
    'Message-ID': effectiveMessageId,
  };
  if (input.inReplyTo) headers['In-Reply-To'] = input.inReplyTo;
  if (input.references && input.references.length > 0) {
    headers['References'] = input.references.join(' ');
  }

  const ccList = Array.from(
    new Set(
      (Array.isArray(input.cc) ? input.cc : input.cc ? [input.cc] : [])
        .map((e) => String(e || '').trim().toLowerCase())
        .filter(
          (e) =>
            e.includes('@') && e !== String(input.recipientEmail || '').trim().toLowerCase(),
        ),
    ),
  );

  try {
    if (resendKey) {
      provider = 'Resend SDK';
      const resend = new Resend(resendKey);
      const { data, error } = await resend.emails.send({
        from: fromAddress,
        to: [input.recipientEmail],
        ...(ccList.length > 0 ? { cc: ccList } : {}),
        replyTo: effectiveReplyTo,
        subject: input.subject,
        text: input.bodyText,
        ...(input.html ? { html: input.html } : {}),
        ...(input.attachments && input.attachments.length > 0
          ? {
              attachments: input.attachments.map((att) => ({
                filename: att.filename,
                content: att.content,
              })),
            }
          : {}),
        headers,
      });
      if (error) {
        deliveryStatus = 'Failed';
        errorMessage = error.message || 'Resend send failed';
      } else {
        deliveryStatus = 'Delivered';
        resendEmailId = data?.id || null;
      }
    } else if (smtpHost && smtpUser && smtpPass) {
      provider = `SMTP (${smtpHost})`;
      const transporter = nodemailer.createTransport({
        host: smtpHost,
        port: smtpPort,
        secure: smtpPort === 465,
        auth: { user: smtpUser, pass: smtpPass },
      });
      await transporter.sendMail({
        from: fromAddress,
        to: input.recipientEmail,
        ...(ccList.length > 0 ? { cc: ccList } : {}),
        replyTo: effectiveReplyTo,
        subject: input.subject,
        text: input.bodyText,
        ...(input.html ? { html: input.html } : {}),
        ...(input.attachments && input.attachments.length > 0
          ? {
              attachments: input.attachments.map((att) => ({
                filename: att.filename,
                content: att.content,
                ...(att.contentType ? { contentType: att.contentType } : {}),
              })),
            }
          : {}),
        messageId: effectiveMessageId,
        inReplyTo: input.inReplyTo,
        references: input.references,
      });
      deliveryStatus = 'Delivered';
    }
  } catch (err) {
    deliveryStatus = 'Failed';
    errorMessage = err instanceof Error ? err.message : 'Mail transport error';
  }

  // Persist sent Message-ID & ensure ticket_code is populated on the ticket record
  if (input.ticketId) {
    db.prepare(
      `UPDATE tickets
       SET external_message_id = COALESCE(NULLIF(external_message_id, ''), ?),
           ticket_code = COALESCE(NULLIF(ticket_code, ''), ?)
       WHERE id = ?`,
    ).run(effectiveMessageId, resolvedTicketCode || null, input.ticketId);
  }

  const fromLogLabel = fromAddress ? ` · ${fromAddress}` : '';
  const preview = input.bodyText.slice(0, 280);
  const res = db
    .prepare(
      `INSERT INTO notification_logs (ticket_id, recipient_email, recipient_name, event_type, subject, body_preview, provider, delivery_status, error_message, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.ticketId,
      input.recipientEmail,
      input.recipientName,
      input.eventType,
      input.subject,
      preview,
      `${provider}${fromLogLabel}`,
      deliveryStatus,
      errorMessage,
      now,
    );

  const created = db
    .prepare('SELECT * FROM notification_logs WHERE id = ?')
    .get(Number(res.lastInsertRowid)) as unknown as NotificationLogRecord;

  broadcastEvent(
    'notification:sent',
    {
      ticketId: input.ticketId,
      eventType: input.eventType,
      subject: input.subject,
    },
    input.clientId ?? null,
  );

  return {
    ...created,
    message_id_header: effectiveMessageId,
    resend_email_id: resendEmailId,
  };
}

function loadTicketThreadIds(ticketId: number, fallbackExternalId: string | null): {
  inReplyTo?: string;
  references: string[];
} {
  const msgRows = db
    .prepare(
      `SELECT message_id_header FROM ticket_messages
       WHERE ticket_id = ? AND message_id_header != ''
       ORDER BY id ASC`,
    )
    .all(ticketId) as Array<{ message_id_header: string }>;

  const refs = Array.from(
    new Set([fallbackExternalId || '', ...msgRows.map((m) => m.message_id_header)].filter(Boolean)),
  );
  return {
    inReplyTo: refs.length > 0 ? refs[refs.length - 1] : undefined,
    references: refs,
  };
}

export async function checkSlaCutoffsAndNotify(): Promise<void> {
  const activeTickets = db
    .prepare(
      `SELECT t.*, c.name as client_name, u.name as tech_name, u.email as tech_email
       FROM tickets t
       JOIN clients c ON c.id = t.client_id
       LEFT JOIN users u ON u.id = t.assigned_tech_id AND u.active = 1
       WHERE t.status NOT IN ('Completed', 'Closed')`,
    )
    .all() as Array<{
    id: number;
    ticket_number: string;
    ticket_code: string | null;
    external_message_id: string | null;
    client_id: number;
    title: string;
    sla_cutoff_at: string;
    sla_warning_sent: number;
    sla_breach_sent: number;
    client_name: string;
    tech_name: string | null;
    tech_email: string | null;
  }>;

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const receivingDomain = getReceivingDomain();

  for (const t of activeTickets) {
    const cutoffMs = new Date(t.sla_cutoff_at).getTime();
    const diffMinutes = (cutoffMs - nowMs) / 60_000;
    const codeLabel = t.ticket_code || t.ticket_number;
    const replyToAddr = buildTicketReplyTo(codeLabel);

    if (diffMinutes < 0 && t.sla_breach_sent === 0) {
      db.prepare('UPDATE tickets SET sla_breach_sent = 1, updated_at = ? WHERE id = ?').run(
        nowIso,
        t.id,
      );
      db.prepare(
        `INSERT INTO ticket_timeline (ticket_id, actor_name, actor_role, event_type, summary, created_at)
         VALUES (?, 'Codexict CRM SLA Monitor', 'System', 'SLA_CUTOFF_BREACH', ?, ?)`,
      ).run(
        t.id,
        `SLA cutoff deadline (${t.sla_cutoff_at}) breached. Internal escalation logged.`,
        nowIso,
      );

      // Notify assigned technician internally (never email client on SLA state changes)
      if (t.tech_email) {
        const thread = loadTicketThreadIds(t.id, t.external_message_id);
        const breachMsgId = `<sla-breach-${t.id}-${Date.now()}@${receivingDomain}>`;
        await dispatchTicketNotification({
          ticketId: t.id,
          ticketCode: codeLabel,
          clientId: t.client_id,
          recipientEmail: t.tech_email,
          recipientName: t.tech_name || 'Assigned Engineer',
          eventType: 'SLA_CUTOFF_BREACH',
          subject: `[${codeLabel}] [OVERDUE] Internal SLA Breach Alert — ${t.title}`,
          bodyText: `Internal SLA alert: Ticket ${codeLabel} (${t.title}) for ${t.client_name} exceeded its SLA cutoff deadline (${t.sla_cutoff_at}).`,
          replyTo: replyToAddr,
          messageId: breachMsgId,
          inReplyTo: thread.inReplyTo,
          references: thread.references,
        });
      }

      broadcastEvent('ticket:updated', { ticketId: t.id, reason: 'sla_breach' }, t.client_id);
    } else if (diffMinutes >= 0 && diffMinutes <= 60 && t.sla_warning_sent === 0) {
      db.prepare('UPDATE tickets SET sla_warning_sent = 1, updated_at = ? WHERE id = ?').run(
        nowIso,
        t.id,
      );
      db.prepare(
        `INSERT INTO ticket_timeline (ticket_id, actor_name, actor_role, event_type, summary, created_at)
         VALUES (?, 'Codexict CRM SLA Monitor', 'System', 'SLA_CUTOFF_WARNING', ?, ?)`,
      ).run(
        t.id,
        `Approaching SLA cutoff (${Math.round(diffMinutes)} mins remaining).`,
        nowIso,
      );

      if (t.tech_email) {
        const thread = loadTicketThreadIds(t.id, t.external_message_id);
        const warnMsgId = `<sla-warn-${t.id}-${Date.now()}@${receivingDomain}>`;
        await dispatchTicketNotification({
          ticketId: t.id,
          ticketCode: codeLabel,
          clientId: t.client_id,
          recipientEmail: t.tech_email,
          recipientName: t.tech_name || 'Assigned Engineer',
          eventType: 'SLA_CUTOFF_WARNING',
          subject: `[${codeLabel}] [SLA WARNING] Internal Cutoff Alert (${Math.max(1, Math.round(diffMinutes))}m left) — ${t.title}`,
          bodyText: `Internal SLA warning: Ticket ${codeLabel} (${t.title}) for ${t.client_name} is within 60 minutes of its SLA cutoff (${t.sla_cutoff_at}).`,
          replyTo: replyToAddr,
          messageId: warnMsgId,
          inReplyTo: thread.inReplyTo,
          references: thread.references,
        });
      }

      broadcastEvent('ticket:updated', { ticketId: t.id, reason: 'sla_warning' }, t.client_id);
    }
  }
}
