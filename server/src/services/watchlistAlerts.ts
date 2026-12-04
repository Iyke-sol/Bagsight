import { requireDb } from '../db/client.js';
import { config } from '../config/env.js';
import { AppError } from '../lib/errors.js';
import { isValidSolanaAddress } from '../lib/validation.js';
import { coingeckoService } from './coingecko/client.js';
import { toNum } from './coingecko/types.js';

/**
 * LONG TAIL — Persistent Watchlists, Alert Thresholds & In-App Notification Centre
 *
 * - Persists exclusively to PostgreSQL via Prisma (`requireDb()`).
 * - Never fakes storage if `DATABASE_URL` is unconfigured.
 * - Evaluates alert rules strictly against live retrieved CoinGecko Onchain prices,
 *   24h volume, and pool reserve depth.
 */

export const ALERT_METRICS = [
  'price_above',
  'price_below',
  'price_change_24h_pct_above',
  'price_change_24h_pct_below',
  'liquidity_below_usd',
  'liquidity_drop_pct',
  'volume_24h_above_usd',
] as const;

export type AlertMetric = (typeof ALERT_METRICS)[number];

export interface WatchlistItemLiveView {
  id: string;
  tokenAddress: string;
  coinId: string | null;
  symbol: string;
  name: string;
  imageUrl: string | null;
  addedAt: string;
  addedPriceUsd: number | null;
  addedLiquidityUsd: number | null;
  addedVolume24hUsd: number | null;
  live: {
    status: 'live' | 'stale' | 'unavailable';
    fetchedAt: string | null;
    lastTradeAt: string | null;
    priceUsd: number | null;
    priceChange24hPct: number | null;
    priceDeltaSinceAddedPct: number | null;
    volume24hUsd: number | null;
    totalReserveUsd: number | null;
    liquidityDeltaSinceAddedPct: number | null;
    marketCapUsd: number | null;
  };
}

async function ensureWorkspace(workspaceId: string) {
  const prisma = await requireDb();
  await prisma.workspace.upsert({
    where: { id: workspaceId },
    update: { lastSeenAt: new Date() },
    create: { id: workspaceId },
  });
  return prisma;
}

export async function listWatchlistWithLiveData(workspaceId: string): Promise<{
  items: WatchlistItemLiveView[];
  rules: unknown[];
  notifications: unknown[];
  unreadCount: number;
}> {
  const prisma = await ensureWorkspace(workspaceId);
  const [items, rules, notifications] = await Promise.all([
    prisma.watchlistItem.findMany({
      where: { workspaceId },
      orderBy: { createdAt: 'desc' },
    }),
    prisma.alertRule.findMany({
      where: { workspaceId },
      orderBy: { createdAt: 'desc' },
    }),
    prisma.alertNotification.findMany({
      where: { workspaceId },
      orderBy: { triggeredAt: 'desc' },
      take: 50,
    }),
  ]);

  const mints = items.map((i) => i.tokenAddress);
  const liveByMint = new Map<
    string,
    {
      priceUsd: number | null;
      change24hPct: number | null;
      vol24hUsd: number | null;
      reserveUsd: number | null;
      mcapUsd: number | null;
      lastTradeAt: string | null;
      fetchedAt: string;
      cache: string;
    }
  >();

  if (mints.length > 0 && config.coingeckoConfigured) {
    for (let i = 0; i < mints.length; i += 30) {
      const chunk = mints.slice(i, i + 30);
      const res = await coingeckoService.getSimpleTokenPrices(chunk).catch(() => null);
      if (!res) continue;
      const a = res.data.data.attributes;
      for (const mint of chunk) {
        const lastTs = a.last_trade_timestamp?.[mint];
        liveByMint.set(mint, {
          priceUsd: toNum(a.token_prices?.[mint]),
          change24hPct: toNum(a.h24_price_change_percentage?.[mint]),
          vol24hUsd: toNum(a.h24_volume_usd?.[mint]),
          reserveUsd: toNum(a.total_reserve_in_usd?.[mint]),
          mcapUsd: toNum(a.market_cap_usd?.[mint]),
          lastTradeAt: lastTs ? new Date(Number(lastTs) * 1000).toISOString() : null,
          fetchedAt: res.fetchedAt,
          cache: res.cache,
        });
      }
    }
  }

  const enriched: WatchlistItemLiveView[] = items.map((item) => {
    const snap = liveByMint.get(item.tokenAddress);
    const priceUsd = snap?.priceUsd ?? null;
    const reserveUsd = snap?.reserveUsd ?? null;
    const priceDeltaSinceAddedPct =
      priceUsd !== null && item.addedPriceUsd && item.addedPriceUsd > 0
        ? ((priceUsd - item.addedPriceUsd) / item.addedPriceUsd) * 100
        : null;
    const liquidityDeltaSinceAddedPct =
      reserveUsd !== null && item.addedLiquidityUsd && item.addedLiquidityUsd > 0
        ? ((reserveUsd - item.addedLiquidityUsd) / item.addedLiquidityUsd) * 100
        : null;

    let status: 'live' | 'stale' | 'unavailable' = 'unavailable';
    if (snap && priceUsd !== null) {
      status = snap.cache === 'stale' ? 'stale' : 'live';
    }

    return {
      id: item.id,
      tokenAddress: item.tokenAddress,
      coinId: item.coinId,
      symbol: item.symbol,
      name: item.name,
      imageUrl: item.imageUrl,
      addedAt: item.createdAt.toISOString(),
      addedPriceUsd: item.addedPriceUsd,
      addedLiquidityUsd: item.addedLiquidityUsd,
      addedVolume24hUsd: item.addedVolume24hUsd,
      live: {
        status,
        fetchedAt: snap?.fetchedAt ?? null,
        lastTradeAt: snap?.lastTradeAt ?? null,
        priceUsd,
        priceChange24hPct: snap?.change24hPct ?? null,
        priceDeltaSinceAddedPct,
        volume24hUsd: snap?.vol24hUsd ?? null,
        totalReserveUsd: reserveUsd,
        liquidityDeltaSinceAddedPct,
        marketCapUsd: snap?.mcapUsd ?? null,
      },
    };
  });

  const unreadCount = notifications.filter((n) => n.readAt === null).length;
  return { items: enriched, rules, notifications, unreadCount };
}

