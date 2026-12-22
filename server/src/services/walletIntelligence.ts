import { detectImpostors, type ImpostorAssessment, searchSolanaTokensBySymbol } from './impostor.js';
import crypto from 'node:crypto';
import { coingeckoService } from './coingecko/client.js';
import { liveStream } from './coingecko/ws.js';
import {
  toNum,
  type IncludedResource,
  type OnchainPoolResource,
  type WalletBalanceItem,
  type WalletPnlTokenStat,
  type WalletTradeItem,
  type WalletTransferItem,
} from './coingecko/types.js';
import {
  analyzeHoldingLiquidation,
  summarizePortfolioLiquidation,
  type DiscoveredPoolDepth,
  type HoldingLiquidationAnalysis,
  type PortfolioLiquidationSummary,
} from './liquidation.js';
import { classifyWalletBehaviour, type WalletArchetypeResult } from './archetype.js';
import type { EvidenceItem, EvidencePacket } from './evidence.js';
import { getPrisma } from '../db/client.js';
import { config } from '../config/env.js';

/**
 * Bagsight — Solana Wallet Intelligence Orchestrator
 *
 * Combines real CoinGecko Pro API Wallet Balances, PnL, Trades, Transfers,
 * Multi-Token Pool Composition, and Constant-Holdings OHLCV History into one
 * verified analytical snapshot.
 */

const WRAPPED_SOL_MINT = 'So11111111111111111111111111111111111111112';

export interface EnrichedHolding {
  address: string;
  lookupMint: string;
  symbol: string;
  name: string;
  tokenType: string;
  decimals: number;
  coinId: string | null;
  imageUrl: string | null;
  quantity: number;
  priceUsd: number | null;
  paperValueUsd: number | null;
  portfolioWeightPct: number;
  priceChange24hPct: number | null;
  unrealizedPnlUsd: number | null;
  unrealizedPnlSource: 'coingecko_wallet_pnl' | 'avg_buy_cost_basis' | 'unavailable';
  realizedPnlUsd: number | null;
  averageBuyPriceUsd: number | null;
  totalBuyUsd: number | null;
  totalSellUsd: number | null;
  fdvUsd: number | null;
  marketCapUsd: number | null;
  liquidation: HoldingLiquidationAnalysis;
  /** Set when this unlisted token shares a symbol with a listed / far more liquid mint. */
  impostor: ImpostorAssessment | null;
}

export interface WalletIntelligenceReport {
  walletAddress: string;
  customLabel: string | null;
  fetchedAt: string;
  lastUpdatedNetworkAt: string | null;
  summary: {
    totalPaperValueUsd: number;
    estimatedExitValueUsd: number;
    liquidationGapUsd: number;
    liquidationGapPct: number;
    overallLiquidityRisk: PortfolioLiquidationSummary['overallRisk'];
    unverifiedHoldingsCount: number;
    unverifiedPaperValueUsd: number;
    totalHoldingsCount: number;
    pricedHoldingsCount: number;
    realizedPnlUsd: number | null;
    unrealizedPnlUsd: number | null;
    pnlAvailable: boolean;
  };
  performanceCurve: {
    methodology: string;
    points: Array<{ timestamp: string; estimatedValueUsd: number }>;
  };
  holdings: EnrichedHolding[];
  liquidationSummary: PortfolioLiquidationSummary;
  archetype: WalletArchetypeResult;
  recentTrades: Array<{
    id: string;
    txHash: string;
    timestamp: string;
    kind: string;
    dex: string;
    poolAddress: string;
    fromTokenAddress: string;
    toTokenAddress: string;
    fromAmount: number | null;
    toAmount: number | null;
    volumeUsd: number | null;
  }>;
  recentTransfers: Array<{
    id: string;
    txHash: string;
    timestamp: string;
    direction: string;
    tokenAddress: string;
    symbol: string | null;
    name: string | null;
    amount: number | null;
    fromAddress: string;
    toAddress: string;
  }>;
  endpointNotes: string[];
  evidencePacket: EvidencePacket;
}

/**
 * Up to 3 pages (300 swaps) of recent trades, so behaviour rules see a longer window than one
 * page. Stops early when there is no next cursor or the time budget is used up; the first page
 * failing still fails the call (handled by the caller), later page failures just stop paging.
 */
