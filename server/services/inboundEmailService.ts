import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { Resend } from 'resend';
import { db, getNextSequentialCode, runInTransaction } from '../db.ts';
import { broadcastEvent } from '../realtime.ts';
import { getAppSettings } from './settingsService.ts';
import {
  buildTicketReplyTo,
  dispatchTicketNotification,
  getReceivingDomain,
} from './emailService.ts';
import {
  formatReadableDate,
  renderEmailTemplate,
} from './emailTemplateService.ts';
import type {
  InboundEmailConfigStatus,
  InboundEmailRecord,
  TicketMessageAttachment,
  TicketPriority,
} from '../../shared/types.ts';

let lastPolledAt: string | null = null;
let lastPollError: string | null = null;
let imapBusy = false;

const BASE_DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : process.env.VERCEL
    ? path.join('/tmp', 'fieldgrid-data')
    : path.resolve(process.cwd(), 'data');

export const ATTACHMENTS_DIR = path.resolve(BASE_DATA_DIR, 'attachments');
const MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024;

export function getHelpdeskEmailAddress(): string {
  const settings = getAppSettings();
  return (settings.helpdesk_email || process.env.HELPDESK_EMAIL || 'helpdesk@codexict.co.ke')
    .trim()
    .toLowerCase();
}

export function getHelpdeskDomain(): string {
  return getReceivingDomain();
}

export function buildReplyToAddress(ticketCode: string): string {
  return buildTicketReplyTo(ticketCode);
}

export function getInboundEmailConfigStatus(): InboundEmailConfigStatus {
  const imapConfigured = Boolean(
    process.env.HELPDESK_IMAP_HOST?.trim() &&
      process.env.HELPDESK_IMAP_USER?.trim() &&
      process.env.HELPDESK_IMAP_PASS?.trim(),
  );
  const rawBase = String(process.env.PUBLIC_APP_URL || 'https://crm.codexict.co.ke')
    .trim()
    .replace(/\/+$/, '');
  const baseUrl = /^https?:\/\//i.test(rawBase) ? rawBase : `https://${rawBase}`;
  return {
    helpdesk_email: getHelpdeskEmailAddress(),
    receiving_domain: getReceivingDomain(),
    imap_configured: imapConfigured,
    webhook_secret_configured: Boolean(process.env.HELPDESK_INBOUND_SECRET?.trim()),
    webhook_url: `${baseUrl}/api/webhooks/inbound-email`,
    resend_api_configured: Boolean(process.env.RESEND_API_KEY?.trim()),
    resend_webhook_configured: Boolean(process.env.RESEND_WEBHOOK_SECRET?.trim()),
    resend_webhook_url: `${baseUrl}/api/webhooks/resend-inbound`,
    last_polled_at: lastPolledAt,
    last_poll_error: lastPollError,
  };
}

function isPrivateOrLocalHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  if (h === 'localhost' || h === '::1' || h === '[::1]') return true;
  if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h)) {
    return true;
  }
  const m172 = h.match(/^172\.(\d+)\./);
  if (m172) {
    const second = Number(m172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}

export function resolveStoredAttachmentPath(storageKey: string): string | null {
  const cleanKey = path.basename(storageKey);
  if (!cleanKey || cleanKey !== storageKey || cleanKey.includes('..')) {
    return null;
  }
  const resolved = path.resolve(ATTACHMENTS_DIR, cleanKey);
  if (!resolved.startsWith(ATTACHMENTS_DIR + path.sep)) {
    return null;
  }
  return fs.existsSync(resolved) ? resolved : null;
}

async function persistRemoteAttachment(
  downloadUrl: string,
  originalFilename: string,
  contentType: string,
  declaredSize?: number,
): Promise<TicketMessageAttachment> {
  const safeName =
    path
      .basename(originalFilename || 'attachment.bin')
      .replace(/[^A-Za-z0-9._-]/g, '_')
      .slice(0, 80) || 'attachment.bin';

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(downloadUrl);
  } catch {
    return { name: safeName, contentType, size: declaredSize };
  }

  if (parsedUrl.protocol !== 'https:' || isPrivateOrLocalHost(parsedUrl.hostname)) {
    return { name: safeName, contentType, size: declaredSize };
  }

  try {
    const resp = await fetch(parsedUrl.toString(), {
      signal: AbortSignal.timeout(15_000),
    });
    if (!resp.ok) {
      return { name: safeName, contentType, size: declaredSize };
    }
    const contentLength = Number(resp.headers.get('content-length') || 0);
    if (contentLength > MAX_ATTACHMENT_BYTES) {
      return { name: safeName, contentType, size: contentLength };
    }
    const buf = Buffer.from(await resp.arrayBuffer());
    if (buf.byteLength > MAX_ATTACHMENT_BYTES) {
      return { name: safeName, contentType, size: buf.byteLength };
    }

    fs.mkdirSync(ATTACHMENTS_DIR, { recursive: true });
    const storageKey = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}-${safeName}`;
    const targetPath = path.resolve(ATTACHMENTS_DIR, storageKey);
    if (!targetPath.startsWith(ATTACHMENTS_DIR + path.sep)) {
      throw new Error('Resolved attachment path escapes storage directory.');
    }
    fs.writeFileSync(targetPath, buf);

    return {
      name: safeName,
      contentType,
      size: buf.byteLength,
      storage_key: storageKey,
    };
  } catch {
    return { name: safeName, contentType, size: declaredSize };
  }
}

function htmlToPlainText(html: string): string {
  if (!html) return '';
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function verifyAndParseResendWebhook(
  rawBody: string,
  headers: { id?: string; timestamp?: string; signature?: string },
) {
  const webhookSecret = process.env.RESEND_WEBHOOK_SECRET?.trim();
  if (!webhookSecret) {
    const err = new Error('RESEND_WEBHOOK_SECRET is not configured.');
    (err as Error & { statusCode?: number }).statusCode = 503;
    throw err;
  }
  if (!rawBody || !headers.id || !headers.timestamp || !headers.signature) {
    const err = new Error('Missing Resend Svix webhook signature headers or raw body.');
    (err as Error & { statusCode?: number }).statusCode = 401;
    throw err;
  }

  const resend = new Resend(process.env.RESEND_API_KEY?.trim() || 're_webhook_verify_only');
  try {
    return resend.webhooks.verify({
      payload: rawBody,
      headers: {
        id: headers.id,
        timestamp: headers.timestamp,
        signature: headers.signature,
      },
      webhookSecret,
    });
  } catch {
    const err = new Error('Invalid Resend webhook signature.');
    (err as Error & { statusCode?: number }).statusCode = 401;
    throw err;
  }
}

function getHeaderCaseInsensitive(
  headers: Record<string, unknown> | null | undefined,
  name: string,
): string {
  if (!headers) return '';
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) {
      if (Array.isArray(v)) {
        return v.map((item) => String(item || '')).join(' ').trim();
      }
      if (typeof v === 'string') {
        return v;
      }
    }
  }
  return '';
}

export async function processResendWebhookEvent(
  rawBody: string,
  headers: { id?: string; timestamp?: string; signature?: string },
): Promise<
  | { ignored: true; eventType: string }
  | { ignored: false; eventType: 'email.received'; item: InboundEmailRecord }
> {
  const event = verifyAndParseResendWebhook(rawBody, headers);
  if (event.type !== 'email.received') {
    return { ignored: true, eventType: event.type };
  }

  const resendKey = process.env.RESEND_API_KEY?.trim();
  if (!resendKey) {
    const err = new Error('RESEND_API_KEY is not configured to fetch Resend Receiving email content.');
    (err as Error & { statusCode?: number }).statusCode = 503;
    throw err;
  }

  const resend = new Resend(resendKey);
  const emailId = event.data.email_id;

  const { data: receivedEmail, error: fetchError } = await resend.emails.receiving.get(emailId);
  if (fetchError || !receivedEmail) {
    throw new Error(fetchError?.message || `Failed to fetch Resend received email ${emailId}`);
  }

  const emailHeaders = receivedEmail.headers || {};
  const inReplyTo = getHeaderCaseInsensitive(emailHeaders, 'in-reply-to');
  const references = getHeaderCaseInsensitive(emailHeaders, 'references');
  const deliveredTo = getHeaderCaseInsensitive(emailHeaders, 'delivered-to');

  const toCombined = Array.from(
    new Set(
      [
        ...(receivedEmail.to || []),
        ...(receivedEmail.received_for || []),
        ...(event.data.to || []),
        ...(event.data.received_for || []),
        deliveredTo,
      ]
        .map((x) => String(x || '').trim())
        .filter(Boolean),
    ),
  ).join(', ');

  // Download & persist attachments via Resend Receiving Attachments API
  const persistedAttachments: TicketMessageAttachment[] = [];
  if (
    (receivedEmail.attachments && receivedEmail.attachments.length > 0) ||
    (event.data.attachments && event.data.attachments.length > 0)
  ) {
    const { data: attList } = await resend.emails.receiving.attachments.list({ emailId });
    const items = attList?.data || [];
    for (const att of items) {
      if (att.download_url) {
        const saved = await persistRemoteAttachment(
          att.download_url,
          att.filename || `attachment-${att.id}`,
          att.content_type || 'application/octet-stream',
          att.size,
        );
        persistedAttachments.push(saved);
      } else {
        persistedAttachments.push({
          name: att.filename || `attachment-${att.id}`,
          contentType: att.content_type,
          size: att.size,
        });
      }
    }
  }

  const plainBody =
    (receivedEmail.text || '').trim() || htmlToPlainText(receivedEmail.html || '');

  const record = await processInboundEmail({
    messageId: receivedEmail.message_id || event.data.message_id,
    inReplyTo,
    references,
    from: receivedEmail.from || event.data.from,
    to: toCombined || getHelpdeskEmailAddress(),
    subject: receivedEmail.subject || event.data.subject || '(No Subject)',
    bodyText: plainBody,
    attachments: persistedAttachments,
    sourceChannel: 'Resend Receiving',
  });

  return {
    ignored: false,
    eventType: 'email.received',
    item: record,
  };
}

export function verifyInboundWebhookSecret(providedSecret: string): boolean {
  const configured =
    process.env.HELPDESK_INBOUND_SECRET?.trim() ||
    process.env.INBOUND_WEBHOOK_SECRET?.trim();
  if (!configured) {
    return true;
  }
  if (!providedSecret) return false;
  const a = Buffer.from(providedSecret.trim(), 'utf8');
  const b = Buffer.from(configured, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function parseEmailAddress(raw: string): { email: string; name: string } {
  const trimmed = raw.trim();
  const angleMatch = trimmed.match(/^(?:"?([^"]*)"?\s*)?<([^>\s]+@[^>\s]+)>$/);
  if (angleMatch) {
    return {
      name: (angleMatch[1] || '').trim(),
      email: angleMatch[2].trim().toLowerCase(),
    };
  }
  const plainMatch = trimmed.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
  return {
    name: '',
    email: (plainMatch ? plainMatch[0] : trimmed).toLowerCase(),
  };
}

export function stripQuotedReplyText(body: string): string {
  if (!body) return '';
  const normalized = body.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const kept: string[] = [];

  for (const line of lines) {
    const t = line.trim();
    if (/^On .+ wrote:\s*$/i.test(t)) break;
    if (/^-{3,}\s*Original Message\s*-{3,}$/i.test(t)) break;
    if (/^_{5,}$/.test(t)) break;
    if (/^From:\s+.+@.+$/i.test(t)) break;
    if (t === '--') break;
    if (t.startsWith('>')) continue;
    kept.push(line);
  }

  return kept.join('\n').trim() || normalized.trim();
}

function extractMessageIds(rawHeader: string | string[] | undefined): string[] {
  if (!rawHeader) return [];
  const combined = Array.isArray(rawHeader) ? rawHeader.join(' ') : String(rawHeader);
  const matches = combined.match(/<[^>\s]+>/g) || [];
  const trimmed = combined.trim();
  if (matches.length === 0 && trimmed.includes('@')) {
    return [trimmed.startsWith('<') ? trimmed : `<${trimmed}>`];
  }
  return matches.map((m) => m.trim());
}

const PUBLIC_WEBMAIL_DOMAINS = new Set([
  'gmail.com',
  'yahoo.com',
  'outlook.com',
  'hotmail.com',
  'icloud.com',
  'proton.me',
  'protonmail.com',
]);

function inferPriorityAndCategory(
  subject: string,
  bodyText: string,
): {
  priority: TicketPriority;
  category: 'Support' | 'Installation' | 'Maintenance' | 'Emergency';
  slaHours: number;
} {
  const text = `${subject} ${bodyText}`.toLowerCase();

  let priority: TicketPriority = 'Medium';
  let slaHours = 8;
  if (/\b(urgent|critical|emergency|down|outage|offline|breach|fire|not working)\b/.test(text)) {
    priority = 'Critical';
    slaHours = 2;
  } else if (/\b(high|failing|error|packet loss|drop|cannot connect|broken)\b/.test(text)) {
    priority = 'High';
    slaHours = 4;
  } else if (/\b(low|inquiry|question|info)\b/.test(text)) {
    priority = 'Low';
    slaHours = 24;
  }

  let category: 'Support' | 'Installation' | 'Maintenance' | 'Emergency' = 'Support';
  if (priority === 'Critical' && /\b(emergency|outage|down)\b/.test(text)) {
    category = 'Emergency';
  } else if (/\b(install|deployment|setup|new site|cabling|quote)\b/.test(text)) {
    category = 'Installation';
  } else if (/\b(maintenance|preventive|battery|ups|service|checkup)\b/.test(text)) {
    category = 'Maintenance';
  }

  return { priority, category, slaHours };
}

function nextTicketCode(): string {
  const rows = db
    .prepare("SELECT ticket_code FROM tickets WHERE ticket_code LIKE 'TKT-%'")
    .all() as Array<{ ticket_code: string }>;
  let maxNum = 1000;
  for (const r of rows) {
    const m = r.ticket_code.match(/^TKT-(\d+)$/i);
    if (m) {
      const n = Number(m[1]);
      if (n > maxNum) maxNum = n;
    }
  }
  return `TKT-${maxNum + 1}`;
}

export interface ProcessInboundEmailInput {
  messageId?: string;
  inReplyTo?: string;
  references?: string | string[];
  from: string;
  fromName?: string;
  to: string;
  subject: string;
  bodyText: string;
  strippedReplyText?: string;
  attachments?: TicketMessageAttachment[];
  sourceChannel: 'IMAP' | 'Webhook' | 'Resend Receiving' | 'Test Simulator';
}

export function normalizeInboundWebhookPayload(
  rawBody: Record<string, unknown>,
): ProcessInboundEmailInput {
  const payload =
    rawBody.data && typeof rawBody.data === 'object'
      ? (rawBody.data as Record<string, unknown>)
      : rawBody;

  const headersList = Array.isArray(payload.Headers)
    ? (payload.Headers as Array<{ Name?: string; Value?: string }>)
    : [];
  const getHeader = (name: string): string => {
    const found = headersList.find((h) => h.Name?.toLowerCase() === name.toLowerCase());
    return found?.Value ? String(found.Value) : '';
  };

  const fromFull = payload.FromFull as { Email?: string; Name?: string } | undefined;
  const fromRaw = String(
    fromFull?.Email || payload.from || payload.From || payload.sender || '',
  ).trim();
  const fromName = String(
    fromFull?.Name || payload.fromName || payload.FromName || '',
  ).trim();

  const toFull = Array.isArray(payload.ToFull)
    ? (payload.ToFull as Array<{ Email?: string }>).map((t) => t.Email || '').join(', ')
    : '';
  const toRaw = Array.isArray(payload.to)
    ? payload.to.join(', ')
    : String(
        toFull ||
          payload.to ||
          payload.To ||
          payload.recipient ||
          getHelpdeskEmailAddress(),
      ).trim();

  const subject = String(payload.subject || payload.Subject || '').trim();
  const bodyText = String(
    payload.text ||
      payload.TextBody ||
      payload.body_text ||
      payload['body-plain'] ||
      payload.html ||
      '',
  ).trim();
  const strippedReplyText = String(
    payload.strippedReplyText ||
      payload.StrippedTextReply ||
      payload['stripped-text'] ||
      '',
  ).trim();

  const messageId = String(
    payload.messageId ||
      payload.MessageID ||
      payload['Message-Id'] ||
      getHeader('Message-ID') ||
      '',
  ).trim();

  const inReplyTo = String(
    payload.inReplyTo ||
      payload['In-Reply-To'] ||
      payload.in_reply_to ||
      getHeader('In-Reply-To') ||
      '',
  ).trim();

  const references =
    (payload.references as string | string[] | undefined) ||
    (payload.References as string | string[] | undefined) ||
    getHeader('References');

  const rawAttachments = Array.isArray(payload.attachments || payload.Attachments)
    ? ((payload.attachments || payload.Attachments) as Array<Record<string, unknown>>)
    : [];

  const attachments: TicketMessageAttachment[] = rawAttachments.map((a) => ({
    name: String(a.name || a.Name || a.filename || 'attachment'),
    contentType: a.contentType || a.ContentType ? String(a.contentType || a.ContentType) : undefined,
    size: a.size || a.ContentLength ? Number(a.size || a.ContentLength) : undefined,
    url: a.url ? String(a.url) : undefined,
  }));

  return {
    messageId,
    inReplyTo,
    references,
    from: fromRaw,
    fromName,
    to: toRaw,
    subject,
    bodyText,
    strippedReplyText: strippedReplyText || undefined,
    attachments,
    sourceChannel: 'Webhook',
  };
}

export async function processInboundEmail(
  input: ProcessInboundEmailInput,
): Promise<InboundEmailRecord> {
  const helpdeskAddr = getHelpdeskEmailAddress();
  const helpdeskDomain = getHelpdeskDomain();
  const parsedFrom = parseEmailAddress(input.from);
  const fromEmail = parsedFrom.email;
  const fromName = (input.fromName || parsedFrom.name || fromEmail.split('@')[0]).trim();
  const toRaw = String(input.to || '').toLowerCase();
  const subject = String(input.subject || '(No Subject)').trim();
  const bodyText = String(input.bodyText || '').trim();
  const strippedText = input.strippedReplyText?.trim() || stripQuotedReplyText(bodyText);
  const attachUrlsForTicket = (tId: number): string =>
    JSON.stringify(
      (input.attachments || []).map((att) =>
        att.storage_key
          ? { ...att, url: `/api/tickets/${tId}/attachments/${att.storage_key}` }
          : att,
      ),
    );

  const rawMsgId = (input.messageId || '').trim();
  const messageId = rawMsgId
    ? rawMsgId.startsWith('<') && rawMsgId.endsWith('>')
      ? rawMsgId
      : `<${rawMsgId.replace(/^<|>$/g, '')}>`
    : `<fg-${Date.now()}-${crypto.randomBytes(4).toString('hex')}@${helpdeskDomain}>`;

  const inReplyIds = extractMessageIds(input.inReplyTo);
  const refIds = extractMessageIds(input.references);
  const allReplyRefIds = Array.from(new Set([...inReplyIds, ...refIds]));
  const primaryInReplyTo = inReplyIds[0] || refIds[0] || '';
  const now = new Date().toISOString();

  // Deduplicate by message_id
  const existing = db
    .prepare(
      `SELECT ie.*, c.name as matched_client_name, t.ticket_number
       FROM inbound_emails ie
       LEFT JOIN clients c ON c.id = ie.matched_client_id
       LEFT JOIN tickets t ON t.id = ie.ticket_id
       WHERE ie.message_id = ?`,
    )
    .get(messageId) as InboundEmailRecord | undefined;

  if (existing) {
    return existing;
  }

  // ── Thread Consolidation Step (a): Plus-addressing or Subject [TKT-XXXX] ──
  let matchedTicket:
    | {
        id: number;
        ticket_number: string;
        ticket_code: string;
        client_id: number;
        title: string;
        status: string;
        assigned_tech_id: number | null;
      }
    | undefined;

  const plusMatch = toRaw.match(/\+(TKT-\d+)\b/i);
  const subjectCodeMatch = subject.match(/\[(TKT-\d+)\]/i) || subject.match(/\b(TKT-\d{4}-\d+)\b/i);
  const extractedCode = (plusMatch?.[1] || subjectCodeMatch?.[1] || '').toUpperCase();

  if (extractedCode) {
    matchedTicket = db
      .prepare(
        `SELECT id, ticket_number, ticket_code, client_id, title, status, assigned_tech_id
         FROM tickets
         WHERE UPPER(ticket_code) = ? OR UPPER(ticket_number) = ?
         LIMIT 1`,
      )
      .get(extractedCode, extractedCode) as typeof matchedTicket;
  }

  // ── Thread Consolidation Step (b): In-Reply-To / References headers ───────
  if (!matchedTicket && allReplyRefIds.length > 0) {
    for (const refId of allReplyRefIds) {
      const bareRefId = refId.replace(/^<|>$/g, '');
      const msgHit = db
        .prepare(
          `SELECT ticket_id FROM ticket_messages
           WHERE message_id_header = ? OR TRIM(message_id_header, '<>') = ?
           LIMIT 1`,
        )
        .get(refId, bareRefId) as { ticket_id: number } | undefined;

      const tktId =
        msgHit?.ticket_id ||
        (
          db
            .prepare(
              `SELECT id FROM tickets
               WHERE external_message_id = ? OR TRIM(external_message_id, '<>') = ?
               LIMIT 1`,
            )
            .get(refId, bareRefId) as { id: number } | undefined
        )?.id;

      if (tktId) {
        matchedTicket = db
          .prepare(
            `SELECT id, ticket_number, ticket_code, client_id, title, status, assigned_tech_id
             FROM tickets WHERE id = ?`,
          )
          .get(tktId) as typeof matchedTicket;
        if (matchedTicket) break;
      }
    }
  }

  // Reject only if not addressed to helpdesk/support+TKT/receiving domain and didn't match an existing thread
  const primaryHelpdeskDomain = helpdeskAddr.split('@')[1] || helpdeskDomain;
  const validRecipient =
    input.sourceChannel === 'Resend Receiving' ||
    toRaw.includes(helpdeskAddr) ||
    toRaw.includes(`@${helpdeskDomain}`) ||
    toRaw.includes(`@${primaryHelpdeskDomain}`) ||
    Boolean(plusMatch) ||
    Boolean(matchedTicket);

  if (!validRecipient) {
    const rejRes = db
      .prepare(
        `INSERT INTO inbound_emails (message_id, from_email, from_name, to_email, subject, body_text, matched_client_id, ticket_id, action_taken, source_channel, created_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, 'Rejected', ?, ?)`,
      )
      .run(
        messageId,
        fromEmail,
        fromName,
        toRaw,
        subject,
        bodyText.slice(0, 4000),
        input.sourceChannel,
        now,
      );
    return db
      .prepare('SELECT * FROM inbound_emails WHERE id = ?')
      .get(Number(rejRes.lastInsertRowid)) as unknown as InboundEmailRecord;
  }

  // ── Thread Consolidation Step (c): Append Reply to Matched Ticket ─────────
  const settings = getAppSettings();
  if (matchedTicket) {
    const wasClosed =
      settings.reopen_closed_on_reply &&
      (matchedTicket.status === 'Completed' ||
        matchedTicket.status === 'Closed' ||
        matchedTicket.status === 'Resolved');
    const reopenedStatus = matchedTicket.assigned_tech_id ? 'Assigned' : 'New';

    const replyRecord = runInTransaction(() => {
      if (wasClosed) {
        db.prepare(
          `UPDATE tickets SET status = ?, completed_at = NULL, updated_at = ? WHERE id = ?`,
        ).run(reopenedStatus, now, matchedTicket!.id);

        db.prepare(
          `UPDATE jobcards SET status = ?, updated_at = ? WHERE ticket_id = ?`,
        ).run(matchedTicket!.assigned_tech_id ? 'Scheduled' : 'Scheduled', now, matchedTicket!.id);

        db.prepare(
          `INSERT INTO ticket_timeline (ticket_id, actor_name, actor_role, event_type, summary, created_at)
           VALUES (?, ?, 'Inbound Email', 'TICKET_REOPENED', ?, ?)`,
        ).run(
          matchedTicket!.id,
          fromName,
          `Ticket reopened to '${reopenedStatus}' automatically upon client email reply from ${fromEmail}.`,
          now,
        );
      } else {
        db.prepare('UPDATE tickets SET updated_at = ? WHERE id = ?').run(now, matchedTicket!.id);
      }

      db.prepare(
        `INSERT INTO ticket_messages (ticket_id, direction, is_internal, sender_email, sender_name, subject, body_text, stripped_reply_text, message_id_header, in_reply_to_header, attachments_json, created_at)
         VALUES (?, 'inbound', 0, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        matchedTicket!.id,
        fromEmail,
        fromName,
        subject,
        bodyText,
        strippedText,
        messageId,
        primaryInReplyTo,
        attachUrlsForTicket(matchedTicket!.id),
        now,
      );

      db.prepare(
        `INSERT INTO ticket_timeline (ticket_id, actor_name, actor_role, event_type, summary, created_at)
         VALUES (?, ?, 'Client (Email)', 'EMAIL_REPLY_RECEIVED', ?, ?)`,
      ).run(
        matchedTicket!.id,
        fromName,
        `Client reply from ${fromEmail}: "${strippedText.slice(0, 200)}"`,
        now,
      );

      const ins = db
        .prepare(
          `INSERT INTO inbound_emails (message_id, from_email, from_name, to_email, subject, body_text, matched_client_id, ticket_id, action_taken, source_channel, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Reply Appended', ?, ?)`,
        )
        .run(
          messageId,
          fromEmail,
          fromName,
          toRaw || helpdeskAddr,
          subject,
          strippedText.slice(0, 4000),
          matchedTicket!.client_id,
          matchedTicket!.id,
          input.sourceChannel,
          now,
        );

      return db
        .prepare(
          `SELECT ie.*, c.name as matched_client_name, t.ticket_number
           FROM inbound_emails ie
           LEFT JOIN clients c ON c.id = ie.matched_client_id
           LEFT JOIN tickets t ON t.id = ie.ticket_id
           WHERE ie.id = ?`,
        )
        .get(Number(ins.lastInsertRowid)) as unknown as InboundEmailRecord;
    });

    // Notify assigned technician if assigned
    if (matchedTicket.assigned_tech_id) {
      const tech = db
        .prepare('SELECT name, email FROM users WHERE id = ? AND active = 1')
        .get(matchedTicket.assigned_tech_id) as { name: string; email: string } | undefined;
      if (tech) {
        const codeLabel = matchedTicket.ticket_code || matchedTicket.ticket_number;
        await dispatchTicketNotification({
          ticketId: matchedTicket.id,
          clientId: matchedTicket.client_id,
          recipientEmail: tech.email,
          recipientName: tech.name,
          eventType: 'TICKET_REPLY_RECEIVED',
          subject: `[${codeLabel}] New Client Reply — ${matchedTicket.title}`,
          bodyText: `${fromName} (${fromEmail}) replied to ticket ${codeLabel}${wasClosed ? ' (ticket reopened)' : ''}:\n\n${strippedText}`,
          replyTo: buildReplyToAddress(codeLabel),
        });
      }
    }

    broadcastEvent(
      'ticket:updated',
      { ticketId: matchedTicket.id, reason: 'inbound_email_reply', reopened: wasClosed },
      matchedTicket.client_id,
    );
    broadcastEvent('inbound_email:processed', { inboundEmailId: replyRecord.id });
    return replyRecord;
  }

  // ── Thread Consolidation Step (d): Create New Lead/Ticket & Send Reply-To ─
  const { priority, category, slaHours } = inferPriorityAndCategory(subject, strippedText);
  const cutoffIso = new Date(Date.now() + slaHours * 3600_000).toISOString();

  const created = runInTransaction(() => {
    let client = db
      .prepare('SELECT * FROM clients WHERE LOWER(email) = ? LIMIT 1')
      .get(fromEmail) as
      | { id: number; name: string; contact_person: string; email: string }
      | undefined;

    if (!client) {
      const domain = fromEmail.split('@')[1] || '';
      if (domain && !PUBLIC_WEBMAIL_DOMAINS.has(domain)) {
        client = db
          .prepare('SELECT * FROM clients WHERE LOWER(email) LIKE ? LIMIT 1')
          .get(`%@${domain}`) as
          | { id: number; name: string; contact_person: string; email: string }
          | undefined;
      }
    }

    let clientId: number;
    let clientName: string;
    let contactName: string;

    if (client) {
      clientId = client.id;
      clientName = client.name;
      contactName = client.contact_person || fromName;
    } else {
      const clientCode = getNextSequentialCode('clients', 'client_code', 'CL-', 1001);
      const leadDisplayName = fromName ? `Unassigned / ${fromName}` : `Unassigned / ${fromEmail}`;
      const insClient = db
        .prepare(
          `INSERT INTO clients (client_code, type, name, contact_person, email, phone, tax_id, billing_address, payment_terms, notes, created_at)
           VALUES (?, 'Individual', ?, ?, ?, 'Pending', '', 'Unassigned / New Client lead from email intake', 'Net 15', ?, ?)`,
        )
        .run(
          clientCode,
          leadDisplayName,
          fromName,
          fromEmail,
          `Auto-registered Unassigned / New Client lead from email to ${helpdeskAddr}`,
          now,
        );
      clientId = Number(insClient.lastInsertRowid);
      clientName = leadDisplayName;
      contactName = fromName;
    }

    let site = db
      .prepare('SELECT id FROM sites WHERE client_id = ? ORDER BY id ASC LIMIT 1')
      .get(clientId) as { id: number } | undefined;

    if (!site) {
      const insSite = db
        .prepare(
          `INSERT INTO sites (client_id, name, branch_code, address, city, site_contact, site_phone, access_notes, created_at)
           VALUES (?, 'Primary Site', 'MAIN', 'Pending site verification', 'Nairobi', ?, '', 'Created from email intake', ?)`,
        )
        .run(clientId, contactName, now);
      site = { id: Number(insSite.lastInsertRowid) };
    }

    const amc = db
      .prepare(
        `SELECT id FROM amc_contracts WHERE client_id = ? AND status IN ('Active', 'Expiring Soon') ORDER BY id DESC LIMIT 1`,
      )
      .get(clientId) as { id: number } | undefined;

    const ticketCode = nextTicketCode();

    const insTicket = db
      .prepare(
        `INSERT INTO tickets (ticket_number, ticket_code, requester_email, external_message_id, client_id, site_id, asset_id, amc_contract_id, title, description, category, priority, status, assigned_tech_id, sla_cutoff_at, sla_warning_sent, sla_breach_sent, created_by, created_at, updated_at, completed_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, 'New', NULL, ?, 0, 0, ?, ?, ?, NULL)`,
      )
      .run(
        ticketCode,
        ticketCode,
        fromEmail,
        messageId,
        clientId,
        site.id,
        amc ? amc.id : null,
        subject,
        strippedText || `Submitted via email to ${helpdeskAddr} from ${fromEmail}`,
        category,
        priority,
        cutoffIso,
        `${fromName} <${fromEmail}>`,
        now,
        now,
      );

    const ticketId = Number(insTicket.lastInsertRowid);

    db.prepare(
      `INSERT INTO ticket_messages (ticket_id, direction, is_internal, sender_email, sender_name, subject, body_text, stripped_reply_text, message_id_header, in_reply_to_header, attachments_json, created_at)
       VALUES (?, 'inbound', 0, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      ticketId,
      fromEmail,
      fromName,
      subject,
      bodyText,
      strippedText,
      messageId,
      primaryInReplyTo,
      attachUrlsForTicket(ticketId),
      now,
    );

    db.prepare(
      `INSERT INTO ticket_timeline (ticket_id, actor_name, actor_role, event_type, summary, created_at)
       VALUES (?, ?, 'Inbound Email', 'TICKET_CREATED', ?, ?)`,
    ).run(
      ticketId,
      fromName,
      `Ticket ${ticketCode} auto-created from email to ${helpdeskAddr} (Channel: ${input.sourceChannel}, Priority: ${priority}).`,
      now,
    );

    const insInbound = db
      .prepare(
        `INSERT INTO inbound_emails (message_id, from_email, from_name, to_email, subject, body_text, matched_client_id, ticket_id, action_taken, source_channel, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Ticket Created', ?, ?)`,
      )
      .run(
        messageId,
        fromEmail,
        fromName,
        toRaw || helpdeskAddr,
        subject,
        strippedText.slice(0, 4000),
        clientId,
        ticketId,
        input.sourceChannel,
        now,
      );

    const inboundRecord = db
      .prepare(
        `SELECT ie.*, c.name as matched_client_name, t.ticket_number
         FROM inbound_emails ie
         LEFT JOIN clients c ON c.id = ie.matched_client_id
         LEFT JOIN tickets t ON t.id = ie.ticket_id
         WHERE ie.id = ?`,
      )
      .get(Number(insInbound.lastInsertRowid)) as unknown as InboundEmailRecord;

    const siteRow = db.prepare('SELECT name FROM sites WHERE id = ?').get(site.id) as
      | { name: string }
      | undefined;

    return {
      inboundRecord,
      ticketId,
      ticketCode,
      clientId,
      clientName,
      contactName,
      siteName: siteRow?.name || 'Primary Site',
    };
  });

  // Automated confirmation email with [TKT-XXXX] in subject & Reply-To: support+TKT-XXXX@<domain>
  if (settings.auto_reply_enabled) {
    const ackMessageId = `<${created.ticketCode.toLowerCase()}-ack-${Date.now()}@${helpdeskDomain}>`;
    const replyToAddr = buildReplyToAddress(created.ticketCode);
    const rendered = renderEmailTemplate('ticket_logged', {
      ticket_code: created.ticketCode,
      ticket_title: subject,
      ticket_description: strippedText || `Submitted via email to ${helpdeskAddr}`,
      ticket_status: 'New',
      ticket_priority: priority,
      ticket_category: category,
      client_name: created.clientName,
      contact_name: created.contactName,
      site_name: created.siteName,
      sla_cutoff: formatReadableDate(cutoffIso),
      reply_to_email: replyToAddr,
      support_email: helpdeskAddr,
    });
    const ackSubject = rendered.subject.includes(created.ticketCode)
      ? rendered.subject
      : `[${created.ticketCode}] ${rendered.subject}`;

    const sendResult = await dispatchTicketNotification({
      ticketId: created.ticketId,
      ticketCode: created.ticketCode,
      clientId: created.clientId,
      recipientEmail: fromEmail,
      recipientName: created.contactName,
      eventType: 'TICKET_CREATED',
      subject: ackSubject,
      bodyText: rendered.text,
      html: rendered.html,
      replyTo: replyToAddr,
      messageId: ackMessageId,
      inReplyTo: messageId,
      references: [messageId],
    });

    // Record outbound confirmation in unified ticket_messages thread
    db.prepare(
      `INSERT INTO ticket_messages (ticket_id, direction, is_internal, sender_email, sender_name, subject, body_text, stripped_reply_text, message_id_header, in_reply_to_header, attachments_json, created_at)
       VALUES (?, 'outbound', 0, ?, 'Codexict CRM Support Desk', ?, ?, ?, ?, ?, '[]', ?)`,
    ).run(
      created.ticketId,
      replyToAddr,
      ackSubject,
      rendered.text,
      rendered.text,
      sendResult.message_id_header || ackMessageId,
      messageId,
      new Date().toISOString(),
    );
  }

  broadcastEvent(
    'ticket:updated',
    { ticketId: created.ticketId, action: 'created_from_email' },
    created.clientId,
  );
  broadcastEvent('inbound_email:processed', { inboundEmailId: created.inboundRecord.id });

  return created.inboundRecord;
}

