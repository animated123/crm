import type { NextFunction, Request, Response } from 'express';
import { db } from '../db.ts';
import { extractClientIp, logAuditEvent } from './auditService.ts';

interface RateBucket {
  timestamps: number[];
}

const buckets = new Map<string, RateBucket>();
const MAX_BUCKETS = 10_000;

function pruneBuckets(now: number, maxWindowMs: number) {
  if (buckets.size < MAX_BUCKETS) return;
  for (const [k, b] of buckets.entries()) {
    const recent = b.timestamps.filter((t) => now - t < maxWindowMs);
    if (recent.length === 0) {
      buckets.delete(k);
    } else {
      b.timestamps = recent;
    }
  }
}

export interface RateLimiterOptions {
  keyPrefix: string;
  windowMs: number;
  max: number;
  message?: string;
  keyFn?: (req: Request) => string;
}

export function createRateLimiter(options: RateLimiterOptions) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const now = Date.now();
    pruneBuckets(now, options.windowMs);
    const id = options.keyFn ? options.keyFn(req) : extractClientIp(req) || 'unknown';
    const key = `${options.keyPrefix}:${id}`;

    const bucket = buckets.get(key) || { timestamps: [] };
    bucket.timestamps = bucket.timestamps.filter((ts) => now - ts < options.windowMs);

    const remaining = Math.max(0, options.max - bucket.timestamps.length);
    res.setHeader('RateLimit-Limit', String(options.max));
    res.setHeader('RateLimit-Remaining', String(remaining));

    if (bucket.timestamps.length >= options.max) {
      const oldest = bucket.timestamps[0] || now;
      const retryAfterSec = Math.max(1, Math.ceil((options.windowMs - (now - oldest)) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({
        error:
          options.message ||
          `Too many requests. Please wait ${retryAfterSec} seconds before trying again.`,
        retry_after_seconds: retryAfterSec,
      });
      return;
    }

    bucket.timestamps.push(now);
    buckets.set(key, bucket);
    next();
  };
}

export const LOGIN_MAX_FAILED_ATTEMPTS = 5;
export const LOGIN_LOCKOUT_MS = 15 * 60 * 1000; // 15 minutes

export function getUserLockoutStatus(userId: number): {
  locked: boolean;
  lockedUntil: string | null;
  remainingMinutes: number;
  failedAttempts: number;
} {
  const row = db
    .prepare('SELECT failed_login_attempts, locked_until FROM users WHERE id = ?')
    .get(userId) as { failed_login_attempts: number; locked_until: string | null } | undefined;
  if (!row) {
    return { locked: false, lockedUntil: null, remainingMinutes: 0, failedAttempts: 0 };
  }
  const lockedMs = row.locked_until ? Date.parse(row.locked_until) : NaN;
  const nowMs = Date.now();
  if (Number.isFinite(lockedMs) && lockedMs > nowMs) {
    return {
      locked: true,
      lockedUntil: row.locked_until,
      remainingMinutes: Math.max(1, Math.ceil((lockedMs - nowMs) / 60_000)),
      failedAttempts: Number(row.failed_login_attempts || 0),
    };
  }
  return {
    locked: false,
    lockedUntil: null,
    remainingMinutes: 0,
    failedAttempts: Number(row.failed_login_attempts || 0),
  };
}

export function recordFailedLogin(params: {
  userId: number;
  email: string;
  name: string;
  req: Request;
}): { locked: boolean; lockedUntil: string | null; attempts: number } {
  const current = db
    .prepare('SELECT failed_login_attempts, locked_until FROM users WHERE id = ?')
    .get(params.userId) as { failed_login_attempts: number; locked_until: string | null } | undefined;

  const prevLockedMs = current?.locked_until ? Date.parse(current.locked_until) : NaN;
  const baseAttempts =
    Number.isFinite(prevLockedMs) && prevLockedMs <= Date.now()
      ? 0
      : Number(current?.failed_login_attempts || 0);
  const attempts = baseAttempts + 1;
  const shouldLock = attempts >= LOGIN_MAX_FAILED_ATTEMPTS;
  const lockedUntil = shouldLock ? new Date(Date.now() + LOGIN_LOCKOUT_MS).toISOString() : null;

  db.prepare(
    'UPDATE users SET failed_login_attempts = ?, locked_until = ? WHERE id = ?',
  ).run(attempts, lockedUntil, params.userId);

  logAuditEvent({
    actorName: params.name || params.email,
    actorEmail: params.email,
    actorRole: 'Anonymous',
    action: shouldLock ? 'AUTH_ACCOUNT_LOCKED' : 'AUTH_LOGIN_FAILED',
    entityType: 'user',
    entityId: params.userId,
    entityLabel: params.email,
    summary: shouldLock
      ? `Account ${params.email} locked for 15 minutes after ${attempts} consecutive failed sign-in attempts.`
      : `Failed sign-in attempt (${attempts}/${LOGIN_MAX_FAILED_ATTEMPTS}) for ${params.email}.`,
    metadata: { attempts, locked_until: lockedUntil },
    req: params.req,
  });

  return { locked: shouldLock, lockedUntil, attempts };
}

export function clearFailedLogins(userId: number): void {
  db.prepare('UPDATE users SET failed_login_attempts = 0, locked_until = NULL WHERE id = ?').run(
    userId,
  );
}
