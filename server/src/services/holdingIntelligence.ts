import { TtlCache } from '../lib/cache.js';
import { detectImpostors, type ImpostorAssessment } from './impostor.js';
import crypto from 'node:crypto';
import { coingeckoService } from './coingecko/client.js';
import { toNum } from './coingecko/types.js';
import {
  validateStructuredStatements,
  type CitedStatement,
  type EvidenceItem,
  type EvidencePacket,
} from './evidence.js';
import { narrateTokenMoveWithLlm } from './ai/llmNarrator.js';
import { config } from '../config/env.js';

/**
 * Bagsight — Holding Intelligence & Cited "Why Did This Token Move?" Engine
 *
 * Retrieves price performance, OHLCV, pool buy/sell flow, LP additions/removals,
 * token safety (GT score, mint/freeze authority, honeypot flag, holder concentration),
 * top holders PnL, CoinGecko News & Coin Insights, and generates an evidence-locked
 * explanation using strict correlation-safe language.
 */

export interface HoldingIntelligenceReport {
  tokenAddress: string;
  fetchedAt: string;
  token: {
    address: string;
    name: string;
    symbol: string;
    decimals: number;
    imageUrl: string | null;
    coinId: string | null;
    description: string | null;
    websites: string[];
    twitterHandle: string | null;
    telegramHandle: string | null;
    categories: string[];
    priceUsd: number | null;
    fdvUsd: number | null;
    marketCapUsd: number | null;
    totalReserveUsd: number | null;
    volume24hUsd: number | null;
  };
  pricePerformance: {
    m5Pct: number | null;
    m15Pct: number | null;
    h1Pct: number | null;
    h6Pct: number | null;
    h24Pct: number | null;
  };
  orderFlow: {
    primaryPoolAddress: string | null;
    primaryPoolName: string | null;
    primaryDex: string | null;
    poolReserveUsd: number | null;
    baseLiquidityUsd: number | null;
    quoteLiquidityUsd: number | null;
    lockedLiquidityPct: number | null;
    buyVolume24hUsd: number | null;
    sellVolume24hUsd: number | null;
    netBuyVolume24hUsd: number | null;
    buyVolume1hUsd: number | null;
    sellVolume1hUsd: number | null;
    netBuyVolume1hUsd: number | null;
    buys24h: number | null;
    sells24h: number | null;
    buyers24h: number | null;
    sellers24h: number | null;
  };
  pools: Array<{
    address: string;
    name: string;
    dex: string;
    reserveUsd: number | null;
    volume24hUsd: number | null;
    priceChange24hPct: number | null;
    buys24h: number | null;
    sells24h: number | null;
  }>;
  liquidityEvents: {
    supported: boolean;
    note: string | null;
    netUsdFlowSampled: number;
    addUsdSampled: number;
    removeUsdSampled: number;
    events: Array<{
      id: string;
      txHash: string;
      timestamp: string;
      kind: string;
      volumeUsd: number | null;
      fromAddress: string;
    }>;
  };
  safety: {
    gtScore: number | null;
    gtScoreDetails: Record<string, number | null>;
    mintAuthority: string | null;
    freezeAuthority: string | null;
    isHoneypot: string | null;
    holderCount: number | null;
    top10HoldersPct: number | null;
    top11To20Pct: number | null;
    top21To40Pct: number | null;
    restHoldersPct: number | null;
    developerHoldingPct: number | null;
  };
  holders: {
    lastUpdatedAt: string | null;
    topHolders: Array<{
      rank: number;
      address: string;
      label: string | null;
      percentage: number | null;
      valueUsd: number | null;
      unrealizedPnlUsd: number | null;
      realizedPnlUsd: number | null;
      explorerUrl: string | null;
    }>;
    holdersHistory: Array<{ timestamp: string; count: number }>;
    topTraders: Array<{
      address: string;
      label: string | null;
      realizedPnlUsd: number | null;
      totalBuyUsd: number | null;
      totalSellUsd: number | null;
      buyCount: number | null;
      sellCount: number | null;
    }>;
  };
  ohlcv: Array<{
    timestamp: string;
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
  }>;
  narratives: {
    news: Array<{
      title: string;
      url: string;
      sourceName: string | null;
      postedAt: string;
    }>;
    insights: Array<{
      title: string;
      description: string;
      postedAt: string;
    }>;
  };
  whyItMoved: {
    generatedBy: 'llm_verified' | 'deterministic_evidence';
    headline: string;
    statements: CitedStatement[];
    validationSummary: {
      valid: boolean;
      usedEvidenceIds: string[];
      rejectedCitationIds: string[];
      causalRewritesCount: number;
    };
  };
  evidencePacket: EvidencePacket;
  /** Set when this unlisted token shares a symbol with a listed / far more liquid mint. */
  impostor: ImpostorAssessment | null;
}

