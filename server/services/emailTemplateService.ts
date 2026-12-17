import { db } from '../db.ts';
import { getAppSettings } from './settingsService.ts';
import type { EmailTemplateKey, EmailTemplateRecord } from '../../shared/types.ts';

export const EMAIL_TEMPLATE_KEYS: EmailTemplateKey[] = [
  'ticket_logged',
  'ticket_assigned',
  'ticket_closed',
  'ticket_agent_reply',
  'campaign',
];

export interface EmailTemplateVariables {
  company_name?: string;
  ticket_code?: string;
  ticket_title?: string;
  ticket_description?: string;
  ticket_status?: string;
  ticket_priority?: string;
  ticket_category?: string;
  client_name?: string;
  contact_name?: string;
  site_name?: string;
  assigned_tech_name?: string;
  assigned_tech_email?: string;
  sla_cutoff?: string;
  closed_at?: string;
  work_summary?: string;
  hours_logged?: string | number;
  reply_message?: string;
  agent_name?: string;
  reply_to_email?: string;
  support_email?: string;
  campaign_title?: string;
  campaign_subject?: string;
  campaign_body?: string;
  cta_label?: string;
  cta_url?: string;
}

export const EMAIL_TEMPLATE_PLACEHOLDERS: Array<{ key: keyof EmailTemplateVariables; label: string }> = [
  { key: 'company_name', label: 'Company Name' },
  { key: 'ticket_code', label: 'Ticket Code (TKT-XXXX)' },
  { key: 'ticket_title', label: 'Ticket Subject / Title' },
  { key: 'ticket_description', label: 'Ticket Description' },
  { key: 'ticket_status', label: 'Ticket Status' },
  { key: 'ticket_priority', label: 'Priority' },
  { key: 'ticket_category', label: 'Category' },
  { key: 'client_name', label: 'Client / Organization' },
  { key: 'contact_name', label: 'Client Contact Name' },
  { key: 'site_name', label: 'Site / Branch' },
  { key: 'assigned_tech_name', label: 'Assigned Technician Name' },
  { key: 'assigned_tech_email', label: 'Assigned Technician Email' },
  { key: 'sla_cutoff', label: 'SLA Cutoff Deadline' },
  { key: 'closed_at', label: 'Closed Timestamp' },
  { key: 'work_summary', label: 'Resolution / Work Summary' },
  { key: 'hours_logged', label: 'Hours Logged' },
  { key: 'reply_message', label: 'Reply Message Body' },
  { key: 'agent_name', label: 'Agent / Engineer Name' },
  { key: 'reply_to_email', label: 'Thread Reply-To Address' },
  { key: 'support_email', label: 'Helpdesk Support Email' },
  { key: 'campaign_title', label: 'Campaign Headline' },
  { key: 'campaign_body', label: 'Campaign Body Message' },
  { key: 'cta_label', label: 'Campaign CTA Button Label' },
  { key: 'cta_url', label: 'Campaign CTA Button URL' },
];

