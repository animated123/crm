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

export interface EmailDispatchInput {
  ticketId: number | null;
  ticketCode?: string | null;
  clientId?: number | null;
  recipientEmail: string;
  recipientName: string;
  eventType: string;
  subject: string;
  bodyText: string;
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
  const fromAddress = getSupportFromAddress();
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

  const effectiveReplyTo =
    input.replyTo || (resolvedTicketCode ? buildTicketReplyTo(resolvedTicketCode) : undefined);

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

  try {
    if (resendKey) {
      provider = 'Resend SDK';
      const resend = new Resend(resendKey);
      const { data, error } = await resend.emails.send({
        from: fromAddress,
        to: [input.recipientEmail],
        replyTo: effectiveReplyTo,
        subject: input.subject,
        text: input.bodyText,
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
        replyTo: effectiveReplyTo,
        subject: input.subject,
        text: input.bodyText,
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
      provider,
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
      `SELECT t.*, c.email as client_email, c.contact_person as client_contact, c.name as client_name
       FROM tickets t
       JOIN clients c ON c.id = t.client_id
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
    client_email: string;
    client_contact: string;
    client_name: string;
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
      const thread = loadTicketThreadIds(t.id, t.external_message_id);
      const breachMsgId = `<sla-breach-${t.id}-${Date.now()}@${receivingDomain}>`;
      const subject = `[${codeLabel}] [OVERDUE] SLA Cutoff Passed — ${t.title}`;
      const bodyText = `Ticket ${codeLabel} (${t.title}) for ${t.client_name} has exceeded its SLA cutoff deadline (${t.sla_cutoff_at}). Operations dispatch has escalated this jobcard. Reply directly to ${replyToAddr} to add updates.`;

      db.prepare('UPDATE tickets SET sla_breach_sent = 1, updated_at = ? WHERE id = ?').run(
        nowIso,
        t.id,
      );
      db.prepare(
        `INSERT INTO ticket_timeline (ticket_id, actor_name, actor_role, event_type, summary, created_at)
         VALUES (?, 'Codexict CRM SLA Monitor', 'System', 'SLA_CUTOFF_BREACH', ?, ?)`,
      ).run(
        t.id,
        `SLA cutoff deadline (${t.sla_cutoff_at}) breached. Automated escalation alert triggered.`,
        nowIso,
      );

      await dispatchTicketNotification({
        ticketId: t.id,
        ticketCode: codeLabel,
        clientId: t.client_id,
        recipientEmail: t.client_email,
        recipientName: t.client_contact || t.client_name,
        eventType: 'SLA_CUTOFF_BREACH',
        subject,
        bodyText,
        replyTo: replyToAddr,
        messageId: breachMsgId,
        inReplyTo: thread.inReplyTo,
        references: thread.references,
      });

      db.prepare(
        `INSERT INTO ticket_messages (ticket_id, direction, is_internal, sender_email, sender_name, subject, body_text, stripped_reply_text, message_id_header, in_reply_to_header, attachments_json, created_at)
         VALUES (?, 'outbound', 0, ?, 'Codexict CRM SLA Monitor', ?, ?, ?, ?, ?, '[]', ?)`,
      ).run(
        t.id,
        replyToAddr,
        subject,
        bodyText,
        bodyText,
        breachMsgId,
        thread.inReplyTo || '',
        nowIso,
      );

      broadcastEvent('ticket:updated', { ticketId: t.id, reason: 'sla_breach' }, t.client_id);
    } else if (diffMinutes >= 0 && diffMinutes <= 60 && t.sla_warning_sent === 0) {
      const thread = loadTicketThreadIds(t.id, t.external_message_id);
      const warnMsgId = `<sla-warn-${t.id}-${Date.now()}@${receivingDomain}>`;
      const subject = `[${codeLabel}] [SLA WARNING] Cutoff in ${Math.max(1, Math.round(diffMinutes))} mins — ${t.title}`;
      const bodyText = `Heads up: Ticket ${codeLabel} (${t.title}) is within 60 minutes of its SLA cutoff (${t.sla_cutoff_at}). Reply directly to ${replyToAddr} if additional coordination is needed.`;

      db.prepare('UPDATE tickets SET sla_warning_sent = 1, updated_at = ? WHERE id = ?').run(
        nowIso,
        t.id,
      );
      db.prepare(
        `INSERT INTO ticket_timeline (ticket_id, actor_name, actor_role, event_type, summary, created_at)
         VALUES (?, 'Codexict CRM SLA Monitor', 'System', 'SLA_CUTOFF_WARNING', ?, ?)`,
      ).run(
        t.id,
        `Approaching SLA cutoff (${Math.round(diffMinutes)} mins remaining). Warning email queued.`,
        nowIso,
      );

      await dispatchTicketNotification({
        ticketId: t.id,
        ticketCode: codeLabel,
        clientId: t.client_id,
        recipientEmail: t.client_email,
        recipientName: t.client_contact || t.client_name,
        eventType: 'SLA_CUTOFF_WARNING',
        subject,
        bodyText,
        replyTo: replyToAddr,
        messageId: warnMsgId,
        inReplyTo: thread.inReplyTo,
        references: thread.references,
      });

      db.prepare(
        `INSERT INTO ticket_messages (ticket_id, direction, is_internal, sender_email, sender_name, subject, body_text, stripped_reply_text, message_id_header, in_reply_to_header, attachments_json, created_at)
         VALUES (?, 'outbound', 0, ?, 'Codexict CRM SLA Monitor', ?, ?, ?, ?, ?, '[]', ?)`,
      ).run(
        t.id,
        replyToAddr,
        subject,
        bodyText,
        bodyText,
        warnMsgId,
        thread.inReplyTo || '',
        nowIso,
      );

      broadcastEvent('ticket:updated', { ticketId: t.id, reason: 'sla_warning' }, t.client_id);
    }
  }
}