export async function addWatchlistToken(workspaceId: string, tokenAddress: string) {
  if (!isValidSolanaAddress(tokenAddress)) {
    throw new AppError('VALIDATION_ERROR', 'Invalid Solana token mint address.', 400);
  }
  const prisma = await ensureWorkspace(workspaceId);

  // Fetch real token metadata & baseline metrics from CoinGecko if configured
  let symbol = tokenAddress.slice(0, 5).toUpperCase();
  let name = `Solana Token ${tokenAddress.slice(0, 6)}`;
  let coinId: string | null = null;
  let imageUrl: string | null = null;
  let addedPriceUsd: number | null = null;
  let addedLiquidityUsd: number | null = null;
  let addedVolume24hUsd: number | null = null;

  if (config.coingeckoConfigured) {
    const tokenData = await coingeckoService.getTokenData(tokenAddress, { includeTopPools: false }).catch(() => null);
    if (!tokenData) {
      throw new AppError('UPSTREAM_NOT_FOUND', 'CoinGecko has no indexed Solana token for this mint address.', 404);
    }
    const a = tokenData.data.data.attributes;
    symbol = a.symbol || symbol;
    name = a.name || name;
    coinId = a.coingecko_coin_id;
    imageUrl = a.image_url;
    addedPriceUsd = toNum(a.price_usd);
    addedLiquidityUsd = toNum(a.total_reserve_in_usd);
    addedVolume24hUsd = toNum(a.volume_usd?.h24);
  }

  return prisma.watchlistItem.upsert({
    where: { workspaceId_tokenAddress: { workspaceId, tokenAddress } },
    update: { symbol, name, coinId, imageUrl },
    create: {
      workspaceId,
      tokenAddress,
      coinId,
      symbol,
      name,
      imageUrl,
      addedPriceUsd,
      addedLiquidityUsd,
      addedVolume24hUsd,
    },
  });
}

export async function removeWatchlistToken(workspaceId: string, itemId: string) {
  const prisma = await ensureWorkspace(workspaceId);
  const existing = await prisma.watchlistItem.findFirst({ where: { id: itemId, workspaceId } });
  if (!existing) throw new AppError('NOT_FOUND', 'Watchlist item not found.', 404);
  await prisma.watchlistItem.delete({ where: { id: itemId } });
}

