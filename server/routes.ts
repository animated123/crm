import crypto from 'node:crypto';
import express, { type Request, type Response, type Router } from 'express';
import {
  db,
  getNextSequentialCode,
  hashPassword,
  isAutoAdminEmail,
  resetOperationalData,
  runInTransaction,
  verifyPassword,
} from './db.ts';
import {
  clearSessionCookie,
  requireAuth,
  requireRoles,
  requireSuperAdmin,
  setSessionCookie,
  signToken,
  type AuthenticatedRequest,
} from './auth.ts';
import { broadcastEvent } from './realtime.ts';
import {
  checkSlaCutoffsAndNotify,
  dispatchTicketNotification,
  getBillingFromAddress,
  getNotificationsFromAddress,
  getSupportFromAddress,
} from './services/emailService.ts';
import {
  EMAIL_TEMPLATE_KEYS,
  EMAIL_TEMPLATE_PLACEHOLDERS,
  formatReadableDate,
  getEmailTemplate,
  listEmailTemplates,
  renderEmailTemplate,
  renderTemplateStrings,
  resetEmailTemplate,
  updateEmailTemplate,
} from './services/emailTemplateService.ts';
import {
  getFirebaseRuntimeStatus,
  verifyFirebaseGoogleIdToken,
} from './services/firebaseAuthService.ts';
import {
  getAppSettings,
  getPublicBillingProfile,
  updateAppSettings,
} from './services/settingsService.ts';
import {
  chargePaystackMpesa,
  createGatewayPaymentSession,
  getPaystackConfigStatus,
  handlePaystackWebhookEvent,
  initializePaystackTransaction,
  insertPaymentAndUpdateInvoiceInTx,
  listPaystackTransactions,
  recordPaymentAndUpdateInvoice,
  verifyAndSettlePaystackTransaction,
  verifyManualMpesaDeposit,
  verifyPaymentWebhookSignature,
} from './services/paymentService.ts';
import {
  buildReplyToAddress,
  getHelpdeskDomain,
  getHelpdeskEmailAddress,
  getInboundEmailConfigStatus,
  normalizeInboundWebhookPayload,
  pollImapHelpdeskInbox,
  processInboundEmail,
  processResendWebhookEvent,
  resolveStoredAttachmentPath,
  verifyInboundWebhookSecret,
} from './services/inboundEmailService.ts';
import {
  buildClientStatementHtml,
  buildCommercialDocumentHtml,
  buildExpenseReportHtml,
  buildJobcardPdfHtml,
  generatePdfBufferFromHtml,
  getApdfConfigStatus,
  isValidPngSignatureDataUri,
  type PdfClientDetails,
} from './services/pdfService.ts';
import { runDailyAutomationChecks } from './services/schedulerService.ts';
import {
  buildClientStatementData,
  emailClientStatement,
  emailCommercialDocument,
  sendInvoiceReminderEmail,
  sendOverdueInvoiceRemindersBulk,
  sendPaymentReceiptEmail,
} from './services/billingEmailService.ts';
import {
  getExpenseReceiptPath,
  getInvoiceLogoFilePath,
  removeExpenseReceiptFile,
  removeInvoiceLogoFile,
  resolveDefaultLogoFilePath,
  saveExpenseReceiptFile,
  saveInvoiceLogoFile,
} from './services/fileStorageService.ts';
import {
  createCompanyExpense,
  deleteCompanyExpense,
  getExpenseManagerOverview,
  updateCompanyExpense,
} from './services/expenseService.ts';
import { logAuditEvent } from './services/auditService.ts';
import {
  clearFailedLogins,
  createRateLimiter,
  getUserLockoutStatus,
  LOGIN_MAX_FAILED_ATTEMPTS,
  recordFailedLogin,
} from './services/rateLimitService.ts';
import {
  processInternalMentions,
  registerOperationsRoutes,
} from './routes/operationsRoutes.ts';
import type {
  CampaignAudienceFilter,
  CommercialLineItem,
  EmailCampaignRecord,
  EmailCampaignRecipientRecord,
  EmailTemplateKey,
  JobcardChecklistItem,
  JobcardPhotoItem,
  ProjectBudgetItemRecord,
  ProjectCategory,
  ProjectCostApprovalStatus,
  ProjectCostCategory,
  ProjectCostEntryRecord,
  ProjectRecord,
  ProjectStatus,
  TicketMessageAttachment,
  TicketMessageRecord,
  UserAccount,
  UserRole,
} from '../shared/types.ts';

const PROJECT_CATEGORIES: ProjectCategory[] = [
  'Infrastructure',
  'Security / CCTV',
  'Networking',
  'Fiber & Cabling',
  'Power & UPS',
  'Managed Rollout',
];

const PROJECT_STATUSES: ProjectStatus[] = [
  'Planning',
  'In Progress',
  'On Hold',
  'Completed',
  'Cancelled',
];

const PROJECT_COST_CATEGORIES: ProjectCostCategory[] = [
  'Hardware & Materials',
  'Field Labor',
  'Subcontractor',
  'Travel & Logistics',
  'Software & Licensing',
  'Misc / Contingency',
];

const PROJECT_COST_APPROVALS: ProjectCostApprovalStatus[] = [
  'Approved',
  'Pending',
  'Reimbursed',
];

function hydrateProject(row: Record<string, unknown>, includeCosts = false): ProjectRecord {
  const projectId = Number(row.id);
  const costs = db
    .prepare(
      `SELECT pc.*, s.sku as stock_sku, s.name as stock_item_name
       FROM project_costs pc
       LEFT JOIN stock_items s ON s.id = pc.stock_item_id
       WHERE pc.project_id = ?
       ORDER BY pc.incurred_date DESC, pc.id DESC`,
    )
    .all(projectId) as unknown as ProjectCostEntryRecord[];

  let actualCost = 0;
  let billableCost = 0;
  let nonBillableCost = 0;
  const breakdownMap = new Map<ProjectCostCategory, number>();
  for (const cat of PROJECT_COST_CATEGORIES) {
    breakdownMap.set(cat, 0);
  }

  for (const c of costs) {
    const amt = Number(c.total_cost || 0);
    actualCost += amt;
    if (c.billable === 1) billableCost += amt;
    else nonBillableCost += amt;
    const cat = PROJECT_COST_CATEGORIES.includes(c.cost_category)
      ? c.cost_category
      : 'Misc / Contingency';
    breakdownMap.set(cat, Number(((breakdownMap.get(cat) || 0) + amt).toFixed(2)));
  }

  const budgetItems = db
    .prepare(
      `SELECT * FROM project_budget_items
       WHERE project_id = ?
       ORDER BY cost_category ASC, id ASC`,
    )
    .all(projectId) as unknown as ProjectBudgetItemRecord[];

  const plannedMap = new Map<ProjectCostCategory, number>();
  for (const cat of PROJECT_COST_CATEGORIES) {
    plannedMap.set(cat, 0);
  }
  let plannedBudgetTotal = 0;
  for (const bi of budgetItems) {
    const pAmt = Number(bi.planned_total || 0);
    plannedBudgetTotal += pAmt;
    const cat = PROJECT_COST_CATEGORIES.includes(bi.cost_category)
      ? bi.cost_category
      : 'Misc / Contingency';
    plannedMap.set(cat, Number(((plannedMap.get(cat) || 0) + pAmt).toFixed(2)));
  }
  plannedBudgetTotal = Number(plannedBudgetTotal.toFixed(2));

  actualCost = Number(actualCost.toFixed(2));
  billableCost = Number(billableCost.toFixed(2));
  nonBillableCost = Number(nonBillableCost.toFixed(2));
  const budgetAmount = Number(row.budget_amount || 0);
  const contractValue = Number(row.contract_value || 0);
  const budgetRemaining = Number((budgetAmount - actualCost).toFixed(2));
  const budgetUtilizationPct =
    budgetAmount > 0 ? Number(((actualCost / budgetAmount) * 100).toFixed(1)) : 0;
  const grossMarginAmount = Number((contractValue - actualCost).toFixed(2));
  const grossMarginPct =
    contractValue > 0 ? Number(((grossMarginAmount / contractValue) * 100).toFixed(1)) : 0;

  return {
    ...(row as unknown as ProjectRecord),
    actual_cost: actualCost,
    billable_cost: billableCost,
    non_billable_cost: nonBillableCost,
    planned_budget_total: plannedBudgetTotal,
    entry_count: costs.length,
    budget_remaining: budgetRemaining,
    budget_utilization_pct: budgetUtilizationPct,
    gross_margin_amount: grossMarginAmount,
    gross_margin_pct: grossMarginPct,
    cost_breakdown: PROJECT_COST_CATEGORIES.map((category) => ({
      category,
      amount: breakdownMap.get(category) || 0,
    })),
    planned_vs_actual_breakdown: PROJECT_COST_CATEGORIES.map((category) => {
      const planned = plannedMap.get(category) || 0;
      const actual = breakdownMap.get(category) || 0;
      return {
        category,
        planned,
        actual,
        variance: Number((planned - actual).toFixed(2)),
        utilization_pct: planned > 0 ? Number(((actual / planned) * 100).toFixed(1)) : 0,
      };
    }),
    ...(includeCosts ? { costs, budget_items: budgetItems } : {}),
  };
}

function computeTicketOverdue(status: string, slaCutoffAt: string): boolean {
  if (status === 'Completed' || status === 'Closed') return false;
  return new Date(slaCutoffAt).getTime() < Date.now();
}

function defaultCutoffFromPriority(priority: string): string {
  const hours =
    priority === 'Critical' ? 2 : priority === 'High' ? 4 : priority === 'Medium' ? 8 : 24;
  return new Date(Date.now() + hours * 3600_000).toISOString();
}

function hydrateJobcard(row: Record<string, unknown> | undefined) {
  if (!row) return null;
  let checklist: JobcardChecklistItem[] = [];
  let photos: JobcardPhotoItem[] = [];
  try {
    checklist = JSON.parse(String(row.checklist_json || '[]'));
  } catch {
    checklist = [];
  }
  try {
    photos = JSON.parse(String(row.photos_json || '[]'));
  } catch {
    photos = [];
  }
  const parts = db
    .prepare(
      `SELECT jp.*, si.sku, si.name as item_name, si.unit
       FROM jobcard_parts jp
       JOIN stock_items si ON si.id = jp.stock_item_id
       WHERE jp.jobcard_id = ?
       ORDER BY jp.id ASC`,
    )
    .all(Number(row.id));

  const { checklist_json: _c, photos_json: _p, ...rest } = row;
  return { ...rest, checklist, photos, parts };
}

