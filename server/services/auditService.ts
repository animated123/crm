import type { Request } from 'express';
import { db } from '../db.ts';
import type { AuditLogRecord, UserAccount } from '../../shared/types.ts';

const SENSITIVE_KEY_PATTERN = /(password|secret|token|api[_-]?key|authorization|cookie|hash|signature)/i;

function sanitizeMetadata(value: unknown, depth = 0): unknown {
  if (depth > 4 || value === null || value === undefined) return value;
  if (typeof value === 'string') {
    return value.length > 400 ? `${value.slice(0, 400)}…` : value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) {
    return value.slice(0, 25).map((item) => sanitizeMetadata(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = sanitizeMetadata(v, depth + 1);
      }
    }
    return out;
  }
  return String(value);
}

export function extractClientIp(req?: Request): string {
  if (!req) return '';
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) {
    return fwd.split(',')[0].trim().slice(0, 64);
  }
  return String(req.ip || req.socket?.remoteAddress || '').slice(0, 64);
}

export interface AuditLogInput {
  actor?: Partial<UserAccount> | null;
  actorName?: string;
  actorEmail?: string;
  actorRole?: string;
  action: string;
  entityType: string;
  entityId?: string | number | null;
  entityLabel?: string;
  summary: string;
  metadata?: Record<string, unknown>;
  req?: Request;
}

export function logAuditEvent(input: AuditLogInput): void {
  try {
    const actorId = input.actor?.id ?? null;
    const actorName = String(input.actor?.name || input.actorName || 'System').slice(0, 120);
    const actorEmail = String(input.actor?.email || input.actorEmail || '').slice(0, 160);
    const actorRole = String(input.actor?.role || input.actorRole || 'System').slice(0, 40);
    const safeMeta = input.metadata ? sanitizeMetadata(input.metadata) : {};
    const now = new Date().toISOString();

    db.prepare(
      `INSERT INTO audit_logs (actor_id, actor_name, actor_email, actor_role, action, entity_type, entity_id, entity_label, summary, metadata_json, ip_address, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      actorId,
      actorName,
      actorEmail,
      actorRole,
      String(input.action).slice(0, 80),
      String(input.entityType).slice(0, 60),
      input.entityId !== undefined && input.entityId !== null ? String(input.entityId).slice(0, 60) : null,
      String(input.entityLabel || '').slice(0, 160),
      String(input.summary || '').slice(0, 600),
      JSON.stringify(safeMeta),
      extractClientIp(input.req),
      now,
    );
  } catch {
    // Audit logging should never crash the primary business transaction
  }
}

export function listAuditLogs(params: {
  search?: string;
  entity_type?: string;
  action?: string;
  actor?: string;
  limit?: number;
  offset?: number;
}): { items: AuditLogRecord[]; total: number } {
  const where: string[] = [];
  const binds: Array<string | number> = [];

  if (params.entity_type && params.entity_type !== 'all') {
    where.push('entity_type = ?');
    binds.push(params.entity_type);
  }
  if (params.action && params.action !== 'all') {
    where.push('action = ?');
    binds.push(params.action);
  }
  if (params.actor && params.actor.trim()) {
    const like = `%${params.actor.trim().toLowerCase()}%`;
    where.push('(LOWER(actor_name) LIKE ? OR LOWER(actor_email) LIKE ?)');
    binds.push(like, like);
  }
  if (params.search && params.search.trim()) {
    const like = `%${params.search.trim().toLowerCase()}%`;
    where.push(
      '(LOWER(summary) LIKE ? OR LOWER(entity_label) LIKE ? OR LOWER(action) LIKE ? OR LOWER(actor_name) LIKE ? OR LOWER(actor_email) LIKE ?)',
    );
    binds.push(like, like, like, like, like);
  }

  const clause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  const limit = Math.min(250, Math.max(1, Number(params.limit || 100)));
  const offset = Math.max(0, Number(params.offset || 0));

  const totalRow = db
    .prepare(`SELECT COUNT(*) as cnt FROM audit_logs ${clause}`)
    .get(...binds) as { cnt: number };

  const items = db
    .prepare(`SELECT * FROM audit_logs ${clause} ORDER BY id DESC LIMIT ? OFFSET ?`)
    .all(...binds, limit, offset) as unknown as AuditLogRecord[];

  return { items, total: totalRow?.cnt ?? 0 };
}
