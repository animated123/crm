import { db } from '../db.ts';
import { sendOverdueInvoiceRemindersBulk } from './billingEmailService.ts';
import { dispatchTicketNotification, getNotificationsFromAddress } from './emailService.ts';
import { getAppSettings } from './settingsService.ts';

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export interface AutomationCheckSummary {
  ran_at: string;
  amc_alerts_sent: number;
  amc_alerts_skipped: number;
  amc_alerts_failed: number;
  overdue_reminders_sent: number;
  overdue_reminders_skipped: number;
  overdue_reminders_failed: number;
  skipped_overlap?: boolean;
}

let isAutomationRunning = false;

export async function runDailyAutomationChecks(): Promise<AutomationCheckSummary> {
  const ranAt = new Date().toISOString();
  if (isAutomationRunning) {
    return {
      ran_at: ranAt,
      amc_alerts_sent: 0,
      amc_alerts_skipped: 0,
      amc_alerts_failed: 0,
      overdue_reminders_sent: 0,
      overdue_reminders_skipped: 0,
      overdue_reminders_failed: 0,
      skipped_overlap: true,
    };
  }

  isAutomationRunning = true;
  let amcSent = 0;
  let amcSkipped = 0;
  let amcFailed = 0;
  let overdueSent = 0;
  let overdueSkipped = 0;
  let overdueFailed = 0;

  try {
    const settings = getAppSettings();
    const issuerName =
      settings.company_legal_name?.trim() || settings.company_name || 'Codexict Solutions Ltd';
    const notificationsFrom = getNotificationsFromAddress();

    const nowMs = Date.now();
    const today = new Date(nowMs).toISOString().slice(0, 10);
    const in30Days = new Date(nowMs + 30 * 86_400_000).toISOString().slice(0, 10);

    const expiringAmcs = db
      .prepare(
        `SELECT a.id, a.contract_number, a.client_id, a.title, a.tier, a.end_date, a.annual_fee,
                c.name as client_name, c.email as client_email, s.name as site_name
         FROM amc_contracts a
         JOIN clients c ON c.id = a.client_id
         LEFT JOIN sites s ON s.id = a.site_id
         WHERE a.status IN ('Active', 'Expiring Soon')
           AND substr(a.end_date, 1, 10) >= ?
           AND substr(a.end_date, 1, 10) <= ?
         ORDER BY a.end_date ASC`,
      )
      .all(today, in30Days) as Array<{
      id: number;
      contract_number: string;
      client_id: number;
      title: string;
      tier: string;
      end_date: string;
      annual_fee: number;
      client_name: string;
      client_email: string;
      site_name: string | null;
    }>;

    for (const amc of expiringAmcs) {
      const email = String(amc.client_email || '').trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        amcSkipped += 1;
        continue;
      }

      const endOnly = String(amc.end_date || '').slice(0, 10);
      const daysLeft = Math.max(
        0,
        Math.round((Date.parse(`${endOnly}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000),
      );

      const eventType = daysLeft <= 7 ? 'AMC_EXPIRY_7D' : 'AMC_EXPIRY_30D';
      const existingLog = db
        .prepare(
          `SELECT id FROM notification_logs
           WHERE lower(recipient_email) = ?
             AND event_type = ?
             AND subject LIKE ?
             AND delivery_status != 'Failed'
           LIMIT 1`,
        )
        .get(email, eventType, `%${amc.contract_number}%`) as { id: number } | undefined;

      if (existingLog) {
        amcSkipped += 1;
        continue;
      }

      const urgencyLabel = daysLeft <= 7 ? 'Urgent: Expires in 7 days or less' : 'Upcoming Renewal Notice';
      const subject =
        daysLeft <= 7
          ? `AMC Renewal Urgent: ${amc.contract_number} expires on ${endOnly} (${daysLeft}d left)`
          : `AMC Renewal Notice: ${amc.contract_number} expires on ${endOnly}`;

      const bodyText = [
        `Hello ${amc.client_name},`,
        '',
        `This is a reminder that your Annual Maintenance Contract ${amc.contract_number} (${amc.title} — ${amc.tier}) is scheduled to expire on ${endOnly} (${daysLeft} day${daysLeft === 1 ? '' : 's'} remaining).`,
        amc.site_name ? `Covered Site: ${amc.site_name}` : '',
        '',
        `Please reply to this email or contact our team to confirm renewal and avoid any interruption in SLA coverage.`,
        '',
        `Regards,`,
        issuerName,
        settings.company_phone || '',
        settings.company_email || '',
      ]
        .filter((line, idx, arr) => line !== '' || arr[idx - 1] !== '')
        .join('\n');

      const html = `<!DOCTYPE html>
<html>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1e293b;line-height:1.5;max-width:600px;margin:0 auto;padding:24px;">
  <div style="border-left:4px solid ${daysLeft <= 7 ? '#dc2626' : '#d97706'};padding-left:14px;margin-bottom:16px;">
    <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:${daysLeft <= 7 ? '#dc2626' : '#d97706'};">${escapeHtml(urgencyLabel)}</div>
    <h2 style="margin:4px 0 0 0;font-size:20px;color:#0f172a;">AMC Contract ${escapeHtml(amc.contract_number)}</h2>
  </div>
  <p style="margin:0 0 12px 0;">Hello ${escapeHtml(amc.client_name)},</p>
  <p style="margin:0 0 16px 0;">Your Annual Maintenance Contract <strong>${escapeHtml(amc.title)}</strong> (${escapeHtml(amc.tier)}) expires on <strong>${escapeHtml(endOnly)}</strong> (${daysLeft} day${daysLeft === 1 ? '' : 's'} remaining).</p>
  <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:14px 16px;margin-bottom:16px;font-size:13px;">
    <div><strong>Contract #:</strong> ${escapeHtml(amc.contract_number)}</div>
    ${amc.site_name ? `<div><strong>Site:</strong> ${escapeHtml(amc.site_name)}</div>` : ''}
    <div><strong>Tier:</strong> ${escapeHtml(amc.tier)}</div>
    <div><strong>Expiry Date:</strong> ${escapeHtml(endOnly)}</div>
  </div>
  <p style="margin:0 0 16px 0;font-size:13px;color:#334155;">Please reach out to our team to schedule your renewal and keep your SLA coverage active without interruption.</p>
  <p style="font-size:12px;color:#475569;margin:0;">
    <strong>${escapeHtml(issuerName)}</strong><br />
    ${settings.company_phone ? `${escapeHtml(settings.company_phone)}<br />` : ''}
    ${settings.company_email ? `${escapeHtml(settings.company_email)}` : ''}
  </p>
</body>
</html>`;

      try {
        const log = await dispatchTicketNotification({
          ticketId: null,
          clientId: amc.client_id,
          recipientEmail: email,
          recipientName: amc.client_name,
          eventType,
          subject,
          bodyText,
          html,
          fromAddress: notificationsFrom,
          replyTo: notificationsFrom,
        });
        if (log.delivery_status === 'Failed') {
          amcFailed += 1;
        } else {
          amcSent += 1;
        }
      } catch {
        amcFailed += 1;
      }
    }

    const overdueRes = await sendOverdueInvoiceRemindersBulk({
      actorName: 'ISMP Scheduler',
      minIntervalHours: 168,
    });
    overdueSent = overdueRes.sent_count;
    overdueSkipped = overdueRes.skipped_count;
    overdueFailed = overdueRes.failed_count;
  } finally {
    isAutomationRunning = false;
  }

  return {
    ran_at: ranAt,
    amc_alerts_sent: amcSent,
    amc_alerts_skipped: amcSkipped,
    amc_alerts_failed: amcFailed,
    overdue_reminders_sent: overdueSent,
    overdue_reminders_skipped: overdueSkipped,
    overdue_reminders_failed: overdueFailed,
  };
}
