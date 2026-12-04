import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import { config } from '../config/env.js';

/**
 * Signed HttpOnly cookie workspace identity (`lt_ws`).
 *
 * Why:
 *  - LONG TAIL requires NO wallet connection and NO private keys.
 *  - Users still need isolated watchlists, wallet labels, alerts, and preferences
 *    stored in PostgreSQL without colliding across browsers.
 *  - HMAC-SHA256 signature prevents workspace ID tampering/enumeration.
 */
const COOKIE_NAME = 'lt_ws';
const MAX_AGE_SECONDS = 365 * 24 * 60 * 60;

function signWorkspaceId(id: string): string {
  const mac = crypto.createHmac('sha256', config.sessionSecret).update(id).digest('base64url');
  return `${id}.${mac}`;
}

export function verifyWorkspaceToken(token: string | undefined): string | null {
  if (!token || typeof token !== 'string') return null;
  const idx = token.indexOf('.');
  if (idx <= 0) return null;
  const id = token.slice(0, idx);
  const providedMac = token.slice(idx + 1);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
    return null;
  }
  const expectedMac = crypto.createHmac('sha256', config.sessionSecret).update(id).digest('base64url');
  const a = Buffer.from(providedMac);
  const b = Buffer.from(expectedMac);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  return id;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      workspaceId: string;
    }
  }
}

export function workspaceSessionMiddleware(req: Request, res: Response, next: NextFunction) {
  const existing = verifyWorkspaceToken(req.cookies?.[COOKIE_NAME]);
  const workspaceId = existing ?? crypto.randomUUID();
  req.workspaceId = workspaceId;

  if (!existing) {
    res.cookie(COOKIE_NAME, signWorkspaceId(workspaceId), {
      httpOnly: true,
      secure: config.NODE_ENV === 'production',
      sameSite: 'lax',
      maxAge: MAX_AGE_SECONDS * 1000,
      path: '/',
    });
  }
  next();
}