export async function createAlertRule(
  workspaceId: string,
  input: {
    tokenAddress: string;
    symbol?: string;
    metric: AlertMetric;
    threshold: number;
    cooldownMinutes?: number;
  },
) {
  if (!isValidSolanaAddress(input.tokenAddress)) {
    throw new AppError('VALIDATION_ERROR', 'Invalid Solana token mint address.', 400);
  }
  if (!ALERT_METRICS.includes(input.metric)) {
    throw new AppError('VALIDATION_ERROR', 'Unsupported alert metric.', 400);
  }
  if (!Number.isFinite(input.threshold)) {
    throw new AppError('VALIDATION_ERROR', 'Alert threshold must be a finite number.', 400);
  }

  const prisma = await ensureWorkspace(workspaceId);
  const watchItem = await prisma.watchlistItem.findUnique({
    where: { workspaceId_tokenAddress: { workspaceId, tokenAddress: input.tokenAddress } },
  });

  let baselineValue: number | null = watchItem?.addedLiquidityUsd ?? null;
  let symbol = input.symbol?.trim() || watchItem?.symbol || input.tokenAddress.slice(0, 5).toUpperCase();

  if (config.coingeckoConfigured && (baselineValue === null || !input.symbol)) {
    const snap = await coingeckoService.getSimpleTokenPrices([input.tokenAddress]).catch(() => null);
    const attrs = snap?.data?.data?.attributes;
    if (baselineValue === null) {
      baselineValue = toNum(attrs?.total_reserve_in_usd?.[input.tokenAddress]);
    }
  }

  const rule = await prisma.alertRule.create({
    data: {
      workspaceId,
      watchlistItemId: watchItem?.id ?? null,
      tokenAddress: input.tokenAddress,
      symbol,
      metric: input.metric,
      threshold: input.threshold,
      baselineValue,
      cooldownMinutes: Math.max(5, Math.min(1440, input.cooldownMinutes ?? 60)),
    },
  });

  // Immediately run an evaluation pass if CoinGecko is configured
  if (config.coingeckoConfigured) {
    await evaluateActiveAlerts(workspaceId).catch(() => null);
  }
  return rule;
}

export async function deleteAlertRule(workspaceId: string, ruleId: string) {
  const prisma = await ensureWorkspace(workspaceId);
  const rule = await prisma.alertRule.findFirst({ where: { id: ruleId, workspaceId } });
  if (!rule) throw new AppError('NOT_FOUND', 'Alert rule not found.', 404);
  await prisma.alertRule.delete({ where: { id: ruleId } });
}

export async function markNotificationsRead(workspaceId: string) {
  const prisma = await ensureWorkspace(workspaceId);
  await prisma.alertNotification.updateMany({
    where: { workspaceId, readAt: null },
    data: { readAt: new Date() },
  });
}

/**
 * Evaluates enabled alert rules against real CoinGecko market metrics.
 * Only triggers notifications when retrieved upstream data satisfies the condition.
 */