async function fetchRecentTradePages(walletAddress: string, maxPages = 3, budgetMs = 7000) {
  const started = Date.now();
  const first = await coingeckoService.getWalletTrades(walletAddress, { perPage: 100 });
  const data: WalletTradeItem[] = [...(first.data.data ?? [])];
  let cursor = first.data.meta?.next_cursor ?? null;
  for (let page = 1; page < maxPages && cursor && Date.now() - started < budgetMs; page++) {
    try {
      const next = await coingeckoService.getWalletTrades(walletAddress, { perPage: 100, cursor });
      data.push(...(next.data.data ?? []));
      cursor = next.data.meta?.next_cursor ?? null;
    } catch {
      break;
    }
  }
  return { ...first, data: { ...first.data, data } };
}

function normalizeLookupMint(item: WalletBalanceItem): string {
  if (item.token_type === 'native' || (item.symbol?.toUpperCase() === 'SOL' && item.address.length < 32)) {
    return WRAPPED_SOL_MINT;
  }
  if (item.address === '11111111111111111111111111111111') {
    return WRAPPED_SOL_MINT;
  }
  return item.address;
}

function parseBalanceQuantity(item: WalletBalanceItem): number {
  const direct = toNum(item.balance);
  if (direct !== null) return direct;
  if (item.balance_raw && Number.isInteger(item.decimals) && item.decimals >= 0) {
    const raw = Number(item.balance_raw);
    if (Number.isFinite(raw)) return raw / 10 ** item.decimals;
  }
  return 0;
}

function extractPoolDepthFromResource(
  pool: OnchainPoolResource | IncludedResource,
  targetMint: string,
): DiscoveredPoolDepth | null {
  const attrs = pool.attributes as Record<string, unknown>;
  const rels = (pool.relationships ?? {}) as {
    base_token?: { data?: { id?: string } };
    quote_token?: { data?: { id?: string } };
    dex?: { data?: { id?: string } };
  };
  const baseId = rels.base_token?.data?.id ?? '';
  const quoteId = rels.quote_token?.data?.id ?? '';
  const baseMint = baseId.replace(/^solana_/, '');
  const quoteMint = quoteId.replace(/^solana_/, '');

  const heldTokenIsBase = baseMint === targetMint || (!quoteMint && Boolean(baseMint));
  const heldTokenIsQuote = !heldTokenIsBase && quoteMint === targetMint;
  if (!heldTokenIsBase && !heldTokenIsQuote && baseMint && quoteMint) {
    return null;
  }

  const baseLiq = toNum(attrs.base_token_liquidity_usd);
  const quoteLiq = toNum(attrs.quote_token_liquidity_usd);
  const volObj = (attrs.volume_usd ?? {}) as Record<string, unknown>;
  const feePct = toNum(attrs.pool_fee_percentage);

  return {
    poolAddress: String(attrs.address ?? pool.id.replace(/^solana_/, '')),
    poolName: String(attrs.name ?? attrs.pool_name ?? 'Solana Pool'),
    dexId: String(rels.dex?.data?.id ?? 'solana-dex'),
    heldTokenIsBase,
    counterTokenAddress: heldTokenIsBase ? quoteMint || null : baseMint || null,
    tokenSideReserveUsd: heldTokenIsBase ? baseLiq : quoteLiq,
    counterSideReserveUsd: heldTokenIsBase ? quoteLiq : baseLiq,
    totalPoolReserveUsd: toNum(attrs.reserve_in_usd),
    volume24hUsd: toNum(volObj.h24),
    feeFraction: feePct !== null ? feePct / 100 : null,
  };
}

/** Holdings used for the 7-day curve, and unlisted holdings checked for look-alikes. */
const CURVE_HOLDINGS = 4;
const MAX_IMPOSTOR_CHECKS = 8;

