import { db, runInTransaction } from '../db.ts';
import type { AppSettingsRecord } from '../../shared/types.ts';

function defaultDomainFromHelpdesk(): string {
  const explicit = process.env.RESEND_RECEIVING_DOMAIN?.trim();
  if (explicit) return explicit.toLowerCase();
  const helpdesk = (process.env.HELPDESK_EMAIL || 'helpdesk@codexict.co.ke').trim().toLowerCase();
  return helpdesk.split('@')[1] || 'codexict.co.ke';
}

function sanitizeSenderAddress(raw: unknown): string | null {
  const cleaned = String(raw ?? '').trim().replace(/[\r\n]/g, '');
  if (!cleaned) return null;
  if (/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(cleaned)) {
    return cleaned.toLowerCase();
  }
  const match = cleaned.match(/^([^<>]{1,80})<\s*([^\s@<>]+@[^\s@<>]+\.[^\s@<>]+)\s*>$/);
  if (match) {
    return `${match[1].trim()} <${match[2].trim().toLowerCase()}>`;
  }
  return null;
}

export function getDefaultAppSettings(): AppSettingsRecord {
  const helpdesk = (process.env.HELPDESK_EMAIL || 'helpdesk@codexict.co.ke').trim().toLowerCase();
  const receivingDomain = defaultDomainFromHelpdesk();
  const fromEmail =
    process.env.RESEND_FROM_EMAIL?.trim() ||
    process.env.SMTP_FROM?.trim() ||
    helpdesk;

  return {
    company_name: 'Codexict Solutions Ltd',
    support_portal_title: 'ISMP',
    default_currency: 'KES',
    default_tax_rate: 16,
    default_sla_hours: 4,
    inbound_provider: 'resend',
    helpdesk_email: helpdesk,
    resend_from_email: fromEmail,
    billing_from_email:
      process.env.BILLING_FROM_EMAIL?.trim() || 'billing@clients.codexict.co.ke',
    notifications_from_email:
      process.env.NOTIFICATIONS_FROM_EMAIL?.trim() || 'notifications@clients.codexict.co.ke',
    resend_receiving_domain: receivingDomain,
    auto_reply_enabled: true,
    reopen_closed_on_reply: true,
    google_auth_enabled: true,
    google_auto_create_users: true,
    google_auto_provision_role: 'Client',
    google_allowed_domains: '',
    company_legal_name: 'Codexict Solutions Ltd',
    company_address_line1: 'Nairobi,',
    company_address_line2: 'Kenya - 05000',
    company_vat_number: 'P051791671L',
    company_email: 'service@codexict.co.ke',
    company_phone: '+254 752 269300',
    bank_account_name: 'CODEXICT SOLUTIONS',
    bank_account_number: '1330131681',
    bank_swift_code: 'KCBLKENX108',
    bank_name: 'KENYA COMMERCIAL BANK',
    bank_branch: 'THIKA',
    invoice_logo_storage_key: '',
    auto_send_payment_receipts: true,
    updated_at: new Date().toISOString(),
  };
}

export function getPublicBillingProfile(settings?: AppSettingsRecord) {
  const s = settings || getAppSettings();
  return {
    company_legal_name: s.company_legal_name,
    company_address_line1: s.company_address_line1,
    company_address_line2: s.company_address_line2,
    company_vat_number: s.company_vat_number,
    company_email: s.company_email,
    company_phone: s.company_phone,
    bank_account_name: s.bank_account_name,
    bank_account_number: s.bank_account_number,
    bank_swift_code: s.bank_swift_code,
    bank_name: s.bank_name,
    bank_branch: s.bank_branch,
    invoice_logo_url: s.invoice_logo_storage_key
      ? `/api/branding/logo?v=${encodeURIComponent(s.invoice_logo_storage_key)}`
      : '/images/Logo_new.png',
    auto_send_payment_receipts: s.auto_send_payment_receipts,
  };
}

