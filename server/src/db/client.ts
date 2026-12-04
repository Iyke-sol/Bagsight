import { PrismaClient } from '@prisma/client';
import { config } from '../config/env.js';
import { AppError } from '../lib/errors.js';
import { logger, scrubSecrets } from '../lib/logger.js';

/**
 * PostgreSQL / Prisma database gateway.
 *
 * Honesty guarantee:
 *  - Never substitutes an in-memory fake store when PostgreSQL is missing or unreachable.
 *  - Exposes live health check (`checkDatabaseHealth`) so the UI and `/api/system/status`
 *    report whether persistence is genuinely active.
 */

let prismaInstance: PrismaClient | null = null;
let lastReachable: boolean | null = null;
let lastErrorMessage: string | null = null;
let lastCheckedAt: string | null = null;

export function getPrisma(): PrismaClient {
  if (!config.databaseConfigured || !config.DATABASE_URL) {
    throw new AppError(
      'DATABASE_UNAVAILABLE',
      'PostgreSQL is not configured. Set DATABASE_URL in server/.env (or run `npm run db:local --workspace server`) to enable persistent watchlists, alerts, wallet labels, and stored briefings.',
      503,
      { requiredEnv: ['DATABASE_URL'] },
    );
  }
  if (!prismaInstance) {
    prismaInstance = new PrismaClient({
      log: config.NODE_ENV === 'development' ? ['error', 'warn'] : ['error'],
    });
  }
  return prismaInstance;
}

export async function requireDb(): Promise<PrismaClient> {
  const client = getPrisma();
  try {
    await client.$queryRaw`SELECT 1`;
    lastReachable = true;
    lastErrorMessage = null;
    lastCheckedAt = new Date().toISOString();
    return client;
  } catch (err) {
    lastReachable = false;
    lastCheckedAt = new Date().toISOString();
    lastErrorMessage = scrubSecrets((err as Error)?.message ?? 'Database connection failed').slice(0, 240);
    logger.error({ err: lastErrorMessage }, 'PostgreSQL connection check failed');
    throw new AppError(
      'DATABASE_UNAVAILABLE',
      'PostgreSQL is configured via DATABASE_URL, but the server could not connect or schema migrations have not been pushed (`npm run db:push --workspace server`).',
      503,
      { reason: lastErrorMessage },
    );
  }
}

export async function checkDatabaseHealth(): Promise<{
  configured: boolean;
  reachable: boolean;
  lastCheckedAt: string | null;
  message?: string;
}> {
  if (!config.databaseConfigured) {
    return {
      configured: false,
      reachable: false,
      lastCheckedAt: new Date().toISOString(),
      message: 'DATABASE_URL is not set. Persistent features will display an explicit setup notice.',
    };
  }
  try {
    const client = getPrisma();
    await client.$queryRaw`SELECT 1`;
    lastReachable = true;
    lastErrorMessage = null;
    lastCheckedAt = new Date().toISOString();
    return { configured: true, reachable: true, lastCheckedAt };
  } catch (err) {
    lastReachable = false;
    lastCheckedAt = new Date().toISOString();
    lastErrorMessage = scrubSecrets((err as Error)?.message ?? 'Connection failed').slice(0, 200);
    return { configured: true, reachable: false, lastCheckedAt, message: lastErrorMessage };
  }
}

export function getCachedDbStatus() {
  return {
    configured: config.databaseConfigured,
    reachable: lastReachable,
    lastCheckedAt,
    message: lastErrorMessage ?? undefined,
  };
}

export async function disconnectDb(): Promise<void> {
  if (prismaInstance) {
    await prismaInstance.$disconnect();
    prismaInstance = null;
  }
}
