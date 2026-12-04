import path from 'node:path';
import fs from 'node:fs';
import { execSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import EmbeddedPostgres from 'embedded-postgres';
import { config } from '../src/config/env.js';
import { disconnectDb, checkDatabaseHealth } from '../src/db/client.js';
import {
  addWatchlistToken,
  createAlertRule,
  evaluateActiveAlerts,
  listSavedWalletProfiles,
  listWatchlistWithLiveData,
  markNotificationsRead,
  removeWatchlistToken,
  upsertWalletLabel,
} from '../src/services/watchlistAlerts.js';
import { generateMarketBriefing, listStoredBriefings } from '../src/services/briefings.js';

/**
 * Real PostgreSQL persistence verification using EmbeddedPostgres + Prisma.
 * Verifies watchlists, wallet labels, alert notifications, and stored briefings.
 */

const TEST_PG_PORT = 55439;
const TEST_PG_DIR = path.resolve(process.cwd(), '.pgdata-test');
const TEST_DB_URL = `postgresql://postgres:postgres@127.0.0.1:${TEST_PG_PORT}/bagsight_test?schema=public`;
const SOL_MINT = 'So11111111111111111111111111111111111111112';
const WORKSPACE_ID = '550e8400-e29b-41d4-a716-446655440000';

let pg: EmbeddedPostgres | null = null;
let pgReady = false;
const originalFetch = globalThis.fetch;

beforeAll(async () => {
  try {
    fs.rmSync(TEST_PG_DIR, { recursive: true, force: true });
  } catch {
    // ignore
  }

  pg = new EmbeddedPostgres({
    databaseDir: TEST_PG_DIR,
    user: 'postgres',
    password: 'postgres',
    port: TEST_PG_PORT,
    persistent: false,
    onLog: () => undefined,
    onError: () => undefined,
  });

  await pg.initialise();
  await pg.start();
  await pg.createDatabase('bagsight_test');

  process.env.DATABASE_URL = TEST_DB_URL;
  (config as { DATABASE_URL?: string; databaseConfigured: boolean }).DATABASE_URL = TEST_DB_URL;
  (config as { databaseConfigured: boolean }).databaseConfigured = true;
  (config as { COINGECKO_API_KEY?: string; coingeckoConfigured: boolean }).COINGECKO_API_KEY = 'CG-TEST-PG-KEY';
  (config as { coingeckoConfigured: boolean }).coingeckoConfigured = true;

  execSync('npx prisma db push --skip-generate --accept-data-loss', {
    cwd: process.cwd(),
    env: { ...process.env, DATABASE_URL: TEST_DB_URL },
    stdio: 'pipe',
  });

  pgReady = true;

  globalThis.fetch = vi.fn(async (input: Parameters<typeof fetch>[0]) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
    const p = url.pathname.replace(/^\/api\/v3/, '');
    const json = (b: unknown) =>
      new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });

    if (p === `/onchain/networks/solana/tokens/${SOL_MINT}`) {
      return json({
        data: {
          id: `solana_${SOL_MINT}`,
          type: 'token',
          attributes: {
            address: SOL_MINT,
            name: 'Wrapped SOL',
            symbol: 'SOL',
            decimals: 9,
            image_url: null,
            coingecko_coin_id: 'solana',
            total_supply: '580000000',
            price_usd: '192.50',
            fdv_usd: '110000000000',
            total_reserve_in_usd: '95000000',
            volume_usd: { h24: '910000000' },
            market_cap_usd: '90000000000',
          },
        },
      });
    }

    if (p.startsWith('/onchain/simple/networks/solana/token_price/')) {
      return json({
        data: {
          id: 'sp_1',
          type: 'simple_token_price',
          attributes: {
            token_prices: { [SOL_MINT]: '195.00' },
            h24_price_change_percentage: { [SOL_MINT]: '4.2' },
            h24_volume_usd: { [SOL_MINT]: '920000000' },
            total_reserve_in_usd: { [SOL_MINT]: '96000000' },
            market_cap_usd: { [SOL_MINT]: '91000000000' },
            last_trade_timestamp: { [SOL_MINT]: '1796380000' },
          },
        },
      });
    }

    if (p === '/global') {
      return json({
        data: {
          active_cryptocurrencies: 17000,
          markets: 1400,
          total_market_cap: { usd: 3_100_000_000_000 },
          total_volume: { usd: 98_000_000_000 },
          market_cap_percentage: { btc: 57.1 },
          market_cap_change_percentage_24h_usd: 2.1,
          updated_at: 1796380000,
          fear_and_greed_index: { value: 64, sentiment: 'greed' },
        },
      });
    }

    return json({ data: [] });
  }) as typeof fetch;
}, 120_000);