/**
 * Finished reports are cached briefly (the CoinGecko calls inside keep their own TTLs).
 * In-flight requests are shared, so a visitor who opens a token while its background warm-up
 * is still running joins that request instead of starting a second one.
 */
const HOLDING_REPORT_TTL_MS = 60_000;
const holdingReportCache = new TtlCache(300);

export async function getHoldingIntelligence(tokenAddress: string): Promise<HoldingIntelligenceReport> {
  const entry = await holdingReportCache.getOrLoad(`holding:${tokenAddress}`, HOLDING_REPORT_TTL_MS, () =>
    buildHoldingIntelligence(tokenAddress),
  );
  return entry.value;
}

/**
 * Fire-and-forget: pre-fetches the CoinGecko data behind a wallet's largest holdings so the
 * first click is fast. It does NOT call the LLM and does not fill the report cache: narration
 * runs only when someone actually opens the token, so loading a wallet never spends LLM quota.
 * Runs in parallel, capped, errors ignored.
 */
export function warmHoldingIntelligence(tokenAddresses: string[], max = 3): void {
  const targets = [...new Set(tokenAddresses)].slice(0, max);
  void Promise.allSettled(targets.map((address) => buildHoldingIntelligence(address, { narrate: false })));
}

async function buildHoldingIntelligence(
  tokenAddress: string,
  opts: { narrate?: boolean } = {},
): Promise<HoldingIntelligenceReport> {
  // 1. Core token + info + pools + OHLCV + holders in parallel
  const [tokenDataRes, tokenInfoSettled, topPoolsSettled, ohlcvSettled, holdersSettled, holdersChartSettled, tradersSettled, globalSettled] =
    await Promise.all([
      coingeckoService.getTokenData(tokenAddress, { includeTopPools: true, includeComposition: true }),
      coingeckoService.getTokenInfo(tokenAddress).catch(() => null),
      coingeckoService.getTopPoolsByToken(tokenAddress).catch(() => null),
      coingeckoService.getTokenOhlcv(tokenAddress, 'hour', { aggregate: '1', limit: 120 }).catch(() => null),
      coingeckoService.getTopTokenHolders(tokenAddress, 20).catch(() => null),
      coingeckoService.getTokenHoldersChart(tokenAddress, '30').catch(() => null),
      coingeckoService.getTopTokenTraders(tokenAddress, { traders: 10 }).catch(() => null),
      coingeckoService.getGlobalMarket().catch(() => null),
    ]);

  const tAttrs = tokenDataRes.data.data.attributes;
  const infoAttrs = tokenInfoSettled?.data?.data?.attributes ?? null;
  const coinId = tAttrs.coingecko_coin_id ?? infoAttrs?.coingecko_coin_id ?? null;

  // Determine primary liquid pool
  const poolsList = topPoolsSettled?.data?.data ?? [];
  const topPoolRefId = tokenDataRes.data.data.relationships?.top_pools?.data?.[0]?.id;
  const primaryPoolAddress =
    poolsList[0]?.attributes.address ?? (topPoolRefId ? topPoolRefId.replace(/^solana_/, '') : null);

  // 2. Fetch primary pool volume breakdown + LP events + coin narratives in parallel
  const [poolDetailSettled, lpEventsSettled, newsSettled, insightsSettled] = await Promise.all([
    primaryPoolAddress ? coingeckoService.getPoolDetail(primaryPoolAddress).catch(() => null) : Promise.resolve(null),
    primaryPoolAddress
      ? coingeckoService
          .getPoolLiquidityEvents(primaryPoolAddress, { perPage: 25 })
          .then((r) => ({ ok: true as const, res: r }))
          .catch((err) => ({ ok: false as const, message: (err as Error).message }))
      : Promise.resolve(null),
    coinId ? coingeckoService.getNews({ coinId, perPage: 6 }).catch(() => null) : Promise.resolve(null),
    coinId ? coingeckoService.getInsights({ coinId, perPage: 5 }).catch(() => null) : Promise.resolve(null),
  ]);

  const pDetail = poolDetailSettled?.data?.data ?? poolsList[0] ?? null;
  const pAttrs = pDetail?.attributes ?? null;
  const primaryDex = pDetail?.relationships?.dex?.data?.id ?? null;

  // Liquidity events summary
  let lpSupported = false;
  let lpNote: string | null = null;
  let addUsdSampled = 0;
  let removeUsdSampled = 0;
  const lpEventsList: HoldingIntelligenceReport['liquidityEvents']['events'] = [];

  if (lpEventsSettled && lpEventsSettled.ok) {
    lpSupported = true;
    for (const ev of lpEventsSettled.res.data.data ?? []) {
      const vol = toNum(ev.attributes.volume_in_usd) ?? 0;
      if (ev.attributes.kind === 'add') addUsdSampled += vol;
      if (ev.attributes.kind === 'remove') removeUsdSampled += vol;
      lpEventsList.push({
        id: ev.id,
        txHash: ev.attributes.tx_hash,
        timestamp: ev.attributes.block_timestamp,
        kind: ev.attributes.kind,
        volumeUsd: toNum(ev.attributes.volume_in_usd),
        fromAddress: ev.attributes.tx_from_address,
      });
    }
  } else if (primaryPoolAddress) {
    lpNote = `CoinGecko's granular LP add/remove event stream currently supports PumpSwap and Meteora DAMM v2 pools on Solana${primaryDex ? ` (primary pool DEX: ${primaryDex})` : ''}. Pool reserve depth and buy/sell volume breakdown remain active.`;
  }

  // Assemble EvidencePacket
  const items: EvidenceItem[] = [];
  const priceUsd = toNum(tAttrs.price_usd);
  const h1Pct = toNum(pAttrs?.price_change_percentage?.h1);
  const h6Pct = toNum(pAttrs?.price_change_percentage?.h6);
  const h24Pct = toNum(pAttrs?.price_change_percentage?.h24);
  const vol24h = toNum(tAttrs.volume_usd?.h24) ?? toNum(pAttrs?.volume_usd?.h24);

  items.push({
    id: 'EV-PRICE-1',
    source: 'CoinGecko Pro /onchain/networks/solana/tokens/{address}',
    subject: `${tAttrs.symbol} (${tokenAddress})`,
    retrievedAt: tokenDataRes.fetchedAt,
    metric: 'Spot Price & Multi-Window Return',
    observedValue: `Price $${priceUsd !== null ? formatPrice(priceUsd) : 'N/A'} | 1h: ${fmtPct(h1Pct)} | 6h: ${fmtPct(h6Pct)} | 24h: ${fmtPct(h24Pct)}`,
    rawValue: h24Pct,
    context: `Market cap: ${toNum(tAttrs.market_cap_usd) !== null ? `$${fmtCompact(toNum(tAttrs.market_cap_usd)!)}` : 'unverified'}, FDV: ${toNum(tAttrs.fdv_usd) !== null ? `$${fmtCompact(toNum(tAttrs.fdv_usd)!)}` : 'N/A'}`,
    sourceRef: `/onchain/networks/solana/tokens/${tokenAddress}`,
  });

  if (vol24h !== null) {
    items.push({
      id: 'EV-VOL-1',
      source: 'CoinGecko Pro Onchain Pool Analytics',
      subject: tAttrs.symbol,
      retrievedAt: poolDetailSettled?.fetchedAt ?? tokenDataRes.fetchedAt,
      metric: '24h DEX Trading Volume & Pool Reserve',
      observedValue: `24h volume $${fmtCompact(vol24h)} against primary pool TVL ${toNum(pAttrs?.reserve_in_usd) !== null ? `$${fmtCompact(toNum(pAttrs?.reserve_in_usd)!)}` : 'N/A'}`,
      rawValue: vol24h,
      context:
        toNum(pAttrs?.volume_usd?.h1) !== null
          ? `Last 1h volume: $${fmtCompact(toNum(pAttrs?.volume_usd?.h1)!)}`
          : undefined,
      sourceRef: primaryPoolAddress
        ? `/onchain/networks/solana/pools/${primaryPoolAddress}`
        : `/onchain/networks/solana/tokens/${tokenAddress}`,
    });
  }

  const buyVol24h = toNum(pAttrs?.buy_volume_usd?.h24);
  const sellVol24h = toNum(pAttrs?.sell_volume_usd?.h24);
  const netBuy24h = toNum(pAttrs?.net_buy_volume_usd?.h24);
  const buys24h = pAttrs?.transactions?.h24?.buys ?? null;
  const sells24h = pAttrs?.transactions?.h24?.sells ?? null;
  const buyers24h = pAttrs?.transactions?.h24?.buyers ?? null;
  const sellers24h = pAttrs?.transactions?.h24?.sellers ?? null;

  if (buyVol24h !== null || buys24h !== null) {
    items.push({
      id: 'EV-FLOW-1',
      source: 'CoinGecko Pro /onchain/networks/solana/pools/{address}?include_volume_breakdown=true',
      subject: tAttrs.symbol,
      retrievedAt: poolDetailSettled?.fetchedAt ?? tokenDataRes.fetchedAt,
      metric: '24h Buy/Sell Order Flow Breakdown (Primary Pool)',
      observedValue:
        buyVol24h !== null && sellVol24h !== null
          ? `Buy volume $${fmtCompact(buyVol24h)} vs Sell volume $${fmtCompact(sellVol24h)} (Net buy flow: ${netBuy24h !== null && netBuy24h >= 0 ? '+' : ''}$${fmtCompact(netBuy24h ?? buyVol24h - sellVol24h)})`
          : `${buys24h ?? 0} buys vs ${sells24h ?? 0} sells`,
      rawValue: netBuy24h,
      context:
        buys24h !== null && sells24h !== null
          ? `${buys24h} buy tx (${buyers24h ?? '?'} buyers) vs ${sells24h} sell tx (${sellers24h ?? '?'} sellers)`
          : undefined,
      sourceRef: `/onchain/networks/solana/pools/${primaryPoolAddress}`,
    });
  }

  if (lpSupported && lpEventsList.length > 0) {
    const netLp = addUsdSampled - removeUsdSampled;
    items.push({
      id: 'EV-LP-1',
      source: 'CoinGecko Pro /onchain/networks/solana/pools/{pool_address}/liquidity_events',
      subject: tAttrs.symbol,
      retrievedAt: lpEventsSettled && lpEventsSettled.ok ? lpEventsSettled.res.fetchedAt : tokenDataRes.fetchedAt,
      metric: 'Recent Pool Liquidity Additions vs Removals',
      observedValue: `${lpEventsList.length} recent LP events: +$${fmtCompact(addUsdSampled)} added vs -$${fmtCompact(removeUsdSampled)} removed (net ${netLp >= 0 ? '+' : ''}$${fmtCompact(netLp)})`,
      rawValue: netLp,
      context: `Sampled most recent ${lpEventsList.length} liquidity event(s)`,
      sourceRef: `/onchain/networks/solana/pools/${primaryPoolAddress}/liquidity_events`,
    });
  }

  if (infoAttrs) {
    items.push({
      id: 'EV-SAFE-1',
      source: 'CoinGecko Pro /onchain/networks/solana/tokens/{address}/info',
      subject: tAttrs.symbol,
      retrievedAt: tokenInfoSettled!.fetchedAt,
      metric: 'Token Safety & Holder Concentration',
      observedValue: `GT Score: ${infoAttrs.gt_score !== undefined && infoAttrs.gt_score !== null ? infoAttrs.gt_score.toFixed(1) : 'N/A'}/100 | Mint authority: ${String(infoAttrs.mint_authority ?? 'unknown')} | Freeze authority: ${String(infoAttrs.freeze_authority ?? 'unknown')} | Top-10 holders: ${infoAttrs.holders?.distribution_percentage?.top_10 ?? 'N/A'}%`,
      rawValue: infoAttrs.gt_score ?? null,
      context: `Total holders: ${infoAttrs.holders?.count?.toLocaleString() ?? 'N/A'}`,
      sourceRef: `/onchain/networks/solana/tokens/${tokenAddress}/info`,
    });
  }

  const topHoldersRaw = holdersSettled?.data?.data?.attributes?.holders ?? [];
  if (topHoldersRaw.length > 0) {
    const realizedSellers = topHoldersRaw.filter((h) => (toNum(h.realized_pnl_usd) ?? 0) !== 0).length;
    const top1Pct = toNum(topHoldersRaw[0]?.percentage);
    items.push({
      id: 'EV-HOLD-1',
      source: 'CoinGecko Pro /onchain/networks/solana/tokens/{address}/top_holders',
      subject: tAttrs.symbol,
      retrievedAt: holdersSettled!.fetchedAt,
      metric: 'Top Holders Behaviour & Concentration',
      observedValue: `Largest holder controls ${top1Pct !== null ? `${top1Pct.toFixed(2)}%` : 'N/A'} of supply; ${realizedSellers} of top ${topHoldersRaw.length} holders show realized PnL activity`,
      rawValue: top1Pct,
      context: `Updated ${holdersSettled?.data?.data?.attributes?.last_updated_at ?? tokenDataRes.fetchedAt}`,
      sourceRef: `/onchain/networks/solana/tokens/${tokenAddress}/top_holders`,
    });
  }

  const holdersChartList = holdersChartSettled?.data?.data?.attributes?.token_holders_list ?? [];
  if (holdersChartList.length >= 2) {
    const first = holdersChartList[0]!;
    const last = holdersChartList[holdersChartList.length - 1]!;
    const delta = last[1] - first[1];
    const deltaPct = first[1] > 0 ? (delta / first[1]) * 100 : 0;
    items.push({
      id: 'EV-HOLD-2',
      source: 'CoinGecko Pro /onchain/networks/solana/tokens/{token_address}/holders_chart',
      subject: tAttrs.symbol,
      retrievedAt: holdersChartSettled!.fetchedAt,
      metric: '30-Day Holder Count Trend',
      observedValue: `Holders moved from ${first[1].toLocaleString()} to ${last[1].toLocaleString()} (${delta >= 0 ? '+' : ''}${delta.toLocaleString()} / ${deltaPct.toFixed(2)}%)`,
      rawValue: deltaPct,
      context: `Window ${first[0]} → ${last[0]}`,
      sourceRef: `/onchain/networks/solana/tokens/${tokenAddress}/holders_chart?days=30`,
    });
  }

  const newsItems = Array.isArray(newsSettled?.data) ? newsSettled.data : [];
  newsItems.slice(0, 3).forEach((n, idx) => {
    items.push({
      id: `EV-NEWS-${idx + 1}`,
      source: 'CoinGecko Pro /news',
      subject: coinId ?? tAttrs.symbol,
      retrievedAt: newsSettled!.fetchedAt,
      metric: `CoinGecko News (${n.source_name ?? 'Crypto Press'})`,
      observedValue: `"${n.title}" (published ${n.posted_at})`,
      rawValue: n.title,
      context: `Related coin IDs: ${(n.related_coin_ids ?? []).join(', ') || coinId || 'N/A'}`,
      sourceRef: n.url,
    });
  });

  const insightItems = Array.isArray(insightsSettled?.data) ? insightsSettled.data : [];
  insightItems.slice(0, 2).forEach((ins, idx) => {
    items.push({
      id: `EV-INS-${idx + 1}`,
      source: 'CoinGecko Pro /insights',
      subject: coinId ?? tAttrs.symbol,
      retrievedAt: insightsSettled!.fetchedAt,
      metric: 'CoinGecko Market Insight',
      observedValue: `${ins.title}: ${ins.description}`,
      rawValue: ins.title,
      context: `Posted ${ins.posted_at}`,
      sourceRef: `/insights?coin_id=${coinId}`,
    });
  });

  const fg = globalSettled?.data?.data?.fear_and_greed_index;
  if (fg) {
    items.push({
      id: 'EV-MACRO-1',
      source: 'CoinGecko Pro /global',
      subject: 'global_market',
      retrievedAt: globalSettled!.fetchedAt,
      metric: 'Crypto Fear & Greed & Global Market Cap 24h Change',
      observedValue: `Fear & Greed Index ${fg.value}/100 (${fg.sentiment}); total crypto market cap 24h change ${globalSettled!.data.data.market_cap_change_percentage_24h_usd.toFixed(2)}%`,
      rawValue: fg.value,
      sourceRef: '/global',
    });
  }

  const evidencePacket: EvidencePacket = {
    packetId: `pkt-tok-${crypto.randomUUID().slice(0, 8)}`,
    subjectType: 'token',
    subjectId: tokenAddress,
    generatedAt: new Date().toISOString(),
    items,
  };

  // Build deterministic correlation-safe statements first (guaranteed fallback + baseline)
  const deterministicStatements: CitedStatement[] = [];

  if (h24Pct !== null) {
    const dir = h24Pct > 0.5 ? 'advanced' : h24Pct < -0.5 ? 'declined' : 'traded largely flat';
    deterministicStatements.push({
      category: 'price_action',
      text: `${tAttrs.symbol} ${dir} ${fmtPct(h24Pct)} over the past 24 hours (1h: ${fmtPct(h1Pct)}, 6h: ${fmtPct(h6Pct)}) at a current on-chain price of $${priceUsd !== null ? formatPrice(priceUsd) : 'N/A'} [EV-PRICE-1].`,
      evidenceIds: ['EV-PRICE-1'],
    });
  } else {
    deterministicStatements.push({
      category: 'price_action',
      text: `${tAttrs.symbol} is currently priced at $${priceUsd !== null ? formatPrice(priceUsd) : 'N/A'} on Solana; 24-hour pool percentage change was not reported [EV-PRICE-1].`,
      evidenceIds: ['EV-PRICE-1'],
    });
  }

  if (items.some((i) => i.id === 'EV-FLOW-1')) {
    if (netBuy24h !== null && buyVol24h !== null && sellVol24h !== null) {
      const flowBias =
        netBuy24h > 0
          ? `net buy pressure of +$${fmtCompact(netBuy24h)}`
          : netBuy24h < 0
            ? `net sell pressure of -$${fmtCompact(Math.abs(netBuy24h))}`
            : 'balanced buy and sell volume';
      deterministicStatements.push({
        category: 'order_flow',
        text: `Price action coincided with ${flowBias} in the primary liquidity pool ($${fmtCompact(buyVol24h)} buy volume across ${buys24h ?? 0} swaps vs $${fmtCompact(sellVol24h)} sell volume across ${sells24h ?? 0} swaps) [EV-FLOW-1].`,
        evidenceIds: ['EV-FLOW-1'],
      });
    } else if (buys24h !== null && sells24h !== null) {
      deterministicStatements.push({
        category: 'order_flow',
        text: `Over the past 24 hours, the primary pool recorded ${buys24h} buy transactions (${buyers24h ?? '?'} unique buyers) alongside ${sells24h} sell transactions (${sellers24h ?? '?'} unique sellers) [EV-FLOW-1].`,
        evidenceIds: ['EV-FLOW-1'],
      });
    }
  }

  if (items.some((i) => i.id === 'EV-LP-1')) {
    const netLp = addUsdSampled - removeUsdSampled;
    const tone =
      removeUsdSampled > addUsdSampled * 1.25
        ? 'net liquidity withdrawals'
        : addUsdSampled > removeUsdSampled * 1.25
          ? 'net liquidity additions'
          : 'two-way LP turnover';
    deterministicStatements.push({
      category: 'liquidity',
      text: `Recent pool events show ${tone}, with $${fmtCompact(addUsdSampled)} added and $${fmtCompact(removeUsdSampled)} withdrawn across ${lpEventsList.length} sampled events (net ${netLp >= 0 ? '+' : ''}$${fmtCompact(netLp)}) [EV-LP-1].`,
      evidenceIds: ['EV-LP-1'],
    });
  }

  if (items.some((i) => i.id === 'EV-HOLD-2')) {
    const ev = items.find((i) => i.id === 'EV-HOLD-2')!;
    deterministicStatements.push({
      category: 'holders',
      text: `Available holder snapshot data indicates ${ev.observedValue.toLowerCase()} [EV-HOLD-2].`,
      evidenceIds: ['EV-HOLD-2'],
    });
  } else if (items.some((i) => i.id === 'EV-SAFE-1')) {
    deterministicStatements.push({
      category: 'holders',
      text: `Supply concentration stands at ${infoAttrs?.holders?.distribution_percentage?.top_10 ?? 'N/A'}% across the top 10 addresses with a GT health score of ${infoAttrs?.gt_score !== undefined && infoAttrs?.gt_score !== null ? infoAttrs.gt_score.toFixed(1) : 'N/A'}/100 [EV-SAFE-1].`,
      evidenceIds: ['EV-SAFE-1'],
    });
  }

  if (newsItems.length > 0) {
    deterministicStatements.push({
      category: 'narrative',
      text: `Recent CoinGecko news coverage that may be associated with market attention includes "${newsItems[0]!.title}" (${newsItems[0]!.source_name ?? 'Press'}, ${newsItems[0]!.posted_at.slice(0, 10)}) [EV-NEWS-1].`,
      evidenceIds: ['EV-NEWS-1'],
    });
  } else if (insightItems.length > 0) {
    deterministicStatements.push({
      category: 'narrative',
      text: `CoinGecko Insights highlighted: "${insightItems[0]!.title}" (${insightItems[0]!.posted_at.slice(0, 10)}) [EV-INS-1].`,
      evidenceIds: ['EV-INS-1'],
    });
  }

  if (fg) {
    deterministicStatements.push({
      category: 'macro',
      text: `Broader market backdrop coincided with a Crypto Fear & Greed reading of ${fg.value}/100 (${fg.sentiment}) and a ${globalSettled!.data.data.market_cap_change_percentage_24h_usd.toFixed(2)}% 24h move in global crypto market capitalization [EV-MACRO-1].`,
      evidenceIds: ['EV-MACRO-1'],
    });
  }

  // Optional LLM refinement strictly locked to evidencePacket
  let finalStatements = deterministicStatements;
  let generatedBy: 'llm_verified' | 'deterministic_evidence' = 'deterministic_evidence';
  let headline =
    h24Pct !== null
      ? `${tAttrs.symbol} ${h24Pct >= 0 ? `+${h24Pct.toFixed(2)}%` : `${h24Pct.toFixed(2)}%`} (24h): On-chain flow & liquidity evidence`
      : `${tAttrs.symbol}: On-chain liquidity, holder & narrative evidence`;
  let validation = validateStructuredStatements(deterministicStatements, evidencePacket);

  if (config.llmConfigured && opts.narrate !== false) {
    const llmAttempt = await narrateTokenMoveWithLlm(tAttrs.symbol, evidencePacket).catch(() => null);
    if (llmAttempt && llmAttempt.statements.length >= 2) {
      const check = validateStructuredStatements(llmAttempt.statements, evidencePacket);
      if (check.acceptedStatements.length >= 2) {
        finalStatements = check.acceptedStatements;
        validation = check;
        generatedBy = 'llm_verified';
        if (llmAttempt.headline) headline = llmAttempt.headline;
      }
    }
  }

  const impostor =
    (
      await detectImpostors(
        [{ address: tokenAddress, symbol: tAttrs.symbol, name: tAttrs.name, coinId, poolTvlUsd: toNum(tAttrs.total_reserve_in_usd) }],
        1,
      ).catch(() => new Map<string, ImpostorAssessment>())
    ).get(tokenAddress) ?? null;

  return {
    tokenAddress,
    fetchedAt: tokenDataRes.fetchedAt,
    impostor,
    token: {
      address: tAttrs.address,
      name: tAttrs.name,
      symbol: tAttrs.symbol,
      decimals: tAttrs.decimals,
      imageUrl: tAttrs.image_url ?? infoAttrs?.image_url ?? null,
      coinId,
      description: infoAttrs?.description ?? null,
      websites: infoAttrs?.websites ?? [],
      twitterHandle: infoAttrs?.twitter_handle ?? null,
      telegramHandle: infoAttrs?.telegram_handle ?? null,
      categories: infoAttrs?.categories ?? [],
      priceUsd,
      fdvUsd: toNum(tAttrs.fdv_usd),
      marketCapUsd: toNum(tAttrs.market_cap_usd),
      totalReserveUsd: toNum(tAttrs.total_reserve_in_usd),
      volume24hUsd: vol24h,
    },
    pricePerformance: {
      m5Pct: toNum(pAttrs?.price_change_percentage?.m5),
      m15Pct: toNum(pAttrs?.price_change_percentage?.m15),
      h1Pct,
      h6Pct,
      h24Pct,
    },
    orderFlow: {
      primaryPoolAddress,
      primaryPoolName: pAttrs?.name ?? null,
      primaryDex,
      poolReserveUsd: toNum(pAttrs?.reserve_in_usd),
      baseLiquidityUsd: toNum(pAttrs?.base_token_liquidity_usd),
      quoteLiquidityUsd: toNum(pAttrs?.quote_token_liquidity_usd),
      lockedLiquidityPct: toNum(pAttrs?.locked_liquidity_percentage),
      buyVolume24hUsd: buyVol24h,
      sellVolume24hUsd: sellVol24h,
      netBuyVolume24hUsd: netBuy24h,
      buyVolume1hUsd: toNum(pAttrs?.buy_volume_usd?.h1),
      sellVolume1hUsd: toNum(pAttrs?.sell_volume_usd?.h1),
      netBuyVolume1hUsd: toNum(pAttrs?.net_buy_volume_usd?.h1),
      buys24h,
      sells24h,
      buyers24h,
      sellers24h,
    },
    pools: poolsList.slice(0, 10).map((p) => ({
      address: p.attributes.address,
      name: p.attributes.name,
      dex: p.relationships?.dex?.data?.id ?? 'solana-dex',
      reserveUsd: toNum(p.attributes.reserve_in_usd),
      volume24hUsd: toNum(p.attributes.volume_usd?.h24),
      priceChange24hPct: toNum(p.attributes.price_change_percentage?.h24),
      buys24h: p.attributes.transactions?.h24?.buys ?? null,
      sells24h: p.attributes.transactions?.h24?.sells ?? null,
    })),
    liquidityEvents: {
      supported: lpSupported,
      note: lpNote,
      netUsdFlowSampled: addUsdSampled - removeUsdSampled,
      addUsdSampled,
      removeUsdSampled,
      events: lpEventsList,
    },
    safety: {
      gtScore: infoAttrs?.gt_score ?? null,
      gtScoreDetails: {
        pool: infoAttrs?.gt_score_details?.pool ?? null,
        transaction: infoAttrs?.gt_score_details?.transaction ?? null,
        creation: infoAttrs?.gt_score_details?.creation ?? null,
        info: infoAttrs?.gt_score_details?.info ?? null,
        holders: infoAttrs?.gt_score_details?.holders ?? null,
      },
      mintAuthority: infoAttrs?.mint_authority !== undefined && infoAttrs?.mint_authority !== null ? String(infoAttrs.mint_authority) : null,
      freezeAuthority: infoAttrs?.freeze_authority !== undefined && infoAttrs?.freeze_authority !== null ? String(infoAttrs.freeze_authority) : null,
      isHoneypot: infoAttrs?.is_honeypot !== undefined && infoAttrs?.is_honeypot !== null ? String(infoAttrs.is_honeypot) : null,
      holderCount: infoAttrs?.holders?.count ?? null,
      top10HoldersPct: toNum(infoAttrs?.holders?.distribution_percentage?.top_10),
      top11To20Pct: toNum(infoAttrs?.holders?.distribution_percentage?.['11_20']),
      top21To40Pct: toNum(infoAttrs?.holders?.distribution_percentage?.['21_40']),
      restHoldersPct: toNum(infoAttrs?.holders?.distribution_percentage?.rest),
      developerHoldingPct: toNum(infoAttrs?.developer_holding_percentage),
    },
    holders: {
      lastUpdatedAt: holdersSettled?.data?.data?.attributes?.last_updated_at ?? null,
      topHolders: topHoldersRaw.map((h) => ({
        rank: h.rank,
        address: h.address,
        label: h.label,
        percentage: toNum(h.percentage),
        valueUsd: toNum(h.value),
        unrealizedPnlUsd: toNum(h.unrealized_pnl_usd),
        realizedPnlUsd: toNum(h.realized_pnl_usd),
        explorerUrl: h.explorer_url ?? null,
      })),
      holdersHistory: holdersChartList.map(([ts, count]) => ({ timestamp: ts, count })),
      topTraders: (tradersSettled?.data?.data?.attributes?.traders ?? []).map((tr) => ({
        address: tr.address,
        label: tr.label ?? tr.name ?? null,
        realizedPnlUsd: toNum(tr.realized_pnl_usd),
        totalBuyUsd: toNum(tr.total_buy_usd),
        totalSellUsd: toNum(tr.total_sell_usd),
        buyCount: tr.total_buy_count,
        sellCount: tr.total_sell_count,
      })),
    },
    ohlcv: (ohlcvSettled?.data?.data?.attributes?.ohlcv_list ?? [])
      .map(([ts, o, h, l, c, v]) => ({
        timestamp: new Date(ts * 1000).toISOString(),
        open: o,
        high: h,
        low: l,
        close: c,
        volume: v,
      }))
      .sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp)),
    narratives: {
      news: newsItems.map((n) => ({
        title: n.title,
        url: n.url,
        sourceName: n.source_name ?? null,
        postedAt: n.posted_at,
      })),
      insights: insightItems.map((ins) => ({
        title: ins.title,
        description: ins.description,
        postedAt: ins.posted_at,
      })),
    },
    whyItMoved: {
      generatedBy,
      headline,
      statements: finalStatements,
      validationSummary: {
        valid: validation.valid,
        usedEvidenceIds: validation.usedEvidenceIds,
        rejectedCitationIds: validation.rejectedCitationIds,
        causalRewritesCount: validation.causalRewritesCount,
      },
    },
    evidencePacket,
  };
}

function fmtPct(v: number | null): string {
  if (v === null) return 'N/A';
  return `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`;
}

function fmtCompact(n: number): string {
  const abs = Math.abs(n);
  if (abs >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)}B`;
  if (abs >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `${(n / 1_000).toFixed(2)}K`;
  return n.toFixed(2);
}

/** Readable USD price: never scientific notation, ~4 significant digits for sub-cent tokens. */
export function formatPrice(p: number): string {
  if (!Number.isFinite(p) || p <= 0) return '0';
  if (p >= 1) return p.toFixed(4);
  if (p >= 0.001) return p.toFixed(6);
  // e.g. 0.00095036 -> "0.0009504", 0.0000000123456 -> "0.00000001235"
  const decimals = Math.min(18, Math.ceil(-Math.log10(p)) + 3);
  return p.toFixed(decimals);
}