export function getAppSettings(): AppSettingsRecord {
  const defaults = getDefaultAppSettings();
  const rows = db.prepare('SELECT key, value, updated_at FROM app_settings').all() as Array<{
    key: string;
    value: string;
    updated_at: string;
  }>;

  const map = new Map<string, string>();
  let latestUpdated = defaults.updated_at;
  for (const r of rows) {
    map.set(r.key, r.value);
    if (r.updated_at) latestUpdated = r.updated_at;
  }

  const parseBool = (key: string, fallback: boolean): boolean => {
    if (!map.has(key)) return fallback;
    return map.get(key) === 'true';
  };
  const parseNum = (key: string, fallback: number): number => {
    if (!map.has(key)) return fallback;
    const n = Number(map.get(key));
    return Number.isFinite(n) ? n : fallback;
  };
  const parseStr = (key: string, fallback: string): string => {
    if (!map.has(key)) return fallback;
    return map.get(key) ?? fallback;
  };

  const currency = parseStr('default_currency', defaults.default_currency);
  const validCurrency = (['USD', 'KES', 'EUR', 'GBP'] as const).includes(
    currency as 'USD' | 'KES' | 'EUR' | 'GBP',
  )
    ? (currency as 'USD' | 'KES' | 'EUR' | 'GBP')
    : defaults.default_currency;

  const inboundProvider =
    parseStr('inbound_provider', defaults.inbound_provider) === 'imap_fallback'
      ? 'imap_fallback'
      : 'resend';

  const autoRoleRaw = parseStr('google_auto_provision_role', defaults.google_auto_provision_role);
  const autoRole = (['Client', 'Technician', 'Dispatcher'] as const).includes(
    autoRoleRaw as 'Client' | 'Technician' | 'Dispatcher',
  )
    ? (autoRoleRaw as 'Client' | 'Technician' | 'Dispatcher')
    : 'Client';

  return {
    company_name: parseStr('company_name', defaults.company_name),
    support_portal_title: parseStr('support_portal_title', defaults.support_portal_title),
    default_currency: validCurrency,
    default_tax_rate: parseNum('default_tax_rate', defaults.default_tax_rate),
    default_sla_hours: parseNum('default_sla_hours', defaults.default_sla_hours),
    inbound_provider: inboundProvider,
    helpdesk_email: parseStr('helpdesk_email', defaults.helpdesk_email).trim().toLowerCase(),
    resend_from_email: parseStr('resend_from_email', defaults.resend_from_email).trim(),
    billing_from_email: parseStr('billing_from_email', defaults.billing_from_email).trim(),
    notifications_from_email: parseStr(
      'notifications_from_email',
      defaults.notifications_from_email,
    ).trim(),
    resend_receiving_domain: parseStr(
      'resend_receiving_domain',
      defaults.resend_receiving_domain,
    )
      .trim()
      .toLowerCase(),
    auto_reply_enabled: parseBool('auto_reply_enabled', defaults.auto_reply_enabled),
    reopen_closed_on_reply: parseBool('reopen_closed_on_reply', defaults.reopen_closed_on_reply),
    google_auth_enabled: parseBool('google_auth_enabled', defaults.google_auth_enabled),
    google_auto_create_users: parseBool(
      'google_auto_create_users',
      defaults.google_auto_create_users,
    ),
    google_auto_provision_role: autoRole,
    google_allowed_domains: parseStr('google_allowed_domains', defaults.google_allowed_domains),
    company_legal_name: parseStr('company_legal_name', defaults.company_legal_name),
    company_address_line1: parseStr('company_address_line1', defaults.company_address_line1),
    company_address_line2: parseStr('company_address_line2', defaults.company_address_line2),
    company_vat_number: parseStr('company_vat_number', defaults.company_vat_number),
    company_email: parseStr('company_email', defaults.company_email),
    company_phone: parseStr('company_phone', defaults.company_phone),
    bank_account_name: parseStr('bank_account_name', defaults.bank_account_name),
    bank_account_number: parseStr('bank_account_number', defaults.bank_account_number),
    bank_swift_code: parseStr('bank_swift_code', defaults.bank_swift_code),
    bank_name: parseStr('bank_name', defaults.bank_name),
    bank_branch: parseStr('bank_branch', defaults.bank_branch),
    invoice_logo_storage_key: parseStr(
      'invoice_logo_storage_key',
      defaults.invoice_logo_storage_key,
    ),
    auto_send_payment_receipts: parseBool(
      'auto_send_payment_receipts',
      defaults.auto_send_payment_receipts,
    ),
    updated_at: rows.length > 0 ? latestUpdated : defaults.updated_at,
  };
}