function getNextTicketCode(): string {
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

function getTicketThreadHeaders(ticketId: number): {
  inReplyTo?: string;
  references: string[];
} {
  const ticketRow = db
    .prepare('SELECT external_message_id FROM tickets WHERE id = ?')
    .get(ticketId) as { external_message_id?: string | null } | undefined;
  const msgRows = db
    .prepare(
      `SELECT message_id_header FROM ticket_messages
       WHERE ticket_id = ? AND message_id_header != ''
       ORDER BY id ASC`,
    )
    .all(ticketId) as Array<{ message_id_header: string }>;

  const refs = Array.from(
    new Set(
      [
        ticketRow?.external_message_id || '',
        ...msgRows.map((m) => m.message_id_header),
      ].filter(Boolean),
    ),
  );
  const inReplyTo = refs.length > 0 ? refs[refs.length - 1] : undefined;
  return { inReplyTo, references: refs };
}

function hydrateTicketMessage(row: Record<string, unknown>): TicketMessageRecord {
  let attachments: TicketMessageAttachment[] = [];
  try {
    attachments = JSON.parse(String(row.attachments_json || '[]'));
  } catch {
    attachments = [];
  }
  const resolvedDirection =
    row.direction === 'internal_note' || Number(row.is_internal || 0) === 1
      ? 'internal_note'
      : row.direction === 'inbound'
        ? 'inbound'
        : 'outbound';
  return {
    id: Number(row.id),
    ticket_id: Number(row.ticket_id),
    direction: resolvedDirection,
    is_internal: Number(row.is_internal || 0),
    sender_email: String(row.sender_email || ''),
    sender_name: String(row.sender_name || ''),
    subject: String(row.subject || ''),
    body_text: String(row.body_text || ''),
    stripped_reply_text: String(row.stripped_reply_text || row.body_text || ''),
    message_id_header: String(row.message_id_header || ''),
    in_reply_to_header: String(row.in_reply_to_header || ''),
    attachments,
    created_at: String(row.created_at || ''),
  };
}

export function createApiRouter(): Router {
  const router = express.Router();

  // Healthcheck for web & mobile clients
  router.get('/health', (_req, res) => {
    res.json({ ok: true, service: 'codexict-crm', timestamp: new Date().toISOString() });
  });

  const authLoginLimiter = createRateLimiter({
    keyPrefix: 'auth_login',
    windowMs: 15 * 60 * 1000,
    max: 15,
    message: 'Too many sign-in attempts from this network. Please wait before trying again.',
  });
  const authAccountLimiter = createRateLimiter({
    keyPrefix: 'auth_register',
    windowMs: 60 * 60 * 1000,
    max: 10,
    message: 'Too many account creation requests. Please try again later.',
  });
  const authGoogleLimiter = createRateLimiter({
    keyPrefix: 'auth_google',
    windowMs: 15 * 60 * 1000,
    max: 25,
  });
  const webhookLimiter = createRateLimiter({
    keyPrefix: 'webhook',
    windowMs: 60 * 1000,
    max: 90,
    message: 'Webhook rate limit exceeded.',
  });

  // ── Auth ───────────────────────────────────────────────────────────────────
  router.post('/auth/login', authLoginLimiter, (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    if (!email || !password) {
      res.status(400).json({ error: 'Email and password are required.' });
      return;
    }
    const row = db
      .prepare('SELECT * FROM users WHERE LOWER(email) = ? AND active = 1')
      .get(email) as (UserAccount & { password_hash: string }) | undefined;

    if (row) {
      const lockStatus = getUserLockoutStatus(row.id);
      if (lockStatus.locked) {
        res.status(423).json({
          error: `Account temporarily locked due to repeated failed sign-in attempts. Try again in ${lockStatus.remainingMinutes} minute${lockStatus.remainingMinutes === 1 ? '' : 's'} or ask an Administrator to unlock your account.`,
          locked_until: lockStatus.lockedUntil,
        });
        return;
      }
    }

    if (!row || !verifyPassword(password, row.password_hash)) {
      if (row) {
        const result = recordFailedLogin({
          userId: row.id,
          email: row.email,
          name: row.name,
          req,
        });
        if (result.locked) {
          res.status(423).json({
            error: `Too many failed attempts (${LOGIN_MAX_FAILED_ATTEMPTS}). Account locked for 15 minutes.`,
            locked_until: result.lockedUntil,
          });
          return;
        }
      }
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    clearFailedLogins(row.id);

    if (isAutoAdminEmail(row.email) && (row.role !== 'Admin' || row.client_id !== null)) {
      db.prepare(
        `UPDATE users SET role = 'Admin', client_id = NULL, active = 1 WHERE id = ?`,
      ).run(row.id);
      row.role = 'Admin';
      row.client_id = null;
    }

    const { password_hash: _ph, failed_login_attempts: _fa, locked_until: _lu, ...user } = row;
    logAuditEvent({
      actor: user,
      action: 'AUTH_LOGIN_SUCCESS',
      entityType: 'user',
      entityId: user.id,
      entityLabel: user.email,
      summary: `${user.name} (${user.role}) signed in.`,
      req,
    });
    const token = signToken(user);
    setSessionCookie(req, res, token);
    res.json({ token, user });
  });

  router.post('/auth/demo-session', (_req, res) => {
    res.status(403).json({
      error: 'Direct demo login has been disabled. Please sign in with your account credentials or Google.',
    });
  });

  router.post('/auth/register', authAccountLimiter, (req, res) => {
    const name = String(req.body?.name || '').trim();
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const companyNameInput = String(req.body?.company_name || '').trim();
    const phone = String(req.body?.phone || '').trim();

    if (!name || name.length < 2) {
      res.status(400).json({ error: 'Full name (at least 2 characters) is required.' });
      return;
    }
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      res.status(400).json({ error: 'A valid email address is required.' });
      return;
    }
    if (!password || password.length < 8) {
      res.status(400).json({ error: 'Password must be at least 8 characters long.' });
      return;
    }

    if (isAutoAdminEmail(email)) {
      res.status(403).json({
        error: 'This email is reserved as a primary Administrator account. Please sign in with Google or your Admin password.',
      });
      return;
    }

    const existing = db
      .prepare('SELECT id FROM users WHERE LOWER(email) = ?')
      .get(email) as { id: number } | undefined;
    if (existing) {
      res.status(409).json({ error: `An account with email ${email} already exists.` });
      return;
    }

    const now = new Date().toISOString();
    const passwordHash = hashPassword(password);

    const createdUser = runInTransaction(() => {
      let clientId: number | null = null;
      const matchedClient = db
        .prepare('SELECT id FROM clients WHERE LOWER(email) = ? LIMIT 1')
        .get(email) as { id: number } | undefined;

      if (matchedClient) {
        clientId = matchedClient.id;
      } else {
        const clientCode = getNextSequentialCode('clients', 'client_code', 'CL-', 1001);
        const clientDisplayName = companyNameInput || name;
        const clientType = companyNameInput ? 'Corporate' : 'Individual';
        const insClient = db
          .prepare(
            `INSERT INTO clients (client_code, type, name, contact_person, email, phone, tax_id, billing_address, payment_terms, notes, created_at)
             VALUES (?, ?, ?, ?, ?, ?, '', 'Self-registered via portal', 'Net 15', 'Registered via Client Sign Up', ?)`,
          )
          .run(clientCode, clientType, clientDisplayName, name, email, phone || 'Pending', now);
        clientId = Number(insClient.lastInsertRowid);
        db.prepare(
          `INSERT INTO sites (client_id, name, branch_code, address, city, site_contact, site_phone, access_notes, created_at)
           VALUES (?, 'Primary Site', 'MAIN', 'Pending address update', 'Nairobi', ?, ?, 'Created on client sign up', ?)`,
        ).run(clientId, name, phone || '', now);
      }

      const insUser = db
        .prepare(
          `INSERT INTO users (name, email, password_hash, role, phone, specialty, avatar_url, client_id, auth_provider, active, created_at)
           VALUES (?, ?, ?, 'Client', ?, 'Client Portal User', NULL, ?, 'local', 1, ?)`,
        )
        .run(name, email, passwordHash, phone, clientId, now);

      return db
        .prepare(
          `SELECT id, name, email, role, phone, specialty, avatar_url, client_id, auth_provider, firebase_uid, active, created_at
           FROM users WHERE id = ?`,
        )
        .get(Number(insUser.lastInsertRowid)) as unknown as UserAccount;
    });

    broadcastEvent('users:updated', { userId: createdUser.id });
    const token = signToken(createdUser);
    setSessionCookie(req, res, token);
    res.status(201).json({ token, user: createdUser });
  });

  router.post('/auth/setup-admin', authAccountLimiter, (req, res) => {
    const totalUsers = (db.prepare('SELECT COUNT(*) as cnt FROM users').get() as { cnt: number }).cnt;
    if (totalUsers > 0) {
      res.status(403).json({
        error: 'Initial admin setup is locked because at least one system user already exists.',
      });
      return;
    }

    const name = String(req.body?.name || '').trim();
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');

    if (!name || !email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      res.status(400).json({ error: 'Valid administrator name and email are required.' });
      return;
    }
    if (!password || password.length < 8) {
      res.status(400).json({ error: 'Administrator password must be at least 8 characters.' });
      return;
    }

    const now = new Date().toISOString();
    const ins = db
      .prepare(
        `INSERT INTO users (name, email, password_hash, role, phone, specialty, avatar_url, client_id, auth_provider, active, created_at)
         VALUES (?, ?, ?, 'Admin', '', 'System Administrator', NULL, NULL, 'local', 1, ?)`,
      )
      .run(name, email, hashPassword(password), now);

    const createdUser = db
      .prepare(
        `SELECT id, name, email, role, phone, specialty, avatar_url, client_id, auth_provider, firebase_uid, active, created_at
         FROM users WHERE id = ?`,
      )
      .get(Number(ins.lastInsertRowid)) as unknown as UserAccount;

    const token = signToken(createdUser);
    setSessionCookie(req, res, token);
    res.status(201).json({ token, user: createdUser });
  });

  router.get('/auth/config', (_req, res) => {
    const settings = getAppSettings();
    const fb = getFirebaseRuntimeStatus();
    const userCount = (db.prepare('SELECT COUNT(*) as cnt FROM users').get() as { cnt: number }).cnt;
    res.json({
      google_auth_enabled: settings.google_auth_enabled && fb.firebase_configured,
      firebase_configured: fb.firebase_configured,
      needs_admin_setup: userCount === 0,
      company_name: settings.company_name,
      support_portal_title: settings.support_portal_title,
      default_currency: settings.default_currency,
      default_tax_rate: settings.default_tax_rate,
      default_sla_hours: settings.default_sla_hours,
      billing_profile: getPublicBillingProfile(settings),
      apdf_configured: getApdfConfigStatus().configured,
    });
  });

  router.get('/branding/logo', (_req, res) => {
    const settings = getAppSettings();
    const customKey = settings.invoice_logo_storage_key?.trim();
    const resolved =
      (customKey ? getInvoiceLogoFilePath(customKey) : null) ||
      resolveDefaultLogoFilePath();
    if (!resolved) {
      res.status(404).end();
      return;
    }
    res.setHeader('Content-Type', resolved.contentType);
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.sendFile(resolved.filePath);
  });

  router.post('/auth/firebase-google', authGoogleLimiter, async (req, res) => {
    const idToken = String(req.body?.idToken || '').trim();
    if (!idToken) {
      res.status(400).json({ error: 'Firebase ID token is required.' });
      return;
    }

    const settings = getAppSettings();
    if (!settings.google_auth_enabled) {
      res.status(403).json({ error: 'Google Sign-In is currently disabled in App Settings.' });
      return;
    }

    let verified;
    try {
      verified = await verifyFirebaseGoogleIdToken(idToken);
    } catch (err) {
      res.status(401).json({
        error: err instanceof Error ? err.message : 'Invalid Firebase Google token.',
      });
      return;
    }

    const autoAdmin = isAutoAdminEmail(verified.email);
    const existing = db
      .prepare(
        `SELECT id, name, email, role, phone, specialty, avatar_url, client_id, auth_provider, firebase_uid, active, created_at
         FROM users WHERE LOWER(email) = ? LIMIT 1`,
      )
      .get(verified.email) as UserAccount | undefined;

    if (existing) {
      if (!autoAdmin && existing.active !== 1) {
        res.status(403).json({ error: 'This user account has been deactivated by an administrator.' });
        return;
      }

      const nextProvider =
        existing.auth_provider === 'local' ? 'hybrid' : existing.auth_provider || 'google';
      if (autoAdmin) {
        db.prepare(
          `UPDATE users
           SET firebase_uid = ?,
               avatar_url = COALESCE(NULLIF(avatar_url, ''), ?),
               auth_provider = ?,
               role = 'Admin',
               active = 1,
               client_id = NULL,
               specialty = COALESCE(NULLIF(specialty, ''), 'System Administrator')
           WHERE id = ?`,
        ).run(verified.uid, verified.picture, nextProvider, existing.id);
      } else {
        db.prepare(
          `UPDATE users
           SET firebase_uid = ?,
               avatar_url = COALESCE(NULLIF(avatar_url, ''), ?),
               auth_provider = ?
           WHERE id = ?`,
        ).run(verified.uid, verified.picture, nextProvider, existing.id);
      }

      const updatedUser = db
        .prepare(
          `SELECT id, name, email, role, phone, specialty, avatar_url, client_id, auth_provider, firebase_uid, active, created_at
           FROM users WHERE id = ?`,
        )
        .get(existing.id) as unknown as UserAccount;

      const token = signToken(updatedUser);
      setSessionCookie(req, res, token);
      res.json({ token, user: updatedUser });
      return;
    }

    if (!autoAdmin) {
      const allowedDomainsRaw = settings.google_allowed_domains.trim();
      if (allowedDomainsRaw) {
        const allowedList = allowedDomainsRaw
          .split(',')
          .map((d) => d.trim().toLowerCase().replace(/^@/, ''))
          .filter(Boolean);
        const emailDomain = verified.email.split('@')[1] || '';
        if (allowedList.length > 0 && !allowedList.includes(emailDomain)) {
          res.status(403).json({
            error: `Google domain '${emailDomain}' is not permitted by organization sign-in settings.`,
          });
          return;
        }
      }

      if (!settings.google_auto_create_users) {
        res.status(403).json({
          error: `No Codexict CRM account exists for ${verified.email}. Ask an Admin to create your system user in Settings.`,
        });
        return;
      }
    }

    const createdUser = runInTransaction(() => {
      const role: UserRole = autoAdmin ? 'Admin' : settings.google_auto_provision_role;
      let clientId: number | null = null;
      const now = new Date().toISOString();

      if (role === 'Client') {
        const matchedClient = db
          .prepare('SELECT id FROM clients WHERE LOWER(email) = ? LIMIT 1')
          .get(verified.email) as { id: number } | undefined;
        if (matchedClient) {
          clientId = matchedClient.id;
        } else {
          const clientCode = getNextSequentialCode('clients', 'client_code', 'CL-', 1001);
          const insClient = db
            .prepare(
              `INSERT INTO clients (client_code, type, name, contact_person, email, phone, tax_id, billing_address, payment_terms, notes, created_at)
               VALUES (?, 'Individual', ?, ?, ?, 'Pending', '', 'Registered via Google Sign-In', 'Net 15', 'Auto-created via Firebase Google Sign-In', ?)`,
            )
            .run(clientCode, verified.name, verified.name, verified.email, now);
          clientId = Number(insClient.lastInsertRowid);
          db.prepare(
            `INSERT INTO sites (client_id, name, branch_code, address, city, site_contact, site_phone, access_notes, created_at)
             VALUES (?, 'Primary Site', 'MAIN', 'Pending address update', 'Nairobi', ?, '', 'Created on Google Sign-In', ?)`,
          ).run(clientId, verified.name, now);
        }
      }

      const unreachablePass = hashPassword(crypto.randomBytes(32).toString('hex'));
      const insUser = db
        .prepare(
          `INSERT INTO users (name, email, password_hash, role, phone, specialty, avatar_url, client_id, auth_provider, firebase_uid, active, created_at)
           VALUES (?, ?, ?, ?, '', ?, ?, ?, 'google', ?, 1, ?)`,
        )
        .run(
          verified.name,
          verified.email,
          unreachablePass,
          role,
          role === 'Admin'
            ? 'System Administrator'
            : role === 'Client'
              ? 'Client Portal User'
              : 'Field Operations',
          verified.picture,
          clientId,
          verified.uid,
          now,
        );

      return db
        .prepare(
          `SELECT id, name, email, role, phone, specialty, avatar_url, client_id, auth_provider, firebase_uid, active, created_at
           FROM users WHERE id = ?`,
        )
        .get(Number(insUser.lastInsertRowid)) as unknown as UserAccount;
    });

    broadcastEvent('users:updated', { userId: createdUser.id });
    const token = signToken(createdUser);
    setSessionCookie(req, res, token);
    res.status(201).json({ token, user: createdUser });
  });

  router.post('/auth/logout', (req, res) => {
    clearSessionCookie(req, res);
    res.json({ ok: true });
  });

  router.get('/auth/me', requireAuth, (req: AuthenticatedRequest, res) => {
    const token = signToken(req.user!);
    setSessionCookie(req, res, token);
    res.json({ user: req.user, token });
  });

  router.get('/users/technicians', requireAuth, (_req, res) => {
    const rows = db
      .prepare(
        `SELECT id, name, email, role, phone, specialty, avatar_url, client_id, active, created_at
         FROM users WHERE role IN ('Technician', 'Dispatcher', 'Admin') AND active = 1 ORDER BY role DESC, name ASC`,
      )
      .all();
    res.json({ items: rows });
  });

  // ── Payment Webhook (Gateway Callback, verified via HMAC) ──────────────────
  router.post('/payments/webhook', webhookLimiter, (req, res) => {
    const rawBody = (req as Request & { rawBody?: string }).rawBody || JSON.stringify(req.body || {});
    const signature = String(
      req.headers['x-paystack-signature'] || req.headers['x-webhook-signature'] || '',
    );
    if (!verifyPaymentWebhookSignature(rawBody, signature)) {
      res.status(401).json({ error: 'Invalid webhook signature.' });
      return;
    }

    const invoiceId = Number(req.body?.invoiceId);
    const amount = Number(req.body?.amount);
    const reference = String(req.body?.reference || `WH-${Date.now()}`);
    const method = (req.body?.method || 'Card Gateway') as
      | 'Bank Transfer'
      | 'Mobile Money'
      | 'Card Gateway'
      | 'Cash';

    if (!invoiceId || !Number.isFinite(amount) || amount <= 0) {
      res.status(400).json({ error: 'Valid invoiceId and positive amount are required.' });
      return;
    }

    try {
      const result = recordPaymentAndUpdateInvoice({
        invoiceId,
        amount,
        method,
        reference,
        notes: 'Automated payment gateway webhook settlement',
        recordedBy: 'Payment Gateway Webhook',
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Webhook failed' });
    }
  });

  // ── Paystack Webhook (HMAC-SHA512 raw-body signature verified) ─────────────
  router.post('/payments/paystack/webhook', webhookLimiter, async (req, res) => {
    const rawBody = (req as Request & { rawBody?: string }).rawBody || '';
    const signature = String(req.headers['x-paystack-signature'] || '');
    try {
      const result = await handlePaystackWebhookEvent(rawBody, signature);
      res.status(200).json(result);
    } catch (err) {
      const statusCode =
        err instanceof Error && typeof (err as Error & { statusCode?: number }).statusCode === 'number'
          ? (err as Error & { statusCode?: number }).statusCode!
          : 400;
      res.status(statusCode).json({
        error: err instanceof Error ? err.message : 'Paystack webhook error',
      });
    }
  });

  // ── Inbound Helpdesk Email Webhook (helpdesk@codexict.co.ke) ─────────────
  const handleInboundEmailWebhook = async (req: Request, res: Response) => {
    const providedSecret = String(
      req.headers['x-inbound-secret'] ||
        req.headers['x-webhook-secret'] ||
        req.headers['x-postmark-secret'] ||
        (req.headers.authorization?.startsWith('Bearer ')
          ? req.headers.authorization.slice(7)
          : '') ||
        '',
    );
    if (!verifyInboundWebhookSecret(providedSecret)) {
      res.status(401).json({ error: 'Invalid inbound email webhook secret.' });
      return;
    }

    const normalized = normalizeInboundWebhookPayload((req.body || {}) as Record<string, unknown>);
    if (!normalized.from || (!normalized.subject && !normalized.bodyText)) {
      res.status(400).json({ error: 'Sender email (from) and subject or body are required.' });
      return;
    }

    try {
      const record = await processInboundEmail(normalized);
      res.status(201).json({ ok: true, item: record });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Inbound email failed' });
    }
  };

  router.post('/webhooks/inbound-email', webhookLimiter, handleInboundEmailWebhook);
  router.post('/inbound-email/webhook', webhookLimiter, handleInboundEmailWebhook);

  // ── Resend Receiving Inbound Webhook (Svix raw-body signature verified) ──
  router.post('/webhooks/resend-inbound', webhookLimiter, async (req, res) => {
    const rawBody = (req as Request & { rawBody?: string }).rawBody || '';
    const svixId = String(req.headers['svix-id'] || '');
    const svixTimestamp = String(req.headers['svix-timestamp'] || '');
    const svixSignature = String(req.headers['svix-signature'] || '');

    try {
      const result = await processResendWebhookEvent(rawBody, {
        id: svixId,
        timestamp: svixTimestamp,
        signature: svixSignature,
      });
      if (result.ignored) {
        res.json({ ok: true, ignored: true, eventType: result.eventType });
        return;
      }
      res.status(201).json({ ok: true, item: result.item });
    } catch (err) {
      const statusCode =
        err instanceof Error && typeof (err as Error & { statusCode?: number }).statusCode === 'number'
          ? (err as Error & { statusCode?: number }).statusCode!
          : 500;
      res.status(statusCode).json({
        error: err instanceof Error ? err.message : 'Resend inbound webhook failed',
      });
    }
  });

  // All routes below require valid Bearer authentication
  router.use(requireAuth);

  // Global automatic audit trail for state-changing authenticated mutations
  const AUTO_AUDIT_PREFIXES = new Set([
    'invoices',
    'quotes',
    'payments',
    'tickets',
    'jobcards',
    'projects',
    'expenses',
    'clients',
    'sites',
    'assets',
    'amc',
    'stock',
    'users',
    'settings',
    'email-templates',
    'campaigns',
  ]);
  const SKIP_AUTO_AUDIT_PATHS = new Set([
    '/team/messages',
    '/team/mentions/mark-read',
    '/auth/logout',
  ]);
  router.use((req: AuthenticatedRequest, res, next) => {
    const method = req.method.toUpperCase();
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
      next();
      return;
    }
    const cleanPath = req.path.split('?')[0];
    if (SKIP_AUTO_AUDIT_PATHS.has(cleanPath)) {
      next();
      return;
    }
    const segs = cleanPath.split('/').filter(Boolean);
    const rootEntity = segs[0] || '';
    if (!AUTO_AUDIT_PREFIXES.has(rootEntity)) {
      next();
      return;
    }
    res.on('finish', () => {
      if (res.statusCode >= 400 || res.locals?.auditLogged) return;
      if (!req.user) return;
      const numericId = segs.find((s) => /^\d+$/.test(s)) || null;
      const actionVerb =
        method === 'POST'
          ? 'CREATE'
          : method === 'DELETE'
            ? 'DELETE'
            : 'UPDATE';
      logAuditEvent({
        actor: req.user,
        action: `${rootEntity.replace(/-/g, '_').toUpperCase()}_${actionVerb}`,
        entityType: rootEntity,
        entityId: numericId,
        entityLabel: cleanPath,
        summary: `${method} ${cleanPath} completed (${res.statusCode}).`,
        metadata: req.body && typeof req.body === 'object' ? req.body : {},
        req,
      });
    });
    next();
  });

  // Register modular procurement, audit, serial, RMA, and team chat routes
  registerOperationsRoutes(router);

  // ── Admin: System Users Management ─────────────────────────────────────────
  router.get('/users', requireRoles('Admin'), (_req, res) => {
    const rows = db
      .prepare(
        `SELECT u.id, u.name, u.email, u.role, u.phone, u.specialty, u.avatar_url, u.client_id,
                c.name as client_name, u.auth_provider, u.firebase_uid, u.active,
                u.failed_login_attempts, u.locked_until, u.created_at
         FROM users u
         LEFT JOIN clients c ON c.id = u.client_id
         ORDER BY u.id DESC`,
      )
      .all();
    res.json({ items: rows });
  });

  router.post('/users', requireRoles('Admin'), (req, res) => {
    const name = String(req.body?.name || '').trim();
    const email = String(req.body?.email || '').trim().toLowerCase();
    const requestedRole = String(req.body?.role || 'Technician') as UserRole;
    const role: UserRole = isAutoAdminEmail(email) ? 'Admin' : requestedRole;
    const phone = String(req.body?.phone || '').trim();
    const specialty = String(req.body?.specialty || '').trim();
    const password = String(req.body?.password || '');
    const authMode = req.body?.auth_provider === 'google' ? 'google' : password ? 'local' : 'google';
    const parsedClientId =
      role === 'Client' && req.body?.client_id !== undefined && req.body?.client_id !== null && String(req.body.client_id).trim() !== ''
        ? Number(req.body.client_id)
        : null;
    const rawClientId =
      parsedClientId !== null && Number.isInteger(parsedClientId) && parsedClientId > 0
        ? parsedClientId
        : null;

    if (!name || !email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      res.status(400).json({ error: 'Valid full name and email address are required.' });
      return;
    }
    const allowedRoles: UserRole[] = ['Admin', 'Dispatcher', 'Technician', 'Client'];
    if (!allowedRoles.includes(role)) {
      res.status(400).json({ error: 'Role must be Admin, Dispatcher, Technician, or Client.' });
      return;
    }
    if (password && password.length < 8) {
      res.status(400).json({ error: 'Password must be at least 8 characters when specified.' });
      return;
    }

    const existingEmail = db
      .prepare('SELECT id FROM users WHERE LOWER(email) = ?')
      .get(email) as { id: number } | undefined;
    if (existingEmail) {
      res.status(409).json({ error: `A system user with email ${email} already exists.` });
      return;
    }

    if (role === 'Client' && rawClientId) {
      const cl = db.prepare('SELECT id FROM clients WHERE id = ?').get(rawClientId);
      if (!cl) {
        res.status(404).json({ error: 'Selected client account was not found.' });
        return;
      }
    }

    const now = new Date().toISOString();
    const passwordHash = password
      ? hashPassword(password)
      : hashPassword(crypto.randomBytes(32).toString('hex'));

    try {
      const createdUser = runInTransaction(() => {
        let resolvedClientId = role === 'Client' ? rawClientId : null;
        if (role === 'Client' && !resolvedClientId) {
          const matchedClient = db
            .prepare('SELECT id FROM clients WHERE LOWER(email) = ? LIMIT 1')
            .get(email) as { id: number } | undefined;
          if (matchedClient) {
            resolvedClientId = matchedClient.id;
          } else {
            const clientCode = getNextSequentialCode('clients', 'client_code', 'CL-', 1001);
            const insClient = db
              .prepare(
                `INSERT INTO clients (client_code, type, name, contact_person, email, phone, tax_id, billing_address, payment_terms, notes, created_at)
                 VALUES (?, 'Individual', ?, ?, ?, ?, '', 'Created from System User setup', 'Net 15', '', ?)`,
              )
              .run(clientCode, name, name, email, phone || 'Pending', now);
            resolvedClientId = Number(insClient.lastInsertRowid);
            db.prepare(
              `INSERT INTO sites (client_id, name, branch_code, address, city, site_contact, site_phone, access_notes, created_at)
               VALUES (?, 'Primary Site', 'MAIN', 'Pending verification', 'Nairobi', ?, ?, '', ?)`,
            ).run(resolvedClientId, name, phone || '', now);
          }
        }

        const ins = db
          .prepare(
            `INSERT INTO users (name, email, password_hash, role, phone, specialty, avatar_url, client_id, auth_provider, firebase_uid, active, created_at)
             VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, NULL, 1, ?)`,
          )
          .run(
            name,
            email,
            passwordHash,
            role,
            phone,
            specialty || (role === 'Client' ? 'Client Portal User' : `${role} Staff`),
            resolvedClientId,
            authMode,
            now,
          );

        return db
          .prepare(
            `SELECT u.id, u.name, u.email, u.role, u.phone, u.specialty, u.avatar_url, u.client_id,
                    c.name as client_name, u.auth_provider, u.firebase_uid, u.active, u.created_at
             FROM users u LEFT JOIN clients c ON c.id = u.client_id
             WHERE u.id = ?`,
          )
          .get(Number(ins.lastInsertRowid)) as unknown as UserAccount;
      });

      broadcastEvent('users:updated', { userId: createdUser.id });
      res.status(201).json({ item: createdUser });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to create system user.';
      if (msg.includes('UNIQUE constraint failed')) {
        res.status(409).json({ error: `A conflicting user or client record already exists (${email}).` });
        return;
      }
      console.error('Error creating system user:', err);
      res.status(500).json({ error: msg });
    }
  });

  router.patch('/users/:id', requireRoles('Admin'), (req: AuthenticatedRequest, res) => {
    const id = Number(req.params.id);
    const existing = db
      .prepare('SELECT * FROM users WHERE id = ?')
      .get(id) as (UserAccount & { password_hash: string }) | undefined;

    if (!existing) {
      res.status(404).json({ error: 'System user not found.' });
      return;
    }

    const { name, role, phone, specialty, client_id, active, password, unlock } = req.body || {};
    const nextRole = (role || existing.role) as UserRole;
    if (!(['Admin', 'Dispatcher', 'Technician', 'Client'] as UserRole[]).includes(nextRole)) {
      res.status(400).json({ error: 'Invalid role specified.' });
      return;
    }

    const nextActive = active !== undefined ? (active ? 1 : 0) : existing.active;
    if (isAutoAdminEmail(existing.email) && (nextActive === 0 || nextRole !== 'Admin')) {
      res.status(400).json({
        error: `Automatic Admin account (${existing.email}) cannot be deactivated or demoted.`,
      });
      return;
    }
    if (req.user!.id === id && (nextActive === 0 || nextRole !== 'Admin')) {
      res.status(400).json({ error: 'You cannot deactivate or demote your own Admin account.' });
      return;
    }

    if (password !== undefined && String(password).length > 0 && String(password).length < 8) {
      res.status(400).json({ error: 'Password must be at least 8 characters.' });
      return;
    }

    const nextPasswordHash =
      password && String(password).length >= 8
        ? hashPassword(String(password))
        : existing.password_hash;
    const nextProvider =
      password && String(password).length >= 8 && existing.auth_provider === 'google'
        ? 'hybrid'
        : existing.auth_provider || 'local';
    const nextClientId =
      nextRole === 'Client'
        ? client_id !== undefined
          ? client_id
            ? Number(client_id)
            : existing.client_id
          : existing.client_id
        : null;

    db.prepare(
      `UPDATE users
       SET name = ?, role = ?, phone = ?, specialty = ?, client_id = ?, active = ?, password_hash = ?, auth_provider = ?
       WHERE id = ?`,
    ).run(
      name !== undefined ? String(name).trim() || existing.name : existing.name,
      nextRole,
      phone !== undefined ? String(phone).trim() : existing.phone,
      specialty !== undefined ? String(specialty).trim() : existing.specialty,
      nextClientId,
      nextActive,
      nextPasswordHash,
      nextProvider,
      id,
    );

    if (unlock === true) {
      clearFailedLogins(id);
    }

    const updated = db
      .prepare(
        `SELECT u.id, u.name, u.email, u.role, u.phone, u.specialty, u.avatar_url, u.client_id,
                c.name as client_name, u.auth_provider, u.firebase_uid, u.active,
                u.failed_login_attempts, u.locked_until, u.created_at
         FROM users u LEFT JOIN clients c ON c.id = u.client_id
         WHERE u.id = ?`,
      )
      .get(id) as unknown as UserAccount;

    res.locals.auditLogged = true;
    logAuditEvent({
      actor: req.user,
      action: unlock === true ? 'USER_ACCOUNT_UNLOCKED' : 'USER_UPDATED',
      entityType: 'user',
      entityId: id,
      entityLabel: existing.email,
      summary:
        unlock === true
          ? `Unlocked account ${existing.email}.`
          : `Updated ${existing.email}: role ${existing.role} -> ${nextRole}, active ${existing.active} -> ${nextActive}${password ? ' (password reset)' : ''}.`,
      metadata: {
        previous_role: existing.role,
        next_role: nextRole,
        previous_active: existing.active,
        next_active: nextActive,
        password_reset: Boolean(password),
        unlocked: unlock === true,
      },
      req,
    });

    broadcastEvent('users:updated', { userId: id });
    res.json({ item: updated });
  });

  // ── Admin: App Settings, Firebase & Resend Inbound Configuration ───────────
  router.get('/settings', requireRoles('Admin'), (_req, res) => {
    const settings = getAppSettings();
    const fb = getFirebaseRuntimeStatus();
    const inbound = getInboundEmailConfigStatus();
    const paystack = getPaystackConfigStatus();
    const apdf = getApdfConfigStatus();
    res.json({
      settings,
      billing_profile: getPublicBillingProfile(settings),
      status: {
        firebase_configured: fb.firebase_configured,
        firebase_project_id: fb.firebase_project_id,
        firebase_auth_domain: fb.firebase_auth_domain,
        resend_api_configured: inbound.resend_api_configured,
        resend_webhook_configured: inbound.resend_webhook_configured,
        resend_webhook_url: inbound.resend_webhook_url,
        paystack_configured: paystack.configured,
        paystack_mode: paystack.mode,
        paystack_webhook_url: paystack.webhook_url,
        apdf_configured: apdf.configured,
      },
    });
  });

  // ── Super Admin: External Services & Vendor Registry ─────────────────────
  router.get('/settings/external-services', requireSuperAdmin, (_req, res) => {
    const fb = getFirebaseRuntimeStatus();
    const inbound = getInboundEmailConfigStatus();
    const paystack = getPaystackConfigStatus();
    const apdf = getApdfConfigStatus();
    const settings = getAppSettings();

    const items = [
      {
        id: 'firebase',
        provider: 'Firebase Authentication',
        service_name: 'Authentication & Google Login',
        category: 'Identity & Access',
        configured: fb.firebase_configured,
        status_label: fb.firebase_configured ? 'Connected' : 'Not Provisioned',
        detail: fb.firebase_configured
          ? `Project: ${fb.firebase_project_id} · Auth Domain: ${fb.firebase_auth_domain}`
          : 'Google Sign-In provider is not yet provisioned.',
        env_keys: ['firebase-applet-config.json'],
        config_tab: 'firebase',
      },
      {
        id: 'resend',
        provider: 'Resend',
        service_name: 'Email Delivery & Inbound Threading',
        category: 'Messaging & Email',
        configured: inbound.resend_api_configured,
        status_label: inbound.resend_api_configured
          ? inbound.resend_webhook_configured
            ? 'Connected (API + Webhook)'
            : 'API Connected (Webhook Missing)'
          : 'Not Configured',
        detail: `Senders: ${settings.helpdesk_email}, ${settings.billing_from_email}, ${settings.notifications_from_email} · Webhook: ${inbound.resend_webhook_url}`,
        env_keys: ['RESEND_API_KEY', 'RESEND_WEBHOOK_SECRET'],
        config_tab: 'resend',
      },
      {
        id: 'paystack',
        provider: 'Paystack',
        service_name: 'Online Payments (M-Pesa, Card & Bank)',
        category: 'Billing & Checkout',
        configured: paystack.configured,
        status_label: paystack.configured
          ? paystack.mode === 'live'
            ? 'Live Mode'
            : 'Test Mode'
          : 'Not Configured',
        detail: `Currency: ${settings.default_currency} · Webhook: ${paystack.webhook_url}`,
        env_keys: ['PAYSTACK_SECRET_KEY'],
        config_tab: 'paystack',
      },
      {
        id: 'apdf',
        provider: 'aPDF.io',
        service_name: 'PDF Document Generation Engine',
        category: 'Documents & Billing',
        configured: apdf.configured,
        status_label: apdf.configured ? 'Connected' : 'HTML Fallback',
        detail: 'Generates downloadable PDF invoices, quotes, client statements, and signed jobcards.',
        env_keys: ['APDF_API_KEY'],
        config_tab: 'general',
      },
      {
        id: 'imap',
        provider: 'Direct IMAP Mailbox',
        service_name: 'Fallback Inbound Email Poller',
        category: 'Messaging & Email',
        configured: Boolean(inbound.imap_configured),
        status_label: inbound.imap_configured ? 'Active (30s poll)' : 'Not Configured',
        detail: 'Optional backup email-to-ticket intake when webhook delivery is unavailable.',
        env_keys: ['HELPDESK_IMAP_HOST', 'HELPDESK_IMAP_USER', 'HELPDESK_IMAP_PASS'],
        config_tab: 'resend',
      },
    ];

    res.json({ items });
  });

  router.patch('/settings', requireRoles('Admin'), (req: AuthenticatedRequest, res) => {
    const updated = updateAppSettings(req.body || {});
    const fb = getFirebaseRuntimeStatus();
    const inbound = getInboundEmailConfigStatus();
    const paystack = getPaystackConfigStatus();
    const apdf = getApdfConfigStatus();
    res.locals.auditLogged = true;
    logAuditEvent({
      actor: req.user,
      action: 'APP_SETTINGS_UPDATED',
      entityType: 'settings',
      entityId: 'app_settings',
      entityLabel: 'Workspace Settings',
      summary: `Updated app settings fields: ${Object.keys(req.body || {}).join(', ') || 'none'}.`,
      metadata: { updated_keys: Object.keys(req.body || {}), changes: req.body || {} },
      req,
    });
    broadcastEvent('settings:updated', { updated_at: updated.updated_at });
    res.json({
      settings: updated,
      billing_profile: getPublicBillingProfile(updated),
      status: {
        firebase_configured: fb.firebase_configured,
        firebase_project_id: fb.firebase_project_id,
        firebase_auth_domain: fb.firebase_auth_domain,
        resend_api_configured: inbound.resend_api_configured,
        resend_webhook_configured: inbound.resend_webhook_configured,
        resend_webhook_url: inbound.resend_webhook_url,
        paystack_configured: paystack.configured,
        paystack_mode: paystack.mode,
        paystack_webhook_url: paystack.webhook_url,
        apdf_configured: apdf.configured,
      },
    });
  });

  router.post('/settings/logo', requireRoles('Admin'), (req, res) => {
    try {
      const dataUrl = String(req.body?.data || req.body?.dataUrl || '');
      const filename = req.body?.filename ? String(req.body.filename) : undefined;
      const contentType = req.body?.contentType ? String(req.body.contentType) : undefined;
      const current = getAppSettings();
      const saved = saveInvoiceLogoFile({ dataUrlOrBase64: dataUrl, filename, contentType });
      if (current.invoice_logo_storage_key) {
        removeInvoiceLogoFile(current.invoice_logo_storage_key);
      }
      const updated = updateAppSettings({ invoice_logo_storage_key: saved.storageKey });
      broadcastEvent('settings:updated', { updated_at: updated.updated_at });
      res.json({
        settings: updated,
        billing_profile: getPublicBillingProfile(updated),
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to upload invoice logo.',
      });
    }
  });

  router.delete('/settings/logo', requireRoles('Admin'), (_req, res) => {
    const current = getAppSettings();
    if (current.invoice_logo_storage_key) {
      removeInvoiceLogoFile(current.invoice_logo_storage_key);
    }
    const updated = updateAppSettings({ invoice_logo_storage_key: '' });
    broadcastEvent('settings:updated', { updated_at: updated.updated_at });
    res.json({
      settings: updated,
      billing_profile: getPublicBillingProfile(updated),
    });
  });

  router.post('/settings/test-resend', requireRoles('Admin'), async (req: AuthenticatedRequest, res) => {
    const recipientEmail = String(req.body?.recipient_email || req.user!.email)
      .trim()
      .toLowerCase();
    if (!recipientEmail || !recipientEmail.includes('@')) {
      res.status(400).json({ error: 'Valid recipient email is required.' });
      return;
    }
    const settings = getAppSettings();
    const replyToAddr = `support+TKT-TEST@${settings.resend_receiving_domain}`;
    const rendered = renderEmailTemplate('ticket_logged', {
      ticket_code: 'TKT-TEST',
      ticket_title: `${settings.support_portal_title} Resend Email Verification`,
      ticket_description: `This test confirms HTML outbound delivery from ${settings.resend_from_email} with Reply-To set to ${replyToAddr} for Resend inbound routing (${settings.helpdesk_email}).`,
      ticket_status: 'New',
      ticket_priority: 'Normal',
      ticket_category: 'Support',
      client_name: settings.company_name,
      contact_name: req.user!.name,
      site_name: 'Primary Operations',
      sla_cutoff: formatReadableDate(new Date(Date.now() + 4 * 3600_000).toISOString()),
      reply_to_email: replyToAddr,
      support_email: settings.helpdesk_email,
    });
    const result = await dispatchTicketNotification({
      ticketId: null,
      ticketCode: 'TKT-TEST',
      recipientEmail,
      recipientName: req.user!.name,
      eventType: 'RESEND_SETTINGS_TEST',
      subject: rendered.subject,
      bodyText: rendered.text,
      html: rendered.html,
      replyTo: replyToAddr,
    });
    res.json({ item: result });
  });

  router.post('/settings/test-sender', requireRoles('Admin'), async (req: AuthenticatedRequest, res) => {
    const channelRaw = String(req.body?.channel || 'helpdesk').trim().toLowerCase();
    const channel: 'helpdesk' | 'billing' | 'notifications' | null =
      channelRaw === 'helpdesk' || channelRaw === 'billing' || channelRaw === 'notifications'
        ? channelRaw
        : null;
    if (!channel) {
      res.status(400).json({ error: 'Channel must be helpdesk, billing, or notifications.' });
      return;
    }

    const recipientEmail = String(req.body?.recipient_email || req.user!.email)
      .trim()
      .toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipientEmail)) {
      res.status(400).json({ error: 'Valid recipient email is required.' });
      return;
    }

    const settings = getAppSettings();
    const fromAddress =
      channel === 'billing'
        ? getBillingFromAddress()
        : channel === 'notifications'
          ? getNotificationsFromAddress()
          : getSupportFromAddress();
    const channelLabel =
      channel === 'billing'
        ? 'Billing (Invoices & Quotes)'
        : channel === 'notifications'
          ? 'Notifications (Campaigns & Alerts)'
          : 'Helpdesk (Support Tickets)';
    const eventType =
      channel === 'billing'
        ? 'INVOICE_SENDER_TEST'
        : channel === 'notifications'
          ? 'NOTIFICATIONS_SENDER_TEST'
          : 'RESEND_SETTINGS_TEST';

    const replyToAddr =
      channel === 'helpdesk'
        ? `support+TKT-TEST@${settings.resend_receiving_domain}`
        : fromAddress;

    const subject = `[ISMP Sender Test] ${channelLabel}`;
    const bodyText = [
      `Hello ${req.user!.name},`,
      '',
      `This diagnostic email verifies outbound delivery for the ${channelLabel} sender channel.`,
      `Configured From: ${fromAddress}`,
      `Reply-To: ${replyToAddr}`,
      `Sent At: ${new Date().toISOString()}`,
    ].join('\n');

    const escapeBasic = (v: string) =>
      v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

    const html = `<!DOCTYPE html><html><body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1e293b;padding:24px;max-width:560px;margin:0 auto;">
      <h2 style="margin:0 0 10px 0;font-size:18px;color:#0f172a;">ISMP Sender Verification</h2>
      <p style="margin:0 0 14px 0;font-size:13px;">This diagnostic test confirms delivery for the <strong>${escapeBasic(channelLabel)}</strong> channel.</p>
      <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:12px 14px;font-size:12px;line-height:1.6;">
        <div><strong>From:</strong> ${escapeBasic(fromAddress)}</div>
        <div><strong>Reply-To:</strong> ${escapeBasic(replyToAddr)}</div>
        <div><strong>Recipient:</strong> ${escapeBasic(recipientEmail)}</div>
      </div>
    </body></html>`;

    const result = await dispatchTicketNotification({
      ticketId: null,
      recipientEmail,
      recipientName: req.user!.name,
      eventType,
      subject,
      bodyText,
      html,
      fromAddress,
      replyTo: replyToAddr,
    });

    res.json({ item: result, channel, from_address: fromAddress });
  });

  router.post(
    '/automation/run-checks',
    requireRoles('Admin', 'Dispatcher'),
    async (_req: AuthenticatedRequest, res) => {
      try {
        const summary = await runDailyAutomationChecks();
        res.json({ summary });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Automation check failed.',
        });
      }
    },
  );

  // ── Admin: HTML Email Templates ────────────────────────────────────────────
  router.get('/email-templates', requireRoles('Admin'), (_req, res) => {
    res.json({
      items: listEmailTemplates(),
      placeholders: EMAIL_TEMPLATE_PLACEHOLDERS,
    });
  });

  router.patch('/email-templates/:key', requireRoles('Admin'), (req: AuthenticatedRequest, res) => {
    const key = String(req.params.key || '') as EmailTemplateKey;
    if (!EMAIL_TEMPLATE_KEYS.includes(key)) {
      res.status(404).json({ error: 'Email template not found.' });
      return;
    }
    const { subject_template, html_template } = req.body || {};
    if (
      (subject_template !== undefined && !String(subject_template).trim()) ||
      (html_template !== undefined && !String(html_template).trim())
    ) {
      res.status(400).json({ error: 'Subject template and HTML body cannot be empty.' });
      return;
    }
    const updated = updateEmailTemplate(
      key,
      {
        subject_template:
          subject_template !== undefined ? String(subject_template) : undefined,
        html_template: html_template !== undefined ? String(html_template) : undefined,
      },
      req.user!.name,
    );
    res.json({ item: updated });
  });

  router.post('/email-templates/:key/reset', requireRoles('Admin'), (req: AuthenticatedRequest, res) => {
    const key = String(req.params.key || '') as EmailTemplateKey;
    if (!EMAIL_TEMPLATE_KEYS.includes(key)) {
      res.status(404).json({ error: 'Email template not found.' });
      return;
    }
    const resetItem = resetEmailTemplate(key, req.user!.name);
    res.json({ item: resetItem });
  });

  router.post(
    '/email-templates/:key/test',
    requireRoles('Admin'),
    async (req: AuthenticatedRequest, res) => {
      const key = String(req.params.key || '') as EmailTemplateKey;
      if (!EMAIL_TEMPLATE_KEYS.includes(key)) {
        res.status(404).json({ error: 'Email template not found.' });
        return;
      }
      const recipientEmail = String(req.body?.recipient_email || req.user!.email)
        .trim()
        .toLowerCase();
      if (!recipientEmail || !recipientEmail.includes('@')) {
        res.status(400).json({ error: 'Valid recipient email is required.' });
        return;
      }
      const settings = getAppSettings();
      const replyToAddr = `support+TKT-1042@${settings.resend_receiving_domain}`;
      const sampleVars = {
        ticket_code: 'TKT-1042',
        ticket_title: 'Core Router Fiber Uplink Intermittency',
        ticket_description:
          'Primary WAN interface on Floor 2 Rack B is reporting CRC errors and packet loss.',
        ticket_status:
          key === 'ticket_closed' ? 'Closed' : key === 'ticket_assigned' ? 'Assigned' : 'New',
        ticket_priority: 'High',
        ticket_category: 'Support',
        client_name: 'Commission for University Education',
        contact_name: req.user!.name,
        site_name: 'Red Hill Branch',
        assigned_tech_name: 'Grace Wanjiku',
        assigned_tech_email: req.user!.email,
        sla_cutoff: formatReadableDate(new Date(Date.now() + 4 * 3600_000).toISOString()),
        closed_at: formatReadableDate(new Date().toISOString()),
        work_summary:
          'Replaced degraded SFP transceiver on Core Switch Gi0/1 and verified zero packet loss over 30 minutes.',
        hours_logged: 2.5,
        reply_message:
          'Our engineer is on-site testing the SFP module now and will share final diagnostics shortly.',
        agent_name: req.user!.name,
        reply_to_email: replyToAddr,
        support_email: settings.helpdesk_email,
        campaign_title: 'Scheduled Fiber Maintenance & Network Upgrade',
        campaign_subject: `${settings.company_name}: Network Maintenance & Upgrade Notice`,
        campaign_body:
          'We are upgrading our core routing infrastructure this Saturday between 01:00 and 04:00 EAT to improve uptime and throughput.\n\nNo action is required on your end. Our NOC engineers will monitor all client links throughout the window.',
        cta_label: 'View Service Portal',
        cta_url: 'https://codexict.co.ke',
      };

      const customSubject =
        typeof req.body?.subject_template === 'string' && req.body.subject_template.trim()
          ? req.body.subject_template
          : null;
      const customHtml =
        typeof req.body?.html_template === 'string' && req.body.html_template.trim()
          ? req.body.html_template
          : null;

      const rendered =
        customSubject && customHtml
          ? renderTemplateStrings(customSubject, customHtml, sampleVars)
          : renderEmailTemplate(key, sampleVars);

      const result = await dispatchTicketNotification({
        ticketId: null,
        ticketCode: key === 'campaign' ? null : 'TKT-1042',
        recipientEmail,
        recipientName: req.user!.name,
        eventType: `TEMPLATE_TEST_${key.toUpperCase()}`,
        subject: rendered.subject,
        bodyText: rendered.text,
        html: rendered.html,
        ...(key === 'campaign'
          ? {
              fromAddress: getNotificationsFromAddress(),
              replyTo: getNotificationsFromAddress(),
            }
          : {
              fromAddress: getSupportFromAddress(),
              replyTo: replyToAddr,
            }),
      });
      res.json({ item: result });
    },
  );

  // ── Email Campaigns (Client Broadcasts) ────────────────────────────────────
  function hydrateCampaignRow(row: Record<string, unknown>): EmailCampaignRecord {
    let clientIds: number[] = [];
    try {
      const parsed = JSON.parse(String(row.recipient_client_ids_json || '[]'));
      if (Array.isArray(parsed)) {
        clientIds = parsed.map((v) => Number(v)).filter((n) => Number.isFinite(n) && n > 0);
      }
    } catch {
      clientIds = [];
    }
    const { recipient_client_ids_json: _rawIds, ...rest } = row;
    return {
      ...(rest as unknown as Omit<EmailCampaignRecord, 'recipient_client_ids'>),
      recipient_client_ids: clientIds,
    };
  }

  function resolveCampaignClients(
    audienceFilter: CampaignAudienceFilter,
    selectedClientIds: number[],
  ): Array<{ id: number; name: string; contact_person: string; email: string; type: string }> {
    const allClients = db
      .prepare('SELECT id, name, contact_person, email, type FROM clients ORDER BY name ASC')
      .all() as Array<{
      id: number;
      name: string;
      contact_person: string;
      email: string;
      type: string;
    }>;

    const selectedSet = new Set(selectedClientIds.map((id) => Number(id)));
    const filtered = allClients.filter((c) => {
      const email = String(c.email || '').trim().toLowerCase();
      if (!email || !email.includes('@')) return false;
      if (audienceFilter === 'Corporate') return c.type === 'Corporate';
      if (audienceFilter === 'Individual') return c.type === 'Individual';
      if (audienceFilter === 'selected') return selectedSet.has(c.id);
      return true;
    });

    const seenEmails = new Set<string>();
    const deduped: typeof filtered = [];
    for (const c of filtered) {
      const normalized = c.email.trim().toLowerCase();
      if (seenEmails.has(normalized)) continue;
      seenEmails.add(normalized);
      deduped.push({ ...c, email: normalized });
    }
    return deduped;
  }

  router.get('/campaigns', requireRoles('Admin', 'Dispatcher'), (_req, res) => {
    const rows = db
      .prepare('SELECT * FROM email_campaigns ORDER BY id DESC')
      .all() as Array<Record<string, unknown>>;
    const campaignTemplate = getEmailTemplate('campaign');
    res.json({
      items: rows.map(hydrateCampaignRow),
      template: campaignTemplate,
    });
  });

  router.get('/campaigns/:id', requireRoles('Admin', 'Dispatcher'), (req, res) => {
    const id = Number(req.params.id);
    const row = db.prepare('SELECT * FROM email_campaigns WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!row) {
      res.status(404).json({ error: 'Email campaign not found.' });
      return;
    }
    const recipients = db
      .prepare('SELECT * FROM email_campaign_recipients WHERE campaign_id = ? ORDER BY id ASC')
      .all(id) as unknown as EmailCampaignRecipientRecord[];
    res.json({
      item: {
        ...hydrateCampaignRow(row),
        recipients,
      },
    });
  });

  router.post('/campaigns/preview', requireRoles('Admin', 'Dispatcher'), (req, res) => {
    const body = req.body || {};
    const title = String(body.title || 'Client Announcement').trim();
    const subject = String(body.subject || title).trim();
    const bodyText = String(body.body_text || '').trim();
    const ctaLabel = String(body.cta_label || '').trim();
    const ctaUrl = String(body.cta_url || '').trim();
    const customHtml =
      typeof body.custom_html === 'string' && body.custom_html.trim()
        ? body.custom_html
        : null;
    const sampleClientId = body.sample_client_id ? Number(body.sample_client_id) : null;

    const sampleClient = sampleClientId
      ? (db
          .prepare('SELECT name, contact_person, email FROM clients WHERE id = ?')
          .get(sampleClientId) as
          | { name: string; contact_person: string; email: string }
          | undefined)
      : (db
          .prepare('SELECT name, contact_person, email FROM clients ORDER BY id ASC LIMIT 1')
          .get() as { name: string; contact_person: string; email: string } | undefined);

    const settings = getAppSettings();
    const tpl = getEmailTemplate('campaign');
    const rendered = renderTemplateStrings(
      subject || tpl.subject_template,
      customHtml || tpl.html_template,
      {
        campaign_title: title || 'Client Announcement',
        campaign_subject: subject || title || `${settings.company_name} Update`,
        campaign_body: bodyText || 'Your broadcast message preview will appear here.',
        cta_label: ctaLabel || 'Open Portal',
        cta_url: ctaUrl,
        client_name: sampleClient?.name || 'Valued Client Organization',
        contact_name: sampleClient?.contact_person || sampleClient?.name || 'Client Contact',
        support_email: settings.helpdesk_email,
      },
    );

    res.json(rendered);
  });

  router.post('/campaigns/send', requireRoles('Admin', 'Dispatcher'), async (req: AuthenticatedRequest, res) => {
    const body = req.body || {};
    const title = String(body.title || '').trim();
    const subject = String(body.subject || '').trim();
    const bodyText = String(body.body_text || '').trim();
    const ctaLabel = String(body.cta_label || '').trim();
    const ctaUrl = String(body.cta_url || '').trim();
    const customHtml =
      typeof body.custom_html === 'string' && body.custom_html.trim()
        ? body.custom_html
        : '';
    const audienceFilterRaw = String(body.audience_filter || 'all');
    const audienceFilter: CampaignAudienceFilter =
      audienceFilterRaw === 'Corporate' ||
      audienceFilterRaw === 'Individual' ||
      audienceFilterRaw === 'selected'
        ? audienceFilterRaw
        : 'all';
    const selectedClientIds = Array.isArray(body.client_ids)
      ? body.client_ids.map((n: unknown) => Number(n)).filter((n: number) => Number.isFinite(n) && n > 0)
      : [];

    if (!title || !subject || (!bodyText && !customHtml)) {
      res.status(400).json({ error: 'Campaign title, email subject, and message content are required.' });
      return;
    }

    const targets = resolveCampaignClients(audienceFilter, selectedClientIds);
    if (targets.length === 0) {
      res.status(400).json({ error: 'No client recipients with valid email addresses match the selected audience.' });
      return;
    }

    const settings = getAppSettings();
    const tpl = getEmailTemplate('campaign');
    const effectiveHtmlTpl = customHtml || tpl.html_template;
    const now = new Date().toISOString();

    const maxRow = db
      .prepare("SELECT campaign_code FROM email_campaigns WHERE campaign_code LIKE 'CMP-%'")
      .all() as Array<{ campaign_code: string }>;
    let maxNum = 1000;
    for (const r of maxRow) {
      const m = r.campaign_code.match(/^CMP-(\d+)$/i);
      if (m) {
        const n = Number(m[1]);
        if (n > maxNum) maxNum = n;
      }
    }
    const campaignCode = `CMP-${maxNum + 1}`;

    const insertCampaign = db
      .prepare(
        `INSERT INTO email_campaigns (
           campaign_code, title, subject, body_text, html_override, cta_label, cta_url,
           audience_filter, recipient_client_ids_json, total_recipients, sent_count, failed_count,
           status, created_by, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 'Sent', ?, ?)`,
      )
      .run(
        campaignCode,
        title,
        subject,
        bodyText,
        customHtml,
        ctaLabel,
        ctaUrl,
        audienceFilter,
        JSON.stringify(targets.map((t) => t.id)),
        targets.length,
        req.user!.name,
        now,
      );

    const campaignId = Number(insertCampaign.lastInsertRowid);
    const recipients: EmailCampaignRecipientRecord[] = [];
    let sentCount = 0;
    let failedCount = 0;

    for (const client of targets) {
      const rendered = renderTemplateStrings(subject, effectiveHtmlTpl, {
        campaign_title: title,
        campaign_subject: subject,
        campaign_body: bodyText,
        cta_label: ctaLabel || 'Open Portal',
        cta_url: ctaUrl,
        client_name: client.name,
        contact_name: client.contact_person || client.name,
        support_email: settings.helpdesk_email,
      });

      const notifFrom = getNotificationsFromAddress();
      const dispatchRes = await dispatchTicketNotification({
        ticketId: null,
        ticketCode: null,
        clientId: client.id,
        recipientEmail: client.email,
        recipientName: client.contact_person || client.name,
        eventType: 'CAMPAIGN_BROADCAST',
        subject: rendered.subject,
        bodyText: rendered.text,
        html: rendered.html,
        fromAddress: notifFrom,
        replyTo: notifFrom,
      });

      const failed = dispatchRes.delivery_status === 'Failed';
      if (failed) failedCount += 1;
      else sentCount += 1;

      const sentAt = new Date().toISOString();
      const recIns = db
        .prepare(
          `INSERT INTO email_campaign_recipients (
             campaign_id, client_id, client_name, recipient_email, delivery_status, provider, error_message, sent_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          campaignId,
          client.id,
          client.name,
          client.email,
          dispatchRes.delivery_status,
          dispatchRes.provider,
          dispatchRes.error_message,
          sentAt,
        );

      const recRow = db
        .prepare('SELECT * FROM email_campaign_recipients WHERE id = ?')
        .get(Number(recIns.lastInsertRowid)) as unknown as EmailCampaignRecipientRecord;
      recipients.push(recRow);
    }

    const finalStatus: 'Sent' | 'Partial' | 'Failed' =
      failedCount === 0 ? 'Sent' : sentCount > 0 ? 'Partial' : 'Failed';

    db.prepare(
      'UPDATE email_campaigns SET sent_count = ?, failed_count = ?, status = ? WHERE id = ?',
    ).run(sentCount, failedCount, finalStatus, campaignId);

    const updatedRow = db
      .prepare('SELECT * FROM email_campaigns WHERE id = ?')
      .get(campaignId) as Record<string, unknown>;

    broadcastEvent('campaigns:updated', { campaignId });
    res.status(201).json({
      item: {
        ...hydrateCampaignRow(updatedRow),
        recipients,
      },
    });
  });

  router.delete('/campaigns/:id', requireRoles('Admin', 'Dispatcher'), (req, res) => {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT id FROM email_campaigns WHERE id = ?').get(id);
    if (!existing) {
      res.status(404).json({ error: 'Email campaign not found.' });
      return;
    }
    db.prepare('DELETE FROM email_campaigns WHERE id = ?').run(id);
    broadcastEvent('campaigns:updated', { campaignId: id });
    res.json({ ok: true });
  });

  router.post('/settings/reset-data', requireRoles('Admin'), (req, res) => {
    const confirmText = String(req.body?.confirm || '').trim().toUpperCase();
    if (confirmText !== 'RESET') {
      res.status(400).json({ error: 'Type RESET to confirm clearing operational workspace records.' });
      return;
    }
    const keepStaff = req.body?.keep_staff === true;
    const result = resetOperationalData({
      removeNonAdminUsers: !keepStaff,
      removeDemoUsers: true,
    });
    res.locals.auditLogged = true;
    logAuditEvent({
      actor: (req as AuthenticatedRequest).user,
      action: 'WORKSPACE_RESET',
      entityType: 'settings',
      entityId: 'workspace',
      entityLabel: 'Operational Data Reset',
      summary: `Reset operational workspace records (keep_staff=${keepStaff}).`,
      req,
    });
    broadcastEvent('workspace:reset', { remaining_admins: result.remaining_admins });
    res.json({ ok: true, ...result });
  });

  // ── Dashboard Summary ──────────────────────────────────────────────────────
  router.get('/dashboard/summary', (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const isClient = user.role === 'Client';
    const clientId = user.client_id;

    const ticketRows = (
      isClient
        ? db.prepare('SELECT status, sla_cutoff_at FROM tickets WHERE client_id = ?').all(clientId)
        : db.prepare('SELECT status, sla_cutoff_at FROM tickets').all()
    ) as Array<{ status: string; sla_cutoff_at: string }>;

    const nowMs = Date.now();
    let openTickets = 0;
    let overdueTickets = 0;
    let approachingCutoff = 0;

    const stageCounts = new Map<string, number>([
      ['New', 0],
      ['Assigned', 0],
      ['En Route / In Progress', 0],
      ['Awaiting Parts / On Hold', 0],
      ['Completed', 0],
      ['Closed', 0],
    ]);

    for (const t of ticketRows) {
      stageCounts.set(t.status, (stageCounts.get(t.status) || 0) + 1);
      if (t.status !== 'Completed' && t.status !== 'Closed') {
        openTickets++;
        const diffMin = (new Date(t.sla_cutoff_at).getTime() - nowMs) / 60_000;
        if (diffMin < 0) overdueTickets++;
        else if (diffMin <= 90) approachingCutoff++;
      }
    }

    const activeJobcards = (
      isClient
        ? db
            .prepare(
              `SELECT COUNT(*) as cnt FROM jobcards j
               JOIN tickets t ON t.id = j.ticket_id
               WHERE t.client_id = ? AND j.status NOT IN ('Completed', 'Closed')`,
            )
            .get(clientId)
        : db
            .prepare(
              `SELECT COUNT(*) as cnt FROM jobcards WHERE status NOT IN ('Completed', 'Closed')`,
            )
            .get()
    ) as { cnt: number };

    const stockRows = isClient
      ? []
      : (db
          .prepare(
            'SELECT category, unit_cost, qty_on_hand, qty_reserved, reorder_level FROM stock_items',
          )
          .all() as Array<{
          category: string;
          unit_cost: number;
          qty_on_hand: number;
          qty_reserved: number;
          reorder_level: number;
        }>);

    let lowStockCount = 0;
    let totalInventoryCostValue = 0;
    const invCatMap = new Map<
      string,
      { category: string; sku_count: number; stock_value: number; low_stock_count: number }
    >();

    for (const item of stockRows) {
      const isLow = item.qty_on_hand - item.qty_reserved <= item.reorder_level;
      if (isLow) lowStockCount++;
      const val = Number((item.qty_on_hand * item.unit_cost).toFixed(2));
      totalInventoryCostValue += val;
      const existing = invCatMap.get(item.category) || {
        category: item.category,
        sku_count: 0,
        stock_value: 0,
        low_stock_count: 0,
      };
      existing.sku_count += 1;
      existing.stock_value = Number((existing.stock_value + val).toFixed(2));
      if (isLow) existing.low_stock_count += 1;
      invCatMap.set(item.category, existing);
    }

    const invAgg = (
      isClient
        ? db
            .prepare(
              `SELECT COALESCE(SUM(balance_due), 0) as due, COALESCE(SUM(amount_paid), 0) as paid
               FROM invoices WHERE client_id = ?`,
            )
            .get(clientId)
        : db
            .prepare(
              `SELECT COALESCE(SUM(balance_due), 0) as due, COALESCE(SUM(amount_paid), 0) as paid
               FROM invoices`,
            )
            .get()
    ) as { due: number; paid: number };

    const invoiceBreakdownRows = (
      isClient
        ? db
            .prepare(
              `SELECT status, COALESCE(SUM(total_amount), 0) as amount, COUNT(*) as count
               FROM invoices WHERE client_id = ? GROUP BY status`,
            )
            .all(clientId)
        : db
            .prepare(
              `SELECT status, COALESCE(SUM(total_amount), 0) as amount, COUNT(*) as count
               FROM invoices GROUP BY status`,
            )
            .all()
    ) as Array<{ status: string; amount: number; count: number }>;

    const projectComparison = isClient
      ? []
      : (db
          .prepare(
            `SELECT p.project_code, p.title, p.budget_amount, p.contract_value, p.status,
                    COALESCE(SUM(pc.total_cost), 0) as actual_cost
             FROM projects p
             LEFT JOIN project_costs pc ON pc.project_id = p.id
             GROUP BY p.id
             ORDER BY p.updated_at DESC
             LIMIT 6`,
          )
          .all() as Array<{
          project_code: string;
          title: string;
          budget_amount: number;
          contract_value: number;
          status: string;
          actual_cost: number;
        }>);

    const projectTotals = isClient
      ? { total_projects: 0, total_budget: 0, total_actual: 0 }
      : (db
          .prepare(
            `SELECT COUNT(DISTINCT p.id) as total_projects,
                    COALESCE((SELECT SUM(budget_amount) FROM projects), 0) as total_budget,
                    COALESCE((SELECT SUM(total_cost) FROM project_costs), 0) as total_actual
             FROM projects p`,
          )
          .get() as { total_projects: number; total_budget: number; total_actual: number });

    const totalClients = isClient
      ? 1
      : (db.prepare('SELECT COUNT(*) as cnt FROM clients').get() as { cnt: number }).cnt;

    const expiringAmcs = (
      isClient
        ? db
            .prepare(
              `SELECT COUNT(*) as cnt FROM amc_contracts
               WHERE client_id = ? AND (status = 'Expiring Soon' OR date(end_date) <= date('now', '+45 days'))`,
            )
            .get(clientId)
        : db
            .prepare(
              `SELECT COUNT(*) as cnt FROM amc_contracts
               WHERE status = 'Expiring Soon' OR date(end_date) <= date('now', '+45 days')`,
            )
            .get()
    ) as { cnt: number };

    res.json({
      open_tickets: openTickets,
      overdue_tickets: overdueTickets,
      approaching_cutoff: approachingCutoff,
      active_jobcards: activeJobcards.cnt,
      low_stock_count: isClient ? 0 : lowStockCount,
      outstanding_balance: Number(invAgg.due.toFixed(2)),
      monthly_collected: Number(invAgg.paid.toFixed(2)),
      expiring_amcs: expiringAmcs.cnt,
      total_tickets: ticketRows.length,
      total_clients: totalClients,
      total_projects: projectTotals.total_projects,
      total_project_budget: Number(projectTotals.total_budget.toFixed(2)),
      total_project_actual_cost: Number(projectTotals.total_actual.toFixed(2)),
      total_inventory_cost_value: Number(totalInventoryCostValue.toFixed(2)),
      ticket_stages: Array.from(stageCounts.entries()).map(([stage, count]) => ({ stage, count })),
      invoice_breakdown: invoiceBreakdownRows.map((r) => ({
        status: r.status,
        amount: Number(Number(r.amount || 0).toFixed(2)),
        count: Number(r.count || 0),
      })),
      project_comparison: projectComparison.map((p) => ({
        project_code: p.project_code,
        title: p.title,
        budget_amount: Number(Number(p.budget_amount || 0).toFixed(2)),
        actual_cost: Number(Number(p.actual_cost || 0).toFixed(2)),
        contract_value: Number(Number(p.contract_value || 0).toFixed(2)),
        status: p.status,
      })),
      inventory_categories: Array.from(invCatMap.values()).sort(
        (a, b) => b.stock_value - a.stock_value,
      ),
      ...(user.role === 'Admin' || user.role === 'Dispatcher'
        ? (() => {
            const expOverview = getExpenseManagerOverview({ preset: 'month' });
            const periodLabel = new Date().toLocaleDateString('en-US', {
              month: 'long',
              year: 'numeric',
            });
            return {
              profit_summary: {
                period_label: periodLabel,
                paid_in: expOverview.totals.paid_in,
                project_expenses: expOverview.totals.project_expenses,
                office_expenses: expOverview.totals.office_expenses,
                total_expenses: expOverview.totals.total_expenses,
                net_profit: expOverview.totals.net_profit,
                profit_margin_pct: expOverview.totals.profit_margin_pct,
              },
            };
          })()
        : {}),
    });
  });

  // ── Clients, Sites, Assets, AMC Contracts ──────────────────────────────────
  router.get('/clients', (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const rows =
      user.role === 'Client'
        ? db
            .prepare(
              `SELECT c.*,
                (SELECT COUNT(*) FROM sites s WHERE s.client_id = c.id) as site_count,
                (SELECT COUNT(*) FROM assets a WHERE a.client_id = c.id) as asset_count,
                (SELECT COUNT(*) FROM tickets t WHERE t.client_id = c.id AND t.status NOT IN ('Completed','Closed')) as open_ticket_count
               FROM clients c WHERE c.id = ? ORDER BY c.name ASC`,
            )
            .all(user.client_id)
        : db
            .prepare(
              `SELECT c.*,
                (SELECT COUNT(*) FROM sites s WHERE s.client_id = c.id) as site_count,
                (SELECT COUNT(*) FROM assets a WHERE a.client_id = c.id) as asset_count,
                (SELECT COUNT(*) FROM tickets t WHERE t.client_id = c.id AND t.status NOT IN ('Completed','Closed')) as open_ticket_count
               FROM clients c ORDER BY c.id DESC`,
            )
            .all();
    res.json({ items: rows });
  });

  router.get('/clients/:id', (req: AuthenticatedRequest, res) => {
    const id = Number(req.params.id);
    if (req.user!.role === 'Client' && req.user!.client_id !== id) {
      res.status(403).json({ error: 'Cannot view another client record.' });
      return;
    }
    const client = db.prepare('SELECT * FROM clients WHERE id = ?').get(id);
    if (!client) {
      res.status(404).json({ error: 'Client not found.' });
      return;
    }
    const sites = db.prepare('SELECT * FROM sites WHERE client_id = ? ORDER BY id ASC').all(id);
    const assets = db
      .prepare(
        `SELECT a.*, s.name as site_name FROM assets a
         JOIN sites s ON s.id = a.site_id WHERE a.client_id = ? ORDER BY a.id DESC`,
      )
      .all(id);
    const amcs = db
      .prepare(
        `SELECT m.*, s.name as site_name FROM amc_contracts m
         LEFT JOIN sites s ON s.id = m.site_id WHERE m.client_id = ? ORDER BY m.id DESC`,
      )
      .all(id);
    const tickets = db
      .prepare(
        `SELECT t.*, s.name as site_name FROM tickets t
         JOIN sites s ON s.id = t.site_id WHERE t.client_id = ? ORDER BY t.id DESC`,
      )
      .all(id);
    const quotes = db
      .prepare('SELECT * FROM quotes WHERE client_id = ? ORDER BY id DESC')
      .all(id);
    const invoices = db
      .prepare('SELECT * FROM invoices WHERE client_id = ? ORDER BY id DESC')
      .all(id);

    res.json({ client, sites, assets, amcs, tickets, quotes, invoices });
  });

  router.post('/clients', requireRoles('Admin', 'Dispatcher'), (req: AuthenticatedRequest, res) => {
    const { type, name, contact_person, email, phone, tax_id, billing_address, payment_terms, notes } =
      req.body || {};
    const cleanName = String(name || '').trim();
    const cleanContact = String(contact_person || '').trim();
    const cleanEmail = String(email || '').trim();
    const cleanPhone = String(phone || '').trim();

    if (!cleanName || !cleanContact || !cleanEmail || !cleanPhone) {
      res.status(400).json({ error: 'Name, contact person, email, and phone are required.' });
      return;
    }

    const now = new Date().toISOString();
    try {
      const created = runInTransaction(() => {
        const clientCode = getNextSequentialCode('clients', 'client_code', 'CL-', 1001);
        const result = db
          .prepare(
            `INSERT INTO clients (client_code, type, name, contact_person, email, phone, tax_id, billing_address, payment_terms, notes, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            clientCode,
            type === 'Individual' ? 'Individual' : 'Corporate',
            cleanName,
            cleanContact,
            cleanEmail,
            cleanPhone,
            String(tax_id || '').trim(),
            String(billing_address || '').trim(),
            String(payment_terms || 'Net 15').trim() || 'Net 15',
            String(notes || '').trim(),
            now,
          );
        return db.prepare('SELECT * FROM clients WHERE id = ?').get(Number(result.lastInsertRowid)) as Record<
          string,
          unknown
        >;
      });
      broadcastEvent('client:updated', { clientId: Number(created.id) });
      res.status(201).json({ item: created });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to create client.';
      if (msg.includes('UNIQUE constraint failed')) {
        res.status(409).json({ error: 'A client with that code already exists. Please retry.' });
        return;
      }
      console.error('Error creating client:', err);
      res.status(500).json({ error: msg });
    }
  });

  router.patch('/clients/:id', requireRoles('Admin', 'Dispatcher'), (req, res) => {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM clients WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Client not found.' });
      return;
    }

    const body = req.body || {};
    const nextName =
      body.name !== undefined ? String(body.name).trim() : String(existing.name);
    const nextContact =
      body.contact_person !== undefined
        ? String(body.contact_person).trim()
        : String(existing.contact_person);
    const nextEmail =
      body.email !== undefined ? String(body.email).trim() : String(existing.email);
    const nextPhone =
      body.phone !== undefined ? String(body.phone).trim() : String(existing.phone);

    if (!nextName || !nextContact || !nextEmail || !nextPhone) {
      res.status(400).json({ error: 'Name, contact person, email, and phone are required.' });
      return;
    }

    const nextType =
      body.type !== undefined
        ? body.type === 'Individual'
          ? 'Individual'
          : 'Corporate'
        : String(existing.type);

    db.prepare(
      `UPDATE clients
       SET type = ?, name = ?, contact_person = ?, email = ?, phone = ?, tax_id = ?, billing_address = ?, payment_terms = ?, notes = ?
       WHERE id = ?`,
    ).run(
      nextType,
      nextName,
      nextContact,
      nextEmail,
      nextPhone,
      body.tax_id !== undefined ? String(body.tax_id).trim() : String(existing.tax_id || ''),
      body.billing_address !== undefined
        ? String(body.billing_address).trim()
        : String(existing.billing_address || ''),
      body.payment_terms !== undefined
        ? String(body.payment_terms).trim() || 'Net 15'
        : String(existing.payment_terms || 'Net 15'),
      body.notes !== undefined ? String(body.notes).trim() : String(existing.notes || ''),
      id,
    );

    const updated = db.prepare('SELECT * FROM clients WHERE id = ?').get(id);
    broadcastEvent('client:updated', { clientId: id });
    res.json({ item: updated });
  });

  router.delete('/clients/:id', requireRoles('Admin', 'Dispatcher'), (req, res) => {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT id FROM clients WHERE id = ?').get(id);
    if (!existing) {
      res.status(404).json({ error: 'Client not found.' });
      return;
    }

    runInTransaction(() => {
      db.prepare('UPDATE users SET client_id = NULL WHERE client_id = ?').run(id);
      db.prepare('DELETE FROM clients WHERE id = ?').run(id);
    });

    broadcastEvent('client:updated', { clientId: id, deleted: true });
    broadcastEvent('ticket:updated', { clientId: id, deleted: true });
    res.json({ ok: true });
  });

  router.get('/sites', (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const clientIdFilter = req.query.clientId ? Number(req.query.clientId) : null;
    let sql = `SELECT s.*, c.name as client_name,
               (SELECT COUNT(*) FROM assets a WHERE a.site_id = s.id) as asset_count
               FROM sites s JOIN clients c ON c.id = s.client_id`;
    const params: (string | number)[] = [];
    if (user.role === 'Client') {
      sql += ' WHERE s.client_id = ?';
      params.push(user.client_id!);
    } else if (clientIdFilter) {
      sql += ' WHERE s.client_id = ?';
      params.push(clientIdFilter);
    }
    sql += ' ORDER BY s.id DESC';
    res.json({ items: db.prepare(sql).all(...params) });
  });

  router.post('/sites', requireRoles('Admin', 'Dispatcher'), (req, res) => {
    const { client_id, name, branch_code, address, city, site_contact, site_phone, access_notes } =
      req.body || {};
    if (!client_id || !name || !address) {
      res.status(400).json({ error: 'Client, site name, and address are required.' });
      return;
    }
    const now = new Date().toISOString();
    const result = db
      .prepare(
        `INSERT INTO sites (client_id, name, branch_code, address, city, site_contact, site_phone, access_notes, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        Number(client_id),
        String(name).trim(),
        String(branch_code || '').trim(),
        String(address).trim(),
        String(city || '').trim(),
        String(site_contact || '').trim(),
        String(site_phone || '').trim(),
        String(access_notes || '').trim(),
        now,
      );
    const created = db.prepare('SELECT * FROM sites WHERE id = ?').get(Number(result.lastInsertRowid));
    broadcastEvent('client:updated', { siteId: Number(result.lastInsertRowid) });
    res.status(201).json({ item: created });
  });

  router.get('/assets', (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const siteId = req.query.siteId ? Number(req.query.siteId) : null;
    let sql = `SELECT a.*, s.name as site_name, c.name as client_name
               FROM assets a
               JOIN sites s ON s.id = a.site_id
               JOIN clients c ON c.id = a.client_id`;
    const params: (string | number)[] = [];
    if (user.role === 'Client') {
      sql += ' WHERE a.client_id = ?';
      params.push(user.client_id!);
    } else if (siteId) {
      sql += ' WHERE a.site_id = ?';
      params.push(siteId);
    }
    sql += ' ORDER BY a.id DESC';
    res.json({ items: db.prepare(sql).all(...params) });
  });

  router.post(
    '/assets',
    requireRoles('Admin', 'Dispatcher', 'Technician'),
    (req, res) => {
      const {
        site_id,
        client_id,
        name,
        category,
        brand_model,
        serial_number,
        mac_address,
        ip_address,
        install_date,
        warranty_expiry,
        status,
        notes,
      } = req.body || {};

      if (!site_id || !name || !category) {
        res.status(400).json({ error: 'Site, asset name, and category are required.' });
        return;
      }

      const site = db.prepare('SELECT client_id FROM sites WHERE id = ?').get(Number(site_id)) as
        | { client_id: number }
        | undefined;
      if (!site) {
        res.status(404).json({ error: 'Selected site does not exist.' });
        return;
      }

      const now = new Date().toISOString();
      const result = db
        .prepare(
          `INSERT INTO assets (site_id, client_id, name, category, brand_model, serial_number, mac_address, ip_address, install_date, warranty_expiry, status, notes, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          Number(site_id),
          Number(client_id || site.client_id),
          String(name).trim(),
          String(category).trim(),
          String(brand_model || '').trim(),
          String(serial_number || '').trim(),
          String(mac_address || '').trim(),
          String(ip_address || '').trim(),
          String(install_date || now.slice(0, 10)),
          String(warranty_expiry || ''),
          String(status || 'Active'),
          String(notes || '').trim(),
          now,
        );

      const created = db
        .prepare(
          `SELECT a.*, s.name as site_name, c.name as client_name
           FROM assets a JOIN sites s ON s.id = a.site_id JOIN clients c ON c.id = a.client_id
           WHERE a.id = ?`,
        )
        .get(Number(result.lastInsertRowid));
      broadcastEvent('client:updated', { assetId: Number(result.lastInsertRowid) });
      res.status(201).json({ item: created });
    },
  );

  router.get('/amc', (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const sql =
      user.role === 'Client'
        ? `SELECT m.*, c.name as client_name, s.name as site_name
           FROM amc_contracts m
           JOIN clients c ON c.id = m.client_id
           LEFT JOIN sites s ON s.id = m.site_id
           WHERE m.client_id = ? ORDER BY m.id DESC`
        : `SELECT m.*, c.name as client_name, s.name as site_name
           FROM amc_contracts m
           JOIN clients c ON c.id = m.client_id
           LEFT JOIN sites s ON s.id = m.site_id
           ORDER BY m.id DESC`;
    const items =
      user.role === 'Client' ? db.prepare(sql).all(user.client_id!) : db.prepare(sql).all();
    res.json({ items });
  });

  router.post('/amc', requireRoles('Admin', 'Dispatcher'), (req, res) => {
    const {
      client_id,
      site_id,
      title,
      tier,
      start_date,
      end_date,
      included_hours,
      included_visits,
      annual_fee,
      notes,
    } = req.body || {};

    if (!client_id || !title || !start_date || !end_date) {
      res.status(400).json({ error: 'Client, title, start date, and end date are required.' });
      return;
    }
    const contractNumber = getNextSequentialCode('amc_contracts', 'contract_number', 'AMC-2026-', 1, 3);
    const now = new Date().toISOString();
    const resIns = db
      .prepare(
        `INSERT INTO amc_contracts (contract_number, client_id, site_id, title, tier, start_date, end_date, included_hours, used_hours, included_visits, used_visits, annual_fee, status, notes, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 0, ?, 'Active', ?, ?)`,
      )
      .run(
        contractNumber,
        Number(client_id),
        site_id ? Number(site_id) : null,
        String(title).trim(),
        String(tier || 'Silver Business'),
        String(start_date),
        String(end_date),
        Number(included_hours || 40),
        Number(included_visits || 12),
        Number(annual_fee || 0),
        String(notes || ''),
        now,
      );
    const created = db.prepare('SELECT * FROM amc_contracts WHERE id = ?').get(Number(resIns.lastInsertRowid));
    res.status(201).json({ item: created });
  });

  router.patch('/amc/:id', requireRoles('Admin', 'Dispatcher'), (req, res) => {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM amc_contracts WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'AMC contract not found.' });
      return;
    }
    const { status, end_date, add_hours, add_visit } = req.body || {};
    const nextHours = Number(existing.used_hours || 0) + Number(add_hours || 0);
    const nextVisits = Number(existing.used_visits || 0) + (add_visit ? 1 : 0);
    db.prepare(
      `UPDATE amc_contracts
       SET status = ?, end_date = ?, used_hours = ?, used_visits = ?
       WHERE id = ?`,
    ).run(
      status || existing.status,
      end_date || existing.end_date,
      nextHours,
      nextVisits,
      id,
    );
    const updated = db
      .prepare(
        `SELECT m.*, c.name as client_name, s.name as site_name
         FROM amc_contracts m JOIN clients c ON c.id = m.client_id LEFT JOIN sites s ON s.id = m.site_id
         WHERE m.id = ?`,
      )
      .get(id);
    res.json({ item: updated });
  });

  // ── Stock & Inventory Management ───────────────────────────────────────────
  router.get('/stock', requireRoles('Admin', 'Dispatcher', 'Technician'), (_req, res) => {
    const items = db.prepare('SELECT * FROM stock_items ORDER BY id ASC').all();
    res.json({ items });
  });

  router.post('/stock', requireRoles('Admin', 'Dispatcher'), (req: AuthenticatedRequest, res) => {
    const {
      sku,
      name,
      category,
      unit,
      unit_cost,
      selling_price,
      qty_on_hand,
      reorder_level,
      serial_tracked,
      supplier_name,
      location_bin,
    } = req.body || {};

    if (!sku || !name || !category) {
      res.status(400).json({ error: 'SKU, item name, and category are required.' });
      return;
    }

    const now = new Date().toISOString();
    try {
      const created = runInTransaction(() => {
        const ins = db
          .prepare(
            `INSERT INTO stock_items (sku, name, category, unit, unit_cost, selling_price, qty_on_hand, qty_reserved, reorder_level, serial_tracked, supplier_name, location_bin, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`,
          )
          .run(
            String(sku).trim().toUpperCase(),
            String(name).trim(),
            String(category).trim(),
            String(unit || 'unit').trim(),
            Number(unit_cost || 0),
            Number(selling_price || 0),
            Number(qty_on_hand || 0),
            Number(reorder_level || 3),
            serial_tracked ? 1 : 0,
            String(supplier_name || '').trim(),
            String(location_bin || '').trim(),
            now,
          );
        const itemId = Number(ins.lastInsertRowid);
        if (Number(qty_on_hand || 0) > 0) {
          db.prepare(
            `INSERT INTO stock_movements (stock_item_id, movement_type, quantity, reference_type, reference_id, serial_batch_notes, performed_by, notes, created_at)
             VALUES (?, 'Stock In', ?, 'Manual', 'OPENING', '', ?, 'Initial stock opening balance', ?)`,
          ).run(itemId, Number(qty_on_hand), req.user!.name, now);
        }
        return db.prepare('SELECT * FROM stock_items WHERE id = ?').get(itemId);
      });
      broadcastEvent('stock:updated', { action: 'created' });
      res.status(201).json({ item: created });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to create SKU' });
    }
  });

  router.post(
    '/stock/bulk',
    requireRoles('Admin', 'Dispatcher'),
    (req: AuthenticatedRequest, res) => {
      const { items, duplicate_mode } = (req.body || {}) as {
        items?: unknown[];
        duplicate_mode?: string;
      };

      if (!Array.isArray(items) || items.length === 0) {
        res.status(400).json({ error: 'Provide at least one stock item to import.' });
        return;
      }
      if (items.length > 500) {
        res.status(400).json({ error: 'Bulk import is limited to 500 rows per batch.' });
        return;
      }

      const mode: 'skip' | 'restock' = duplicate_mode === 'restock' ? 'restock' : 'skip';

      type NormalizedBulkRow = {
        sku: string;
        name: string;
        category: string;
        unit: string;
        unit_cost: number;
        selling_price: number;
        qty_on_hand: number;
        reorder_level: number;
        serial_tracked: number;
        supplier_name: string;
        location_bin: string;
      };

      const normalizedRows: NormalizedBulkRow[] = [];
      for (let idx = 0; idx < items.length; idx++) {
        const raw = (items[idx] || {}) as Record<string, unknown>;
        const rowNum = idx + 1;
        const sku = String(raw.sku ?? '').trim().toUpperCase();
        const name = String(raw.name ?? '').trim();
        const category = String(raw.category ?? '').trim() || 'General';
        const unit = String(raw.unit ?? '').trim() || 'unit';
        const unitCost = Number(raw.unit_cost ?? 0);
        const sellingPrice = Number(raw.selling_price ?? 0);
        const qtyOnHand = Number(raw.qty_on_hand ?? 0);
        const reorderLevel = Number(raw.reorder_level ?? 3);
        const supplierName = String(raw.supplier_name ?? '').trim().slice(0, 150);
        const locationBin = String(raw.location_bin ?? '').trim().slice(0, 80);
        const serialRaw = raw.serial_tracked;
        const serialTracked =
          serialRaw === true ||
          serialRaw === 1 ||
          String(serialRaw ?? '')
            .trim()
            .toLowerCase() === 'true' ||
          String(serialRaw ?? '')
            .trim()
            .toLowerCase() === 'yes' ||
          String(serialRaw ?? '').trim() === '1'
            ? 1
            : 0;

        if (!sku || sku.length > 64) {
          res.status(400).json({ error: `Row ${rowNum}: SKU is required (max 64 characters).` });
          return;
        }
        if (!name || name.length > 200) {
          res.status(400).json({ error: `Row ${rowNum}: Item name is required (max 200 characters).` });
          return;
        }
        if (!Number.isFinite(unitCost) || unitCost < 0) {
          res.status(400).json({ error: `Row ${rowNum}: Unit cost must be a non-negative number.` });
          return;
        }
        if (!Number.isFinite(sellingPrice) || sellingPrice < 0) {
          res.status(400).json({ error: `Row ${rowNum}: Selling price must be a non-negative number.` });
          return;
        }
        if (!Number.isInteger(qtyOnHand) || qtyOnHand < 0) {
          res.status(400).json({ error: `Row ${rowNum}: Quantity must be a non-negative whole number.` });
          return;
        }
        if (!Number.isInteger(reorderLevel) || reorderLevel < 0) {
          res.status(400).json({ error: `Row ${rowNum}: Reorder level must be a non-negative whole number.` });
          return;
        }

        normalizedRows.push({
          sku,
          name,
          category: category.slice(0, 100),
          unit: unit.slice(0, 40),
          unit_cost: unitCost,
          selling_price: sellingPrice,
          qty_on_hand: qtyOnHand,
          reorder_level: reorderLevel,
          serial_tracked: serialTracked,
          supplier_name: supplierName,
          location_bin: locationBin,
        });
      }

      const now = new Date().toISOString();
      try {
        const result = runInTransaction(() => {
          const findStmt = db.prepare('SELECT id FROM stock_items WHERE UPPER(sku) = ?');
          const insertStmt = db.prepare(
            `INSERT INTO stock_items (sku, name, category, unit, unit_cost, selling_price, qty_on_hand, qty_reserved, reorder_level, serial_tracked, supplier_name, location_bin, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`,
          );
          const restockStmt = db.prepare(
            'UPDATE stock_items SET qty_on_hand = qty_on_hand + ? WHERE id = ?',
          );
          const moveStmt = db.prepare(
            `INSERT INTO stock_movements (stock_item_id, movement_type, quantity, reference_type, reference_id, serial_batch_notes, performed_by, notes, created_at)
             VALUES (?, 'Stock In', ?, 'Bulk Import', ?, '', ?, ?, ?)`,
          );

          let createdCount = 0;
          let updatedCount = 0;
          let skippedCount = 0;

          for (const row of normalizedRows) {
            const existing = findStmt.get(row.sku) as { id: number } | undefined;
            if (existing) {
              if (mode === 'restock' && row.qty_on_hand > 0) {
                restockStmt.run(row.qty_on_hand, existing.id);
                moveStmt.run(
                  existing.id,
                  row.qty_on_hand,
                  'BULK-RESTOCK',
                  req.user!.name,
                  `Bulk import restock (${row.sku})`,
                  now,
                );
                updatedCount++;
              } else {
                skippedCount++;
              }
              continue;
            }

            const ins = insertStmt.run(
              row.sku,
              row.name,
              row.category,
              row.unit,
              row.unit_cost,
              row.selling_price,
              row.qty_on_hand,
              row.reorder_level,
              row.serial_tracked,
              row.supplier_name,
              row.location_bin,
              now,
            );
            const itemId = Number(ins.lastInsertRowid);
            if (row.qty_on_hand > 0) {
              moveStmt.run(
                itemId,
                row.qty_on_hand,
                'BULK-OPENING',
                req.user!.name,
                'Initial stock via bulk import',
                now,
              );
            }
            createdCount++;
          }

          return {
            ok: true,
            created_count: createdCount,
            updated_count: updatedCount,
            skipped_count: skippedCount,
            total_processed: normalizedRows.length,
          };
        });

        broadcastEvent('stock:updated', { action: 'bulk_import' });
        res.status(201).json(result);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Bulk stock import failed.' });
      }
    },
  );

  router.post(
    '/stock/:id/move',
    requireRoles('Admin', 'Dispatcher', 'Technician'),
    (req: AuthenticatedRequest, res) => {
      const id = Number(req.params.id);
      const { movement_type, quantity, reference_type, reference_id, serial_batch_notes, notes } =
        req.body || {};

      const qty = Number(quantity);
      if (!Number.isInteger(qty) || qty === 0) {
        res.status(400).json({ error: 'Quantity must be a non-zero integer.' });
        return;
      }

      try {
        const updated = runInTransaction(() => {
          const item = db.prepare('SELECT * FROM stock_items WHERE id = ?').get(id) as
            | { id: number; qty_on_hand: number; qty_reserved: number; name: string }
            | undefined;
          if (!item) throw new Error('Stock item not found.');

          let deltaOnHand = 0;
          let deltaReserved = 0;
          let signedQty = qty;

          if (movement_type === 'Stock In' || movement_type === 'Returned') {
            deltaOnHand = Math.abs(qty);
            signedQty = deltaOnHand;
          } else if (movement_type === 'Issued') {
            const absQty = Math.abs(qty);
            if (item.qty_on_hand < absQty) {
              throw new Error(`Insufficient stock on hand (${item.qty_on_hand} available).`);
            }
            deltaOnHand = -absQty;
            signedQty = -absQty;
          } else if (movement_type === 'Reserved') {
            const absQty = Math.abs(qty);
            if (item.qty_on_hand - item.qty_reserved < absQty) {
              throw new Error('Insufficient unreserved stock available.');
            }
            deltaReserved = absQty;
            signedQty = -absQty;
          } else if (movement_type === 'Adjustment') {
            if (item.qty_on_hand + qty < 0) {
              throw new Error('Adjustment cannot reduce stock below zero.');
            }
            deltaOnHand = qty;
            signedQty = qty;
          } else {
            throw new Error('Invalid movement type.');
          }

          db.prepare(
            `UPDATE stock_items
             SET qty_on_hand = qty_on_hand + ?, qty_reserved = qty_reserved + ?
             WHERE id = ?`,
          ).run(deltaOnHand, deltaReserved, id);

          const now = new Date().toISOString();
          db.prepare(
            `INSERT INTO stock_movements (stock_item_id, movement_type, quantity, reference_type, reference_id, serial_batch_notes, performed_by, notes, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          ).run(
            id,
            movement_type,
            signedQty,
            reference_type || 'Manual',
            String(reference_id || 'MANUAL'),
            String(serial_batch_notes || ''),
            req.user!.name,
            String(notes || ''),
            now,
          );

          return db.prepare('SELECT * FROM stock_items WHERE id = ?').get(id);
        });

        broadcastEvent('stock:updated', { stockItemId: id });
        res.json({ item: updated });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Stock movement failed' });
      }
    },
  );

  router.get('/stock/movements', requireRoles('Admin', 'Dispatcher', 'Technician'), (_req, res) => {
    const items = db
      .prepare(
        `SELECT m.*, s.sku, s.name as item_name
         FROM stock_movements m
         JOIN stock_items s ON s.id = m.stock_item_id
         ORDER BY m.id DESC LIMIT 120`,
      )
      .all();
    res.json({ items });
  });

  router.get('/stock/restock-drafts', requireRoles('Admin', 'Dispatcher'), (_req, res) => {
    const rows = db.prepare('SELECT * FROM restock_drafts ORDER BY id DESC').all() as Array<
      Record<string, unknown>
    >;
    const items = rows.map((r) => ({
      ...r,
      items: JSON.parse(String(r.items_json || '[]')),
    }));
    res.json({ items });
  });

  router.post(
    '/stock/restock-drafts/generate',
    requireRoles('Admin', 'Dispatcher'),
    (req: AuthenticatedRequest, res) => {
      const lowItems = db
        .prepare(
          `SELECT * FROM stock_items WHERE (qty_on_hand - qty_reserved) <= reorder_level ORDER BY supplier_name ASC`,
        )
        .all() as Array<{
        id: number;
        sku: string;
        name: string;
        qty_on_hand: number;
        qty_reserved: number;
        reorder_level: number;
        unit_cost: number;
        supplier_name: string;
      }>;

      if (lowItems.length === 0) {
        res.status(400).json({ error: 'No low-stock items currently require restocking.' });
        return;
      }

      // Group by supplier
      const bySupplier = new Map<string, typeof lowItems>();
      for (const item of lowItems) {
        const sup = item.supplier_name || 'Primary ICT Supplier';
        const list = bySupplier.get(sup) || [];
        list.push(item);
        bySupplier.set(sup, list);
      }

      const createdDrafts: unknown[] = [];
      const now = new Date().toISOString();

      runInTransaction(() => {
        for (const [supplier, supItems] of bySupplier.entries()) {
          const draftNumber = getNextSequentialCode('restock_drafts', 'draft_number', 'PO-DRAFT-', 101);
          const lineItems = supItems.map((it) => {
            const targetQty = Math.max(it.reorder_level * 2 - (it.qty_on_hand - it.qty_reserved), 2);
            return {
              stock_item_id: it.id,
              sku: it.sku,
              name: it.name,
              current_qty: it.qty_on_hand,
              reorder_level: it.reorder_level,
              suggested_qty: targetQty,
              unit_cost: it.unit_cost,
            };
          });
          const totalCost = lineItems.reduce(
            (sum, li) => sum + li.suggested_qty * li.unit_cost,
            0,
          );
          const ins = db
            .prepare(
              `INSERT INTO restock_drafts (draft_number, supplier_name, status, items_json, total_estimated_cost, created_by, created_at)
               VALUES (?, ?, 'Draft', ?, ?, ?, ?)`,
            )
            .run(
              draftNumber,
              supplier,
              JSON.stringify(lineItems),
              Number(totalCost.toFixed(2)),
              req.user!.name,
              now,
            );
          createdDrafts.push({
            id: Number(ins.lastInsertRowid),
            draft_number: draftNumber,
            supplier_name: supplier,
            status: 'Draft',
            items: lineItems,
            total_estimated_cost: Number(totalCost.toFixed(2)),
            created_by: req.user!.name,
            created_at: now,
          });
        }
      });

      res.status(201).json({ items: createdDrafts });
    },
  );

  router.patch(
    '/stock/restock-drafts/:id',
    requireRoles('Admin', 'Dispatcher'),
    (req: AuthenticatedRequest, res) => {
      const id = Number(req.params.id);
      const nextStatus = String(req.body?.status || '');
      const draft = db.prepare('SELECT * FROM restock_drafts WHERE id = ?').get(id) as
        | {
            id: number;
            draft_number: string;
            status: string;
            items_json: string;
          }
        | undefined;

      if (!draft) {
        res.status(404).json({ error: 'Restock draft not found.' });
        return;
      }

      runInTransaction(() => {
        db.prepare('UPDATE restock_drafts SET status = ? WHERE id = ?').run(nextStatus, id);
        if (nextStatus === 'Received' && draft.status !== 'Received') {
          const items = JSON.parse(draft.items_json) as Array<{
            stock_item_id: number;
            suggested_qty: number;
          }>;
          const now = new Date().toISOString();
          for (const li of items) {
            db.prepare('UPDATE stock_items SET qty_on_hand = qty_on_hand + ? WHERE id = ?').run(
              li.suggested_qty,
              li.stock_item_id,
            );
            db.prepare(
              `INSERT INTO stock_movements (stock_item_id, movement_type, quantity, reference_type, reference_id, serial_batch_notes, performed_by, notes, created_at)
               VALUES (?, 'Stock In', ?, 'PO', ?, '', ?, 'Received from restock purchase draft', ?)`,
            ).run(li.stock_item_id, li.suggested_qty, draft.draft_number, req.user!.name, now);
          }
        }
      });
      broadcastEvent('stock:updated', { draftId: id });
      res.json({ ok: true });
    },
  );

  // ── Quotes & Invoices ──────────────────────────────────────────────────────
  router.get('/quotes', (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const sql =
      user.role === 'Client'
        ? `SELECT q.*, c.name as client_name, s.name as site_name
           FROM quotes q JOIN clients c ON c.id = q.client_id JOIN sites s ON s.id = q.site_id
           WHERE q.client_id = ? ORDER BY q.id DESC`
        : `SELECT q.*, c.name as client_name, s.name as site_name
           FROM quotes q JOIN clients c ON c.id = q.client_id JOIN sites s ON s.id = q.site_id
           ORDER BY q.id DESC`;
    const rows =
      user.role === 'Client' ? db.prepare(sql).all(user.client_id!) : db.prepare(sql).all();

    const withItems = (rows as Array<Record<string, unknown>>).map((q) => ({
      ...q,
      items: db.prepare('SELECT * FROM quote_items WHERE quote_id = ? ORDER BY id ASC').all(Number(q.id)),
    }));
    res.json({ items: withItems });
  });

  router.post('/quotes', requireRoles('Admin', 'Dispatcher'), (req: AuthenticatedRequest, res) => {
    const { client_id, site_id, title, discount_amount, tax_rate, payment_terms, valid_until, notes, items } =
      req.body || {};

    if (!client_id || !site_id || !title || !Array.isArray(items) || items.length === 0) {
      res.status(400).json({ error: 'Client, site, title, and at least one line item are required.' });
      return;
    }

    const parsedItems = (items as CommercialLineItem[]).map((it) => {
      const qty = Math.max(0.01, Number(it.quantity || 1));
      const price = Math.max(0, Number(it.unit_price || 0));
      return {
        stock_item_id: it.stock_item_id ? Number(it.stock_item_id) : null,
        item_type: it.item_type === 'Stock' ? 'Stock' : 'Service',
        description: String(it.description || '').trim(),
        quantity: qty,
        unit_price: price,
        line_total: Number((qty * price).toFixed(2)),
      };
    });

    const subtotal = Number(parsedItems.reduce((s, it) => s + it.line_total, 0).toFixed(2));
    const discount = Math.max(0, Number(discount_amount || 0));
    const rate = Math.max(0, Number(tax_rate ?? 16));
    const taxable = Math.max(0, subtotal - discount);
    const taxAmount = Number(((taxable * rate) / 100).toFixed(2));
    const totalAmount = Number((taxable + taxAmount).toFixed(2));
    const now = new Date().toISOString();

    const created = runInTransaction(() => {
      const quoteNumber = getNextSequentialCode('quotes', 'quote_number', 'QT-2026-', 101);
      const ins = db
        .prepare(
          `INSERT INTO quotes (quote_number, client_id, site_id, title, status, discount_amount, tax_rate, subtotal, tax_amount, total_amount, payment_terms, valid_until, notes, converted_invoice_id, created_by, created_at)
           VALUES (?, ?, ?, ?, 'Draft', ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
        )
        .run(
          quoteNumber,
          Number(client_id),
          Number(site_id),
          String(title).trim(),
          discount,
          rate,
          subtotal,
          taxAmount,
          totalAmount,
          String(payment_terms || 'Net 15'),
          String(valid_until || new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10)),
          String(notes || ''),
          req.user!.name,
          now,
        );
      const qId = Number(ins.lastInsertRowid);
      const insItem = db.prepare(
        `INSERT INTO quote_items (quote_id, stock_item_id, item_type, description, quantity, unit_price, line_total)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const it of parsedItems) {
        insItem.run(
          qId,
          it.stock_item_id,
          it.item_type,
          it.description,
          it.quantity,
          it.unit_price,
          it.line_total,
        );
      }
      const qRow = db
        .prepare(
          `SELECT q.*, c.name as client_name, s.name as site_name
           FROM quotes q JOIN clients c ON c.id = q.client_id JOIN sites s ON s.id = q.site_id
           WHERE q.id = ?`,
        )
        .get(qId) as Record<string, unknown>;
      return {
        ...qRow,
        items: db.prepare('SELECT * FROM quote_items WHERE quote_id = ?').all(qId),
      };
    });

    res.status(201).json({ item: created });
  });

  router.patch('/quotes/:id/status', (req: AuthenticatedRequest, res) => {
    const id = Number(req.params.id);
    const nextStatus = String(req.body?.status || '');
    const quote = db.prepare('SELECT * FROM quotes WHERE id = ?').get(id) as
      | { id: number; client_id: number; status: string }
      | undefined;

    if (!quote) {
      res.status(404).json({ error: 'Quote not found.' });
      return;
    }

    if (req.user!.role === 'Client') {
      if (req.user!.client_id !== quote.client_id || !['Approved', 'Declined'].includes(nextStatus)) {
        res.status(403).json({ error: 'Clients can only approve or decline their own quotes.' });
        return;
      }
    } else if (!['Admin', 'Dispatcher'].includes(req.user!.role)) {
      res.status(403).json({ error: 'Permission denied.' });
      return;
    }

    db.prepare('UPDATE quotes SET status = ? WHERE id = ?').run(nextStatus, id);
    res.json({ ok: true });
  });

  router.post(
    '/quotes/:id/convert',
    requireRoles('Admin', 'Dispatcher'),
    (req: AuthenticatedRequest, res) => {
      const id = Number(req.params.id);
      try {
        const invoice = runInTransaction(() => {
          const quote = db.prepare('SELECT * FROM quotes WHERE id = ?').get(id) as
            | Record<string, unknown>
            | undefined;
          if (!quote) throw new Error('Quote not found.');
          if (quote.converted_invoice_id) {
            throw new Error('Quote has already been converted to an invoice.');
          }
          const qItems = db
            .prepare('SELECT * FROM quote_items WHERE quote_id = ? ORDER BY id ASC')
            .all(id) as unknown as CommercialLineItem[];

          const invoiceNumber = getNextSequentialCode('invoices', 'invoice_number', 'INV-2026-', 201);
          const now = new Date().toISOString();
          const dueDate = new Date(Date.now() + 15 * 86_400_000).toISOString().slice(0, 10);

          const insInv = db
            .prepare(
              `INSERT INTO invoices (invoice_number, quote_id, ticket_id, client_id, site_id, title, status, discount_amount, tax_rate, subtotal, tax_amount, total_amount, amount_paid, balance_due, payment_terms, due_date, notes, created_by, created_at)
               VALUES (?, ?, NULL, ?, ?, ?, 'Sent', ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
              invoiceNumber,
              id,
              Number(quote.client_id),
              Number(quote.site_id),
              String(quote.title),
              Number(quote.discount_amount),
              Number(quote.tax_rate),
              Number(quote.subtotal),
              Number(quote.tax_amount),
              Number(quote.total_amount),
              Number(quote.total_amount),
              String(quote.payment_terms),
              dueDate,
              String(quote.notes || ''),
              req.user!.name,
              now,
            );
          const invId = Number(insInv.lastInsertRowid);
          const insItem = db.prepare(
            `INSERT INTO invoice_items (invoice_id, stock_item_id, item_type, description, quantity, unit_price, line_total)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
          );
          for (const it of qItems) {
            insItem.run(
              invId,
              it.stock_item_id,
              it.item_type,
              it.description,
              it.quantity,
              it.unit_price,
              it.line_total,
            );
          }

          db.prepare(
            `UPDATE quotes SET status = 'Converted', converted_invoice_id = ? WHERE id = ?`,
          ).run(invId, id);

          return db.prepare('SELECT * FROM invoices WHERE id = ?').get(invId);
        });

        broadcastEvent('invoice:updated', { action: 'converted_from_quote', quoteId: id });
        res.status(201).json({ item: invoice });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Conversion failed' });
      }
    },
  );

  router.get('/invoices', (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const sql =
      user.role === 'Client'
        ? `SELECT i.*, c.name as client_name, c.email as client_email, c.tax_id as client_tax_id, c.billing_address as client_billing_address, s.name as site_name
           FROM invoices i JOIN clients c ON c.id = i.client_id JOIN sites s ON s.id = i.site_id
           WHERE i.client_id = ? ORDER BY i.id DESC`
        : `SELECT i.*, c.name as client_name, c.email as client_email, c.tax_id as client_tax_id, c.billing_address as client_billing_address, s.name as site_name
           FROM invoices i JOIN clients c ON c.id = i.client_id JOIN sites s ON s.id = i.site_id
           ORDER BY i.id DESC`;
    const rows =
      user.role === 'Client' ? db.prepare(sql).all(user.client_id!) : db.prepare(sql).all();

    const hydrated = (rows as Array<Record<string, unknown>>).map((inv) => ({
      ...inv,
      items: db
        .prepare('SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY id ASC')
        .all(Number(inv.id)),
      payments: db
        .prepare('SELECT * FROM payments WHERE invoice_id = ? ORDER BY id DESC')
        .all(Number(inv.id)),
    }));
    res.json({ items: hydrated });
  });

  router.post('/invoices', requireRoles('Admin', 'Dispatcher'), (req: AuthenticatedRequest, res) => {
    const { client_id, site_id, ticket_id, title, discount_amount, tax_rate, payment_terms, due_date, notes, items, status } =
      req.body || {};

    if (!client_id || !site_id || !title || !Array.isArray(items) || items.length === 0) {
      res.status(400).json({ error: 'Client, site, title, and line items are required.' });
      return;
    }

    const parsedItems = (items as CommercialLineItem[]).map((it) => {
      const qty = Math.max(0.01, Number(it.quantity || 1));
      const price = Math.max(0, Number(it.unit_price || 0));
      return {
        stock_item_id: it.stock_item_id ? Number(it.stock_item_id) : null,
        item_type: it.item_type === 'Stock' ? 'Stock' : 'Service',
        description: String(it.description || '').trim(),
        quantity: qty,
        unit_price: price,
        line_total: Number((qty * price).toFixed(2)),
      };
    });

    const subtotal = Number(parsedItems.reduce((s, it) => s + it.line_total, 0).toFixed(2));
    const discount = Math.max(0, Number(discount_amount || 0));
    const rate = Math.max(0, Number(tax_rate ?? 16));
    const taxable = Math.max(0, subtotal - discount);
    const taxAmount = Number(((taxable * rate) / 100).toFixed(2));
    const totalAmount = Number((taxable + taxAmount).toFixed(2));
    const now = new Date().toISOString();

    const created = runInTransaction(() => {
      const invoiceNumber = getNextSequentialCode('invoices', 'invoice_number', 'INV-2026-', 201);
      const ins = db
        .prepare(
          `INSERT INTO invoices (invoice_number, quote_id, ticket_id, client_id, site_id, title, status, discount_amount, tax_rate, subtotal, tax_amount, total_amount, amount_paid, balance_due, payment_terms, due_date, notes, created_by, created_at)
           VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          invoiceNumber,
          ticket_id ? Number(ticket_id) : null,
          Number(client_id),
          Number(site_id),
          String(title).trim(),
          status === 'Draft' ? 'Draft' : 'Sent',
          discount,
          rate,
          subtotal,
          taxAmount,
          totalAmount,
          totalAmount,
          String(payment_terms || 'Net 15'),
          String(due_date || new Date(Date.now() + 15 * 86_400_000).toISOString().slice(0, 10)),
          String(notes || ''),
          req.user!.name,
          now,
        );
      const invId = Number(ins.lastInsertRowid);
      const insItem = db.prepare(
        `INSERT INTO invoice_items (invoice_id, stock_item_id, item_type, description, quantity, unit_price, line_total)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const it of parsedItems) {
        insItem.run(
          invId,
          it.stock_item_id,
          it.item_type,
          it.description,
          it.quantity,
          it.unit_price,
          it.line_total,
        );
      }
      return db.prepare('SELECT * FROM invoices WHERE id = ?').get(invId);
    });

    broadcastEvent('invoice:updated', { action: 'created' }, Number(client_id));
    res.status(201).json({ item: created });
  });

  router.post('/sales', requireRoles('Admin', 'Dispatcher'), (req: AuthenticatedRequest, res) => {
    const {
      customer_mode,
      client_id,
      site_id,
      walkin_name,
      walkin_phone,
      walkin_email,
      title,
      discount_amount,
      tax_rate,
      notes,
      deduct_stock,
      items,
      payment,
    } = (req.body || {}) as {
      customer_mode?: 'walkin' | 'existing';
      client_id?: number;
      site_id?: number;
      walkin_name?: string;
      walkin_phone?: string;
      walkin_email?: string;
      title?: string;
      discount_amount?: number;
      tax_rate?: number;
      notes?: string;
      deduct_stock?: boolean;
      items?: CommercialLineItem[];
      payment?: {
        record_now?: boolean;
        method?: 'Cash' | 'Mobile Money' | 'Card Gateway' | 'Bank Transfer';
        reference?: string;
        amount?: number;
      };
    };

    if (!Array.isArray(items) || items.length === 0) {
      res.status(400).json({ error: 'Add at least one item to complete a direct sale.' });
      return;
    }
    if (items.length > 100) {
      res.status(400).json({ error: 'Direct sale is limited to 100 line items.' });
      return;
    }

    const parsedItems: Array<{
      stock_item_id: number | null;
      item_type: 'Stock' | 'Service';
      description: string;
      quantity: number;
      unit_price: number;
      line_total: number;
    }> = [];

    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const desc = String(it?.description || '').trim();
      const qty = Number(it?.quantity ?? 0);
      const price = Number(it?.unit_price ?? 0);
      const stockId = it?.stock_item_id ? Number(it.stock_item_id) : null;

      if (!desc || desc.length > 250) {
        res.status(400).json({ error: `Line item ${i + 1}: description is required.` });
        return;
      }
      if (!Number.isFinite(qty) || qty <= 0) {
        res.status(400).json({ error: `Line item ${i + 1}: quantity must be greater than zero.` });
        return;
      }
      if (!Number.isFinite(price) || price < 0) {
        res.status(400).json({ error: `Line item ${i + 1}: unit price must be zero or greater.` });
        return;
      }

      parsedItems.push({
        stock_item_id: stockId && Number.isInteger(stockId) && stockId > 0 ? stockId : null,
        item_type: stockId ? 'Stock' : it?.item_type === 'Stock' ? 'Stock' : 'Service',
        description: desc,
        quantity: qty,
        unit_price: price,
        line_total: Number((qty * price).toFixed(2)),
      });
    }

    const subtotal = Number(parsedItems.reduce((s, it) => s + it.line_total, 0).toFixed(2));
    const discount = Number(discount_amount ?? 0);
    const rate = Number(tax_rate ?? 16);
    if (!Number.isFinite(discount) || discount < 0) {
      res.status(400).json({ error: 'Discount must be zero or greater.' });
      return;
    }
    if (!Number.isFinite(rate) || rate < 0 || rate > 100) {
      res.status(400).json({ error: 'Tax rate must be between 0 and 100.' });
      return;
    }

    const taxable = Math.max(0, subtotal - discount);
    const taxAmount = Number(((taxable * rate) / 100).toFixed(2));
    const totalAmount = Number((taxable + taxAmount).toFixed(2));

    const mode: 'walkin' | 'existing' = customer_mode === 'existing' ? 'existing' : 'walkin';
    const recordNow = Boolean(payment?.record_now);
    const payMethod = payment?.method || 'Cash';
    const ALLOWED_METHODS = new Set(['Cash', 'Mobile Money', 'Card Gateway', 'Bank Transfer']);
    if (recordNow && !ALLOWED_METHODS.has(payMethod)) {
      res.status(400).json({ error: 'Invalid payment method selected.' });
      return;
    }
    const payAmount = recordNow ? Number(payment?.amount ?? totalAmount) : 0;
    if (recordNow && (!Number.isFinite(payAmount) || payAmount <= 0)) {
      res.status(400).json({ error: 'Payment amount must be greater than zero.' });
      return;
    }

    const cleanWalkinName = String(walkin_name || '').trim().slice(0, 120);
    const cleanWalkinPhone = String(walkin_phone || '').trim().slice(0, 40);
    const cleanWalkinEmail = String(walkin_email || '').trim().slice(0, 150);
    const shouldDeductStock = deduct_stock !== false;
    const now = new Date().toISOString();
    const today = now.slice(0, 10);

    try {
      const outcome = runInTransaction(() => {
        let resolvedClientId: number;
        let resolvedSiteId: number;
        let createdWalkinClient = false;

        if (mode === 'existing') {
          if (!client_id || !site_id) {
            throw new Error('Select an existing client and site.');
          }
          const siteRow = db
            .prepare('SELECT id, client_id FROM sites WHERE id = ?')
            .get(Number(site_id)) as { id: number; client_id: number } | undefined;
          if (!siteRow || siteRow.client_id !== Number(client_id)) {
            throw new Error('Selected site does not belong to the chosen client.');
          }
          resolvedClientId = Number(client_id);
          resolvedSiteId = Number(site_id);
        } else {
          let walkinClient = db
            .prepare("SELECT id FROM clients WHERE client_code = 'WALK-IN' LIMIT 1")
            .get() as { id: number } | undefined;
          if (!walkinClient) {
            const insClient = db
              .prepare(
                `INSERT INTO clients (client_code, type, name, contact_person, email, phone, tax_id, billing_address, payment_terms, notes, created_at)
                 VALUES ('WALK-IN', 'Individual', 'Walk-In / Direct Sales', 'Counter Sales', 'sales@codexict.co.ke', 'N/A', '', 'Point of Sale / Counter', 'Due on Receipt', 'System account for direct counter and walk-in sales.', ?)`,
              )
              .run(now);
            walkinClient = { id: Number(insClient.lastInsertRowid) };
            createdWalkinClient = true;
          }
          let walkinSite = db
            .prepare('SELECT id FROM sites WHERE client_id = ? ORDER BY id ASC LIMIT 1')
            .get(walkinClient.id) as { id: number } | undefined;
          if (!walkinSite) {
            const insSite = db
              .prepare(
                `INSERT INTO sites (client_id, name, branch_code, address, city, site_contact, site_phone, access_notes, created_at)
                 VALUES (?, 'Direct Sale Counter', 'POS-01', 'Point of Sale / Counter', 'Nairobi', 'Counter Desk', '', '', ?)`,
              )
              .run(walkinClient.id, now);
            walkinSite = { id: Number(insSite.lastInsertRowid) };
          }
          resolvedClientId = walkinClient.id;
          resolvedSiteId = walkinSite.id;
        }

        const invoiceNumber = getNextSequentialCode('invoices', 'invoice_number', 'INV-2026-', 201);
        const defaultTitle =
          mode === 'walkin'
            ? cleanWalkinName
              ? `Direct Sale — ${cleanWalkinName}`
              : 'Direct Sale — Walk-In Customer'
            : 'Direct Sale';
        const resolvedTitle = String(title || '').trim() || defaultTitle;

        const walkinNoteParts: string[] = [];
        if (mode === 'walkin') {
          if (cleanWalkinName) walkinNoteParts.push(`Customer: ${cleanWalkinName}`);
          if (cleanWalkinPhone) walkinNoteParts.push(`Phone: ${cleanWalkinPhone}`);
          if (cleanWalkinEmail) walkinNoteParts.push(`Email: ${cleanWalkinEmail}`);
        }
        const userNotes = String(notes || '').trim();
        const combinedNotes = [walkinNoteParts.join(' · '), userNotes].filter(Boolean).join('\n');

        let stockDeducted = false;
        if (shouldDeductStock) {
          const stockSelect = db.prepare(
            'SELECT id, sku, name, qty_on_hand, qty_reserved FROM stock_items WHERE id = ?',
          );
          const stockUpdate = db.prepare(
            'UPDATE stock_items SET qty_on_hand = qty_on_hand - ? WHERE id = ?',
          );
          const moveInsert = db.prepare(
            `INSERT INTO stock_movements (stock_item_id, movement_type, quantity, reference_type, reference_id, serial_batch_notes, performed_by, notes, created_at)
             VALUES (?, 'Issued', ?, 'Invoice', ?, '', ?, ?, ?)`,
          );
          for (const it of parsedItems) {
            if (!it.stock_item_id) continue;
            const stockRow = stockSelect.get(it.stock_item_id) as
              | { id: number; sku: string; name: string; qty_on_hand: number; qty_reserved: number }
              | undefined;
            if (!stockRow) {
              throw new Error(`Stock item #${it.stock_item_id} was not found.`);
            }
            const issueQty = Math.ceil(it.quantity);
            const available = stockRow.qty_on_hand - stockRow.qty_reserved;
            if (available < issueQty) {
              throw new Error(
                `Insufficient available stock for ${stockRow.sku} (${available} available, ${issueQty} requested).`,
              );
            }
            stockUpdate.run(issueQty, stockRow.id);
            moveInsert.run(
              stockRow.id,
              -issueQty,
              invoiceNumber,
              req.user!.name,
              `Direct sale (${invoiceNumber})`,
              now,
            );
            stockDeducted = true;
          }
        }

        const insInv = db
          .prepare(
            `INSERT INTO invoices (invoice_number, quote_id, ticket_id, client_id, site_id, title, status, discount_amount, tax_rate, subtotal, tax_amount, total_amount, amount_paid, balance_due, payment_terms, due_date, notes, created_by, created_at)
             VALUES (?, NULL, NULL, ?, ?, ?, 'Sent', ?, ?, ?, ?, ?, 0, ?, 'Due on Receipt', ?, ?, ?, ?)`,
          )
          .run(
            invoiceNumber,
            resolvedClientId,
            resolvedSiteId,
            resolvedTitle,
            discount,
            rate,
            subtotal,
            taxAmount,
            totalAmount,
            totalAmount,
            today,
            combinedNotes,
            req.user!.name,
            now,
          );
        const invId = Number(insInv.lastInsertRowid);

        const insItem = db.prepare(
          `INSERT INTO invoice_items (invoice_id, stock_item_id, item_type, description, quantity, unit_price, line_total)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const it of parsedItems) {
          insItem.run(
            invId,
            it.stock_item_id,
            it.item_type,
            it.description,
            it.quantity,
            it.unit_price,
            it.line_total,
          );
        }

        let recordedPayment: Record<string, unknown> | null = null;
        if (recordNow) {
          const payRef =
            String(payment?.reference || '').trim() || `SALE-${invoiceNumber}`;
          const payRes = insertPaymentAndUpdateInvoiceInTx({
            invoiceId: invId,
            method: payMethod,
            reference: payRef,
            amount: payAmount,
            paymentDate: today,
            notes: mode === 'walkin' && cleanWalkinName ? `Direct sale (${cleanWalkinName})` : 'Direct sale payment',
            recordedBy: req.user!.name,
          });
          recordedPayment = payRes.payment as unknown as Record<string, unknown>;
        }

        const invRow = db
          .prepare(
            `SELECT i.*, c.name as client_name, c.email as client_email, c.tax_id as client_tax_id, c.billing_address as client_billing_address, s.name as site_name
             FROM invoices i JOIN clients c ON c.id = i.client_id JOIN sites s ON s.id = i.site_id
             WHERE i.id = ?`,
          )
          .get(invId) as Record<string, unknown>;
        const hydratedInvoice = {
          ...invRow,
          items: db
            .prepare('SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY id ASC')
            .all(invId),
          payments: db
            .prepare('SELECT * FROM payments WHERE invoice_id = ? ORDER BY id DESC')
            .all(invId),
        };

        return {
          invId,
          hydratedInvoice,
          recordedPayment,
          stockDeducted,
          createdWalkinClient,
          resolvedClientId,
        };
      });

      if (outcome.createdWalkinClient) {
        broadcastEvent('client:updated', { action: 'walkin_created' });
      }
      if (outcome.stockDeducted) {
        broadcastEvent('stock:updated', { action: 'direct_sale' });
      }
      if (outcome.recordedPayment) {
        broadcastEvent(
          'payment:recorded',
          { action: 'direct_sale', invoiceId: outcome.invId },
          outcome.resolvedClientId,
        );
        const paymentId = Number(outcome.recordedPayment.id || 0);
        if (paymentId > 0) {
          void sendPaymentReceiptEmail({
            paymentId,
            invoiceId: outcome.invId,
          }).catch(() => {});
        }
      }
      broadcastEvent(
        'invoice:updated',
        { action: 'direct_sale', invoiceId: outcome.invId },
        outcome.resolvedClientId,
      );

      res.status(201).json({
        item: outcome.hydratedInvoice,
        payment: outcome.recordedPayment,
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to complete sale.' });
    }
  });

  router.get('/quotes/:id/pdf', async (req: AuthenticatedRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid quote ID.' });
      return;
    }

    const row = db
      .prepare(
        `SELECT q.*, c.name as client_name, c.email as client_email, c.phone as client_phone, c.tax_id as client_tax_id, c.billing_address as client_billing_address, s.name as site_name
         FROM quotes q
         JOIN clients c ON c.id = q.client_id
         JOIN sites s ON s.id = q.site_id
         WHERE q.id = ?`,
      )
      .get(id) as
      | (Record<string, unknown> & {
          client_id: number;
          quote_number: string;
          client_name?: string;
          client_email?: string;
          client_phone?: string;
          client_tax_id?: string;
          client_billing_address?: string;
        })
      | undefined;

    if (!row) {
      res.status(404).json({ error: 'Quote not found.' });
      return;
    }

    if (req.user!.role === 'Client' && req.user!.client_id !== row.client_id) {
      res.status(403).json({ error: 'Permission denied.' });
      return;
    }

    const items = db
      .prepare('SELECT * FROM quote_items WHERE quote_id = ? ORDER BY id ASC')
      .all(id) as unknown as CommercialLineItem[];

    const clientDetails: PdfClientDetails = {
      name: row.client_name,
      email: row.client_email,
      phone: row.client_phone,
      tax_id: row.client_tax_id,
      billing_address: row.client_billing_address,
    };

    try {
      const settings = getAppSettings();
      const html = buildCommercialDocumentHtml({
        kind: 'Quote',
        doc: row as unknown as Parameters<typeof buildCommercialDocumentHtml>[0]['doc'],
        items,
        client: clientDetails,
        settings,
      });
      const pdfBuffer = await generatePdfBufferFromHtml(html);
      const safeFile = String(row.quote_number || `quote-${id}`).replace(/[^a-zA-Z0-9._-]/g, '_');
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${safeFile}.pdf"`);
      res.setHeader('Cache-Control', 'no-store');
      res.send(pdfBuffer);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Unable to generate quote PDF via aPDF.io.',
      });
    }
  });

  router.get('/invoices/:id/pdf', async (req: AuthenticatedRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid invoice ID.' });
      return;
    }

    const row = db
      .prepare(
        `SELECT i.*, c.name as client_name, c.email as client_email, c.phone as client_phone, c.tax_id as client_tax_id, c.billing_address as client_billing_address, s.name as site_name
         FROM invoices i
         JOIN clients c ON c.id = i.client_id
         JOIN sites s ON s.id = i.site_id
         WHERE i.id = ?`,
      )
      .get(id) as
      | (Record<string, unknown> & {
          client_id: number;
          invoice_number: string;
          client_name?: string;
          client_email?: string;
          client_phone?: string;
          client_tax_id?: string;
          client_billing_address?: string;
        })
      | undefined;

    if (!row) {
      res.status(404).json({ error: 'Invoice not found.' });
      return;
    }

    if (req.user!.role === 'Client' && req.user!.client_id !== row.client_id) {
      res.status(403).json({ error: 'Permission denied.' });
      return;
    }

    const items = db
      .prepare('SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY id ASC')
      .all(id) as unknown as CommercialLineItem[];

    const clientDetails: PdfClientDetails = {
      name: row.client_name,
      email: row.client_email,
      phone: row.client_phone,
      tax_id: row.client_tax_id,
      billing_address: row.client_billing_address,
    };

    try {
      const settings = getAppSettings();
      const html = buildCommercialDocumentHtml({
        kind: 'Invoice',
        doc: row as unknown as Parameters<typeof buildCommercialDocumentHtml>[0]['doc'],
        items,
        client: clientDetails,
        settings,
      });
      const pdfBuffer = await generatePdfBufferFromHtml(html);
      const safeFile = String(row.invoice_number || `invoice-${id}`).replace(/[^a-zA-Z0-9._-]/g, '_');
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${safeFile}.pdf"`);
      res.setHeader('Cache-Control', 'no-store');
      res.send(pdfBuffer);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Unable to generate invoice PDF via aPDF.io.',
      });
    }
  });

  router.post('/quotes/:id/email', requireRoles('Admin', 'Dispatcher'), async (req: AuthenticatedRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid quote ID.' });
      return;
    }
    try {
      const result = await emailCommercialDocument({
        kind: 'Quote',
        id,
        recipientEmail: req.body?.recipient_email ? String(req.body.recipient_email) : undefined,
        cc: req.body?.cc ?? null,
        subject: req.body?.subject ? String(req.body.subject) : undefined,
        message: req.body?.message ? String(req.body.message) : undefined,
        actorName: req.user!.name,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to email quote.',
      });
    }
  });

  router.post('/invoices/:id/email', requireRoles('Admin', 'Dispatcher'), async (req: AuthenticatedRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid invoice ID.' });
      return;
    }
    try {
      const result = await emailCommercialDocument({
        kind: 'Invoice',
        id,
        recipientEmail: req.body?.recipient_email ? String(req.body.recipient_email) : undefined,
        cc: req.body?.cc ?? null,
        subject: req.body?.subject ? String(req.body.subject) : undefined,
        message: req.body?.message ? String(req.body.message) : undefined,
        actorName: req.user!.name,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to email invoice.',
      });
    }
  });

  // ── Invoice Reminders & Client Statements ─────────────────────────────────
  router.post(
    '/invoices/send-overdue-reminders',
    requireRoles('Admin', 'Dispatcher'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const result = await sendOverdueInvoiceRemindersBulk({
          actorName: req.user!.name,
        });
        res.json(result);
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Unable to send overdue reminders.',
        });
      }
    },
  );

  router.post(
    '/invoices/:id/remind',
    requireRoles('Admin', 'Dispatcher'),
    async (req: AuthenticatedRequest, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'Invalid invoice ID.' });
        return;
      }
      try {
        const result = await sendInvoiceReminderEmail({
          invoiceId: id,
          recipientEmail: req.body?.recipient_email
            ? String(req.body.recipient_email)
            : undefined,
          cc: req.body?.cc ?? null,
          message: req.body?.message ? String(req.body.message) : undefined,
          actorName: req.user!.name,
        });
        res.json(result);
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Unable to send payment reminder.',
        });
      }
    },
  );

  router.get('/clients/:id/statement', (req: AuthenticatedRequest, res) => {
    const clientId = Number(req.params.id);
    if (!Number.isInteger(clientId) || clientId <= 0) {
      res.status(400).json({ error: 'Invalid client ID.' });
      return;
    }
    const user = req.user!;
    if (user.role === 'Client' && user.client_id !== clientId) {
      res.status(403).json({ error: 'You do not have permission to view this statement.' });
      return;
    }
    if (user.role === 'Technician') {
      res.status(403).json({ error: 'Client statements are restricted to Billing staff and clients.' });
      return;
    }
    try {
      const statement = buildClientStatementData(clientId, {
        start_date: req.query.start_date ? String(req.query.start_date) : null,
        end_date: req.query.end_date ? String(req.query.end_date) : null,
      });
      res.json(statement);
    } catch (err) {
      res.status(404).json({
        error: err instanceof Error ? err.message : 'Unable to generate client statement.',
      });
    }
  });

  router.get('/clients/:id/statement/pdf', async (req: AuthenticatedRequest, res) => {
    const clientId = Number(req.params.id);
    if (!Number.isInteger(clientId) || clientId <= 0) {
      res.status(400).json({ error: 'Invalid client ID.' });
      return;
    }
    const user = req.user!;
    if (user.role === 'Client' && user.client_id !== clientId) {
      res.status(403).json({ error: 'You do not have permission to download this statement.' });
      return;
    }
    if (user.role === 'Technician') {
      res.status(403).json({ error: 'Client statements are restricted to Billing staff and clients.' });
      return;
    }
    try {
      const statement = buildClientStatementData(clientId, {
        start_date: req.query.start_date ? String(req.query.start_date) : null,
        end_date: req.query.end_date ? String(req.query.end_date) : null,
      });
      const settings = getAppSettings();
      const html = buildClientStatementHtml(statement, settings);
      const pdfBuffer = await generatePdfBufferFromHtml(html);
      const safeCode = statement.client.client_code.replace(/[^a-zA-Z0-9._-]/g, '_');
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="Statement-${safeCode}.pdf"`);
      res.setHeader('Cache-Control', 'no-store');
      res.send(pdfBuffer);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Unable to generate statement PDF.',
      });
    }
  });

  router.post(
    '/clients/:id/statement/email',
    requireRoles('Admin', 'Dispatcher'),
    async (req: AuthenticatedRequest, res) => {
      const clientId = Number(req.params.id);
      if (!Number.isInteger(clientId) || clientId <= 0) {
        res.status(400).json({ error: 'Invalid client ID.' });
        return;
      }
      try {
        const result = await emailClientStatement({
          clientId,
          recipientEmail: req.body?.recipient_email
            ? String(req.body.recipient_email)
            : undefined,
          cc: req.body?.cc ?? null,
          message: req.body?.message ? String(req.body.message) : undefined,
          start_date: req.body?.start_date ? String(req.body.start_date) : null,
          end_date: req.body?.end_date ? String(req.body.end_date) : null,
          actorName: req.user!.name,
        });
        res.json(result);
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Unable to email client statement.',
        });
      }
    },
  );

  // ── Payments ───────────────────────────────────────────────────────────────
  router.get('/payments', (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const sql =
      user.role === 'Client'
        ? `SELECT p.*, i.invoice_number, c.name as client_name
           FROM payments p
           JOIN invoices i ON i.id = p.invoice_id
           JOIN clients c ON c.id = p.client_id
           WHERE p.client_id = ? ORDER BY p.id DESC`
        : `SELECT p.*, i.invoice_number, c.name as client_name
           FROM payments p
           JOIN invoices i ON i.id = p.invoice_id
           JOIN clients c ON c.id = p.client_id
           ORDER BY p.id DESC`;
    const items =
      user.role === 'Client' ? db.prepare(sql).all(user.client_id!) : db.prepare(sql).all();
    res.json({ items });
  });

  router.post(
    '/payments',
    requireRoles('Admin', 'Dispatcher'),
    (req: AuthenticatedRequest, res) => {
      const { invoice_id, method, reference, amount, payment_date, notes } = req.body || {};
      if (!invoice_id || !method || !reference || !amount) {
        res.status(400).json({ error: 'Invoice, method, reference, and amount are required.' });
        return;
      }
      try {
        const result = recordPaymentAndUpdateInvoice({
          invoiceId: Number(invoice_id),
          method,
          reference: String(reference),
          amount: Number(amount),
          paymentDate: payment_date ? String(payment_date) : undefined,
          notes: notes ? String(notes) : '',
          recordedBy: req.user!.name,
        });
        res.status(201).json(result);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Payment error' });
      }
    },
  );

  router.post('/payments/initiate', (req: AuthenticatedRequest, res) => {
    const invoiceId = Number(req.body?.invoice_id);
    const channel = String(req.body?.channel || 'Mobile Money');
    const inv = db.prepare('SELECT client_id FROM invoices WHERE id = ?').get(invoiceId) as
      | { client_id: number }
      | undefined;
    if (!inv) {
      res.status(404).json({ error: 'Invoice not found.' });
      return;
    }
    if (req.user!.role === 'Client' && req.user!.client_id !== inv.client_id) {
      res.status(403).json({ error: 'Cannot initiate payment for another client.' });
      return;
    }
    try {
      const session = createGatewayPaymentSession(invoiceId, channel);
      res.json({ session });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to initiate' });
    }
  });

  router.get('/payments/paystack/status', (_req, res) => {
    res.json({ status: getPaystackConfigStatus() });
  });

  router.get('/payments/paystack/transactions', (req: AuthenticatedRequest, res) => {
    const clientIdFilter = req.user!.role === 'Client' ? req.user!.client_id : null;
    res.json({ items: listPaystackTransactions(clientIdFilter) });
  });

  router.post('/payments/paystack/initialize', async (req: AuthenticatedRequest, res) => {
    const invoiceId = Number(req.body?.invoice_id);
    const amount = req.body?.amount !== undefined ? Number(req.body.amount) : undefined;
    const channel = String(req.body?.channel || 'All Channels');
    const email = req.body?.email ? String(req.body.email).trim() : undefined;
    const callbackUrl = req.body?.callback_url ? String(req.body.callback_url).trim() : undefined;

    const inv = db.prepare('SELECT client_id FROM invoices WHERE id = ?').get(invoiceId) as
      | { client_id: number }
      | undefined;
    if (!inv) {
      res.status(404).json({ error: 'Invoice not found.' });
      return;
    }
    if (req.user!.role === 'Client' && req.user!.client_id !== inv.client_id) {
      res.status(403).json({ error: 'Cannot initiate Paystack payment for another client.' });
      return;
    }
    if (req.user!.role === 'Technician') {
      res.status(403).json({ error: 'Technicians cannot initiate invoice payments.' });
      return;
    }

    try {
      const transaction = await initializePaystackTransaction({
        invoiceId,
        amount,
        channel,
        email,
        callbackUrl,
        initiatedBy: req.user!.name,
      });
      res.status(201).json({ transaction });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to initialize Paystack checkout.',
      });
    }
  });

  router.post('/payments/paystack/charge-mpesa', async (req: AuthenticatedRequest, res) => {
    const invoiceId = Number(req.body?.invoice_id);
    const amount = req.body?.amount !== undefined ? Number(req.body.amount) : undefined;
    const phone = String(req.body?.phone || '').trim();
    const email = req.body?.email ? String(req.body.email).trim() : undefined;

    const inv = db.prepare('SELECT client_id FROM invoices WHERE id = ?').get(invoiceId) as
      | { client_id: number }
      | undefined;
    if (!inv) {
      res.status(404).json({ error: 'Invoice not found.' });
      return;
    }
    if (req.user!.role === 'Client' && req.user!.client_id !== inv.client_id) {
      res.status(403).json({ error: 'Cannot initiate M-Pesa payment for another client.' });
      return;
    }
    if (req.user!.role === 'Technician') {
      res.status(403).json({ error: 'Technicians cannot initiate invoice payments.' });
      return;
    }

    try {
      const charge = await chargePaystackMpesa({
        invoiceId,
        amount,
        phone,
        email,
        initiatedBy: req.user!.name,
      });
      res.status(201).json({ charge });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to send M-Pesa STK prompt.',
      });
    }
  });

  router.post('/payments/paystack/verify', async (req: AuthenticatedRequest, res) => {
    const reference = String(req.body?.reference || '').trim();
    if (!reference) {
      res.status(400).json({ error: 'Paystack transaction reference is required.' });
      return;
    }

    if (req.user!.role === 'Client') {
      const txRow = db
        .prepare('SELECT client_id FROM payment_transactions WHERE reference = ? LIMIT 1')
        .get(reference) as { client_id: number } | undefined;
      if (txRow && txRow.client_id !== req.user!.client_id) {
        res.status(403).json({ error: 'Access denied to this Paystack transaction.' });
        return;
      }
    }

    try {
      const outcome = await verifyAndSettlePaystackTransaction(reference, req.user!.name);
      res.json(outcome);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to verify Paystack transaction.',
      });
    }
  });

  router.post(
    '/payments/mpesa/manual-verify',
    requireRoles('Admin', 'Dispatcher'),
    (req: AuthenticatedRequest, res) => {
      const invoiceId = Number(req.body?.invoice_id);
      const mpesaCode = String(req.body?.mpesa_code || '').trim();
      const amount =
        req.body?.amount !== undefined && req.body?.amount !== ''
          ? Number(req.body.amount)
          : undefined;
      const phone = req.body?.phone ? String(req.body.phone).trim() : undefined;
      const pendingTransactionId = req.body?.pending_transaction_id
        ? Number(req.body.pending_transaction_id)
        : null;
      const notes = req.body?.notes ? String(req.body.notes).trim() : '';

      if (!Number.isFinite(invoiceId) || invoiceId <= 0 || !mpesaCode) {
        res.status(400).json({ error: 'Invoice and M-Pesa confirmation code are required.' });
        return;
      }

      try {
        const result = verifyManualMpesaDeposit({
          invoiceId,
          mpesaCode,
          amount,
          phone,
          pendingTransactionId,
          notes,
          actorName: req.user!.name,
        });
        res.status(result.alreadySettled ? 200 : 201).json(result);
      } catch (err) {
        const statusCode = (err as { statusCode?: number }).statusCode || 400;
        res.status(statusCode).json({
          error: err instanceof Error ? err.message : 'Unable to verify M-Pesa confirmation code.',
        });
      }
    },
  );

  // ── Tickets, Jobcards, Parts & Timeline ────────────────────────────────────
  router.get('/tickets', (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    let sql = `
      SELECT t.*,
        c.name as client_name, c.email as client_email,
        s.name as site_name, s.address as site_address,
        a.name as asset_name, a.serial_number as asset_serial,
        u.name as assigned_tech_name,
        j.id as jobcard_id, j.jobcard_number
      FROM tickets t
      JOIN clients c ON c.id = t.client_id
      JOIN sites s ON s.id = t.site_id
      LEFT JOIN assets a ON a.id = t.asset_id
      LEFT JOIN users u ON u.id = t.assigned_tech_id
      LEFT JOIN jobcards j ON j.ticket_id = t.id
    `;
    const conditions: string[] = [];
    const params: (string | number)[] = [];

    if (user.role === 'Client') {
      conditions.push('t.client_id = ?');
      params.push(user.client_id!);
    } else if (req.query.mine === 'true' && user.role === 'Technician') {
      conditions.push('t.assigned_tech_id = ?');
      params.push(user.id);
    }

    if (req.query.status && req.query.status !== 'All') {
      conditions.push('t.status = ?');
      params.push(String(req.query.status));
    }

    if (conditions.length > 0) {
      sql += ' WHERE ' + conditions.join(' AND ');
    }
    sql += ' ORDER BY t.id DESC';

    const rows = db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
    const items = rows.map((r) => ({
      ...r,
      is_overdue: computeTicketOverdue(String(r.status), String(r.sla_cutoff_at)),
    }));
    res.json({ items });
  });

  router.get('/tickets/:id', (req: AuthenticatedRequest, res) => {
    const id = Number(req.params.id);
    const ticket = db
      .prepare(
        `SELECT t.*,
          c.name as client_name, c.email as client_email, c.contact_person as client_contact,
          s.name as site_name, s.address as site_address,
          a.name as asset_name, a.serial_number as asset_serial,
          u.name as assigned_tech_name
         FROM tickets t
         JOIN clients c ON c.id = t.client_id
         JOIN sites s ON s.id = t.site_id
         LEFT JOIN assets a ON a.id = t.asset_id
         LEFT JOIN users u ON u.id = t.assigned_tech_id
         WHERE t.id = ?`,
      )
      .get(id) as Record<string, unknown> | undefined;

    if (!ticket) {
      res.status(404).json({ error: 'Ticket not found.' });
      return;
    }
    if (req.user!.role === 'Client' && req.user!.client_id !== Number(ticket.client_id)) {
      res.status(403).json({ error: 'Access denied to this ticket.' });
      return;
    }

    const jcRow = db
      .prepare(
        `SELECT j.*, u.name as technician_name
         FROM jobcards j
         LEFT JOIN users u ON u.id = j.technician_id
         WHERE j.ticket_id = ?`,
      )
      .get(id) as Record<string, unknown> | undefined;

    const timeline = db
      .prepare('SELECT * FROM ticket_timeline WHERE ticket_id = ? ORDER BY id DESC')
      .all(id);
    const notifications = db
      .prepare('SELECT * FROM notification_logs WHERE ticket_id = ? ORDER BY id DESC')
      .all(id);

    const messagesSql =
      req.user!.role === 'Client'
        ? `SELECT * FROM ticket_messages WHERE ticket_id = ? AND is_internal = 0 AND direction != 'internal_note' ORDER BY id ASC`
        : `SELECT * FROM ticket_messages WHERE ticket_id = ? ORDER BY id ASC`;
    const rawMessages = db.prepare(messagesSql).all(id) as Array<Record<string, unknown>>;
    const messages = rawMessages.map(hydrateTicketMessage);

    const codeLabel = String(ticket.ticket_code || ticket.ticket_number);
    res.json({
      ticket: {
        ...ticket,
        reply_to_address: buildReplyToAddress(codeLabel),
        is_overdue: computeTicketOverdue(String(ticket.status), String(ticket.sla_cutoff_at)),
      },
      jobcard: hydrateJobcard(jcRow),
      timeline,
      notifications,
      messages,
    });
  });

  router.get('/tickets/:id/attachments/:fileKey', (req: AuthenticatedRequest, res) => {
    const ticketId = Number(req.params.id);
    const fileKey = String(req.params.fileKey || '');
    const ticket = db
      .prepare('SELECT id, client_id FROM tickets WHERE id = ?')
      .get(ticketId) as { id: number; client_id: number } | undefined;

    if (!ticket) {
      res.status(404).json({ error: 'Ticket not found.' });
      return;
    }
    if (req.user!.role === 'Client' && req.user!.client_id !== ticket.client_id) {
      res.status(403).json({ error: 'Access denied to this attachment.' });
      return;
    }

    const msgSql =
      req.user!.role === 'Client'
        ? `SELECT attachments_json FROM ticket_messages WHERE ticket_id = ? AND is_internal = 0 AND direction != 'internal_note'`
        : 'SELECT attachments_json FROM ticket_messages WHERE ticket_id = ?';
    const msgRows = db.prepare(msgSql).all(ticketId) as Array<{ attachments_json: string }>;

    let matchedAttachment: TicketMessageAttachment | undefined;
    for (const r of msgRows) {
      try {
        const list = JSON.parse(r.attachments_json || '[]') as TicketMessageAttachment[];
        matchedAttachment = list.find((a) => a.storage_key === fileKey);
        if (matchedAttachment) break;
      } catch {
        // Ignore malformed JSON row
      }
    }

    if (!matchedAttachment) {
      res.status(404).json({ error: 'Attachment not found on this ticket.' });
      return;
    }

    const resolvedPath = resolveStoredAttachmentPath(fileKey);
    if (!resolvedPath) {
      res.status(404).json({ error: 'Attachment file unavailable.' });
      return;
    }

    const safeDownloadName = (matchedAttachment.name || 'attachment').replace(/["\r\n]/g, '_');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Type', matchedAttachment.contentType || 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${safeDownloadName}"`);
    res.sendFile(resolvedPath);
  });

  router.post('/tickets', async (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const {
      client_id,
      site_id,
      asset_id,
      amc_contract_id,
      title,
      description,
      category,
      priority,
      assigned_tech_id,
      sla_cutoff_at,
      create_jobcard,
      scheduled_start,
      scheduled_end,
    } = req.body || {};

    const effectiveClientId = user.role === 'Client' ? user.client_id! : Number(client_id);
    if (!effectiveClientId || !site_id || !title) {
      res.status(400).json({ error: 'Client, site, and ticket title are required.' });
      return;
    }

    const client = db.prepare('SELECT * FROM clients WHERE id = ?').get(effectiveClientId) as
      | { id: number; name: string; contact_person: string; email: string }
      | undefined;
    if (!client) {
      res.status(404).json({ error: 'Client not found.' });
      return;
    }

    const effectivePriority = String(priority || 'Medium');
    const cutoffIso = sla_cutoff_at
      ? new Date(String(sla_cutoff_at)).toISOString()
      : defaultCutoffFromPriority(effectivePriority);
    const techId =
      user.role === 'Client' ? null : assigned_tech_id ? Number(assigned_tech_id) : null;
    const initialStatus = techId ? 'Assigned' : 'New';
    const now = new Date().toISOString();
    const helpdeskDomain = getHelpdeskDomain();

    const requesterEmail =
      user.role === 'Client'
        ? user.email.toLowerCase()
        : String(req.body?.requester_email || client.email || '')
            .trim()
            .toLowerCase();

    const created = runInTransaction(() => {
      const ticketCode = getNextTicketCode();
      const initialMsgId = `<ticket-${ticketCode.toLowerCase()}-${crypto.randomBytes(4).toString('hex')}@${helpdeskDomain}>`;

      const ins = db
        .prepare(
          `INSERT INTO tickets (ticket_number, ticket_code, requester_email, external_message_id, client_id, site_id, asset_id, amc_contract_id, title, description, category, priority, status, assigned_tech_id, sla_cutoff_at, sla_warning_sent, sla_breach_sent, created_by, created_at, updated_at, completed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, NULL)`,
        )
        .run(
          ticketCode,
          ticketCode,
          requesterEmail,
          initialMsgId,
          effectiveClientId,
          Number(site_id),
          asset_id ? Number(asset_id) : null,
          amc_contract_id ? Number(amc_contract_id) : null,
          String(title).trim(),
          String(description || '').trim(),
          String(category || 'Support'),
          effectivePriority,
          initialStatus,
          techId,
          cutoffIso,
          user.name,
          now,
          now,
        );

      const ticketId = Number(ins.lastInsertRowid);
      const replyToAddr = buildReplyToAddress(ticketCode);
      const cleanDesc = String(description || title).trim();

      db.prepare(
        `INSERT INTO ticket_messages (ticket_id, direction, is_internal, sender_email, sender_name, subject, body_text, stripped_reply_text, message_id_header, in_reply_to_header, attachments_json, created_at)
         VALUES (?, ?, 0, ?, ?, ?, ?, ?, ?, '', '[]', ?)`,
      ).run(
        ticketId,
        user.role === 'Client' ? 'inbound' : 'outbound',
        user.role === 'Client' ? user.email : replyToAddr,
        user.name,
        `[${ticketCode}] ${String(title).trim()}`,
        cleanDesc,
        cleanDesc,
        initialMsgId,
        now,
      );

      db.prepare(
        `INSERT INTO ticket_timeline (ticket_id, actor_name, actor_role, event_type, summary, created_at)
         VALUES (?, ?, ?, 'TICKET_CREATED', ?, ?)`,
      ).run(
        ticketId,
        user.name,
        user.role,
        `Ticket ${ticketCode} logged (${effectivePriority} priority, SLA cutoff ${cutoffIso}).`,
        now,
      );

      let jobcardNumber: string | null = null;
      if (create_jobcard || techId) {
        jobcardNumber = getNextSequentialCode('jobcards', 'jobcard_number', 'JC-2026-', 1, 3);
        const startIso = scheduled_start
          ? new Date(String(scheduled_start)).toISOString()
          : new Date(Date.now() + 30 * 60_000).toISOString();
        const endIso = scheduled_end
          ? new Date(String(scheduled_end)).toISOString()
          : cutoffIso;

        db.prepare(
          `INSERT INTO jobcards (jobcard_number, ticket_id, technician_id, scheduled_start, scheduled_end, cutoff_at, status, checklist_json, diagnosis, work_summary, technician_notes, photos_json, hours_logged, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 'Scheduled', ?, '', '', '', '[]', 0, ?, ?)`,
        ).run(
          jobcardNumber,
          ticketId,
          techId,
          startIso,
          endIso,
          cutoffIso,
          JSON.stringify([
            { id: 'chk-1', label: 'Site check-in & safety verification', done: false },
            { id: 'chk-2', label: 'Hardware/link diagnostics & root cause check', done: false },
            { id: 'chk-3', label: 'Remediation testing & client sign-off', done: false },
          ]),
          now,
          now,
        );
      }

      return { ticketId, ticketNumber: ticketCode, ticketCode, jobcardNumber, initialMsgId };
    });

    const replyToAddr = buildReplyToAddress(created.ticketCode);
    const siteRow = db.prepare('SELECT name FROM sites WHERE id = ?').get(Number(site_id)) as
      | { name: string }
      | undefined;
    const assignedTech = techId
      ? (db
          .prepare('SELECT id, name, email FROM users WHERE id = ? AND active = 1')
          .get(techId) as { id: number; name: string; email: string } | undefined)
      : undefined;

    const helpdeskAddr = getHelpdeskEmailAddress();
    const ackMsgId = `<${created.ticketCode.toLowerCase()}-notify-${Date.now()}@${helpdeskDomain}>`;
    const loggedRendered = renderEmailTemplate('ticket_logged', {
      ticket_code: created.ticketCode,
      ticket_title: String(title).trim(),
      ticket_description: String(description || title).trim(),
      ticket_status: initialStatus,
      ticket_priority: effectivePriority,
      ticket_category: String(category || 'Support'),
      client_name: client.name,
      contact_name: client.contact_person || client.name,
      site_name: siteRow?.name || 'Primary Site',
      assigned_tech_name: assignedTech?.name || 'Pending Dispatch',
      assigned_tech_email: assignedTech?.email || helpdeskAddr,
      sla_cutoff: formatReadableDate(cutoffIso),
      reply_to_email: replyToAddr,
      support_email: helpdeskAddr,
    });
    const ackSubject = loggedRendered.subject.includes(created.ticketCode)
      ? loggedRendered.subject
      : `[${created.ticketCode}] ${loggedRendered.subject}`;

    const ackSendResult = await dispatchTicketNotification({
      ticketId: created.ticketId,
      ticketCode: created.ticketCode,
      clientId: effectiveClientId,
      recipientEmail: requesterEmail,
      recipientName: client.contact_person || client.name,
      eventType: 'TICKET_CREATED',
      subject: ackSubject,
      bodyText: loggedRendered.text,
      html: loggedRendered.html,
      replyTo: replyToAddr,
      messageId: ackMsgId,
      inReplyTo: created.initialMsgId,
      references: [created.initialMsgId],
    });

    db.prepare(
      `INSERT INTO ticket_messages (ticket_id, direction, is_internal, sender_email, sender_name, subject, body_text, stripped_reply_text, message_id_header, in_reply_to_header, attachments_json, created_at)
       VALUES (?, 'outbound', 0, ?, 'Codexict CRM Support Desk', ?, ?, ?, ?, ?, '[]', ?)`,
    ).run(
      created.ticketId,
      replyToAddr,
      ackSubject,
      loggedRendered.text,
      loggedRendered.text,
      ackSendResult.message_id_header,
      created.initialMsgId,
      new Date().toISOString(),
    );

    if (assignedTech) {
      const assignMsgId = `<${created.ticketCode.toLowerCase()}-assign-${Date.now()}@${helpdeskDomain}>`;
      const assignedRendered = renderEmailTemplate('ticket_assigned', {
        ticket_code: created.ticketCode,
        ticket_title: String(title).trim(),
        ticket_description: String(description || title).trim(),
        ticket_status: 'Assigned',
        ticket_priority: effectivePriority,
        ticket_category: String(category || 'Support'),
        client_name: client.name,
        contact_name: client.contact_person || client.name,
        site_name: siteRow?.name || 'Primary Site',
        assigned_tech_name: assignedTech.name,
        assigned_tech_email: assignedTech.email,
        sla_cutoff: formatReadableDate(cutoffIso),
        reply_to_email: replyToAddr,
        support_email: helpdeskAddr,
      });
      const assignSubject = assignedRendered.subject.includes(created.ticketCode)
        ? assignedRendered.subject
        : `[${created.ticketCode}] ${assignedRendered.subject}`;

      const assignSendRes = await dispatchTicketNotification({
        ticketId: created.ticketId,
        ticketCode: created.ticketCode,
        clientId: effectiveClientId,
        recipientEmail: requesterEmail,
        recipientName: client.contact_person || client.name,
        cc: assignedTech.email,
        eventType: 'TICKET_ASSIGNED',
        subject: assignSubject,
        bodyText: assignedRendered.text,
        html: assignedRendered.html,
        replyTo: replyToAddr,
        messageId: assignMsgId,
        inReplyTo: ackSendResult.message_id_header,
        references: [created.initialMsgId, ackSendResult.message_id_header],
      });

      db.prepare(
        `INSERT INTO ticket_messages (ticket_id, direction, is_internal, sender_email, sender_name, subject, body_text, stripped_reply_text, message_id_header, in_reply_to_header, attachments_json, created_at)
         VALUES (?, 'outbound', 0, ?, 'Codexict CRM Support Desk', ?, ?, ?, ?, ?, '[]', ?)`,
      ).run(
        created.ticketId,
        replyToAddr,
        assignSubject,
        assignedRendered.text,
        assignedRendered.text,
        assignSendRes.message_id_header,
        ackSendResult.message_id_header,
        new Date().toISOString(),
      );
    }

    broadcastEvent('ticket:updated', { ticketId: created.ticketId, action: 'created' }, effectiveClientId);
    res.status(201).json({
      id: created.ticketId,
      ticket_number: created.ticketNumber,
      ticket_code: created.ticketCode,
    });
  });

  router.post('/tickets/:id/messages', async (req: AuthenticatedRequest, res) => {
    const ticketId = Number(req.params.id);
    const user = req.user!;
    const rawBody = String(req.body?.body_text || '').trim();
    const requestedInternal =
      Boolean(req.body?.is_internal) || req.body?.direction === 'internal_note';
    const customSubject = String(req.body?.subject || '').trim();

    if (!rawBody) {
      res.status(400).json({ error: 'Message text is required.' });
      return;
    }

    const ticket = db
      .prepare(
        `SELECT t.*, c.email as client_email, c.contact_person as client_contact, c.name as client_name
         FROM tickets t JOIN clients c ON c.id = t.client_id WHERE t.id = ?`,
      )
      .get(ticketId) as
      | {
          id: number;
          ticket_number: string;
          ticket_code: string | null;
          requester_email: string;
          client_id: number;
          title: string;
          status: string;
          assigned_tech_id: number | null;
          client_email: string;
          client_contact: string;
          client_name: string;
        }
      | undefined;

    if (!ticket) {
      res.status(404).json({ error: 'Ticket not found.' });
      return;
    }

    if (user.role === 'Client' && user.client_id !== ticket.client_id) {
      res.status(403).json({ error: 'Access denied to this ticket.' });
      return;
    }

    const isInternal = user.role === 'Client' ? false : requestedInternal;
    const direction: 'inbound' | 'outbound' | 'internal_note' = isInternal
      ? 'internal_note'
      : user.role === 'Client'
        ? 'inbound'
        : 'outbound';
    const codeLabel = ticket.ticket_code || ticket.ticket_number;
    const helpdeskDomain = getHelpdeskDomain();
    const replyToAddr = buildReplyToAddress(codeLabel);
    const now = new Date().toISOString();
    const threadHeaders = getTicketThreadHeaders(ticketId);
    const newMsgId = `<msg-${ticketId}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}@${helpdeskDomain}>`;
    const subjectLine =
      customSubject && customSubject.includes(codeLabel)
        ? customSubject
        : `Re: ${ticket.title} [${codeLabel}]`;

    const saved = runInTransaction(() => {
      const ins = db
        .prepare(
          `INSERT INTO ticket_messages (ticket_id, direction, is_internal, sender_email, sender_name, subject, body_text, stripped_reply_text, message_id_header, in_reply_to_header, attachments_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?)`,
        )
        .run(
          ticketId,
          direction,
          isInternal ? 1 : 0,
          user.role === 'Client' ? user.email : isInternal ? user.email : replyToAddr,
          user.name,
          isInternal ? `[Internal Note] [${codeLabel}] ${ticket.title}` : subjectLine,
          rawBody,
          rawBody,
          newMsgId,
          threadHeaders.inReplyTo || '',
          now,
        );

      db.prepare('UPDATE tickets SET updated_at = ? WHERE id = ?').run(now, ticketId);

      db.prepare(
        `INSERT INTO ticket_timeline (ticket_id, actor_name, actor_role, event_type, summary, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(
        ticketId,
        user.name,
        user.role,
        isInternal ? 'INTERNAL_NOTE' : direction === 'inbound' ? 'CLIENT_REPLY' : 'AGENT_REPLY',
        isInternal
          ? `Internal note added: "${rawBody.slice(0, 160)}"`
          : `${user.name} sent reply: "${rawBody.slice(0, 160)}"`,
        now,
      );

      const row = db
        .prepare('SELECT * FROM ticket_messages WHERE id = ?')
        .get(Number(ins.lastInsertRowid)) as Record<string, unknown>;
      return hydrateTicketMessage(row);
    });

    if (isInternal) {
      void processInternalMentions({
        body: rawBody,
        actor: user,
        sourceType: 'ticket_note',
        sourceId: Number((saved as { id?: number })?.id || 0),
        channel: 'ticket-note',
        ticketId,
        ticketCode: codeLabel,
      }).catch(() => {
        // Non-fatal mention notification guard
      });
    } else {
      if (user.role === 'Client') {
        if (ticket.assigned_tech_id) {
          const tech = db
            .prepare('SELECT name, email FROM users WHERE id = ? AND active = 1')
            .get(ticket.assigned_tech_id) as { name: string; email: string } | undefined;
          if (tech) {
            await dispatchTicketNotification({
              ticketId,
              ticketCode: codeLabel,
              clientId: ticket.client_id,
              recipientEmail: tech.email,
              recipientName: tech.name,
              eventType: 'TICKET_REPLY_RECEIVED',
              subject: subjectLine,
              bodyText: `${user.name} added a portal reply on [${codeLabel}]:\n\n${rawBody}`,
              replyTo: replyToAddr,
              messageId: newMsgId,
              inReplyTo: threadHeaders.inReplyTo,
              references: threadHeaders.references,
            });
          }
        }
      } else {
        const replyRendered = renderEmailTemplate('ticket_agent_reply', {
          ticket_code: codeLabel,
          ticket_title: ticket.title,
          ticket_status: ticket.status,
          client_name: ticket.client_name,
          contact_name: ticket.client_contact || ticket.client_name,
          reply_message: rawBody,
          agent_name: user.name,
          reply_to_email: replyToAddr,
          support_email: getHelpdeskEmailAddress(),
        });
        const finalSubject =
          customSubject && customSubject.includes(codeLabel)
            ? customSubject
            : replyRendered.subject.includes(codeLabel)
              ? replyRendered.subject
              : subjectLine;
        await dispatchTicketNotification({
          ticketId,
          ticketCode: codeLabel,
          clientId: ticket.client_id,
          recipientEmail: ticket.requester_email || ticket.client_email,
          recipientName: ticket.client_contact || ticket.client_name,
          eventType: 'TICKET_AGENT_REPLY',
          subject: finalSubject,
          bodyText: replyRendered.text,
          html: replyRendered.html,
          replyTo: replyToAddr,
          messageId: newMsgId,
          inReplyTo: threadHeaders.inReplyTo,
          references: threadHeaders.references,
        });
      }
    }

    broadcastEvent('ticket:updated', { ticketId, reason: 'message_added' }, ticket.client_id);
    res.status(201).json({ item: saved });
  });

  router.patch(
    '/tickets/:id',
    requireRoles('Admin', 'Dispatcher', 'Technician'),
    async (req: AuthenticatedRequest, res) => {
      const id = Number(req.params.id);
      const existing = db
        .prepare(
          `SELECT t.*, c.email as client_email, c.contact_person as client_contact, c.name as client_name, s.name as site_name
           FROM tickets t
           JOIN clients c ON c.id = t.client_id
           JOIN sites s ON s.id = t.site_id
           WHERE t.id = ?`,
        )
        .get(id) as
        | {
            id: number;
            ticket_number: string;
            ticket_code: string | null;
            requester_email: string;
            client_id: number;
            title: string;
            description: string;
            category: string;
            status: string;
            priority: string;
            assigned_tech_id: number | null;
            sla_cutoff_at: string;
            client_email: string;
            client_contact: string;
            client_name: string;
            site_name: string;
          }
        | undefined;

      if (!existing) {
        res.status(404).json({ error: 'Ticket not found.' });
        return;
      }

      const { status, priority, assigned_tech_id, sla_cutoff_at } = req.body || {};
      const nextStatus = status || existing.status;
      const nextPriority = priority || existing.priority;
      const nextTechId =
        assigned_tech_id !== undefined
          ? assigned_tech_id
            ? Number(assigned_tech_id)
            : null
          : existing.assigned_tech_id;
      const nextCutoff = sla_cutoff_at
        ? new Date(String(sla_cutoff_at)).toISOString()
        : existing.sla_cutoff_at;
      const now = new Date().toISOString();
      const completedAt = nextStatus === 'Completed' || nextStatus === 'Closed' ? now : null;
      const codeLabel = existing.ticket_code || existing.ticket_number;
      const helpdeskDomain = getHelpdeskDomain();
      const helpdeskAddr = getHelpdeskEmailAddress();
      const replyToAddr = buildReplyToAddress(codeLabel);
      const linkedJc = db
        .prepare('SELECT work_summary, hours_logged FROM jobcards WHERE ticket_id = ?')
        .get(id) as { work_summary?: string; hours_logged?: number } | undefined;

      const assignedNow =
        nextTechId !== null &&
        (nextTechId !== existing.assigned_tech_id ||
          (nextStatus === 'Assigned' && existing.status !== 'Assigned'));
      const closedNow = nextStatus === 'Closed' && existing.status !== 'Closed';

      runInTransaction(() => {
        db.prepare(
          `UPDATE tickets
           SET status = ?, priority = ?, assigned_tech_id = ?, sla_cutoff_at = ?, updated_at = ?, completed_at = COALESCE(?, completed_at)
           WHERE id = ?`,
        ).run(nextStatus, nextPriority, nextTechId, nextCutoff, now, completedAt, id);

        // Ensure linked jobcard reflects technician/cutoff/status changes
        const jc = db.prepare('SELECT id FROM jobcards WHERE ticket_id = ?').get(id) as
          | { id: number }
          | undefined;
        if (jc) {
          const jcStatus =
            nextStatus === 'Assigned'
              ? 'Scheduled'
              : nextStatus === 'New'
                ? 'Scheduled'
                : nextStatus;
          db.prepare(
            `UPDATE jobcards SET technician_id = ?, cutoff_at = ?, status = ?, updated_at = ? WHERE id = ?`,
          ).run(nextTechId, nextCutoff, jcStatus, now, jc.id);
        } else if (nextTechId) {
          const jcNum = getNextSequentialCode('jobcards', 'jobcard_number', 'JC-2026-', 1, 3);
          db.prepare(
            `INSERT INTO jobcards (jobcard_number, ticket_id, technician_id, scheduled_start, scheduled_end, cutoff_at, status, checklist_json, photos_json, hours_logged, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, 'Scheduled', ?, '[]', 0, ?, ?)`,
          ).run(
            jcNum,
            id,
            nextTechId,
            now,
            nextCutoff,
            nextCutoff,
            JSON.stringify([
              { id: 'chk-1', label: 'Site check-in & safety verification', done: false },
              { id: 'chk-2', label: 'Hardware diagnostics & repair', done: false },
              { id: 'chk-3', label: 'Verification & client sign-off', done: false },
            ]),
            now,
            now,
          );
        }

        db.prepare(
          `INSERT INTO ticket_timeline (ticket_id, actor_name, actor_role, event_type, summary, created_at)
           VALUES (?, ?, ?, 'TICKET_UPDATED', ?, ?)`,
        ).run(
          id,
          req.user!.name,
          req.user!.role,
          `Status: ${nextStatus} | Priority: ${nextPriority} | Cutoff: ${nextCutoff}`,
          now,
        );
      });

      const assignedTech = nextTechId
        ? (db
            .prepare('SELECT id, name, email FROM users WHERE id = ? AND active = 1')
            .get(nextTechId) as { id: number; name: string; email: string } | undefined)
        : undefined;

      // Only notify client when: (1) Ticket Assigned (CC assigned tech), or (2) Ticket Closed
      if (assignedNow && assignedTech) {
        const threadHeaders = getTicketThreadHeaders(id);
        const assignMsgId = `<assign-${id}-${Date.now()}@${helpdeskDomain}>`;
        const rendered = renderEmailTemplate('ticket_assigned', {
          ticket_code: codeLabel,
          ticket_title: existing.title,
          ticket_description: existing.description,
          ticket_status: nextStatus,
          ticket_priority: nextPriority,
          ticket_category: existing.category,
          client_name: existing.client_name,
          contact_name: existing.client_contact || existing.client_name,
          site_name: existing.site_name,
          assigned_tech_name: assignedTech.name,
          assigned_tech_email: assignedTech.email,
          sla_cutoff: formatReadableDate(nextCutoff),
          reply_to_email: replyToAddr,
          support_email: helpdeskAddr,
        });
        const assignSubject = rendered.subject.includes(codeLabel)
          ? rendered.subject
          : `[${codeLabel}] ${rendered.subject}`;

        const sendRes = await dispatchTicketNotification({
          ticketId: id,
          ticketCode: codeLabel,
          clientId: existing.client_id,
          recipientEmail: existing.requester_email || existing.client_email,
          recipientName: existing.client_contact || existing.client_name,
          cc: assignedTech.email,
          eventType: 'TICKET_ASSIGNED',
          subject: assignSubject,
          bodyText: rendered.text,
          html: rendered.html,
          replyTo: replyToAddr,
          messageId: assignMsgId,
          inReplyTo: threadHeaders.inReplyTo,
          references: threadHeaders.references,
        });

        db.prepare(
          `INSERT INTO ticket_messages (ticket_id, direction, is_internal, sender_email, sender_name, subject, body_text, stripped_reply_text, message_id_header, in_reply_to_header, attachments_json, created_at)
           VALUES (?, 'outbound', 0, ?, ?, ?, ?, ?, ?, ?, '[]', ?)`,
        ).run(
          id,
          replyToAddr,
          `${req.user!.name} (Ticket Assigned)`,
          assignSubject,
          rendered.text,
          rendered.text,
          sendRes.message_id_header,
          threadHeaders.inReplyTo || '',
          now,
        );
      }

      if (closedNow) {
        const threadHeaders = getTicketThreadHeaders(id);
        const closeMsgId = `<closed-${id}-${Date.now()}@${helpdeskDomain}>`;
        const rendered = renderEmailTemplate('ticket_closed', {
          ticket_code: codeLabel,
          ticket_title: existing.title,
          ticket_description: existing.description,
          ticket_status: 'Closed',
          ticket_priority: nextPriority,
          ticket_category: existing.category,
          client_name: existing.client_name,
          contact_name: existing.client_contact || existing.client_name,
          site_name: existing.site_name,
          assigned_tech_name: assignedTech?.name || 'Support Team',
          assigned_tech_email: assignedTech?.email || helpdeskAddr,
          sla_cutoff: formatReadableDate(nextCutoff),
          closed_at: formatReadableDate(now),
          work_summary: linkedJc?.work_summary?.trim() || 'Issue resolved and ticket closed.',
          hours_logged: linkedJc?.hours_logged ?? 0,
          reply_to_email: replyToAddr,
          support_email: helpdeskAddr,
        });
        const closeSubject = rendered.subject.includes(codeLabel)
          ? rendered.subject
          : `[${codeLabel}] ${rendered.subject}`;

        const sendRes = await dispatchTicketNotification({
          ticketId: id,
          ticketCode: codeLabel,
          clientId: existing.client_id,
          recipientEmail: existing.requester_email || existing.client_email,
          recipientName: existing.client_contact || existing.client_name,
          eventType: 'TICKET_CLOSED',
          subject: closeSubject,
          bodyText: rendered.text,
          html: rendered.html,
          replyTo: replyToAddr,
          messageId: closeMsgId,
          inReplyTo: threadHeaders.inReplyTo,
          references: threadHeaders.references,
        });

        db.prepare(
          `INSERT INTO ticket_messages (ticket_id, direction, is_internal, sender_email, sender_name, subject, body_text, stripped_reply_text, message_id_header, in_reply_to_header, attachments_json, created_at)
           VALUES (?, 'outbound', 0, ?, ?, ?, ?, ?, ?, ?, '[]', ?)`,
        ).run(
          id,
          replyToAddr,
          `${req.user!.name} (Ticket Closed)`,
          closeSubject,
          rendered.text,
          rendered.text,
          sendRes.message_id_header,
          threadHeaders.inReplyTo || '',
          now,
        );
      }

      broadcastEvent('ticket:updated', { ticketId: id }, existing.client_id);
      res.json({ ok: true });
    },
  );

  // ── Jobcards ───────────────────────────────────────────────────────────────
  router.get('/jobcards', (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    let sql = `
      SELECT j.*,
        t.ticket_number, t.title as ticket_title, t.priority as ticket_priority, t.client_id,
        c.name as client_name, s.name as site_name, s.address as site_address,
        a.name as asset_name, u.name as technician_name
      FROM jobcards j
      JOIN tickets t ON t.id = j.ticket_id
      JOIN clients c ON c.id = t.client_id
      JOIN sites s ON s.id = t.site_id
      LEFT JOIN assets a ON a.id = t.asset_id
      LEFT JOIN users u ON u.id = j.technician_id
    `;
    const params: (string | number)[] = [];
    if (user.role === 'Client') {
      sql += ' WHERE t.client_id = ?';
      params.push(user.client_id!);
    } else if (user.role === 'Technician' && req.query.mine === 'true') {
      sql += ' WHERE j.technician_id = ?';
      params.push(user.id);
    }
    sql += ' ORDER BY j.id DESC';
    const rows = db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
    res.json({ items: rows.map((r) => hydrateJobcard(r)) });
  });

  router.get('/jobcards/:id/pdf', async (req: AuthenticatedRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isFinite(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid jobcard ID.' });
      return;
    }

    const row = db
      .prepare(
        `SELECT j.*, t.ticket_number, t.ticket_code, t.title as ticket_title, t.priority as ticket_priority, t.category as ticket_category, t.client_id,
                c.name as client_name, s.name as site_name, s.address as site_address, a.name as asset_name, u.name as technician_name
         FROM jobcards j
         JOIN tickets t ON t.id = j.ticket_id
         JOIN clients c ON c.id = t.client_id
         JOIN sites s ON s.id = t.site_id
         LEFT JOIN assets a ON a.id = t.asset_id
         LEFT JOIN users u ON u.id = j.technician_id
         WHERE j.id = ?`,
      )
      .get(id) as (Record<string, unknown> & { client_id: number; jobcard_number: string }) | undefined;

    if (!row) {
      res.status(404).json({ error: 'Jobcard not found.' });
      return;
    }

    if (req.user!.role === 'Client' && row.client_id !== req.user!.client_id) {
      res.status(403).json({ error: 'You do not have access to this jobcard.' });
      return;
    }

    const hydrated = hydrateJobcard(row) as Record<string, unknown>;
    const settings = getAppSettings();
    const html = buildJobcardPdfHtml(
      {
        jobcard_number: String(hydrated.jobcard_number || `JC-${id}`),
        ticket_number: String(hydrated.ticket_number || ''),
        ticket_code: hydrated.ticket_code ? String(hydrated.ticket_code) : null,
        ticket_title: String(hydrated.ticket_title || ''),
        ticket_priority: hydrated.ticket_priority ? String(hydrated.ticket_priority) : undefined,
        ticket_category: hydrated.ticket_category ? String(hydrated.ticket_category) : undefined,
        client_name: String(hydrated.client_name || 'Client'),
        site_name: String(hydrated.site_name || ''),
        site_address: hydrated.site_address ? String(hydrated.site_address) : undefined,
        asset_name: hydrated.asset_name ? String(hydrated.asset_name) : null,
        technician_name: hydrated.technician_name ? String(hydrated.technician_name) : null,
        status: String(hydrated.status || 'Scheduled'),
        scheduled_start: hydrated.scheduled_start ? String(hydrated.scheduled_start) : null,
        scheduled_end: hydrated.scheduled_end ? String(hydrated.scheduled_end) : null,
        hours_logged: Number(hydrated.hours_logged || 0),
        checklist: Array.isArray(hydrated.checklist) ? hydrated.checklist : [],
        diagnosis: String(hydrated.diagnosis || ''),
        work_summary: String(hydrated.work_summary || ''),
        technician_notes: String(hydrated.technician_notes || ''),
        parts: Array.isArray(hydrated.parts) ? hydrated.parts : [],
        client_signoff_name: hydrated.client_signoff_name ? String(hydrated.client_signoff_name) : null,
        client_signoff_at: hydrated.client_signoff_at ? String(hydrated.client_signoff_at) : null,
        client_signature_data: hydrated.client_signature_data
          ? String(hydrated.client_signature_data)
          : null,
        updated_at: hydrated.updated_at ? String(hydrated.updated_at) : null,
      },
      settings,
    );

    const safeFile = String(row.jobcard_number || `JC-${id}`).replace(/[^a-zA-Z0-9._-]/g, '_');
    if (String(req.query.format || '').toLowerCase() === 'html') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.send(html);
      return;
    }

    try {
      const pdfBuffer = await generatePdfBufferFromHtml(html);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="Jobcard-${safeFile}.pdf"`);
      res.setHeader('Cache-Control', 'no-store');
      res.send(pdfBuffer);
    } catch (err) {
      res.status(503).json({
        error: err instanceof Error ? err.message : 'Unable to generate jobcard PDF.',
      });
    }
  });

  router.patch(
    '/jobcards/:id',
    requireRoles('Admin', 'Dispatcher', 'Technician'),
    async (req: AuthenticatedRequest, res) => {
      const id = Number(req.params.id);
      const jc = db
        .prepare(
          `SELECT j.*, t.id as ticket_id, t.ticket_number, t.ticket_code, t.requester_email, t.title as ticket_title, t.description as ticket_description, t.priority as ticket_priority, t.category as ticket_category, t.status as ticket_status, t.client_id, t.amc_contract_id,
             c.email as client_email, c.contact_person as client_contact, c.name as client_name, s.name as site_name
           FROM jobcards j
           JOIN tickets t ON t.id = j.ticket_id
           JOIN clients c ON c.id = t.client_id
           JOIN sites s ON s.id = t.site_id
           WHERE j.id = ?`,
        )
        .get(id) as
        | {
            id: number;
            jobcard_number: string;
            ticket_id: number;
            ticket_number: string;
            ticket_code: string | null;
            requester_email: string;
            ticket_title: string;
            ticket_description: string;
            ticket_priority: string;
            ticket_category: string;
            ticket_status: string;
            client_id: number;
            amc_contract_id: number | null;
            client_email: string;
            client_contact: string;
            client_name: string;
            site_name: string;
            status: string;
            technician_id: number | null;
            checklist_json: string;
            diagnosis: string;
            work_summary: string;
            technician_notes: string;
            photos_json: string;
            hours_logged: number;
            client_signoff_name: string | null;
            client_signoff_at: string | null;
            client_signature_data: string | null;
            cutoff_at: string;
          }
        | undefined;

      if (!jc) {
        res.status(404).json({ error: 'Jobcard not found.' });
        return;
      }

      const {
        status,
        technician_id,
        checklist,
        diagnosis,
        work_summary,
        technician_notes,
        photos,
        hours_logged,
        client_signoff_name,
        client_signature_data,
        cutoff_at,
      } = req.body || {};

      let nextSignatureData: string | null = jc.client_signature_data ?? null;
      if (client_signature_data !== undefined) {
        if (client_signature_data === null || client_signature_data === '') {
          nextSignatureData = null;
        } else if (isValidPngSignatureDataUri(client_signature_data)) {
          nextSignatureData = client_signature_data.trim();
        } else {
          res.status(400).json({
            error: 'Invalid signature image. Expected a PNG data URL under 250 KB.',
          });
          return;
        }
      }

      const now = new Date().toISOString();
      const nextStatus = status || jc.status;
      const nextChecklist = checklist ? JSON.stringify(checklist) : jc.checklist_json;
      const nextPhotos = photos ? JSON.stringify(photos) : jc.photos_json;
      const nextSignoffName =
        client_signoff_name !== undefined ? client_signoff_name : jc.client_signoff_name;
      const nextSignoffAt =
        (client_signoff_name || nextSignatureData) && !jc.client_signoff_at
          ? now
          : jc.client_signoff_at;
      const nextHours =
        hours_logged !== undefined ? Number(hours_logged) : Number(jc.hours_logged || 0);
      const nextCutoff = cutoff_at ? new Date(String(cutoff_at)).toISOString() : jc.cutoff_at;
      const nextTechId =
        technician_id !== undefined
          ? technician_id
            ? Number(technician_id)
            : null
          : jc.technician_id;

      const assignedNow = nextTechId !== null && nextTechId !== jc.technician_id;
      const closedNow = nextStatus === 'Closed' && jc.status !== 'Closed';

      runInTransaction(() => {
        db.prepare(
          `UPDATE jobcards
           SET status = ?, technician_id = ?, checklist_json = ?, diagnosis = ?, work_summary = ?, technician_notes = ?, photos_json = ?, hours_logged = ?, client_signoff_name = ?, client_signoff_at = ?, client_signature_data = ?, cutoff_at = ?, updated_at = ?
           WHERE id = ?`,
        ).run(
          nextStatus,
          nextTechId,
          nextChecklist,
          diagnosis !== undefined ? String(diagnosis) : jc.diagnosis,
          work_summary !== undefined ? String(work_summary) : jc.work_summary,
          technician_notes !== undefined ? String(technician_notes) : jc.technician_notes,
          nextPhotos,
          nextHours,
          nextSignoffName,
          nextSignoffAt,
          nextSignatureData,
          nextCutoff,
          now,
          id,
        );

        const mappedTicketStatus =
          nextStatus === 'Scheduled' ? 'Assigned' : nextStatus;
        const completedAt =
          nextStatus === 'Completed' || nextStatus === 'Closed' ? now : null;

        db.prepare(
          `UPDATE tickets
           SET status = ?, assigned_tech_id = ?, sla_cutoff_at = ?, updated_at = ?, completed_at = COALESCE(?, completed_at)
           WHERE id = ?`,
        ).run(mappedTicketStatus, nextTechId, nextCutoff, now, completedAt, jc.ticket_id);

        // If completing for the first time and linked to AMC contract, increment AMC hours & visits
        if (
          nextStatus === 'Completed' &&
          jc.status !== 'Completed' &&
          jc.amc_contract_id
        ) {
          db.prepare(
            `UPDATE amc_contracts
             SET used_hours = used_hours + ?, used_visits = used_visits + 1
             WHERE id = ?`,
          ).run(Math.max(0.5, nextHours), jc.amc_contract_id);
        }

        db.prepare(
          `INSERT INTO ticket_timeline (ticket_id, actor_name, actor_role, event_type, summary, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        ).run(
          jc.ticket_id,
          req.user!.name,
          req.user!.role,
          nextStatus === 'Completed' || nextStatus === 'Closed'
            ? 'TICKET_COMPLETED'
            : 'JOBCARD_PROGRESS',
          `Jobcard ${jc.jobcard_number} updated (${nextStatus})${nextSignoffName ? ` — Signed off by ${nextSignoffName}` : ''}.`,
          now,
        );
      });

      const codeLabel = jc.ticket_code || jc.ticket_number;
      const helpdeskDomain = getHelpdeskDomain();
      const helpdeskAddr = getHelpdeskEmailAddress();
      const replyToAddr = buildReplyToAddress(codeLabel);
      const assignedTech = nextTechId
        ? (db
            .prepare('SELECT id, name, email FROM users WHERE id = ? AND active = 1')
            .get(nextTechId) as { id: number; name: string; email: string } | undefined)
        : undefined;

      // Only notify client when technician is assigned (CC tech) or ticket/jobcard is Closed
      if (assignedNow && assignedTech) {
        const threadHeaders = getTicketThreadHeaders(jc.ticket_id);
        const assignMsgId = `<jc-assign-${jc.id}-${Date.now()}@${helpdeskDomain}>`;
        const rendered = renderEmailTemplate('ticket_assigned', {
          ticket_code: codeLabel,
          ticket_title: jc.ticket_title,
          ticket_description: jc.ticket_description,
          ticket_status: nextStatus === 'Scheduled' ? 'Assigned' : nextStatus,
          ticket_priority: jc.ticket_priority,
          ticket_category: jc.ticket_category,
          client_name: jc.client_name,
          contact_name: jc.client_contact || jc.client_name,
          site_name: jc.site_name,
          assigned_tech_name: assignedTech.name,
          assigned_tech_email: assignedTech.email,
          sla_cutoff: formatReadableDate(nextCutoff),
          reply_to_email: replyToAddr,
          support_email: helpdeskAddr,
        });
        const assignSubject = rendered.subject.includes(codeLabel)
          ? rendered.subject
          : `[${codeLabel}] ${rendered.subject}`;

        const sendRes = await dispatchTicketNotification({
          ticketId: jc.ticket_id,
          ticketCode: codeLabel,
          clientId: jc.client_id,
          recipientEmail: jc.requester_email || jc.client_email,
          recipientName: jc.client_contact || jc.client_name,
          cc: assignedTech.email,
          eventType: 'TICKET_ASSIGNED',
          subject: assignSubject,
          bodyText: rendered.text,
          html: rendered.html,
          replyTo: replyToAddr,
          messageId: assignMsgId,
          inReplyTo: threadHeaders.inReplyTo,
          references: threadHeaders.references,
        });

        db.prepare(
          `INSERT INTO ticket_messages (ticket_id, direction, is_internal, sender_email, sender_name, subject, body_text, stripped_reply_text, message_id_header, in_reply_to_header, attachments_json, created_at)
           VALUES (?, 'outbound', 0, ?, ?, ?, ?, ?, ?, ?, '[]', ?)`,
        ).run(
          jc.ticket_id,
          replyToAddr,
          `${req.user!.name} (Ticket Assigned)`,
          assignSubject,
          rendered.text,
          rendered.text,
          sendRes.message_id_header,
          threadHeaders.inReplyTo || '',
          now,
        );
      }

      if (closedNow) {
        const threadHeaders = getTicketThreadHeaders(jc.ticket_id);
        const closeMsgId = `<jc-closed-${jc.id}-${Date.now()}@${helpdeskDomain}>`;
        const rendered = renderEmailTemplate('ticket_closed', {
          ticket_code: codeLabel,
          ticket_title: jc.ticket_title,
          ticket_description: jc.ticket_description,
          ticket_status: 'Closed',
          ticket_priority: jc.ticket_priority,
          ticket_category: jc.ticket_category,
          client_name: jc.client_name,
          contact_name: jc.client_contact || jc.client_name,
          site_name: jc.site_name,
          assigned_tech_name: assignedTech?.name || 'Support Team',
          assigned_tech_email: assignedTech?.email || helpdeskAddr,
          sla_cutoff: formatReadableDate(nextCutoff),
          closed_at: formatReadableDate(now),
          work_summary:
            (work_summary !== undefined ? String(work_summary) : jc.work_summary)?.trim() ||
            'Service completed and ticket closed.',
          hours_logged: nextHours,
          reply_to_email: replyToAddr,
          support_email: helpdeskAddr,
        });
        const closeSubject = rendered.subject.includes(codeLabel)
          ? rendered.subject
          : `[${codeLabel}] ${rendered.subject}`;

        const sendRes = await dispatchTicketNotification({
          ticketId: jc.ticket_id,
          ticketCode: codeLabel,
          clientId: jc.client_id,
          recipientEmail: jc.requester_email || jc.client_email,
          recipientName: jc.client_contact || jc.client_name,
          eventType: 'TICKET_CLOSED',
          subject: closeSubject,
          bodyText: rendered.text,
          html: rendered.html,
          replyTo: replyToAddr,
          messageId: closeMsgId,
          inReplyTo: threadHeaders.inReplyTo,
          references: threadHeaders.references,
        });

        db.prepare(
          `INSERT INTO ticket_messages (ticket_id, direction, is_internal, sender_email, sender_name, subject, body_text, stripped_reply_text, message_id_header, in_reply_to_header, attachments_json, created_at)
           VALUES (?, 'outbound', 0, ?, ?, ?, ?, ?, ?, ?, '[]', ?)`,
        ).run(
          jc.ticket_id,
          replyToAddr,
          `${req.user!.name} (Ticket Closed)`,
          closeSubject,
          rendered.text,
          rendered.text,
          sendRes.message_id_header,
          threadHeaders.inReplyTo || '',
          now,
        );
      }

      broadcastEvent('jobcard:updated', { jobcardId: id, ticketId: jc.ticket_id }, jc.client_id);
      const updated = db
        .prepare(
          `SELECT j.*, u.name as technician_name
           FROM jobcards j LEFT JOIN users u ON u.id = j.technician_id WHERE j.id = ?`,
        )
        .get(id) as Record<string, unknown>;
      res.json({ item: hydrateJobcard(updated) });
    },
  );

  router.post(
    '/jobcards/:id/parts',
    requireRoles('Admin', 'Dispatcher', 'Technician'),
    (req: AuthenticatedRequest, res) => {
      const jobcardId = Number(req.params.id);
      const { stock_item_id, quantity, mode, serial_numbers } = req.body || {};
      const qty = Number(quantity);
      const partStatus = mode === 'Issued' ? 'Issued' : 'Reserved';

      if (!stock_item_id || !Number.isInteger(qty) || qty <= 0) {
        res.status(400).json({ error: 'Valid stock item and positive integer quantity required.' });
        return;
      }

      try {
        const result = runInTransaction(() => {
          const jc = db
            .prepare(
              `SELECT j.id, j.jobcard_number, j.ticket_id, t.client_id
               FROM jobcards j JOIN tickets t ON t.id = j.ticket_id WHERE j.id = ?`,
            )
            .get(jobcardId) as
            | { id: number; jobcard_number: string; ticket_id: number; client_id: number }
            | undefined;
          if (!jc) throw new Error('Jobcard not found.');

          const stock = db.prepare('SELECT * FROM stock_items WHERE id = ?').get(Number(stock_item_id)) as
            | {
                id: number;
                name: string;
                qty_on_hand: number;
                qty_reserved: number;
                selling_price: number;
              }
            | undefined;
          if (!stock) throw new Error('Stock item not found.');

          const available = stock.qty_on_hand - stock.qty_reserved;
          if (available < qty) {
            throw new Error(`Only ${available} unreserved units available for ${stock.name}.`);
          }

          if (partStatus === 'Issued') {
            db.prepare('UPDATE stock_items SET qty_on_hand = qty_on_hand - ? WHERE id = ?').run(
              qty,
              stock.id,
            );
          } else {
            db.prepare('UPDATE stock_items SET qty_reserved = qty_reserved + ? WHERE id = ?').run(
              qty,
              stock.id,
            );
          }

          const now = new Date().toISOString();
          const ins = db
            .prepare(
              `INSERT INTO jobcard_parts (jobcard_id, stock_item_id, quantity, status, serial_numbers, unit_price, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
              jobcardId,
              stock.id,
              qty,
              partStatus,
              String(serial_numbers || ''),
              stock.selling_price,
              now,
            );

          db.prepare(
            `INSERT INTO stock_movements (stock_item_id, movement_type, quantity, reference_type, reference_id, serial_batch_notes, performed_by, notes, created_at)
             VALUES (?, ?, ?, 'Jobcard', ?, ?, ?, ?, ?)`,
          ).run(
            stock.id,
            partStatus,
            -qty,
            jc.jobcard_number,
            String(serial_numbers || ''),
            req.user!.name,
            `${partStatus} on jobcard ${jc.jobcard_number}`,
            now,
          );

          db.prepare(
            `INSERT INTO ticket_timeline (ticket_id, actor_name, actor_role, event_type, summary, created_at)
             VALUES (?, ?, ?, 'PARTS_ALLOCATED', ?, ?)`,
          ).run(
            jc.ticket_id,
            req.user!.name,
            req.user!.role,
            `${qty}x ${stock.name} ${partStatus.toLowerCase()} on ${jc.jobcard_number}.`,
            now,
          );

          return { partId: Number(ins.lastInsertRowid), clientId: jc.client_id };
        });

        broadcastEvent('stock:updated', { jobcardId });
        broadcastEvent('jobcard:updated', { jobcardId }, result.clientId);
        res.status(201).json({ ok: true, id: result.partId });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Part allocation failed' });
      }
    },
  );

  router.patch(
    '/jobcards/:id/parts/:partId',
    requireRoles('Admin', 'Dispatcher', 'Technician'),
    (req: AuthenticatedRequest, res) => {
      const jobcardId = Number(req.params.id);
      const partId = Number(req.params.partId);
      const nextStatus = String(req.body?.status || '') as 'Issued' | 'Returned';

      if (!['Issued', 'Returned'].includes(nextStatus)) {
        res.status(400).json({ error: 'Status must be Issued or Returned.' });
        return;
      }

      try {
        const clientId = runInTransaction(() => {
          const part = db
            .prepare(
              `SELECT jp.*, j.jobcard_number, j.ticket_id, t.client_id
               FROM jobcard_parts jp
               JOIN jobcards j ON j.id = jp.jobcard_id
               JOIN tickets t ON t.id = j.ticket_id
               WHERE jp.id = ? AND jp.jobcard_id = ?`,
            )
            .get(partId, jobcardId) as
            | {
                id: number;
                stock_item_id: number;
                quantity: number;
                status: string;
                serial_numbers: string;
                jobcard_number: string;
                ticket_id: number;
                client_id: number;
              }
            | undefined;

          if (!part) throw new Error('Part allocation not found.');
          if (part.status !== 'Reserved') {
            throw new Error(`Part is already ${part.status}.`);
          }

          const now = new Date().toISOString();
          if (nextStatus === 'Issued') {
            db.prepare(
              `UPDATE stock_items SET qty_reserved = MAX(0, qty_reserved - ?), qty_on_hand = MAX(0, qty_on_hand - ?) WHERE id = ?`,
            ).run(part.quantity, part.quantity, part.stock_item_id);
          } else {
            db.prepare(
              `UPDATE stock_items SET qty_reserved = MAX(0, qty_reserved - ?) WHERE id = ?`,
            ).run(part.quantity, part.stock_item_id);
          }

          db.prepare('UPDATE jobcard_parts SET status = ? WHERE id = ?').run(nextStatus, partId);
          db.prepare(
            `INSERT INTO stock_movements (stock_item_id, movement_type, quantity, reference_type, reference_id, serial_batch_notes, performed_by, notes, created_at)
             VALUES (?, ?, ?, 'Jobcard', ?, ?, ?, ?, ?)`,
          ).run(
            part.stock_item_id,
            nextStatus,
            nextStatus === 'Returned' ? part.quantity : -part.quantity,
            part.jobcard_number,
            part.serial_numbers,
            req.user!.name,
            `Reserved part marked ${nextStatus} on ${part.jobcard_number}`,
            now,
          );

          return part.client_id;
        });

        broadcastEvent('stock:updated', { jobcardId });
        broadcastEvent('jobcard:updated', { jobcardId }, clientId);
        res.json({ ok: true });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Update failed' });
      }
    },
  );

  // ── Notification Logs ──────────────────────────────────────────────────────
  router.get('/notifications', (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const sql =
      user.role === 'Client'
        ? `SELECT n.*, t.ticket_number
           FROM notification_logs n
           JOIN tickets t ON t.id = n.ticket_id
           WHERE t.client_id = ? ORDER BY n.id DESC LIMIT 100`
        : `SELECT n.*, t.ticket_number
           FROM notification_logs n
           LEFT JOIN tickets t ON t.id = n.ticket_id
           ORDER BY n.id DESC LIMIT 100`;
    const items =
      user.role === 'Client' ? db.prepare(sql).all(user.client_id!) : db.prepare(sql).all();
    res.json({ items });
  });

  // ── Inbound Email Ingestion & Helpdesk Monitor ────────────────────────────
  router.get('/inbound-email', (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const sql =
      user.role === 'Client'
        ? `SELECT ie.*, c.name as matched_client_name, t.ticket_number
           FROM inbound_emails ie
           LEFT JOIN clients c ON c.id = ie.matched_client_id
           LEFT JOIN tickets t ON t.id = ie.ticket_id
           WHERE ie.matched_client_id = ?
           ORDER BY ie.id DESC LIMIT 100`
        : `SELECT ie.*, c.name as matched_client_name, t.ticket_number
           FROM inbound_emails ie
           LEFT JOIN clients c ON c.id = ie.matched_client_id
           LEFT JOIN tickets t ON t.id = ie.ticket_id
           ORDER BY ie.id DESC LIMIT 100`;
    const items =
      user.role === 'Client' ? db.prepare(sql).all(user.client_id!) : db.prepare(sql).all();
    res.json({ items, config: getInboundEmailConfigStatus() });
  });

  router.post('/inbound-email/test', async (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const fromEmail =
      user.role === 'Client' ? user.email : String(req.body?.from || '').trim();
    const fromName =
      user.role === 'Client' ? user.name : String(req.body?.fromName || '').trim();
    const toEmail = String(req.body?.to || getHelpdeskEmailAddress()).trim();
    const subject = String(req.body?.subject || '').trim();
    const bodyText = String(req.body?.bodyText || '').trim();

    if (!fromEmail || !subject) {
      res.status(400).json({ error: 'Sender email and subject are required.' });
      return;
    }

    try {
      const record = await processInboundEmail({
        from: fromEmail,
        fromName,
        to: toEmail,
        subject,
        bodyText,
        sourceChannel: 'Test Simulator',
      });
      res.status(201).json({ item: record });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Processing failed' });
    }
  });

  router.post(
    '/inbound-email/poll',
    requireRoles('Admin', 'Dispatcher'),
    async (_req, res) => {
      const result = await pollImapHelpdeskInbox();
      res.json({ ...result, config: getInboundEmailConfigStatus() });
    },
  );

  // ── Project Cost Tracker ───────────────────────────────────────────────────
  router.get('/projects', requireRoles('Admin', 'Dispatcher', 'Technician'), (_req, res) => {
    const rows = db
      .prepare(
        `SELECT p.*, c.name as client_name, s.name as site_name,
                q.quote_number, i.invoice_number, u.name as project_manager_name
         FROM projects p
         JOIN clients c ON c.id = p.client_id
         JOIN sites s ON s.id = p.site_id
         LEFT JOIN quotes q ON q.id = p.quote_id
         LEFT JOIN invoices i ON i.id = p.invoice_id
         LEFT JOIN users u ON u.id = p.project_manager_id
         ORDER BY p.id DESC`,
      )
      .all() as Array<Record<string, unknown>>;

    const items = rows.map((row) => hydrateProject(row, true));
    res.json({ items });
  });

  router.get('/projects/:id', requireRoles('Admin', 'Dispatcher', 'Technician'), (req, res) => {
    const id = Number(req.params.id);
    const row = db
      .prepare(
        `SELECT p.*, c.name as client_name, s.name as site_name,
                q.quote_number, i.invoice_number, u.name as project_manager_name
         FROM projects p
         JOIN clients c ON c.id = p.client_id
         JOIN sites s ON s.id = p.site_id
         LEFT JOIN quotes q ON q.id = p.quote_id
         LEFT JOIN invoices i ON i.id = p.invoice_id
         LEFT JOIN users u ON u.id = p.project_manager_id
         WHERE p.id = ?`,
      )
      .get(id) as Record<string, unknown> | undefined;

    if (!row) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }
    res.json({ item: hydrateProject(row, true) });
  });

  router.post('/projects', requireRoles('Admin', 'Dispatcher'), (req: AuthenticatedRequest, res) => {
    const {
      client_id,
      site_id,
      quote_id,
      invoice_id,
      project_manager_id,
      title,
      description,
      category,
      status,
      start_date,
      target_end_date,
      budget_amount,
      contract_value,
      notes,
    } = req.body || {};

    const clientId = Number(client_id);
    const siteId = Number(site_id);
    const cleanTitle = String(title || '').trim();
    if (!clientId || !siteId || !cleanTitle) {
      res.status(400).json({ error: 'Client, site, and project title are required.' });
      return;
    }

    const siteRow = db
      .prepare('SELECT id, client_id FROM sites WHERE id = ?')
      .get(siteId) as { id: number; client_id: number } | undefined;
    if (!siteRow || siteRow.client_id !== clientId) {
      res.status(400).json({ error: 'Selected site does not belong to the selected client.' });
      return;
    }

    const cleanCategory = PROJECT_CATEGORIES.includes(category) ? category : 'Infrastructure';
    const cleanStatus = PROJECT_STATUSES.includes(status) ? status : 'Planning';
    const budget = Number(budget_amount ?? 0);
    const contractVal = Number(contract_value ?? 0);
    if (!Number.isFinite(budget) || budget < 0 || !Number.isFinite(contractVal) || contractVal < 0) {
      res.status(400).json({ error: 'Budget and contract value must be valid non-negative numbers.' });
      return;
    }

    const now = new Date().toISOString();
    const today = now.slice(0, 10);
    const defaultEnd = new Date(Date.now() + 21 * 86_400_000).toISOString().slice(0, 10);

    const created = runInTransaction(() => {
      const projectCode = getNextSequentialCode('projects', 'project_code', 'PRJ-2026-', 1, 3);
      const ins = db
        .prepare(
          `INSERT INTO projects (project_code, client_id, site_id, quote_id, invoice_id, project_manager_id, title, description, category, status, start_date, target_end_date, budget_amount, contract_value, notes, created_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          projectCode,
          clientId,
          siteId,
          quote_id ? Number(quote_id) : null,
          invoice_id ? Number(invoice_id) : null,
          project_manager_id ? Number(project_manager_id) : null,
          cleanTitle,
          String(description || '').trim(),
          cleanCategory,
          cleanStatus,
          String(start_date || today).trim(),
          String(target_end_date || defaultEnd).trim(),
          Number(budget.toFixed(2)),
          Number(contractVal.toFixed(2)),
          String(notes || '').trim(),
          req.user!.name,
          now,
          now,
        );

      const row = db
        .prepare(
          `SELECT p.*, c.name as client_name, s.name as site_name,
                  q.quote_number, i.invoice_number, u.name as project_manager_name
           FROM projects p
           JOIN clients c ON c.id = p.client_id
           JOIN sites s ON s.id = p.site_id
           LEFT JOIN quotes q ON q.id = p.quote_id
           LEFT JOIN invoices i ON i.id = p.invoice_id
           LEFT JOIN users u ON u.id = p.project_manager_id
           WHERE p.id = ?`,
        )
        .get(Number(ins.lastInsertRowid)) as Record<string, unknown>;
      return hydrateProject(row, true);
    });

    broadcastEvent('projects:updated', { projectId: created.id });
    res.status(201).json({ item: created });
  });

  router.patch('/projects/:id', requireRoles('Admin', 'Dispatcher'), (req, res) => {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM projects WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }

    const body = req.body || {};
    const nextCategory =
      body.category && PROJECT_CATEGORIES.includes(body.category)
        ? body.category
        : existing.category;
    const nextStatus =
      body.status && PROJECT_STATUSES.includes(body.status) ? body.status : existing.status;
    const nextBudget =
      body.budget_amount !== undefined ? Number(body.budget_amount) : Number(existing.budget_amount);
    const nextContract =
      body.contract_value !== undefined
        ? Number(body.contract_value)
        : Number(existing.contract_value);
    if (!Number.isFinite(nextBudget) || nextBudget < 0 || !Number.isFinite(nextContract) || nextContract < 0) {
      res.status(400).json({ error: 'Budget and contract value must be valid non-negative numbers.' });
      return;
    }

    const now = new Date().toISOString();
    db.prepare(
      `UPDATE projects
       SET title = ?, description = ?, category = ?, status = ?, start_date = ?, target_end_date = ?,
           budget_amount = ?, contract_value = ?, quote_id = ?, invoice_id = ?, project_manager_id = ?,
           notes = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      body.title !== undefined ? String(body.title).trim() || String(existing.title) : String(existing.title),
      body.description !== undefined ? String(body.description).trim() : String(existing.description),
      String(nextCategory),
      String(nextStatus),
      body.start_date !== undefined ? String(body.start_date).trim() : String(existing.start_date),
      body.target_end_date !== undefined
        ? String(body.target_end_date).trim()
        : String(existing.target_end_date),
      Number(nextBudget.toFixed(2)),
      Number(nextContract.toFixed(2)),
      body.quote_id !== undefined ? (body.quote_id ? Number(body.quote_id) : null) : (existing.quote_id as number | null),
      body.invoice_id !== undefined ? (body.invoice_id ? Number(body.invoice_id) : null) : (existing.invoice_id as number | null),
      body.project_manager_id !== undefined
        ? body.project_manager_id
          ? Number(body.project_manager_id)
          : null
        : (existing.project_manager_id as number | null),
      body.notes !== undefined ? String(body.notes).trim() : String(existing.notes),
      now,
      id,
    );

    const row = db
      .prepare(
        `SELECT p.*, c.name as client_name, s.name as site_name,
                q.quote_number, i.invoice_number, u.name as project_manager_name
         FROM projects p
         JOIN clients c ON c.id = p.client_id
         JOIN sites s ON s.id = p.site_id
         LEFT JOIN quotes q ON q.id = p.quote_id
         LEFT JOIN invoices i ON i.id = p.invoice_id
         LEFT JOIN users u ON u.id = p.project_manager_id
         WHERE p.id = ?`,
      )
      .get(id) as Record<string, unknown>;

    broadcastEvent('projects:updated', { projectId: id });
    res.json({ item: hydrateProject(row, true) });
  });

  router.delete('/projects/:id', requireRoles('Admin'), (req, res) => {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT id FROM projects WHERE id = ?').get(id);
    if (!existing) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }
    db.prepare('DELETE FROM projects WHERE id = ?').run(id);
    broadcastEvent('projects:updated', { projectId: id });
    res.json({ ok: true });
  });

  router.post(
    '/projects/:id/costs',
    requireRoles('Admin', 'Dispatcher', 'Technician'),
    (req: AuthenticatedRequest, res) => {
      const projectId = Number(req.params.id);
      const project = db
        .prepare('SELECT id, project_code FROM projects WHERE id = ?')
        .get(projectId) as { id: number; project_code: string } | undefined;
      if (!project) {
        res.status(404).json({ error: 'Project not found.' });
        return;
      }

      const {
        cost_category,
        description,
        vendor_or_payee,
        stock_item_id,
        issue_from_stock,
        quantity,
        unit_cost,
        billable,
        incurred_date,
        receipt_reference,
        approval_status,
      } = req.body || {};

      const cleanDesc = String(description || '').trim();
      const cleanCategory = PROJECT_COST_CATEGORIES.includes(cost_category)
        ? cost_category
        : 'Hardware & Materials';
      const qty = Number(quantity ?? 1);
      if (!cleanDesc || !Number.isFinite(qty) || qty <= 0) {
        res.status(400).json({ error: 'Description and a positive quantity are required.' });
        return;
      }

      const canApprove = req.user!.role === 'Admin' || req.user!.role === 'Dispatcher';
      const resolvedApproval: ProjectCostApprovalStatus =
        canApprove && PROJECT_COST_APPROVALS.includes(approval_status)
          ? approval_status
          : canApprove
            ? 'Approved'
            : 'Pending';

      const now = new Date().toISOString();
      const cleanDate = String(incurred_date || now.slice(0, 10)).trim();

      try {
        const result = runInTransaction(() => {
          let resolvedStockId: number | null = stock_item_id ? Number(stock_item_id) : null;
          let resolvedUnitCost = Number(unit_cost ?? 0);
          let stockUpdated = false;

          if (resolvedStockId) {
            const stockRow = db
              .prepare('SELECT * FROM stock_items WHERE id = ?')
              .get(resolvedStockId) as
              | {
                  id: number;
                  name: string;
                  unit_cost: number;
                  qty_on_hand: number;
                  qty_reserved: number;
                }
              | undefined;
            if (!stockRow) {
              throw new Error('Selected inventory SKU not found.');
            }
            if (!Number.isFinite(resolvedUnitCost) || resolvedUnitCost <= 0) {
              resolvedUnitCost = Number(stockRow.unit_cost || 0);
            }

            if (issue_from_stock) {
              const issueQty = Math.ceil(qty);
              const available = stockRow.qty_on_hand - stockRow.qty_reserved;
              if (available < issueQty) {
                throw new Error(
                  `Insufficient available stock for ${stockRow.name} (${available} available, ${issueQty} requested).`,
                );
              }
              db.prepare('UPDATE stock_items SET qty_on_hand = qty_on_hand - ? WHERE id = ?').run(
                issueQty,
                resolvedStockId,
              );
              db.prepare(
                `INSERT INTO stock_movements (stock_item_id, movement_type, quantity, reference_type, reference_id, serial_batch_notes, performed_by, notes, created_at)
                 VALUES (?, 'Issued', ?, 'Manual', ?, '', ?, ?, ?)`,
              ).run(
                resolvedStockId,
                -issueQty,
                project.project_code,
                req.user!.name,
                `Issued to project ${project.project_code}: ${cleanDesc}`,
                now,
              );
              stockUpdated = true;
            }
          }

          if (!Number.isFinite(resolvedUnitCost) || resolvedUnitCost < 0) {
            throw new Error('Unit cost must be a valid non-negative number.');
          }

          const totalCost = Number((qty * resolvedUnitCost).toFixed(2));
          const ins = db
            .prepare(
              `INSERT INTO project_costs (project_id, cost_category, description, vendor_or_payee, stock_item_id, quantity, unit_cost, total_cost, billable, incurred_date, receipt_reference, approval_status, logged_by, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
              projectId,
              cleanCategory,
              cleanDesc,
              String(vendor_or_payee || '').trim(),
              resolvedStockId,
              qty,
              Number(resolvedUnitCost.toFixed(2)),
              totalCost,
              billable === false || billable === 0 ? 0 : 1,
              cleanDate,
              String(receipt_reference || '').trim(),
              resolvedApproval,
              req.user!.name,
              now,
            );

          db.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run(now, projectId);

          const entry = db
            .prepare(
              `SELECT pc.*, s.sku as stock_sku, s.name as stock_item_name
               FROM project_costs pc
               LEFT JOIN stock_items s ON s.id = pc.stock_item_id
               WHERE pc.id = ?`,
            )
            .get(Number(ins.lastInsertRowid)) as unknown as ProjectCostEntryRecord;

          return { entry, stockUpdated };
        });

        broadcastEvent('projects:updated', { projectId });
        if (result.stockUpdated) {
          broadcastEvent('stock:updated', { projectCode: project.project_code });
        }
        res.status(201).json({ item: result.entry });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to log project cost.' });
      }
    },
  );

  router.patch(
    '/projects/:id/costs/:costId',
    requireRoles('Admin', 'Dispatcher'),
    (req, res) => {
      const projectId = Number(req.params.id);
      const costId = Number(req.params.costId);
      const existing = db
        .prepare('SELECT * FROM project_costs WHERE id = ? AND project_id = ?')
        .get(costId, projectId) as Record<string, unknown> | undefined;
      if (!existing) {
        res.status(404).json({ error: 'Project cost entry not found.' });
        return;
      }

      const body = req.body || {};
      const nextCategory =
        body.cost_category && PROJECT_COST_CATEGORIES.includes(body.cost_category)
          ? body.cost_category
          : existing.cost_category;
      const nextApproval =
        body.approval_status && PROJECT_COST_APPROVALS.includes(body.approval_status)
          ? body.approval_status
          : existing.approval_status;
      const nextQty = body.quantity !== undefined ? Number(body.quantity) : Number(existing.quantity);
      const nextUnitCost =
        body.unit_cost !== undefined ? Number(body.unit_cost) : Number(existing.unit_cost);
      if (!Number.isFinite(nextQty) || nextQty <= 0 || !Number.isFinite(nextUnitCost) || nextUnitCost < 0) {
        res.status(400).json({ error: 'Quantity must be positive and unit cost non-negative.' });
        return;
      }

      const totalCost = Number((nextQty * nextUnitCost).toFixed(2));
      const now = new Date().toISOString();

      db.prepare(
        `UPDATE project_costs
         SET cost_category = ?, description = ?, vendor_or_payee = ?, quantity = ?, unit_cost = ?,
             total_cost = ?, billable = ?, incurred_date = ?, receipt_reference = ?, approval_status = ?
         WHERE id = ? AND project_id = ?`,
      ).run(
        String(nextCategory),
        body.description !== undefined
          ? String(body.description).trim() || String(existing.description)
          : String(existing.description),
        body.vendor_or_payee !== undefined
          ? String(body.vendor_or_payee).trim()
          : String(existing.vendor_or_payee),
        nextQty,
        Number(nextUnitCost.toFixed(2)),
        totalCost,
        body.billable !== undefined ? (body.billable ? 1 : 0) : Number(existing.billable),
        body.incurred_date !== undefined
          ? String(body.incurred_date).trim()
          : String(existing.incurred_date),
        body.receipt_reference !== undefined
          ? String(body.receipt_reference).trim()
          : String(existing.receipt_reference),
        String(nextApproval),
        costId,
        projectId,
      );
      db.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run(now, projectId);

      const updated = db
        .prepare(
          `SELECT pc.*, s.sku as stock_sku, s.name as stock_item_name
           FROM project_costs pc
           LEFT JOIN stock_items s ON s.id = pc.stock_item_id
           WHERE pc.id = ?`,
        )
        .get(costId) as unknown as ProjectCostEntryRecord;

      broadcastEvent('projects:updated', { projectId });
      res.json({ item: updated });
    },
  );

  router.delete(
    '/projects/:id/costs/:costId',
    requireRoles('Admin', 'Dispatcher', 'Technician'),
    (req: AuthenticatedRequest, res) => {
      const projectId = Number(req.params.id);
      const costId = Number(req.params.costId);
      const existing = db
        .prepare('SELECT * FROM project_costs WHERE id = ? AND project_id = ?')
        .get(costId, projectId) as Record<string, unknown> | undefined;
      if (!existing) {
        res.status(404).json({ error: 'Project cost entry not found.' });
        return;
      }

      if (req.user!.role === 'Technician') {
        if (existing.logged_by !== req.user!.name || existing.approval_status !== 'Pending') {
          res
            .status(403)
            .json({ error: 'Technicians can only remove their own pending cost entries.' });
          return;
        }
      }

      db.prepare('DELETE FROM project_costs WHERE id = ? AND project_id = ?').run(costId, projectId);
      db.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run(
        new Date().toISOString(),
        projectId,
      );
      broadcastEvent('projects:updated', { projectId });
      res.json({ ok: true });
    },
  );

  // ── Planned Cost Breakdown / Budget Items ─────────────────────────────────
  router.post(
    '/projects/:id/budget-items',
    requireRoles('Admin', 'Dispatcher'),
    (req: AuthenticatedRequest, res) => {
      const projectId = Number(req.params.id);
      const project = db
        .prepare('SELECT id, project_code FROM projects WHERE id = ?')
        .get(projectId) as { id: number; project_code: string } | undefined;
      if (!project) {
        res.status(404).json({ error: 'Project not found.' });
        return;
      }

      const {
        cost_category,
        description,
        planned_quantity,
        planned_unit_cost,
        notes,
        sync_budget,
      } = req.body || {};

      const cleanDesc = String(description || '').trim();
      const qty = Number(planned_quantity ?? 1);
      const unitCost = Number(planned_unit_cost ?? 0);
      if (!cleanDesc || !Number.isFinite(qty) || qty <= 0 || !Number.isFinite(unitCost) || unitCost < 0) {
        res.status(400).json({
          error: 'Valid description, positive planned quantity, and non-negative planned unit cost are required.',
        });
        return;
      }

      const category: ProjectCostCategory = PROJECT_COST_CATEGORIES.includes(cost_category)
        ? cost_category
        : 'Misc / Contingency';
      const plannedTotal = Number((qty * unitCost).toFixed(2));
      const now = new Date().toISOString();
      const shouldSync = sync_budget !== false;

      const createdItem = runInTransaction(() => {
        const ins = db
          .prepare(
            `INSERT INTO project_budget_items (project_id, cost_category, description, planned_quantity, planned_unit_cost, planned_total, notes, created_by, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            projectId,
            category,
            cleanDesc,
            Number(qty.toFixed(2)),
            Number(unitCost.toFixed(2)),
            plannedTotal,
            String(notes || '').trim(),
            req.user!.name,
            now,
            now,
          );

        if (shouldSync) {
          const sumRow = db
            .prepare('SELECT COALESCE(SUM(planned_total), 0) as total FROM project_budget_items WHERE project_id = ?')
            .get(projectId) as { total: number };
          db.prepare('UPDATE projects SET budget_amount = ?, updated_at = ? WHERE id = ?').run(
            Number(Number(sumRow.total || 0).toFixed(2)),
            now,
            projectId,
          );
        } else {
          db.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run(now, projectId);
        }

        return db
          .prepare('SELECT * FROM project_budget_items WHERE id = ?')
          .get(Number(ins.lastInsertRowid)) as unknown as ProjectBudgetItemRecord;
      });

      broadcastEvent('projects:updated', { projectId });
      res.status(201).json({ item: createdItem });
    },
  );

  router.patch(
    '/projects/:id/budget-items/:itemId',
    requireRoles('Admin', 'Dispatcher'),
    (req, res) => {
      const projectId = Number(req.params.id);
      const itemId = Number(req.params.itemId);
      const existing = db
        .prepare('SELECT * FROM project_budget_items WHERE id = ? AND project_id = ?')
        .get(itemId, projectId) as Record<string, unknown> | undefined;
      if (!existing) {
        res.status(404).json({ error: 'Planned budget item not found.' });
        return;
      }

      const body = req.body || {};
      const nextCategory: ProjectCostCategory =
        body.cost_category && PROJECT_COST_CATEGORIES.includes(body.cost_category)
          ? body.cost_category
          : (existing.cost_category as ProjectCostCategory);
      const nextDesc =
        body.description !== undefined
          ? String(body.description).trim() || String(existing.description)
          : String(existing.description);
      const nextQty =
        body.planned_quantity !== undefined
          ? Number(body.planned_quantity)
          : Number(existing.planned_quantity);
      const nextUnit =
        body.planned_unit_cost !== undefined
          ? Number(body.planned_unit_cost)
          : Number(existing.planned_unit_cost);
      if (!Number.isFinite(nextQty) || nextQty <= 0 || !Number.isFinite(nextUnit) || nextUnit < 0) {
        res.status(400).json({ error: 'Quantity must be positive and unit cost non-negative.' });
        return;
      }
      const nextTotal = Number((nextQty * nextUnit).toFixed(2));
      const nextNotes = body.notes !== undefined ? String(body.notes).trim() : String(existing.notes);
      const shouldSync = body.sync_budget !== false;
      const now = new Date().toISOString();

      const updatedItem = runInTransaction(() => {
        db.prepare(
          `UPDATE project_budget_items
           SET cost_category = ?, description = ?, planned_quantity = ?, planned_unit_cost = ?, planned_total = ?, notes = ?, updated_at = ?
           WHERE id = ? AND project_id = ?`,
        ).run(
          nextCategory,
          nextDesc,
          Number(nextQty.toFixed(2)),
          Number(nextUnit.toFixed(2)),
          nextTotal,
          nextNotes,
          now,
          itemId,
          projectId,
        );

        if (shouldSync) {
          const sumRow = db
            .prepare('SELECT COALESCE(SUM(planned_total), 0) as total FROM project_budget_items WHERE project_id = ?')
            .get(projectId) as { total: number };
          db.prepare('UPDATE projects SET budget_amount = ?, updated_at = ? WHERE id = ?').run(
            Number(Number(sumRow.total || 0).toFixed(2)),
            now,
            projectId,
          );
        } else {
          db.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run(now, projectId);
        }

        return db
          .prepare('SELECT * FROM project_budget_items WHERE id = ?')
          .get(itemId) as unknown as ProjectBudgetItemRecord;
      });

      broadcastEvent('projects:updated', { projectId });
      res.json({ item: updatedItem });
    },
  );

  router.delete(
    '/projects/:id/budget-items/:itemId',
    requireRoles('Admin', 'Dispatcher'),
    (req, res) => {
      const projectId = Number(req.params.id);
      const itemId = Number(req.params.itemId);
      const existing = db
        .prepare('SELECT id FROM project_budget_items WHERE id = ? AND project_id = ?')
        .get(itemId, projectId);
      if (!existing) {
        res.status(404).json({ error: 'Planned budget item not found.' });
        return;
      }
      const shouldSync = req.query?.sync_budget !== 'false';
      const now = new Date().toISOString();

      runInTransaction(() => {
        db.prepare('DELETE FROM project_budget_items WHERE id = ? AND project_id = ?').run(
          itemId,
          projectId,
        );
        if (shouldSync) {
          const sumRow = db
            .prepare('SELECT COALESCE(SUM(planned_total), 0) as total, COUNT(*) as cnt FROM project_budget_items WHERE project_id = ?')
            .get(projectId) as { total: number; cnt: number };
          if (sumRow.cnt > 0) {
            db.prepare('UPDATE projects SET budget_amount = ?, updated_at = ? WHERE id = ?').run(
              Number(Number(sumRow.total || 0).toFixed(2)),
              now,
              projectId,
            );
          } else {
            db.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run(now, projectId);
          }
        } else {
          db.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run(now, projectId);
        }
      });

      broadcastEvent('projects:updated', { projectId });
      res.json({ ok: true });
    },
  );

  router.post(
    '/projects/:id/sync-budget',
    requireRoles('Admin', 'Dispatcher'),
    (req, res) => {
      const projectId = Number(req.params.id);
      const project = db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId);
      if (!project) {
        res.status(404).json({ error: 'Project not found.' });
        return;
      }
      const sumRow = db
        .prepare('SELECT COALESCE(SUM(planned_total), 0) as total FROM project_budget_items WHERE project_id = ?')
        .get(projectId) as { total: number };
      const newBudget = Number(Number(sumRow.total || 0).toFixed(2));
      db.prepare('UPDATE projects SET budget_amount = ?, updated_at = ? WHERE id = ?').run(
        newBudget,
        new Date().toISOString(),
        projectId,
      );
      broadcastEvent('projects:updated', { projectId });
      res.json({ ok: true, budget_amount: newBudget });
    },
  );

  router.post(
    '/projects/:id/generate-invoice',
    requireRoles('Admin', 'Dispatcher'),
    (req: AuthenticatedRequest, res) => {
      const projectId = Number(req.params.id);
      try {
        const invoice = runInTransaction(() => {
          const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId) as
            | Record<string, unknown>
            | undefined;
          if (!project) throw new Error('Project not found.');
          if (project.invoice_id) {
            throw new Error('This project already has a linked invoice.');
          }

          const billableCosts = db
            .prepare(
              'SELECT * FROM project_costs WHERE project_id = ? AND billable = 1 ORDER BY id ASC',
            )
            .all(projectId) as unknown as ProjectCostEntryRecord[];

          const settings = getAppSettings();
          const taxRate = Number(settings.default_tax_rate ?? 16);
          const now = new Date().toISOString();
          const dueDate = new Date(Date.now() + 15 * 86_400_000).toISOString().slice(0, 10);
          const invoiceNumber = getNextSequentialCode('invoices', 'invoice_number', 'INV-2026-', 201);

          const items: Array<{
            stock_item_id: number | null;
            item_type: 'Stock' | 'Service';
            description: string;
            quantity: number;
            unit_price: number;
            line_total: number;
          }> =
            billableCosts.length > 0
              ? billableCosts.map((c) => ({
                  stock_item_id: c.stock_item_id,
                  item_type: c.stock_item_id ? 'Stock' : 'Service',
                  description: `${c.cost_category}: ${c.description}`,
                  quantity: Number(c.quantity),
                  unit_price: Number(c.unit_cost),
                  line_total: Number(c.total_cost),
                }))
              : [
                  {
                    stock_item_id: null,
                    item_type: 'Service',
                    description: `${String(project.project_code)} — ${String(project.title)}`,
                    quantity: 1,
                    unit_price: Number(project.contract_value || project.budget_amount || 0),
                    line_total: Number(project.contract_value || project.budget_amount || 0),
                  },
                ];

          const subtotal = Number(items.reduce((sum, i) => sum + i.line_total, 0).toFixed(2));
          const taxAmount = Number(((subtotal * taxRate) / 100).toFixed(2));
          const totalAmount = Number((subtotal + taxAmount).toFixed(2));

          const insInv = db
            .prepare(
              `INSERT INTO invoices (invoice_number, quote_id, ticket_id, client_id, site_id, title, status, discount_amount, tax_rate, subtotal, tax_amount, total_amount, amount_paid, balance_due, payment_terms, due_date, notes, created_by, created_at)
               VALUES (?, ?, NULL, ?, ?, ?, 'Draft', 0, ?, ?, ?, ?, 0, ?, 'Net 15', ?, ?, ?, ?)`,
            )
            .run(
              invoiceNumber,
              (project.quote_id as number | null) ?? null,
              Number(project.client_id),
              Number(project.site_id),
              `${String(project.project_code)} — ${String(project.title)}`,
              taxRate,
              subtotal,
              taxAmount,
              totalAmount,
              totalAmount,
              dueDate,
              `Generated from Project Cost Tracker (${String(project.project_code)}).`,
              req.user!.name,
              now,
            );
          const invId = Number(insInv.lastInsertRowid);

          const insItem = db.prepare(
            `INSERT INTO invoice_items (invoice_id, stock_item_id, item_type, description, quantity, unit_price, line_total)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
          );
          for (const it of items) {
            insItem.run(
              invId,
              it.stock_item_id,
              it.item_type,
              it.description,
              it.quantity,
              it.unit_price,
              it.line_total,
            );
          }

          db.prepare('UPDATE projects SET invoice_id = ?, updated_at = ? WHERE id = ?').run(
            invId,
            now,
            projectId,
          );

          return db.prepare('SELECT * FROM invoices WHERE id = ?').get(invId);
        });

        broadcastEvent('projects:updated', { projectId });
        broadcastEvent('invoices:updated', { projectId });
        res.status(201).json({ item: invoice });
      } catch (err) {
        res
          .status(400)
          .json({ error: err instanceof Error ? err.message : 'Unable to generate invoice.' });
      }
    },
  );

  // ── Company Expense Manager ────────────────────────────────────────────────
  router.get('/expenses/overview', requireRoles('Admin', 'Dispatcher'), (req, res) => {
    const preset = typeof req.query.preset === 'string' ? req.query.preset : 'month';
    const start_date = typeof req.query.start_date === 'string' ? req.query.start_date : undefined;
    const end_date = typeof req.query.end_date === 'string' ? req.query.end_date : undefined;
    const overview = getExpenseManagerOverview({ preset, start_date, end_date });
    res.json(overview);
  });

  router.post('/expenses', requireRoles('Admin', 'Dispatcher'), (req: AuthenticatedRequest, res) => {
    try {
      const created = createCompanyExpense({
        category: String(req.body?.category || ''),
        description: String(req.body?.description || ''),
        vendor_or_payee: req.body?.vendor_or_payee !== undefined ? String(req.body.vendor_or_payee) : '',
        quantity: req.body?.quantity !== undefined ? Number(req.body.quantity) : 1,
        unit_cost: Number(req.body?.unit_cost ?? 0),
        payment_method: req.body?.payment_method !== undefined ? String(req.body.payment_method) : 'M-Pesa',
        receipt_reference:
          req.body?.receipt_reference !== undefined ? String(req.body.receipt_reference) : '',
        incurred_date: req.body?.incurred_date !== undefined ? String(req.body.incurred_date) : undefined,
        project_id:
          req.body?.project_id !== undefined && req.body?.project_id !== null && req.body?.project_id !== ''
            ? Number(req.body.project_id)
            : null,
        notes: req.body?.notes !== undefined ? String(req.body.notes) : '',
        logged_by: req.user!.name,
      });
      broadcastEvent('expenses:updated', { expenseId: created.id });
      if (created.project_id) {
        broadcastEvent('projects:updated', { projectId: created.project_id });
      }
      res.status(201).json({ item: created });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to record company expense.',
      });
    }
  });

  router.patch('/expenses/:id', requireRoles('Admin', 'Dispatcher'), (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid expense ID.' });
      return;
    }
    try {
      const updated = updateCompanyExpense(id, req.body || {});
      if (!updated) {
        res.status(404).json({ error: 'Expense not found.' });
        return;
      }
      broadcastEvent('expenses:updated', { expenseId: id });
      res.json({ item: updated });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to update expense.',
      });
    }
  });

  router.delete('/expenses/:id', requireRoles('Admin', 'Dispatcher'), (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid expense ID.' });
      return;
    }
    const deleted = deleteCompanyExpense(id);
    if (!deleted) {
      res.status(404).json({ error: 'Expense not found.' });
      return;
    }
    broadcastEvent('expenses:updated', { expenseId: id });
    res.json({ ok: true });
  });

  router.post('/expenses/:id/receipt', requireRoles('Admin', 'Dispatcher'), (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid expense ID.' });
      return;
    }
    const existing = db
      .prepare('SELECT id, receipt_storage_key FROM company_expenses WHERE id = ?')
      .get(id) as { id: number; receipt_storage_key?: string } | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Expense not found.' });
      return;
    }
    try {
      const saved = saveExpenseReceiptFile({
        dataUrlOrBase64: String(req.body?.data || req.body?.dataUrl || ''),
        filename: req.body?.filename ? String(req.body.filename) : undefined,
        contentType: req.body?.contentType ? String(req.body.contentType) : undefined,
      });
      if (existing.receipt_storage_key) {
        removeExpenseReceiptFile(existing.receipt_storage_key);
      }
      db.prepare(
        `UPDATE company_expenses
         SET receipt_storage_key = ?, receipt_filename = ?, receipt_content_type = ?, updated_at = ?
         WHERE id = ?`,
      ).run(saved.storageKey, saved.filename, saved.contentType, new Date().toISOString(), id);
      const updated = db
        .prepare(
          `SELECT ce.*, p.project_code, p.title as project_title
           FROM company_expenses ce
           LEFT JOIN projects p ON p.id = ce.project_id
           WHERE ce.id = ?`,
        )
        .get(id);
      broadcastEvent('expenses:updated', { expenseId: id });
      res.json({ item: updated });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to upload receipt file.',
      });
    }
  });

  router.get('/expenses/:id/receipt', requireRoles('Admin', 'Dispatcher'), (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid expense ID.' });
      return;
    }
    const row = db
      .prepare(
        'SELECT receipt_storage_key, receipt_filename, receipt_content_type FROM company_expenses WHERE id = ?',
      )
      .get(id) as
      | { receipt_storage_key?: string; receipt_filename?: string; receipt_content_type?: string }
      | undefined;
    if (!row || !row.receipt_storage_key) {
      res.status(404).json({ error: 'No receipt attached to this expense.' });
      return;
    }
    const filePath = getExpenseReceiptPath(row.receipt_storage_key);
    if (!filePath) {
      res.status(404).json({ error: 'Receipt file not found on storage.' });
      return;
    }
    const safeName = String(row.receipt_filename || row.receipt_storage_key).replace(
      /[^a-zA-Z0-9._-]/g,
      '_',
    );
    const asDownload = req.query.download === '1';
    res.setHeader('Content-Type', row.receipt_content_type || 'application/octet-stream');
    res.setHeader(
      'Content-Disposition',
      `${asDownload ? 'attachment' : 'inline'}; filename="${safeName}"`,
    );
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(filePath);
  });

  router.delete('/expenses/:id/receipt', requireRoles('Admin', 'Dispatcher'), (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid expense ID.' });
      return;
    }
    const existing = db
      .prepare('SELECT id, receipt_storage_key FROM company_expenses WHERE id = ?')
      .get(id) as { id: number; receipt_storage_key?: string } | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Expense not found.' });
      return;
    }
    if (existing.receipt_storage_key) {
      removeExpenseReceiptFile(existing.receipt_storage_key);
    }
    db.prepare(
      `UPDATE company_expenses
       SET receipt_storage_key = '', receipt_filename = '', receipt_content_type = '', updated_at = ?
       WHERE id = ?`,
    ).run(new Date().toISOString(), id);
    broadcastEvent('expenses:updated', { expenseId: id });
    res.json({ ok: true });
  });

  router.get('/expenses/export/csv', requireRoles('Admin', 'Dispatcher'), (req, res) => {
    const preset = typeof req.query.preset === 'string' ? req.query.preset : 'month';
    const start_date = typeof req.query.start_date === 'string' ? req.query.start_date : undefined;
    const end_date = typeof req.query.end_date === 'string' ? req.query.end_date : undefined;
    const overview = getExpenseManagerOverview({ preset, start_date, end_date });

    const escapeCsvCell = (val: unknown): string => {
      let s = String(val ?? '');
      if (/^[=+\-@\t\r]/.test(s)) {
        s = `'${s}`;
      }
      if (/[",\r\n]/.test(s)) {
        return `"${s.replace(/"/g, '""')}"`;
      }
      return s;
    };

    const header = [
      'Date',
      'Code',
      'Scope',
      'Project',
      'Category',
      'Description',
      'Vendor / Payee',
      'Quantity',
      'Unit Cost',
      'Total Amount',
      'Payment Method',
      'Receipt Ref',
      'Has Receipt File',
      'Logged By',
    ];

    const rows = overview.expenses.map((item) => [
      item.incurred_date,
      item.code,
      item.source === 'project' ? 'Project' : 'Office',
      item.project_code ? `${item.project_code} - ${item.project_title || ''}` : '',
      item.category,
      item.description,
      item.vendor_or_payee,
      item.quantity,
      item.unit_cost.toFixed(2),
      item.total_amount.toFixed(2),
      item.payment_method,
      item.receipt_reference,
      item.receipt_storage_key ? 'Yes' : 'No',
      item.logged_by,
    ]);

    const csvLines = [header, ...rows].map((row) => row.map(escapeCsvCell).join(',')).join('\r\n');
    const safePreset = String(overview.range.preset || 'month').replace(/[^a-zA-Z0-9_-]/g, '_');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="expenses-${safePreset}.csv"`,
    );
    res.setHeader('Cache-Control', 'no-store');
    res.send(`\uFEFF${csvLines}`);
  });

  router.get('/expenses/export/pdf', requireRoles('Admin', 'Dispatcher'), async (req, res) => {
    const preset = typeof req.query.preset === 'string' ? req.query.preset : 'month';
    const start_date = typeof req.query.start_date === 'string' ? req.query.start_date : undefined;
    const end_date = typeof req.query.end_date === 'string' ? req.query.end_date : undefined;
    try {
      const overview = getExpenseManagerOverview({ preset, start_date, end_date });
      const settings = getAppSettings();
      const html = buildExpenseReportHtml(overview, settings);
      const pdfBuffer = await generatePdfBufferFromHtml(html);
      const safePreset = String(overview.range.preset || 'month').replace(/[^a-zA-Z0-9_-]/g, '_');
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="expense-profit-report-${safePreset}.pdf"`,
      );
      res.setHeader('Cache-Control', 'no-store');
      res.send(pdfBuffer);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Unable to generate expense report PDF.',
      });
    }
  });

  return router;
}