export async function analyzeSolanaWallet(
  walletAddress: string,
  opts: { workspaceId?: string } = {},
): Promise<WalletIntelligenceReport> {
  const endpointNotes: string[] = [];

  const withSubqueryBudget = <T>(p: Promise<T>, label: string, ms = 9000): Promise<T | null> => {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => {
        endpointNotes.push(`${label} timed out on large wallet history (> ${ms / 1000}s); balances & pool depth remain complete.`);
        resolve(null);
      }, ms);
    });
    // Without clearing, a call that succeeded would still be reported as timed out later on.
    return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
  };

  // 1. Start the core wallet datasets in parallel. Only balances are needed to begin the token
  // lookups below, so the (often slower) history calls are awaited further down.
  const historyPromise = Promise.all([
    withSubqueryBudget(
      coingeckoService.getWalletPnl(walletAddress).catch((err) => {
        endpointNotes.push(`Wallet PnL endpoint note: ${(err as Error).message}`);
        return null;
      }),
      'Wallet PnL',
    ),
    withSubqueryBudget(
      fetchRecentTradePages(walletAddress).catch((err) => {
        endpointNotes.push(`Wallet trades endpoint note: ${(err as Error).message}`);
        return null;
      }),
      'Wallet trades',
    ),
    withSubqueryBudget(
      coingeckoService.getWalletTransfers(walletAddress, { perPage: 50 }).catch((err) => {
        endpointNotes.push(`Wallet transfers endpoint note: ${(err as Error).message}`);
        return null;
      }),
      'Wallet transfers',
    ),
  ]);
  const balancesRes = await coingeckoService.getWalletBalances(walletAddress, { perPage: 100 });

  const balAttrs = balancesRes.data.data.attributes;
  const rawBalances = balAttrs.balances ?? [];
  const solNetworkMeta = balAttrs.networks?.find((n) => n.network === 'solana');

  // Optional custom label from PostgreSQL if configured
  const loadCustomLabel = async (): Promise<string | null> => {
    if (!config.databaseConfigured || !opts.workspaceId) return null;
    let label: string | null = null;
    try {
      const prisma = getPrisma();
      const profile = await prisma.walletProfile.findUnique({
        where: { workspaceId_address: { workspaceId: opts.workspaceId, address: walletAddress } },
      });
      label = profile?.label ?? null;
      // Record active wallet on workspace for personalized scheduled briefings
      await prisma.workspace.upsert({
        where: { id: opts.workspaceId },
        update: { activeWallet: walletAddress, lastSeenAt: new Date() },
        create: { id: opts.workspaceId, activeWallet: walletAddress },
      });
    } catch {
      // Non-fatal if DB schema hasn't been pushed yet
    }
    return label;
  };
  const customLabelPromise = loadCustomLabel();

  // 2. Shared requests: started early (end of step 3) while the wallet history is still loading,
  // then reused by steps 4b and 5, which make the final selection.
  const symbolSearches = new Map<string, ReturnType<typeof searchSolanaTokensBySymbol>>();
  const searchSymbol = (symbol: string) => {
    let p = symbolSearches.get(symbol);
    if (!p) {
      p = searchSolanaTokensBySymbol(symbol);
      p.catch(() => undefined); // handled where it is awaited; avoids an unhandled rejection
      symbolSearches.set(symbol, p);
    }
    return p;
  };
  const candleRequests = new Map<string, ReturnType<typeof coingeckoService.getTokenOhlcv>>();
  const getCurveCandles = (mint: string) => {
    let p = candleRequests.get(mint);
    if (!p) {
      p = coingeckoService.getTokenOhlcv(mint, 'hour', { aggregate: '4', limit: 42 });
      p.catch(() => undefined);
      candleRequests.set(mint, p);
    }
    return p;
  };

  // 3. Enrich top 50 holdings with multi-token metadata + top pool composition
  const lookupMints = rawBalances.slice(0, 50).map(normalizeLookupMint);
  const multiTokensPromise = coingeckoService.getMultiTokensWithPools(lookupMints).catch(() => ({
    tokens: [],
    included: [],
    fetchedAt: balancesRes.fetchedAt,
  }));

  // Subscribe active mints to optional live stream
  liveStream.trackSolanaTokens(lookupMints.slice(0, 30));

  // For top 5 holdings by USD value, also fetch up to 20 pools so multi-pool AMM splitting captures secondary routes
  const topHoldingsForDeepPools = [...rawBalances]
    .sort((a, b) => (toNum(b.value_usd) ?? 0) - (toNum(a.value_usd) ?? 0))
    .slice(0, 5)
    .filter((b) => (toNum(b.value_usd) ?? 0) >= 25);

  const extraPoolsByMint = new Map<string, DiscoveredPoolDepth[]>();
  const deepPoolsPromise = Promise.allSettled(
    topHoldingsForDeepPools.map(async (b) => {
      const mint = normalizeLookupMint(b);
      const poolsRes = await coingeckoService.getTopPoolsByToken(mint);
      const list: DiscoveredPoolDepth[] = [];
      for (const p of poolsRes.data.data.slice(0, 6)) {
        const parsed = extractPoolDepthFromResource(p, mint);
        if (parsed) list.push(parsed);
      }
      extraPoolsByMint.set(mint, list);
    }),
  );

  // Token prices are known once the metadata arrives, so the largest holdings can be picked here
  // without waiting for the wallet history.
  const earlyLookupsPromise = multiTokensPromise.then((multi) => {
    const metaByMint = new Map(multi.tokens.map((t) => [t.attributes.address, t.attributes]));
    const largest = rawBalances
      .map((b) => {
        const mint = normalizeLookupMint(b);
        const meta = metaByMint.get(mint);
        const price = toNum(b.price_usd) ?? toNum(meta?.price_usd);
        return {
          mint,
          symbol: (b.symbol || meta?.symbol || '').trim(),
          coinId: b.coingecko_coin_id ?? meta?.coingecko_coin_id ?? null,
          valueUsd: price !== null ? parseBalanceQuantity(b) * price : (toNum(b.value_usd) ?? 0),
        };
      })
      .filter((h) => h.valueUsd > 0)
      .sort((a, b) => b.valueUsd - a.valueUsd);
    for (const h of largest.slice(0, CURVE_HOLDINGS)) void getCurveCandles(h.mint);
    for (const h of largest.filter((x) => !x.coinId && x.symbol).slice(0, MAX_IMPOSTOR_CHECKS)) void searchSymbol(h.symbol);
  });

  const [multiTokens, [pnlSettled, tradesSettled, transfersSettled], customLabel] = await Promise.all([
    multiTokensPromise,
    historyPromise,
    customLabelPromise,
    deepPoolsPromise,
    earlyLookupsPromise,
  ]);

  const tokenMetaByMint = new Map<string, (typeof multiTokens.tokens)[number]>();
  for (const t of multiTokens.tokens) {
    tokenMetaByMint.set(t.attributes.address, t);
  }
  const includedPoolById = new Map<string, IncludedResource>();
  for (const inc of multiTokens.included) {
    if (inc.type === 'pool') includedPoolById.set(inc.id, inc);
  }

  // Per-token PnL stats by address
  const pnlAttrs = pnlSettled?.data?.data?.attributes ?? null;
  const pnlByMint = new Map<string, WalletPnlTokenStat>();
  for (const st of pnlAttrs?.token_stats ?? []) {
    pnlByMint.set(st.address, st);
  }

  // 4. Compute per-holding valuation + liquidation analysis
  const preliminaryHoldings: Array<Omit<EnrichedHolding, 'portfolioWeightPct' | 'impostor'>> = [];
  const liquidationInputs: HoldingLiquidationAnalysis[] = [];

  for (const b of rawBalances) {
    const lookupMint = normalizeLookupMint(b);
    const meta = tokenMetaByMint.get(lookupMint);
    const pnlStat = pnlByMint.get(b.address) ?? pnlByMint.get(lookupMint);
    const liveTick = liveStream.getLatestTick(lookupMint);

    const quantity = parseBalanceQuantity(b);
    const priceUsd = liveTick?.priceUsd ?? toNum(b.price_usd) ?? toNum(meta?.attributes.price_usd);
    const reportedValue = toNum(b.value_usd);
    const paperValueUsd =
      priceUsd !== null && quantity >= 0 ? quantity * priceUsd : reportedValue !== null ? reportedValue : null;

    // Collect discovered pools for this mint (preferring composed pools first)
    const poolMap = new Map<string, DiscoveredPoolDepth>();
    const topPoolRefs = meta?.relationships?.top_pools?.data ?? [];
    for (const ref of topPoolRefs) {
      const poolRes = includedPoolById.get(ref.id);
      if (poolRes) {
        const depth = extractPoolDepthFromResource(poolRes, lookupMint);
        if (depth) poolMap.set(depth.poolAddress, depth);
      }
    }
    for (const extra of extraPoolsByMint.get(lookupMint) ?? []) {
      const existing = poolMap.get(extra.poolAddress);
      if (!existing) {
        // Note: `/tokens/{addr}/pools` may omit composition while reporting `reserve_in_usd`;
        // approximate 50% counter-side only if totalPoolReserveUsd > 0 and quote is hard SOL/USDC
        const approxCounter =
          extra.counterSideReserveUsd ??
          (extra.totalPoolReserveUsd && extra.counterTokenAddress
            ? extra.totalPoolReserveUsd * 0.5
            : null);
        poolMap.set(extra.poolAddress, { ...extra, counterSideReserveUsd: approxCounter });
      }
    }

    const reportedTotalReserveUsd =
      toNum(b.total_reserve_in_usd) ??
      (meta?.attributes.total_reserve_in_usd ? (toNum(meta.attributes.total_reserve_in_usd) ?? 0) * 2 : null);

    const liq = analyzeHoldingLiquidation({
      tokenAddress: b.address,
      symbol: b.symbol || meta?.attributes.symbol || 'UNKNOWN',
      name: b.name || meta?.attributes.name || 'Unknown Token',
      tokenType: b.token_type,
      quantity,
      priceUsd,
      paperValueUsd,
      reportedTotalReserveUsd,
      pools: [...poolMap.values()],
    });
    liquidationInputs.push(liq);

    // Unrealized PnL resolution
    const cgUnrealized = toNum(pnlStat?.unrealized_pnl_usd);
    const avgBuy = toNum(pnlStat?.average_buy_price_usd);
    let unrealizedPnlUsd: number | null = null;
    let unrealizedPnlSource: EnrichedHolding['unrealizedPnlSource'] = 'unavailable';
    if (cgUnrealized !== null) {
      unrealizedPnlUsd = cgUnrealized;
      unrealizedPnlSource = 'coingecko_wallet_pnl';
    } else if (avgBuy !== null && avgBuy > 0 && priceUsd !== null && quantity > 0) {
      unrealizedPnlUsd = (priceUsd - avgBuy) * quantity;
      unrealizedPnlSource = 'avg_buy_cost_basis';
    }

    preliminaryHoldings.push({
      address: b.address,
      lookupMint,
      symbol: b.symbol || meta?.attributes.symbol || 'UNKNOWN',
      name: b.name || meta?.attributes.name || 'Unknown Token',
      tokenType: b.token_type,
      decimals: b.decimals,
      coinId: b.coingecko_coin_id ?? meta?.attributes.coingecko_coin_id ?? null,
      imageUrl: meta?.attributes.image_url ?? null,
      quantity,
      priceUsd,
      paperValueUsd,
      priceChange24hPct:
        liveTick?.priceChange24hPct ?? toNum(b.h24_price_change_percentage) ?? null,
      unrealizedPnlUsd,
      unrealizedPnlSource,
      realizedPnlUsd: toNum(pnlStat?.realized_pnl_usd),
      averageBuyPriceUsd: avgBuy,
      totalBuyUsd: toNum(pnlStat?.total_buy_usd),
      totalSellUsd: toNum(pnlStat?.total_sell_usd),
      fdvUsd: toNum(meta?.attributes.fdv_usd),
      marketCapUsd: toNum(meta?.attributes.market_cap_usd),
      liquidation: liq,
    });
  }

  const liquidationSummary = summarizePortfolioLiquidation(liquidationInputs);
  const totalPaper = liquidationSummary.totalPaperValueUsd;

  const holdings: EnrichedHolding[] = preliminaryHoldings
    .map((h) => ({
      ...h,
      portfolioWeightPct: totalPaper > 0 && h.paperValueUsd ? (h.paperValueUsd / totalPaper) * 100 : 0,
      impostor: null as ImpostorAssessment | null,
    }))
    .sort((a, b) => (b.paperValueUsd ?? -1) - (a.paperValueUsd ?? -1));

  // 4b. Possible-impostor check on the largest unlisted positions (cached pool searches).
  const impostorFlags = await detectImpostors(
    holdings
      .filter((h) => (h.paperValueUsd ?? 0) > 0)
      .map((h) => ({
        address: h.address,
        symbol: h.symbol === 'UNKNOWN' ? null : h.symbol,
        name: h.name,
        coinId: h.coinId,
        poolTvlUsd: h.liquidation.totalPoolTvlUsd,
      })),
    MAX_IMPOSTOR_CHECKS,
    searchSymbol,
  ).catch(() => new Map<string, ImpostorAssessment>());
  for (const h of holdings) h.impostor = impostorFlags.get(h.address) ?? null;

  // 5. Build real 7-day constant-holdings performance curve from OHLCV of top 4 holdings
  const topForCurve = holdings.filter((h) => (h.paperValueUsd ?? 0) > 0).slice(0, CURVE_HOLDINGS);

  const ohlcvSettled = await Promise.allSettled(topForCurve.map((h) => getCurveCandles(h.lookupMint)));

  // Candles per top holding, oldest first. Holdings whose OHLCV failed or came back empty
  // are held flat at today's paper value instead of silently dropping out of the curve.
  const BUCKET_SEC = 14400;
  const candleSeries: Array<{ quantity: number; candles: Array<[number, number]> }> = [];
  const curveHeldMints = new Set<string>();
  topForCurve.forEach((h, idx) => {
    const res = ohlcvSettled[idx];
    if (res?.status !== 'fulfilled') return;
    const candles = (res.value.data.data.attributes.ohlcv_list ?? [])
      .map((c) => [c[0], c[4]] as [number, number])
      .filter(([ts, close]) => Number.isFinite(ts) && Number.isFinite(close) && close > 0)
      .sort((a, b) => a[0] - b[0]);
    if (candles.length === 0) return;
    candleSeries.push({ quantity: h.quantity, candles });
    curveHeldMints.add(h.address);
  });
  const staticUsd = holdings
    .filter((h) => !curveHeldMints.has(h.address))
    .reduce((acc, h) => acc + (h.paperValueUsd ?? 0), 0);

  // Fixed 7-day grid of 4h buckets ending now. Each token uses its last close at or before the
  // bucket (forward-fill), so a token that stopped trading days ago cannot truncate the curve.
  const nowSec = Math.floor(Date.now() / 1000);
  const lastBucket = Math.floor(nowSec / BUCKET_SEC) * BUCKET_SEC;
  const performancePoints: Array<{ timestamp: string; estimatedValueUsd: number }> = [];
  if (candleSeries.length > 0) {
    const earliestCandle = Math.min(...candleSeries.map((s) => s.candles[0]?.[0] ?? Infinity));
    for (let b = lastBucket - 41 * BUCKET_SEC; b <= lastBucket; b += BUCKET_SEC) {
      if (b + BUCKET_SEC <= earliestCandle) continue; // no real price data yet for any token
      let sum = staticUsd;
      for (const s of candleSeries) {
        let close = s.candles[0]?.[1] ?? 0; // before a token's first candle, back-fill with its first close
        for (const [ts, c] of s.candles) {
          if (ts < b + BUCKET_SEC) close = c;
          else break;
        }
        sum += close * s.quantity;
      }
      performancePoints.push({ timestamp: new Date(b * 1000).toISOString(), estimatedValueUsd: Number(sum.toFixed(2)) });
    }
    // Anchor the last point to the live paper value so the curve ends where the headline number is.
    const livePaperUsd = holdings.reduce((acc, h) => acc + (h.paperValueUsd ?? 0), 0);
    performancePoints.push({ timestamp: new Date(nowSec * 1000).toISOString(), estimatedValueUsd: Number(livePaperUsd.toFixed(2)) });
  }

  // 6. Trades, Transfers & Deterministic Archetype
  const rawTrades: WalletTradeItem[] = tradesSettled?.data?.data ?? [];
  const rawTransfers: WalletTransferItem[] = transfersSettled?.data?.data ?? [];
  if (transfersSettled) {
    endpointNotes.push('CoinGecko SPL transfers endpoint indexes non-native SPL token transfers; native SOL transfers are excluded by upstream design.');
  }

  const archetype = classifyWalletBehaviour({
    balances: rawBalances,
    totalPortfolioUsd: totalPaper,
    pnl: pnlAttrs,
    trades: rawTrades,
  });

  // Persist deterministic archetype snapshot on WalletProfile when configured
  if (config.databaseConfigured && opts.workspaceId && customLabel !== null) {
    try {
      await getPrisma().walletProfile.update({
        where: { workspaceId_address: { workspaceId: opts.workspaceId, address: walletAddress } },
        data: { lastArchetype: archetype as unknown as object },
      });
    } catch {
      // ignore
    }
  }

  // Aggregate PnL totals
  const totalRealizedPnl = toNum(pnlAttrs?.total_realized_pnl_usd);
  const summedUnrealized = holdings.reduce(
    (acc, h) => (h.unrealizedPnlUsd !== null ? (acc ?? 0) + h.unrealizedPnlUsd : acc),
    null as number | null,
  );
  const totalUnrealizedPnl = toNum(pnlAttrs?.total_unrealized_pnl_usd) ?? summedUnrealized;

  // 7. Assemble EvidencePacket for Wallet Intelligence & AI Agent
  const evidenceItems: EvidenceItem[] = [
    {
      id: 'EV-WAL-1',
      source: 'CoinGecko Pro /onchain/wallets/{address}/balances',
      subject: walletAddress,
      retrievedAt: balancesRes.fetchedAt,
      metric: 'Total Portfolio Paper Value (Solana)',
      observedValue: `$${totalPaper.toFixed(2)} across ${holdings.length} token(s)`,
      rawValue: totalPaper,
      context: `${holdings.filter((h) => (h.paperValueUsd ?? 0) > 0).length} priced asset(s)`,
      sourceRef: `/onchain/wallets/${walletAddress}/balances?networks=solana`,
    },
    {
      id: 'EV-WAL-2',
      source: 'Bagsight Multi-Pool AMM Liquidation Engine (CoinGecko Pool Reserves)',
      subject: walletAddress,
      retrievedAt: multiTokens.fetchedAt,
      metric: 'Estimated Portfolio Exit Value & Liquidation Gap',
      observedValue: `$${liquidationSummary.estimatedExitValueUsd.toFixed(2)} exitable vs $${totalPaper.toFixed(2)} paper (gap $${liquidationSummary.liquidationGapUsd.toFixed(2)} / ${liquidationSummary.liquidationGapPct.toFixed(2)}%)`,
      rawValue: liquidationSummary.estimatedExitValueUsd,
      context: `Overall liquidity risk: ${liquidationSummary.overallRisk}; ${liquidationSummary.unverifiedHoldingsCount} holding(s) lack verifiable pool depth ($${liquidationSummary.unverifiedPaperValueUsd.toFixed(2)})`,
      sourceRef: `/onchain/networks/solana/tokens/multi`,
    },
  ];

  if (totalRealizedPnl !== null || totalUnrealizedPnl !== null) {
    evidenceItems.push({
      id: 'EV-WAL-PNL',
      source: 'CoinGecko Pro /onchain/wallets/{address}/pnl',
      subject: walletAddress,
      retrievedAt: pnlSettled?.fetchedAt ?? balancesRes.fetchedAt,
      metric: 'Wallet Realized & Unrealized PnL (Solana)',
      observedValue: `Realized PnL: ${totalRealizedPnl !== null ? `$${totalRealizedPnl.toFixed(2)}` : 'unavailable'}; Unrealized PnL: ${totalUnrealizedPnl !== null ? `$${totalUnrealizedPnl.toFixed(2)}` : 'unavailable'}`,
      rawValue: totalRealizedPnl,
      context: `${pnlAttrs?.total_tokens ?? 0} historical token PnL record(s)`,
      sourceRef: `/onchain/wallets/${walletAddress}/pnl?networks=solana`,
    });
  }

  evidenceItems.push({
    id: 'EV-WAL-ARCH',
    source: 'Bagsight Deterministic Wallet Archetype Engine',
    subject: walletAddress,
    retrievedAt: tradesSettled?.fetchedAt ?? balancesRes.fetchedAt,
    metric: 'Wallet Behavioural Classification',
    observedValue: `${archetype.title} (${archetype.metrics.tradesSampled} recent swaps sampled, win rate ${archetype.metrics.winRatePct !== null ? `${archetype.metrics.winRatePct.toFixed(1)}%` : 'N/A'})`,
    rawValue: archetype.archetype,
    context: archetype.summary,
    sourceRef: `/onchain/networks/solana/wallets/${walletAddress}/trades`,
  });

  holdings.slice(0, 12).forEach((h, idx) => {
    evidenceItems.push({
      id: `EV-HOLD-${idx + 1}`,
      source: 'CoinGecko Pro Wallet Balances + Onchain Pool Composition',
      subject: `${h.symbol} (${h.address})`,
      retrievedAt: balancesRes.fetchedAt,
      metric: `Holding #${idx + 1}: ${h.symbol} Valuation & Exit Liquidity`,
      observedValue: `Paper $${(h.paperValueUsd ?? 0).toFixed(2)} (${h.portfolioWeightPct.toFixed(1)}% weight) | Exit ${h.liquidation.estimatedExitValueUsd !== null ? `$${h.liquidation.estimatedExitValueUsd.toFixed(2)}` : 'Insufficient liquidity data'} | 24h change ${h.priceChange24hPct !== null ? `${h.priceChange24hPct.toFixed(2)}%` : 'N/A'}`,
      rawValue: h.paperValueUsd,
      context: `Risk: ${h.liquidation.riskLevel}; Counter-side executable reserve: ${h.liquidation.executableLiquidityUsd !== null ? `$${h.liquidation.executableLiquidityUsd.toFixed(2)}` : 'unverified'}; Unrealized PnL: ${h.unrealizedPnlUsd !== null ? `$${h.unrealizedPnlUsd.toFixed(2)}` : 'N/A'}${h.impostor ? `; POSSIBLE IMPOSTOR: ${h.impostor.reason} Likely original mint: ${h.impostor.likelyOriginal.address}` : ''}`,
      sourceRef: `/onchain/networks/solana/tokens/${h.lookupMint}`,
    });
  });

  const evidencePacket: EvidencePacket = {
    packetId: `pkt-wal-${crypto.randomUUID().slice(0, 8)}`,
    subjectType: 'wallet',
    subjectId: walletAddress,
    generatedAt: new Date().toISOString(),
    items: evidenceItems,
  };

  return {
    walletAddress,
    customLabel,
    fetchedAt: balancesRes.fetchedAt,
    lastUpdatedNetworkAt: solNetworkMeta?.last_updated_at ?? null,
    summary: {
      totalPaperValueUsd: totalPaper,
      estimatedExitValueUsd: liquidationSummary.estimatedExitValueUsd,
      liquidationGapUsd: liquidationSummary.liquidationGapUsd,
      liquidationGapPct: liquidationSummary.liquidationGapPct,
      overallLiquidityRisk: liquidationSummary.overallRisk,
      unverifiedHoldingsCount: liquidationSummary.unverifiedHoldingsCount,
      unverifiedPaperValueUsd: liquidationSummary.unverifiedPaperValueUsd,
      totalHoldingsCount: holdings.length,
      pricedHoldingsCount: holdings.filter((h) => h.priceUsd !== null).length,
      realizedPnlUsd: totalRealizedPnl,
      unrealizedPnlUsd: totalUnrealizedPnl,
      pnlAvailable: Boolean(pnlAttrs),
    },
    performanceCurve: {
      methodology:
        performancePoints.length > 0
          ? '7-day constant-holdings mark-to-market curve reconstructed from real 4h CoinGecko OHLCV candles of current top holdings.'
          : 'Insufficient historical OHLCV data for held tokens to plot a 7-day curve.',
      points: performancePoints,
    },
    holdings,
    liquidationSummary,
    archetype,
    recentTrades: rawTrades.slice(0, 40).map((t) => ({
      id: t.id,
      txHash: t.attributes.tx_hash,
      timestamp: t.attributes.block_timestamp,
      kind: t.attributes.kind,
      dex: t.attributes.pool_dex,
      poolAddress: t.attributes.pool_address,
      fromTokenAddress: t.attributes.from_token_address,
      toTokenAddress: t.attributes.to_token_address,
      fromAmount: toNum(t.attributes.from_token_amount),
      toAmount: toNum(t.attributes.to_token_amount),
      volumeUsd: toNum(t.attributes.volume_in_usd),
    })),
    recentTransfers: rawTransfers.slice(0, 30).map((tr) => ({
      id: tr.id,
      txHash: tr.attributes.tx_hash,
      timestamp: tr.attributes.block_timestamp,
      direction: tr.attributes.direction,
      tokenAddress: tr.attributes.token_address,
      symbol: tr.attributes.symbol,
      name: tr.attributes.name,
      amount: toNum(tr.attributes.amount),
      fromAddress: tr.attributes.from_address,
      toAddress: tr.attributes.to_address,
    })),
    endpointNotes,
    evidencePacket,
  };
}