export function updateAppSettings(
  updates: Partial<Omit<AppSettingsRecord, 'updated_at'>>,
): AppSettingsRecord {
  const current = getAppSettings();
  const next: AppSettingsRecord = {
    ...current,
    company_name:
      updates.company_name !== undefined
        ? String(updates.company_name).trim().slice(0, 120) || current.company_name
        : current.company_name,
    support_portal_title:
      updates.support_portal_title !== undefined
        ? String(updates.support_portal_title).trim().slice(0, 80) || current.support_portal_title
        : current.support_portal_title,
    default_currency:
      updates.default_currency &&
      (['USD', 'KES', 'EUR', 'GBP'] as const).includes(updates.default_currency)
        ? updates.default_currency
        : current.default_currency,
    default_tax_rate:
      updates.default_tax_rate !== undefined &&
      Number.isFinite(Number(updates.default_tax_rate)) &&
      Number(updates.default_tax_rate) >= 0 &&
      Number(updates.default_tax_rate) <= 100
        ? Number(updates.default_tax_rate)
        : current.default_tax_rate,
    default_sla_hours:
      updates.default_sla_hours !== undefined &&
      Number.isFinite(Number(updates.default_sla_hours)) &&
      Number(updates.default_sla_hours) >= 1 &&
      Number(updates.default_sla_hours) <= 168
        ? Number(updates.default_sla_hours)
        : current.default_sla_hours,
    inbound_provider:
      updates.inbound_provider === 'imap_fallback' || updates.inbound_provider === 'resend'
        ? updates.inbound_provider
        : current.inbound_provider,
    helpdesk_email:
      updates.helpdesk_email !== undefined && String(updates.helpdesk_email).includes('@')
        ? String(updates.helpdesk_email).trim().toLowerCase()
        : current.helpdesk_email,
    resend_from_email:
      updates.resend_from_email !== undefined && String(updates.resend_from_email).trim().length > 0
        ? String(updates.resend_from_email).trim().replace(/[\r\n]/g, '')
        : current.resend_from_email,
    billing_from_email:
      updates.billing_from_email !== undefined
        ? sanitizeSenderAddress(updates.billing_from_email) ?? current.billing_from_email
        : current.billing_from_email,
    notifications_from_email:
      updates.notifications_from_email !== undefined
        ? sanitizeSenderAddress(updates.notifications_from_email) ?? current.notifications_from_email
        : current.notifications_from_email,
    resend_receiving_domain:
      updates.resend_receiving_domain !== undefined &&
      String(updates.resend_receiving_domain).trim().length > 0
        ? String(updates.resend_receiving_domain).trim().toLowerCase().replace(/^@/, '')
        : current.resend_receiving_domain,
    auto_reply_enabled:
      updates.auto_reply_enabled !== undefined
        ? Boolean(updates.auto_reply_enabled)
        : current.auto_reply_enabled,
    reopen_closed_on_reply:
      updates.reopen_closed_on_reply !== undefined
        ? Boolean(updates.reopen_closed_on_reply)
        : current.reopen_closed_on_reply,
    google_auth_enabled:
      updates.google_auth_enabled !== undefined
        ? Boolean(updates.google_auth_enabled)
        : current.google_auth_enabled,
    google_auto_create_users:
      updates.google_auto_create_users !== undefined
        ? Boolean(updates.google_auto_create_users)
        : current.google_auto_create_users,
    google_auto_provision_role:
      updates.google_auto_provision_role &&
      (['Client', 'Technician', 'Dispatcher'] as const).includes(updates.google_auto_provision_role)
        ? updates.google_auto_provision_role
        : current.google_auto_provision_role,
    google_allowed_domains:
      updates.google_allowed_domains !== undefined
        ? String(updates.google_allowed_domains).trim().toLowerCase()
        : current.google_allowed_domains,
    company_legal_name:
      updates.company_legal_name !== undefined
        ? String(updates.company_legal_name).trim().slice(0, 140)
        : current.company_legal_name,
    company_address_line1:
      updates.company_address_line1 !== undefined
        ? String(updates.company_address_line1).trim().slice(0, 140)
        : current.company_address_line1,
    company_address_line2:
      updates.company_address_line2 !== undefined
        ? String(updates.company_address_line2).trim().slice(0, 140)
        : current.company_address_line2,
    company_vat_number:
      updates.company_vat_number !== undefined
        ? String(updates.company_vat_number).trim().slice(0, 60)
        : current.company_vat_number,
    company_email:
      updates.company_email !== undefined
        ? String(updates.company_email).trim().slice(0, 140)
        : current.company_email,
    company_phone:
      updates.company_phone !== undefined
        ? String(updates.company_phone).trim().slice(0, 60)
        : current.company_phone,
    bank_account_name:
      updates.bank_account_name !== undefined
        ? String(updates.bank_account_name).trim().slice(0, 140)
        : current.bank_account_name,
    bank_account_number:
      updates.bank_account_number !== undefined
        ? String(updates.bank_account_number).trim().slice(0, 80)
        : current.bank_account_number,
    bank_swift_code:
      updates.bank_swift_code !== undefined
        ? String(updates.bank_swift_code).trim().slice(0, 40)
        : current.bank_swift_code,
    bank_name:
      updates.bank_name !== undefined
        ? String(updates.bank_name).trim().slice(0, 120)
        : current.bank_name,
    bank_branch:
      updates.bank_branch !== undefined
        ? String(updates.bank_branch).trim().slice(0, 100)
        : current.bank_branch,
    invoice_logo_storage_key:
      updates.invoice_logo_storage_key !== undefined
        ? String(updates.invoice_logo_storage_key).trim().slice(0, 140)
        : current.invoice_logo_storage_key,
    auto_send_payment_receipts:
      updates.auto_send_payment_receipts !== undefined
        ? Boolean(updates.auto_send_payment_receipts)
        : current.auto_send_payment_receipts,
    updated_at: new Date().toISOString(),
  };

  const now = next.updated_at;
  runInTransaction(() => {
    const stmt = db.prepare(
      `INSERT INTO app_settings (key, value, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    );
    const entries: Array<[string, string]> = [
      ['company_name', next.company_name],
      ['support_portal_title', next.support_portal_title],
      ['default_currency', next.default_currency],
      ['default_tax_rate', String(next.default_tax_rate)],
      ['default_sla_hours', String(next.default_sla_hours)],
      ['inbound_provider', next.inbound_provider],
      ['helpdesk_email', next.helpdesk_email],
      ['resend_from_email', next.resend_from_email],
      ['billing_from_email', next.billing_from_email],
      ['notifications_from_email', next.notifications_from_email],
      ['resend_receiving_domain', next.resend_receiving_domain],
      ['auto_reply_enabled', String(next.auto_reply_enabled)],
      ['reopen_closed_on_reply', String(next.reopen_closed_on_reply)],
      ['google_auth_enabled', String(next.google_auth_enabled)],
      ['google_auto_create_users', String(next.google_auto_create_users)],
      ['google_auto_provision_role', next.google_auto_provision_role],
      ['google_allowed_domains', next.google_allowed_domains],
      ['company_legal_name', next.company_legal_name],
      ['company_address_line1', next.company_address_line1],
      ['company_address_line2', next.company_address_line2],
      ['company_vat_number', next.company_vat_number],
      ['company_email', next.company_email],
      ['company_phone', next.company_phone],
      ['bank_account_name', next.bank_account_name],
      ['bank_account_number', next.bank_account_number],
      ['bank_swift_code', next.bank_swift_code],
      ['bank_name', next.bank_name],
      ['bank_branch', next.bank_branch],
      ['invoice_logo_storage_key', next.invoice_logo_storage_key],
      ['auto_send_payment_receipts', String(next.auto_send_payment_receipts)],
    ];
    for (const [k, v] of entries) {
      stmt.run(k, v, now);
    }
  });

  return next;
}