function wrapEmailLayout(opts: {
  accentColor: string;
  statusTag: string;
  headline: string;
  bodyInnerHtml: string;
  headerRightToken?: string;
  footerHtml?: string;
}): string {
  const rightToken = opts.headerRightToken ?? '{{ticket_code}}';
  const footerBlock =
    opts.footerHtml ??
    `<div>To add an update or attachment to this ticket, reply directly to this email (<a href="mailto:{{reply_to_email}}" style="color:#1d4ed8;text-decoration:none;font-weight:600;">{{reply_to_email}}</a>).</div>
              <div style="margin-top:6px;color:#64748b;">{{company_name}} Support Desk &middot; {{support_email}}</div>`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${opts.headerRightToken ? `${opts.headerRightToken} — {{company_name}}` : '{{ticket_code}} — {{company_name}}'}</title>
</head>
<body style="margin:0;padding:0;background-color:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#f1f5f9;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background-color:#ffffff;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;">
          <tr>
            <td style="background-color:#0f172a;padding:20px 28px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
                <tr>
                  <td style="font-size:16px;font-weight:700;color:#ffffff;letter-spacing:-0.01em;">
                    {{company_name}}
                  </td>
                  <td align="right" style="font-family:'SFMono-Regular',Consolas,'Liberation Mono',Menlo,monospace;font-size:13px;font-weight:600;color:#93c5fd;">
                    ${rightToken}
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="height:4px;background-color:${opts.accentColor};font-size:0;line-height:0;">&nbsp;</td>
          </tr>
          <tr>
            <td style="padding:28px;">
              <div style="font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:0.06em;color:${opts.accentColor};margin-bottom:8px;">
                ${opts.statusTag}
              </div>
              <h1 style="margin:0 0 16px 0;font-size:20px;line-height:1.35;font-weight:700;color:#0f172a;">
                ${opts.headline}
              </h1>
              ${opts.bodyInnerHtml}
            </td>
          </tr>
          <tr>
            <td style="background-color:#f8fafc;border-top:1px solid #e2e8f0;padding:18px 28px;font-size:12px;line-height:1.6;color:#475569;">
              ${footerBlock}
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export function getDefaultEmailTemplates(): Array<
  Omit<EmailTemplateRecord, 'updated_by' | 'updated_at'>
> {
  return [
    {
      template_key: 'ticket_logged',
      name: 'Ticket Logged',
      description: 'Sent to the client when a new support ticket is created.',
      subject_template: '[{{ticket_code}}] Ticket Logged — {{ticket_title}}',
      html_template: wrapEmailLayout({
        accentColor: '#1d4ed8',
        statusTag: 'Ticket Logged',
        headline: 'We have logged your support request',
        bodyInnerHtml: `<p style="margin:0 0 16px 0;font-size:14px;line-height:1.65;color:#334155;">
  Hello {{contact_name}},
</p>
<p style="margin:0 0 20px 0;font-size:14px;line-height:1.65;color:#334155;">
  Thank you for contacting <strong>{{company_name}}</strong>. Your support ticket <strong>{{ticket_code}}</strong> has been logged for <strong>{{client_name}}</strong> and queued for dispatch.
</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #e2e8f0;border-radius:8px;background-color:#f8fafc;margin-bottom:20px;">
  <tr>
    <td style="padding:10px 16px;border-bottom:1px solid #e2e8f0;font-size:12px;color:#64748b;width:36%;">Ticket Reference</td>
    <td style="padding:10px 16px;border-bottom:1px solid #e2e8f0;font-size:13px;font-weight:600;color:#0f172a;font-family:monospace;">{{ticket_code}}</td>
  </tr>
  <tr>
    <td style="padding:10px 16px;border-bottom:1px solid #e2e8f0;font-size:12px;color:#64748b;">Subject</td>
    <td style="padding:10px 16px;border-bottom:1px solid #e2e8f0;font-size:13px;font-weight:600;color:#0f172a;">{{ticket_title}}</td>
  </tr>
  <tr>
    <td style="padding:10px 16px;border-bottom:1px solid #e2e8f0;font-size:12px;color:#64748b;">Site / Priority</td>
    <td style="padding:10px 16px;border-bottom:1px solid #e2e8f0;font-size:13px;color:#0f172a;">{{site_name}} &middot; {{ticket_priority}} ({{ticket_category}})</td>
  </tr>
  <tr>
    <td style="padding:10px 16px;font-size:12px;color:#64748b;">Target SLA Cutoff</td>
    <td style="padding:10px 16px;font-size:13px;font-weight:600;color:#0f172a;">{{sla_cutoff}}</td>
  </tr>
</table>
<div style="font-size:12px;font-weight:600;color:#475569;margin-bottom:6px;">Reported Issue</div>
<div style="padding:14px 16px;border:1px solid #e2e8f0;border-radius:8px;font-size:13px;line-height:1.6;color:#334155;background-color:#ffffff;">
  {{ticket_description}}
</div>`,
      }),
    },
    {
      template_key: 'ticket_assigned',
      name: 'Ticket Assigned (CC Technician)',
      description:
        'Sent to the client when a ticket is assigned to a technician, with the technician CC’d.',
      subject_template: '[{{ticket_code}}] Ticket Assigned to {{assigned_tech_name}} — {{ticket_title}}',
      html_template: wrapEmailLayout({
        accentColor: '#0284c7',
        statusTag: 'Technician Assigned',
        headline: 'Ticket assigned to {{assigned_tech_name}}',
        bodyInnerHtml: `<p style="margin:0 0 16px 0;font-size:14px;line-height:1.65;color:#334155;">
  Hello {{contact_name}},
</p>
<p style="margin:0 0 20px 0;font-size:14px;line-height:1.65;color:#334155;">
  Your ticket <strong>{{ticket_code}}</strong> has been assigned to <strong>{{assigned_tech_name}}</strong> (copied on this email) for resolution.
</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #e2e8f0;border-radius:8px;background-color:#f8fafc;margin-bottom:16px;">
  <tr>
    <td style="padding:10px 16px;border-bottom:1px solid #e2e8f0;font-size:12px;color:#64748b;width:36%;">Ticket Reference</td>
    <td style="padding:10px 16px;border-bottom:1px solid #e2e8f0;font-size:13px;font-weight:600;color:#0f172a;font-family:monospace;">{{ticket_code}}</td>
  </tr>
  <tr>
    <td style="padding:10px 16px;border-bottom:1px solid #e2e8f0;font-size:12px;color:#64748b;">Subject</td>
    <td style="padding:10px 16px;border-bottom:1px solid #e2e8f0;font-size:13px;font-weight:600;color:#0f172a;">{{ticket_title}}</td>
  </tr>
  <tr>
    <td style="padding:10px 16px;border-bottom:1px solid #e2e8f0;font-size:12px;color:#64748b;">Assigned Engineer</td>
    <td style="padding:10px 16px;border-bottom:1px solid #e2e8f0;font-size:13px;font-weight:600;color:#0f172a;">{{assigned_tech_name}} ({{assigned_tech_email}})</td>
  </tr>
  <tr>
    <td style="padding:10px 16px;border-bottom:1px solid #e2e8f0;font-size:12px;color:#64748b;">Site &amp; Priority</td>
    <td style="padding:10px 16px;border-bottom:1px solid #e2e8f0;font-size:13px;color:#0f172a;">{{site_name}} &middot; {{ticket_priority}}</td>
  </tr>
  <tr>
    <td style="padding:10px 16px;font-size:12px;color:#64748b;">SLA Cutoff</td>
    <td style="padding:10px 16px;font-size:13px;font-weight:600;color:#0f172a;">{{sla_cutoff}}</td>
  </tr>
</table>`,
      }),
    },
    {
      template_key: 'ticket_closed',
      name: 'Ticket Closed',
      description: 'Sent to the client when the ticket is closed.',
      subject_template: '[{{ticket_code}}] Ticket Closed — {{ticket_title}}',
      html_template: wrapEmailLayout({
        accentColor: '#15803d',
        statusTag: 'Ticket Closed',
        headline: 'Your support ticket has been closed',
        bodyInnerHtml: `<p style="margin:0 0 16px 0;font-size:14px;line-height:1.65;color:#334155;">
  Hello {{contact_name}},
</p>
<p style="margin:0 0 20px 0;font-size:14px;line-height:1.65;color:#334155;">
  Ticket <strong>{{ticket_code}}</strong> for <strong>{{client_name}}</strong> has been closed. Please review the resolution summary below.
</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #e2e8f0;border-radius:8px;background-color:#f8fafc;margin-bottom:20px;">
  <tr>
    <td style="padding:10px 16px;border-bottom:1px solid #e2e8f0;font-size:12px;color:#64748b;width:36%;">Ticket Reference</td>
    <td style="padding:10px 16px;border-bottom:1px solid #e2e8f0;font-size:13px;font-weight:600;color:#0f172a;font-family:monospace;">{{ticket_code}}</td>
  </tr>
  <tr>
    <td style="padding:10px 16px;border-bottom:1px solid #e2e8f0;font-size:12px;color:#64748b;">Subject</td>
    <td style="padding:10px 16px;border-bottom:1px solid #e2e8f0;font-size:13px;font-weight:600;color:#0f172a;">{{ticket_title}}</td>
  </tr>
  <tr>
    <td style="padding:10px 16px;border-bottom:1px solid #e2e8f0;font-size:12px;color:#64748b;">Assigned Engineer</td>
    <td style="padding:10px 16px;border-bottom:1px solid #e2e8f0;font-size:13px;color:#0f172a;">{{assigned_tech_name}}</td>
  </tr>
  <tr>
    <td style="padding:10px 16px;font-size:12px;color:#64748b;">Closed At</td>
    <td style="padding:10px 16px;font-size:13px;font-weight:600;color:#0f172a;">{{closed_at}}</td>
  </tr>
</table>
<div style="font-size:12px;font-weight:600;color:#475569;margin-bottom:6px;">Resolution Summary</div>
<div style="padding:14px 16px;border:1px solid #e2e8f0;border-radius:8px;font-size:13px;line-height:1.6;color:#334155;background-color:#ffffff;">
  {{work_summary}}
</div>
<p style="margin:18px 0 0 0;font-size:13px;line-height:1.6;color:#475569;">
  If the issue reoccurs or you need follow-up assistance, simply reply to this email to reopen the ticket.
</p>`,
      }),
    },
    {
      template_key: 'ticket_agent_reply',
      name: 'Agent Reply',
      description: 'HTML wrapper used when staff reply directly from the ticket conversation view.',
      subject_template: 'Re: {{ticket_title}} [{{ticket_code}}]',
      html_template: wrapEmailLayout({
        accentColor: '#1d4ed8',
        statusTag: 'Support Update',
        headline: 'New reply on {{ticket_code}}',
        bodyInnerHtml: `<p style="margin:0 0 16px 0;font-size:14px;line-height:1.65;color:#334155;">
  Hello {{contact_name}},
</p>
<div style="padding:16px 18px;border:1px solid #e2e8f0;border-radius:8px;background-color:#f8fafc;font-size:14px;line-height:1.65;color:#0f172a;margin-bottom:18px;">
  {{reply_message}}
</div>
<p style="margin:0;font-size:13px;color:#475569;">
  — <strong>{{agent_name}}</strong>, {{company_name}} Support
</p>`,
      }),
    },
    {
      template_key: 'campaign',
      name: 'Campaign Broadcast',
      description: 'HTML layout used when broadcasting announcements, service notices, or promotions to clients.',
      subject_template: '{{campaign_subject}}',
      html_template: wrapEmailLayout({
        accentColor: '#1d4ed8',
        statusTag: 'Client Announcement',
        headline: '{{campaign_title}}',
        headerRightToken: 'Client Update',
        bodyInnerHtml: `<p style="margin:0 0 16px 0;font-size:14px;line-height:1.65;color:#334155;">
  Hello {{contact_name}},
</p>
<div style="margin:0 0 20px 0;font-size:14px;line-height:1.7;color:#334155;">
  {{campaign_body}}
</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:16px;">
  <tr data-cta-row="true">
    <td style="padding-top:4px;">
      <a href="{{cta_url}}" style="display:inline-block;background-color:#1d4ed8;color:#ffffff;font-size:13px;font-weight:600;text-decoration:none;padding:11px 20px;border-radius:8px;">
        {{cta_label}}
      </a>
    </td>
  </tr>
</table>
<p style="margin:12px 0 0 0;font-size:13px;color:#475569;">
  Prepared for <strong>{{client_name}}</strong> &middot; {{company_name}}
</p>`,
        footerHtml: `<div>You received this message as a registered client of <strong>{{company_name}}</strong>.</div>
              <div style="margin-top:6px;color:#64748b;">Need assistance? Contact us at <a href="mailto:{{support_email}}" style="color:#1d4ed8;text-decoration:none;font-weight:600;">{{support_email}}</a>.</div>`,
      }),
    },
  ];
}

export function ensureEmailTemplatesSeeded(): void {
  const defaults = getDefaultEmailTemplates();
  const now = new Date().toISOString();
  const stmt = db.prepare(
    `INSERT OR IGNORE INTO email_templates (template_key, name, description, subject_template, html_template, updated_by, updated_at)
     VALUES (?, ?, ?, ?, ?, 'System Default', ?)`,
  );
  for (const tpl of defaults) {
    stmt.run(
      tpl.template_key,
      tpl.name,
      tpl.description,
      tpl.subject_template,
      tpl.html_template,
      now,
    );
  }
}

export function listEmailTemplates(): EmailTemplateRecord[] {
  ensureEmailTemplatesSeeded();
  const rows = db
    .prepare('SELECT * FROM email_templates')
    .all() as unknown as EmailTemplateRecord[];
  const order = new Map(EMAIL_TEMPLATE_KEYS.map((k, idx) => [k, idx]));
  return rows.sort(
    (a, b) => (order.get(a.template_key) ?? 99) - (order.get(b.template_key) ?? 99),
  );
}

export function getEmailTemplate(key: EmailTemplateKey): EmailTemplateRecord {
  ensureEmailTemplatesSeeded();
  const row = db
    .prepare('SELECT * FROM email_templates WHERE template_key = ?')
    .get(key) as unknown as EmailTemplateRecord | undefined;
  if (row) return row;
  const fallback = getDefaultEmailTemplates().find((t) => t.template_key === key) || getDefaultEmailTemplates()[0];
  return {
    ...fallback,
    updated_by: 'System Default',
    updated_at: new Date().toISOString(),
  };
}

export function updateEmailTemplate(
  key: EmailTemplateKey,
  updates: { subject_template?: string; html_template?: string },
  updatedBy: string,
): EmailTemplateRecord {
  const existing = getEmailTemplate(key);
  const nextSubject =
    updates.subject_template !== undefined && updates.subject_template.trim().length > 0
      ? updates.subject_template.trim().replace(/[\r\n]+/g, ' ')
      : existing.subject_template;
  const nextHtml =
    updates.html_template !== undefined && updates.html_template.trim().length > 0
      ? updates.html_template
      : existing.html_template;
  const now = new Date().toISOString();

  db.prepare(
    `UPDATE email_templates
     SET subject_template = ?, html_template = ?, updated_by = ?, updated_at = ?
     WHERE template_key = ?`,
  ).run(nextSubject, nextHtml, updatedBy, now, key);

  return getEmailTemplate(key);
}

export function resetEmailTemplate(key: EmailTemplateKey, updatedBy: string): EmailTemplateRecord {
  ensureEmailTemplatesSeeded();
  const def = getDefaultEmailTemplates().find((t) => t.template_key === key);
  if (!def) {
    throw new Error(`Unknown email template key: ${key}`);
  }
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE email_templates
     SET subject_template = ?, html_template = ?, updated_by = ?, updated_at = ?
     WHERE template_key = ?`,
  ).run(def.subject_template, def.html_template, updatedBy, now, key);
  return getEmailTemplate(key);
}

function escapeHtmlValue(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function htmlToPlainEmailText(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<tr[^>]*>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>|<\/div>|<\/h[1-6]>/gi, '\n\n')
    .replace(/<td[^>]*>/gi, '  ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&middot;/g, '·')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function renderTemplateStrings(
  subjectTemplate: string,
  htmlTemplate: string,
  variables: EmailTemplateVariables,
): { subject: string; html: string; text: string } {
  const settings = getAppSettings();
  const safeCtaUrl = (() => {
    const raw = String(variables.cta_url || '').trim();
    if (!raw) return '';
    return /^https?:\/\//i.test(raw) || raw.startsWith('mailto:') ? raw : '';
  })();

  const merged: Record<string, string> = {
    company_name: settings.company_name || 'Codexict CRM',
    ticket_code: String(variables.ticket_code || 'TKT-1001'),
    ticket_title: String(variables.ticket_title || 'Support Ticket'),
    ticket_description: String(variables.ticket_description || 'No description provided.'),
    ticket_status: String(variables.ticket_status || 'New'),
    ticket_priority: String(variables.ticket_priority || 'Medium'),
    ticket_category: String(variables.ticket_category || 'Support'),
    client_name: String(variables.client_name || 'Valued Client'),
    contact_name: String(variables.contact_name || variables.client_name || 'Customer'),
    site_name: String(variables.site_name || 'Primary Site'),
    assigned_tech_name: String(variables.assigned_tech_name || 'Support Team'),
    assigned_tech_email: String(variables.assigned_tech_email || settings.helpdesk_email),
    sla_cutoff: String(variables.sla_cutoff || ''),
    closed_at: String(variables.closed_at || ''),
    work_summary: String(variables.work_summary || 'Issue resolved and verified.'),
    hours_logged: String(variables.hours_logged ?? '0'),
    reply_message: String(variables.reply_message || ''),
    agent_name: String(variables.agent_name || `${settings.company_name} Support`),
    reply_to_email: String(variables.reply_to_email || settings.helpdesk_email),
    support_email: String(variables.support_email || settings.helpdesk_email),
    campaign_title: String(variables.campaign_title || 'Service Update & Client Notice'),
    campaign_subject: String(
      variables.campaign_subject || variables.campaign_title || `${settings.company_name} Update`,
    ),
    campaign_body: String(variables.campaign_body || ''),
    cta_label: String(variables.cta_label || 'Learn More'),
    cta_url: safeCtaUrl,
  };

  let preparedHtmlTemplate = htmlTemplate;
  if (!safeCtaUrl) {
    preparedHtmlTemplate = preparedHtmlTemplate.replace(
      /<tr[^>]*data-cta-row[^>]*>[\s\S]*?<\/tr>/gi,
      '',
    );
  }

  const replaceTokens = (tpl: string, isHtml: boolean): string =>
    tpl.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_match, rawKey: string) => {
      const val = merged[rawKey] ?? '';
      if (!isHtml) {
        return val.replace(/[\r\n]+/g, ' ');
      }
      const escaped = escapeHtmlValue(val);
      if (
        rawKey === 'reply_message' ||
        rawKey === 'ticket_description' ||
        rawKey === 'work_summary' ||
        rawKey === 'campaign_body'
      ) {
        return escaped.replace(/\r?\n/g, '<br />');
      }
      return escaped;
    });

  const subject = replaceTokens(subjectTemplate, false).trim();
  const html = replaceTokens(preparedHtmlTemplate, true);
  const text = htmlToPlainEmailText(html);

  return { subject, html, text };
}

export function renderEmailTemplate(
  key: EmailTemplateKey,
  variables: EmailTemplateVariables,
): { subject: string; html: string; text: string } {
  const tpl = getEmailTemplate(key);
  return renderTemplateStrings(tpl.subject_template, tpl.html_template, variables);
}

export function formatReadableDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString('en-KE', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}
