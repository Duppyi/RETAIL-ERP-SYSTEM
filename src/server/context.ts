import type { Response, NextFunction } from 'express';
import { type AuthRequest } from '../middleware/auth.ts';
import { ensureSeeded } from '../db/seed.ts';
import { resolveOrCreateAppUser, sanitizeDbError, writeAudit } from '../db/helpers.ts';
import { db } from '../db/index.ts';
import { hasPermission, type AccessLevel, type ErpFunction, type RoleName } from '../lib/erp-rules.ts';

export async function attachAppUser(
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.firebaseUser) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    await ensureSeeded();
    const email = req.firebaseUser.email;
    if (!email) {
      res.status(400).json({ error: 'Authenticated account must include an email address.' });
      return;
    }
    const appUser = await resolveOrCreateAppUser({
      uid: req.firebaseUser.uid,
      email,
      emailVerified: req.firebaseUser.email_verified,
      name: typeof req.firebaseUser.name === 'string' ? req.firebaseUser.name : undefined,
    });
    if (!appUser.isActive) {
      res.status(403).json({ error: 'Your user account has been deactivated. Contact an administrator.' });
      return;
    }
    req.appUser = appUser;
    next();
  } catch (error) {
    const status = (error as { status?: number })?.status;
    if (typeof status === 'number' && status >= 400 && status < 500) {
      res.status(status).json({ error: error instanceof Error ? error.message : 'Access denied.' });
      return;
    }
    const clean = sanitizeDbError(error, 'Failed to resolve user profile.');
    res.status(500).json({ error: clean.message });
  }
}

export function requirePerm(fn: ErpFunction, level: AccessLevel) {
  return async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    const user = req.appUser;
    if (!user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (!hasPermission(user.roleName as RoleName, fn, level)) {
      // Log denied protected operation (FR-USR-003)
      try {
        await writeAudit(db, {
          actorId: user.id,
          actorName: user.fullName,
          action: 'access.denied',
          entityType: fn,
          summary: `Denied ${level} access to ${fn} for role ${user.roleName} (${req.method} ${req.originalUrl})`,
        });
      } catch (e) {
        console.error('Audit log write failed on denied access:', e);
      }
      res.status(403).json({ error: `Permission denied: ${user.roleName} cannot perform this action.` });
      return;
    }
    next();
  };
}

export function sendError(res: Response, error: unknown, status = 500, fallback = 'Request failed.'): void {
  if (status >= 400 && status < 500) {
    const message = error instanceof Error ? error.message : fallback;
    res.status(status).json({ error: message });
    return;
  }
  const clean = sanitizeDbError(error, fallback);
  res.status(status).json({ error: clean.message });
}

export function parsePositiveInt(raw: unknown): number | null {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) return null;
  return n;
}