export async function pollImapHelpdeskInbox(): Promise<{
  polled: boolean;
  processedCount: number;
  error: string | null;
}> {
  const settings = getAppSettings();
  if (settings.inbound_provider === 'resend') {
    return { polled: false, processedCount: 0, error: null };
  }

  const host = process.env.HELPDESK_IMAP_HOST?.trim();
  const port = Number(process.env.HELPDESK_IMAP_PORT || 993);
  const user = process.env.HELPDESK_IMAP_USER?.trim();
  const pass = process.env.HELPDESK_IMAP_PASS?.trim();

  if (!host || !user || !pass) {
    return { polled: false, processedCount: 0, error: null };
  }
  if (imapBusy) {
    return { polled: false, processedCount: 0, error: null };
  }

  imapBusy = true;
  let processedCount = 0;
  const client = new ImapFlow({
    host,
    port,
    secure: port === 993,
    auth: { user, pass },
    logger: false,
  });

  try {
    await client.connect();
    const lock = await client.getMailboxLock('INBOX');
    try {
      const uids = await client.search({ seen: false }, { uid: true });
      if (Array.isArray(uids) && uids.length > 0) {
        for await (const msg of client.fetch(uids, { source: true, uid: true }, { uid: true })) {
          if (!msg.source) continue;
          const parsed = await simpleParser(msg.source);
          const fromObj = parsed.from?.value?.[0];
          const toList = Array.isArray(parsed.to)
            ? parsed.to.flatMap((t) => t.value.map((v) => v.address || ''))
            : parsed.to?.value?.map((v) => v.address || '') || [];

          const deliveredTo = parsed.headers.get('delivered-to');
          const toCombined = [
            ...toList,
            typeof deliveredTo === 'string' ? deliveredTo : '',
          ]
            .filter(Boolean)
            .join(', ');

          await processInboundEmail({
            messageId: parsed.messageId,
            inReplyTo: parsed.inReplyTo,
            references: parsed.references,
            from: fromObj?.address || 'unknown@sender.local',
            fromName: fromObj?.name || '',
            to: toCombined || getHelpdeskEmailAddress(),
            subject: parsed.subject || 'Support Request',
            bodyText: parsed.text || '',
            attachments: (parsed.attachments || []).map((a) => ({
              name: a.filename || 'attachment',
              contentType: a.contentType,
              size: a.size,
            })),
            sourceChannel: 'IMAP',
          });
          await client.messageFlagsAdd({ uid: msg.uid }, ['\\Seen'], { uid: true });
          processedCount++;
        }
      }
    } finally {
      lock.release();
    }
    await client.logout();
    lastPolledAt = new Date().toISOString();
    lastPollError = null;
    return { polled: true, processedCount, error: null };
  } catch (err) {
    lastPolledAt = new Date().toISOString();
    lastPollError = err instanceof Error ? err.message : 'IMAP poll error';
    return { polled: true, processedCount, error: lastPollError };
  } finally {
    imapBusy = false;
  }
}