afterAll(async () => {
  globalThis.fetch = originalFetch;
  await disconnectDb();
  if (pg) {
    await pg.stop().catch(() => undefined);
  }
  try {
    fs.rmSync(TEST_PG_DIR, { recursive: true, force: true });
  } catch {
    // ignore
  }
}, 60_000);

describe('7. Real PostgreSQL Persistence (Watchlists, Labels, Alerts, Briefings)', () => {
  it('connects to PostgreSQL and reports healthy status', async () => {
    expect(pgReady).toBe(true);
    const health = await checkDatabaseHealth();
    expect(health.configured).toBe(true);
    expect(health.reachable).toBe(true);
  });

  it('persists custom wallet labels in PostgreSQL', async () => {
    const addr = '5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1';
    await upsertWalletLabel(WORKSPACE_ID, addr, 'Treasury Alpha', 'Core tracked wallet');
    const saved = await listSavedWalletProfiles(WORKSPACE_ID);
    expect(saved.length).toBe(1);
    expect(saved[0]?.label).toBe('Treasury Alpha');
  });

  it('persists watchlist tokens, evaluates real-data alert thresholds, and records notifications', async () => {
    const added = await addWatchlistToken(WORKSPACE_ID, SOL_MINT);
    expect(added.symbol).toBe('SOL');

    // Create rule: price_above 190 -> live mock returns $195.00, so it MUST trigger once!
    await createAlertRule(WORKSPACE_ID, {
      tokenAddress: SOL_MINT,
      symbol: 'SOL',
      metric: 'price_above',
      threshold: 190,
      cooldownMinutes: 60,
    });

    const view = await listWatchlistWithLiveData(WORKSPACE_ID);
    expect(view.items.length).toBe(1);
    expect(view.items[0]?.live.priceUsd).toBe(195);
    expect(view.notifications.length).toBe(1);
    expect(view.unreadCount).toBe(1);

    // Re-running within cooldown should NOT duplicate notification
    const secondEval = await evaluateActiveAlerts(WORKSPACE_ID);
    expect(secondEval.triggeredCount).toBe(0);

    await markNotificationsRead(WORKSPACE_ID);
    const afterRead = await listWatchlistWithLiveData(WORKSPACE_ID);
    expect(afterRead.unreadCount).toBe(0);

    await removeWatchlistToken(WORKSPACE_ID, added.id);
    const afterRemove = await listWatchlistWithLiveData(WORKSPACE_ID);
    expect(afterRemove.items.length).toBe(0);
  });

  it('persists generated Morning/Evening Briefings in PostgreSQL with timestamps', async () => {
    const brief = await generateMarketBriefing({
      edition: 'evening',
      workspaceId: WORKSPACE_ID,
    });
    expect(brief.persisted).toBe(true);

    const stored = await listStoredBriefings(WORKSPACE_ID);
    expect(stored.databaseConfigured).toBe(true);
    expect(stored.briefings.length).toBeGreaterThanOrEqual(1);
    expect(stored.briefings[0]?.edition).toBe('evening');
  });
});
