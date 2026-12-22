import cron, { type ScheduledTask } from 'node-cron';
import { config } from '../config/env.js';
import { getPrisma } from '../db/client.js';
import { logger } from '../lib/logger.js';
import { generateMarketBriefing } from '../services/briefings.js';
import { evaluateActiveAlerts } from '../services/watchlistAlerts.js';
import { coingeckoService } from '../services/coingecko/client.js';

/**
 * Bagsight — Scheduled Background Workers
 *
 * - Morning Brief generation (`MORNING_BRIEF_CRON`)
 * - Evening Brief generation (`EVENING_BRIEF_CRON`)
 * - Watchlist & Alert evaluation + Global Market cache refresh (`ALERT_CHECK_CRON`)
 *
 * On Vercel there is no long-running process, so node-cron is not started. Vercel Cron calls
 * /api/cron/morning and /api/cron/evening instead (see vercel.json), and each run also checks
 * alerts, because the Hobby plan allows a cron job to run only once a day.
 */

const SERVERLESS_ALERT_SCHEDULE = 'with each brief';

const tasks: ScheduledTask[] = [];
const jobTelemetry = {
  morningBriefLastRunAt: null as string | null,
  eveningBriefLastRunAt: null as string | null,
  alertCheckLastRunAt: null as string | null,
  lastAlertTriggeredCount: 0,
};

/** Returns whether the run succeeded, so the cron route can report failures. */
export async function runScheduledEdition(edition: 'morning' | 'evening'): Promise<boolean> {
  if (!config.coingeckoConfigured) return false;
  try {
    // 1. Global market brief
    await generateMarketBriefing({ edition });

    // 2. Personalized workspace briefs (capped by MAX_SCHEDULED_WORKSPACE_BRIEFS)
    if (config.databaseConfigured && config.MAX_SCHEDULED_WORKSPACE_BRIEFS > 0) {
      const prisma = getPrisma();
      const workspaces = await prisma.workspace
        .findMany({
          where: { activeWallet: { not: null } },
          orderBy: { lastSeenAt: 'desc' },
          take: config.MAX_SCHEDULED_WORKSPACE_BRIEFS,
        })
        .catch(() => []);
      for (const ws of workspaces) {
        if (ws.activeWallet) {
          await generateMarketBriefing({
            edition,
            workspaceId: ws.id,
            walletAddress: ws.activeWallet,
          }).catch(() => null);
        }
      }
    }

    if (edition === 'morning') jobTelemetry.morningBriefLastRunAt = new Date().toISOString();
    else jobTelemetry.eveningBriefLastRunAt = new Date().toISOString();
    logger.info({ edition }, 'Scheduled market briefing generated');
    return true;
  } catch (err) {
    logger.warn({ edition, reason: (err as Error).message }, 'Scheduled briefing run failed');
    return false;
  }
}

export async function runPeriodicCheck(): Promise<boolean> {
  if (!config.coingeckoConfigured) return false;
  try {
    // Warm global macro cache
    await coingeckoService.getGlobalMarket().catch(() => null);
    // Check alert rules
    const res = await evaluateActiveAlerts().catch(() => ({ checkedRules: 0, triggeredCount: 0 }));
    jobTelemetry.alertCheckLastRunAt = new Date().toISOString();
    jobTelemetry.lastAlertTriggeredCount = res.triggeredCount;
    return true;
  } catch (err) {
    logger.warn({ reason: (err as Error).message }, 'Periodic alert/cache worker failed');
    return false;
  }
}

export function startBackgroundWorkers() {
  if (!config.JOBS_ENABLED || config.NODE_ENV === 'test' || tasks.length > 0) return;

  const tz = config.BRIEF_TIMEZONE;
  tasks.push(
    cron.schedule(config.MORNING_BRIEF_CRON, () => void runScheduledEdition('morning'), { timezone: tz }),
    cron.schedule(config.EVENING_BRIEF_CRON, () => void runScheduledEdition('evening'), { timezone: tz }),
    cron.schedule(config.ALERT_CHECK_CRON, () => void runPeriodicCheck(), { timezone: tz }),
  );

  logger.info(
    {
      timezone: tz,
      morningCron: config.MORNING_BRIEF_CRON,
      eveningCron: config.EVENING_BRIEF_CRON,
      alertCron: config.ALERT_CHECK_CRON,
    },
    'Background workers scheduled',
  );
}

export function stopBackgroundWorkers() {
  for (const t of tasks) t.stop();
  tasks.length = 0;
}

export function getWorkerStatus() {
  return {
    enabled: config.serverless ? Boolean(config.CRON_SECRET) : config.JOBS_ENABLED,
    activeJobs: config.serverless ? (config.CRON_SECRET ? 2 : 0) : tasks.length,
    // Vercel Cron runs in UTC, with the times set in vercel.json.
    timezone: config.serverless ? 'UTC' : config.BRIEF_TIMEZONE,
    schedules: config.serverless
      ? { morningBrief: '0 7 * * *', eveningBrief: '0 19 * * *', alertAndCacheRefresh: SERVERLESS_ALERT_SCHEDULE }
      : {
          morningBrief: config.MORNING_BRIEF_CRON,
          eveningBrief: config.EVENING_BRIEF_CRON,
          alertAndCacheRefresh: config.ALERT_CHECK_CRON,
        },
    telemetry: jobTelemetry,
  };
}