export async function evaluateActiveAlerts(workspaceId?: string): Promise<{
  checkedRules: number;
  triggeredCount: number;
}> {
  if (!config.databaseConfigured || !config.coingeckoConfigured) {
    return { checkedRules: 0, triggeredCount: 0 };
  }

  const prisma = await requireDb();
  const rules = await prisma.alertRule.findMany({
    where: { enabled: true, ...(workspaceId ? { workspaceId } : {}) },
    take: 250,
  });
  if (rules.length === 0) return { checkedRules: 0, triggeredCount: 0 };

  const uniqueMints = [...new Set(rules.map((r) => r.tokenAddress))];
  const marketByMint = new Map<
    string,
    { price: number | null; change24h: number | null; vol24h: number | null; reserve: number | null; fetchedAt: string }
  >();

  for (let i = 0; i < uniqueMints.length; i += 30) {
    const chunk = uniqueMints.slice(i, i + 30);
    const res = await coingeckoService.getSimpleTokenPrices(chunk).catch(() => null);
    if (!res) continue;
    const a = res.data.data.attributes;
    for (const mint of chunk) {
      marketByMint.set(mint, {
        price: toNum(a.token_prices?.[mint]),
        change24h: toNum(a.h24_price_change_percentage?.[mint]),
        vol24h: toNum(a.h24_volume_usd?.[mint]),
        reserve: toNum(a.total_reserve_in_usd?.[mint]),
        fetchedAt: res.fetchedAt,
      });
    }
  }

  let triggeredCount = 0;
  const now = new Date();

  for (const rule of rules) {
    const m = marketByMint.get(rule.tokenAddress);
    await prisma.alertRule.update({
      where: { id: rule.id },
      data: { lastCheckedAt: now },
    });
    if (!m) continue;

    // Respect cooldown
    if (rule.lastTriggeredAt) {
      const elapsedMin = (now.getTime() - rule.lastTriggeredAt.getTime()) / 60_000;
      if (elapsedMin < rule.cooldownMinutes) continue;
    }

    let fired = false;
    let observed: number | null = null;
    let message = '';

    switch (rule.metric as AlertMetric) {
      case 'price_above':
        if (m.price !== null && m.price >= rule.threshold) {
          fired = true;
          observed = m.price;
          message = `${rule.symbol} price reached $${m.price.toFixed(6)} (threshold >= $${rule.threshold})`;
        }
        break;
      case 'price_below':
        if (m.price !== null && m.price <= rule.threshold) {
          fired = true;
          observed = m.price;
          message = `${rule.symbol} price fell to $${m.price.toFixed(6)} (threshold <= $${rule.threshold})`;
        }
        break;
      case 'price_change_24h_pct_above':
        if (m.change24h !== null && m.change24h >= rule.threshold) {
          fired = true;
          observed = m.change24h;
          message = `${rule.symbol} 24h change reached +${m.change24h.toFixed(2)}% (threshold >= +${rule.threshold}%)`;
        }
        break;
      case 'price_change_24h_pct_below':
        if (m.change24h !== null && m.change24h <= rule.threshold) {
          fired = true;
          observed = m.change24h;
          message = `${rule.symbol} 24h change dropped to ${m.change24h.toFixed(2)}% (threshold <= ${rule.threshold}%)`;
        }
        break;
      case 'liquidity_below_usd':
        if (m.reserve !== null && m.reserve <= rule.threshold) {
          fired = true;
          observed = m.reserve;
          message = `${rule.symbol} total pool reserve fell to $${m.reserve.toFixed(2)} (threshold <= $${rule.threshold.toFixed(2)})`;
        }
        break;
      case 'liquidity_drop_pct':
        if (m.reserve !== null && rule.baselineValue && rule.baselineValue > 0) {
          const dropPct = ((rule.baselineValue - m.reserve) / rule.baselineValue) * 100;
          if (dropPct >= rule.threshold) {
            fired = true;
            observed = dropPct;
            message = `${rule.symbol} pool reserve dropped ${dropPct.toFixed(2)}% from baseline $${rule.baselineValue.toFixed(2)} to $${m.reserve.toFixed(2)}`;
          }
        }
        break;
      case 'volume_24h_above_usd':
        if (m.vol24h !== null && m.vol24h >= rule.threshold) {
          fired = true;
          observed = m.vol24h;
          message = `${rule.symbol} 24h volume surged to $${m.vol24h.toFixed(2)} (threshold >= $${rule.threshold.toFixed(2)})`;
        }
        break;
    }

    if (fired && observed !== null) {
      triggeredCount++;
      await prisma.$transaction([
        prisma.alertNotification.create({
          data: {
            workspaceId: rule.workspaceId,
            alertRuleId: rule.id,
            tokenAddress: rule.tokenAddress,
            symbol: rule.symbol,
            metric: rule.metric,
            threshold: rule.threshold,
            observedValue: observed,
            message,
            evidencePacket: {
              source: 'CoinGecko Pro /onchain/simple/networks/solana/token_price',
              tokenAddress: rule.tokenAddress,
              retrievedAt: m.fetchedAt,
              observedValue: observed,
              threshold: rule.threshold,
            },
          },
        }),
        prisma.alertRule.update({
          where: { id: rule.id },
          data: { lastTriggeredAt: now },
        }),
      ]);
    }
  }

  return { checkedRules: rules.length, triggeredCount };
}

export async function upsertWalletLabel(
  workspaceId: string,
  address: string,
  label: string,
  notes?: string,
) {
  if (!isValidSolanaAddress(address)) {
    throw new AppError('VALIDATION_ERROR', 'Invalid Solana wallet address.', 400);
  }
  const cleanLabel = label.trim();
  if (!cleanLabel || cleanLabel.length > 64) {
    throw new AppError('VALIDATION_ERROR', 'Wallet label must be between 1 and 64 characters.', 400);
  }
  const prisma = await ensureWorkspace(workspaceId);
  return prisma.walletProfile.upsert({
    where: { workspaceId_address: { workspaceId, address } },
    update: { label: cleanLabel, notes: notes?.trim() || null },
    create: { workspaceId, address, label: cleanLabel, notes: notes?.trim() || null },
  });
}

export async function listSavedWalletProfiles(workspaceId: string) {
  const prisma = await ensureWorkspace(workspaceId);
  return prisma.walletProfile.findMany({
    where: { workspaceId },
    orderBy: { updatedAt: 'desc' },
  });
}
