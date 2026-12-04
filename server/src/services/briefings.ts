import crypto from 'node:crypto';
import { config } from '../config/env.js';
import { getPrisma } from '../db/client.js';
import { AppError, notConfigured } from '../lib/errors.js';
import { isValidSolanaAddress } from '../lib/validation.js';
import { coingeckoService } from './coingecko/client.js';
import { toNum } from './coingecko/types.js';
import { analyzeSolanaWallet } from './walletIntelligence.js';
import {
  validateStructuredStatements,
  type CitedStatement,
  type EvidenceItem,
  type EvidencePacket,
} from './evidence.js';

/**
 * LONG TAIL — Morning & Evening Briefings Engine
 *
 * Generates evidence-cited briefings from real CoinGecko Global, Fear & Greed,
 * Solana Trending & High-Volume Pools, News, Insights, RWA Markets, and (when
 * provided) live Solana Portfolio metrics. Persists briefings in PostgreSQL when
 * `DATABASE_URL` is configured. Never fabricates data on upstream failure.
 */

export interface BriefingSection {
  id: string;
  title: string;
  statements: CitedStatement[];
}

export interface GeneratedBriefingView {
  id: string;
  persisted: boolean;
  edition: 'morning' | 'evening' | 'on_demand';
  walletAddress: string | null;
  headline: string;
  marketMood: string;
  fearGreedValue: number | null;
  fearGreedClassification: string | null;
  sections: BriefingSection[];
  evidencePacket: EvidencePacket;
  generatedBy: 'deterministic_evidence' | 'llm_verified';
  generatedAt: string;
}

export async function generateMarketBriefing(opts: {
  edition: 'morning' | 'evening' | 'on_demand';
  workspaceId?: string;
  walletAddress?: string;
}): Promise<GeneratedBriefingView> {
  if (!config.coingeckoConfigured) {
    throw notConfigured('CoinGecko Analyst API', ['COINGECKO_API_KEY']);
  }

  const walletAddress =
    opts.walletAddress && isValidSolanaAddress(opts.walletAddress) ? opts.walletAddress : null;

  // Retrieve live market & narrative feeds in parallel
  const [globalRes, fgChartSettled, trendingSettled, highVolSettled, newsSettled, rwaSettled, walletSettled] =
    await Promise.all([
      coingeckoService.getGlobalMarket(),
      coingeckoService.getFearAndGreedChart('7').catch(() => null),
      coingeckoService.getTrendingPools('24h').catch(() => null),
      coingeckoService
        .getPoolsMegafilter({ sort: 'h24_volume_usd_desc', reserveUsdMin: 50_000 })
        .catch(() => null),
      coingeckoService.getNews({ perPage: 6 }).catch(() => null),
      coingeckoService.getRwaMarkets({ perPage: 10 }).catch(() => null),
      walletAddress
        ? analyzeSolanaWallet(walletAddress, { workspaceId: opts.workspaceId }).catch(() => null)
        : Promise.resolve(null),
    ]);

  const g = globalRes.data.data;
  const fg = g.fear_and_greed_index ?? null;
  const items: EvidenceItem[] = [];

  // 1. Macro & Fear/Greed evidence
  items.push({
    id: 'EV-BRF-MAC-1',
    source: 'CoinGecko Pro /global',
    subject: 'global_market',
    retrievedAt: globalRes.fetchedAt,
    metric: 'Global Market Cap, Volume & Dominance',
    observedValue: `Total crypto market cap $${((g.total_market_cap.usd ?? 0) / 1e12).toFixed(2)}T (${g.market_cap_change_percentage_24h_usd >= 0 ? '+' : ''}${g.market_cap_change_percentage_24h_usd.toFixed(2)}% 24h) | 24h Volume $${((g.total_volume.usd ?? 0) / 1e9).toFixed(2)}B | BTC dominance ${(g.market_cap_percentage.btc ?? 0).toFixed(1)}%`,
    rawValue: g.market_cap_change_percentage_24h_usd,
    sourceRef: '/global',
  });

  if (fg) {
    const fgHist = fgChartSettled?.data?.fear_and_greed ?? [];
    const weekAgo = fgHist.length > 0 ? fgHist[0]![1] : null;
    items.push({
      id: 'EV-BRF-FG-1',
      source: 'CoinGecko Pro /global & /global/fear_and_greed_chart',
      subject: 'fear_and_greed',
      retrievedAt: globalRes.fetchedAt,
      metric: 'Crypto Fear & Greed Index',
      observedValue: `${fg.value}/100 (${fg.sentiment})`,
      rawValue: fg.value,
      context: weekAgo !== null ? `7-day prior reading: ${weekAgo}/100` : undefined,
      sourceRef: '/global/fear_and_greed_chart?days=7',
    });
  }

  // 2. Solana DEX trending & unusual volume pools
  const trendingPools = trendingSettled?.data?.data ?? [];
  trendingPools.slice(0, 3).forEach((p, idx) => {
    items.push({
      id: `EV-BRF-SOL-${idx + 1}`,
      source: 'CoinGecko Pro /onchain/networks/solana/trending_pools',
      subject: p.attributes.name,
      retrievedAt: trendingSettled!.fetchedAt,
      metric: `Trending Solana Pool #${idx + 1}`,
      observedValue: `${p.attributes.name}: 24h price change ${p.attributes.price_change_percentage?.h24 ?? '0'}%, 24h volume $${fmtCompact(toNum(p.attributes.volume_usd?.h24) ?? 0)}, pool reserve $${fmtCompact(toNum(p.attributes.reserve_in_usd) ?? 0)}`,
      sourceRef: `/onchain/networks/solana/pools/${p.attributes.address}`,
    });
  });

  const highVolPools = highVolSettled?.data?.data ?? [];
  if (highVolPools.length > 0) {
    // Flag unusual volume-to-reserve turnover
    const topTurnover = [...highVolPools]
      .filter((p) => (toNum(p.attributes.reserve_in_usd) ?? 0) > 50_000)
      .map((p) => {
        const vol = toNum(p.attributes.volume_usd?.h24) ?? 0;
        const res = toNum(p.attributes.reserve_in_usd) ?? 1;
        return { p, vol, res, ratio: vol / res };
      })
      .sort((a, b) => b.ratio - a.ratio)[0];

    if (topTurnover) {
      items.push({
        id: 'EV-BRF-LIQ-1',
        source: 'CoinGecko Pro /onchain/pools/megafilter?networks=solana',
        subject: topTurnover.p.attributes.name,
        retrievedAt: highVolSettled!.fetchedAt,
        metric: 'Solana Pool Volume-to-Liquidity Turnover Leader',
        observedValue: `${topTurnover.p.attributes.name} traded $${fmtCompact(topTurnover.vol)} in 24h against $${fmtCompact(topTurnover.res)} TVL (${topTurnover.ratio.toFixed(1)}x daily turnover)`,
        rawValue: topTurnover.ratio,
        sourceRef: `/onchain/networks/solana/pools/${topTurnover.p.attributes.address}`,
      });
    }
  }

  // 3. Portfolio snapshot if wallet linked
  if (walletSettled) {
    items.push({
      id: 'EV-BRF-PORT-1',
      source: 'LONG TAIL Wallet & Liquidation Engine',
      subject: walletSettled.walletAddress,
      retrievedAt: walletSettled.fetchedAt,
      metric: 'Tracked Solana Portfolio Valuation & Exit Gap',
      observedValue: `Paper value $${walletSettled.summary.totalPaperValueUsd.toFixed(2)} vs estimated exit value $${walletSettled.summary.estimatedExitValueUsd.toFixed(2)} (${walletSettled.summary.liquidationGapPct.toFixed(2)}% liquidation gap; risk: ${walletSettled.summary.overallLiquidityRisk})`,
      sourceRef: `/onchain/wallets/${walletSettled.walletAddress}/balances?networks=solana`,
    });
    const topMover = [...walletSettled.holdings]
      .filter((h) => (h.paperValueUsd ?? 0) >= 10 && h.priceChange24hPct !== null)
      .sort((a, b) => Math.abs(b.priceChange24hPct ?? 0) - Math.abs(a.priceChange24hPct ?? 0))[0];
    if (topMover) {
      items.push({
        id: 'EV-BRF-PORT-2',
        source: 'CoinGecko Pro Wallet Balances',
        subject: topMover.symbol,
        retrievedAt: walletSettled.fetchedAt,
        metric: 'Largest 24h Portfolio Holding Mover',
        observedValue: `${topMover.symbol} moved ${(topMover.priceChange24hPct ?? 0) >= 0 ? '+' : ''}${(topMover.priceChange24hPct ?? 0).toFixed(2)}% (24h) on a $${(topMover.paperValueUsd ?? 0).toFixed(2)} position`,
        sourceRef: `/onchain/networks/solana/tokens/${topMover.lookupMint}`,
      });
    }
  }

  // 4. News & RWA developments
  const news = Array.isArray(newsSettled?.data) ? newsSettled.data : [];
  news.slice(0, 3).forEach((n, idx) => {
    items.push({
      id: `EV-BRF-NWS-${idx + 1}`,
      source: 'CoinGecko Pro /news',
      subject: n.source_name ?? 'Crypto News',
      retrievedAt: newsSettled!.fetchedAt,
      metric: `Headline #${idx + 1}`,
      observedValue: `"${n.title}" (${n.source_name ?? 'Press'}, ${n.posted_at})`,
      sourceRef: n.url,
    });
  });

  const rwas = Array.isArray(rwaSettled?.data) ? rwaSettled.data : [];
  if (rwas.length > 0) {
    const topRwa = rwas[0]!;
    const rwaMover = [...rwas]
      .filter((r) => r.tokenized_market_data?.price_change_percentage_24h !== null && r.tokenized_market_data?.price_change_percentage_24h !== undefined)
      .sort(
        (a, b) =>
          Math.abs(b.tokenized_market_data?.price_change_percentage_24h ?? 0) -
          Math.abs(a.tokenized_market_data?.price_change_percentage_24h ?? 0),
      )[0];

    items.push({
      id: 'EV-BRF-RWA-1',
      source: 'CoinGecko Pro /rwas/markets',
      subject: `${topRwa.name} (${topRwa.symbol.toUpperCase()})`,
      retrievedAt: rwaSettled!.fetchedAt,
      metric: 'Largest On-Chain Tokenized RWA Market',
      observedValue: `${topRwa.name} (${topRwa.asset_type}): tokenized market cap $${fmtCompact(topRwa.tokenized_market_data?.market_cap ?? 0)}, aggregated tokenized price $${topRwa.tokenized_market_data?.current_price?.toFixed(2) ?? 'N/A'}`,
      sourceRef: `/rwas/${topRwa.id}`,
    });

    if (rwaMover && rwaMover.id !== topRwa.id) {
      const chg = rwaMover.tokenized_market_data?.price_change_percentage_24h ?? 0;
      items.push({
        id: 'EV-BRF-RWA-2',
        source: 'CoinGecko Pro /rwas/markets',
        subject: `${rwaMover.name} (${rwaMover.symbol.toUpperCase()})`,
        retrievedAt: rwaSettled!.fetchedAt,
        metric: 'Notable 24h On-Chain RWA Movement',
        observedValue: `${rwaMover.name} (${rwaMover.asset_type}) moved ${chg >= 0 ? '+' : ''}${chg.toFixed(2)}% over 24h on $${fmtCompact(rwaMover.tokenized_market_data?.total_volume ?? 0)} tokenized volume`,
        sourceRef: `/rwas/${rwaMover.id}`,
      });
    }
  }

  const evidencePacket: EvidencePacket = {
    packetId: `pkt-brf-${crypto.randomUUID().slice(0, 8)}`,
    subjectType: 'brief',
    subjectId: `${opts.edition}:${new Date().toISOString().slice(0, 10)}`,
    generatedAt: new Date().toISOString(),
    items,
  };

  // Assemble citation-validated sections
  const sectionsRaw: Array<{ id: string; title: string; statements: CitedStatement[] }> = [];

  const macroStatements: CitedStatement[] = [
    {
      text: `Global crypto market capitalization stands at $${((g.total_market_cap.usd ?? 0) / 1e12).toFixed(2)}T (${g.market_cap_change_percentage_24h_usd >= 0 ? '+' : ''}${g.market_cap_change_percentage_24h_usd.toFixed(2)}% over 24h) on $${((g.total_volume.usd ?? 0) / 1e9).toFixed(2)}B in 24-hour volume, with BTC dominance at ${(g.market_cap_percentage.btc ?? 0).toFixed(1)}% [EV-BRF-MAC-1].`,
      evidenceIds: ['EV-BRF-MAC-1'],
    },
  ];
  if (fg) {
    macroStatements.push({
      text: `Market sentiment registers ${fg.value}/100 (${fg.sentiment.replace('_', ' ')}) on the CoinGecko Fear & Greed Index [EV-BRF-FG-1].`,
      evidenceIds: ['EV-BRF-FG-1'],
    });
  }
  sectionsRaw.push({ id: 'macro', title: 'Market Mood & Macro Pulse', statements: macroStatements });

  if (walletSettled) {
    const portStatements: CitedStatement[] = [
      {
        text: `Tracked Solana wallet (${walletSettled.walletAddress.slice(0, 4)}…${walletSettled.walletAddress.slice(-4)}) holds $${walletSettled.summary.totalPaperValueUsd.toFixed(2)} on paper versus $${walletSettled.summary.estimatedExitValueUsd.toFixed(2)} in estimated exit value (${walletSettled.summary.liquidationGapPct.toFixed(2)}% liquidation gap; ${walletSettled.summary.overallLiquidityRisk} liquidity risk) [EV-BRF-PORT-1].`,
        evidenceIds: ['EV-BRF-PORT-1'],
      },
    ];
    if (items.some((i) => i.id === 'EV-BRF-PORT-2')) {
      const m = items.find((i) => i.id === 'EV-BRF-PORT-2')!;
      portStatements.push({
        text: `Notable holding movement: ${m.observedValue} [EV-BRF-PORT-2].`,
        evidenceIds: ['EV-BRF-PORT-2'],
      });
    }
    sectionsRaw.push({ id: 'portfolio', title: 'Tracked Portfolio & Exit Liquidity', statements: portStatements });
  }

  const solStatements: CitedStatement[] = [];
  trendingPools.slice(0, 3).forEach((p, idx) => {
    const id = `EV-BRF-SOL-${idx + 1}`;
    solStatements.push({
      text: `Trending Solana DEX activity in ${p.attributes.name}: ${p.attributes.price_change_percentage?.h24 ?? '0'}% (24h) on $${fmtCompact(toNum(p.attributes.volume_usd?.h24) ?? 0)} volume and $${fmtCompact(toNum(p.attributes.reserve_in_usd) ?? 0)} reserve [${id}].`,
      evidenceIds: [id],
    });
  });
  if (items.some((i) => i.id === 'EV-BRF-LIQ-1')) {
    const l = items.find((i) => i.id === 'EV-BRF-LIQ-1')!;
    solStatements.push({
      text: `Unusual DEX volume velocity: ${l.observedValue} [EV-BRF-LIQ-1].`,
      evidenceIds: ['EV-BRF-LIQ-1'],
    });
  }
  if (solStatements.length > 0) {
    sectionsRaw.push({ id: 'solana_flow', title: 'Solana On-Chain Volume & Liquidity Developments', statements: solStatements });
  }

  const rwaStatements: CitedStatement[] = [];
  if (items.some((i) => i.id === 'EV-BRF-RWA-1')) {
    const r1 = items.find((i) => i.id === 'EV-BRF-RWA-1')!;
    rwaStatements.push({
      text: `Aggregated on-chain RWA leader: ${r1.observedValue} (on-chain tokenized price, not underlying spot) [EV-BRF-RWA-1].`,
      evidenceIds: ['EV-BRF-RWA-1'],
    });
  }
  if (items.some((i) => i.id === 'EV-BRF-RWA-2')) {
    const r2 = items.find((i) => i.id === 'EV-BRF-RWA-2')!;
    rwaStatements.push({
      text: `Tokenized RWA activity: ${r2.observedValue} [EV-BRF-RWA-2].`,
      evidenceIds: ['EV-BRF-RWA-2'],
    });
  }
  if (rwaStatements.length > 0) {
    sectionsRaw.push({ id: 'rwa', title: 'Tokenized RWA Developments', statements: rwaStatements });
  }

  const newsStatements: CitedStatement[] = news.slice(0, 3).map((n, idx) => ({
    text: `${n.source_name ?? 'Crypto Press'}: "${n.title}" (${n.posted_at.slice(0, 16).replace('T', ' ')} UTC) [EV-BRF-NWS-${idx + 1}].`,
    evidenceIds: [`EV-BRF-NWS-${idx + 1}`],
  }));
  if (newsStatements.length > 0) {
    sectionsRaw.push({ id: 'narratives', title: 'CoinGecko News & Narratives', statements: newsStatements });
  }

  // Validate every section through the strict citation validator
  const validatedSections: BriefingSection[] = sectionsRaw
    .map((sec) => ({
      id: sec.id,
      title: sec.title,
      statements: validateStructuredStatements(sec.statements, evidencePacket).acceptedStatements,
    }))
    .filter((sec) => sec.statements.length > 0);

  if (validatedSections.length === 0) {
    throw new AppError('INSUFFICIENT_DATA', 'Insufficient verified evidence retrieved to generate market briefing.', 502);
  }

  const moodLabel = fg
    ? `${fg.sentiment.replace('_', ' ').toUpperCase()} (${fg.value}/100)`
    : g.market_cap_change_percentage_24h_usd >= 0
      ? 'CONSTRUCTIVE'
      : 'CAUTIOUS';

  const editionLabel =
    opts.edition === 'morning' ? 'Morning Intelligence Brief' : opts.edition === 'evening' ? 'Evening Intelligence Brief' : 'Live Intelligence Brief';
  const headline = `${editionLabel} — Global Cap ${g.market_cap_change_percentage_24h_usd >= 0 ? '+' : ''}${g.market_cap_change_percentage_24h_usd.toFixed(2)}% | Mood: ${moodLabel}`;

  // Persist to PostgreSQL if configured
  let id: string = crypto.randomUUID();
  let persisted = false;
  const generatedAt = new Date();

  if (config.databaseConfigured) {
    try {
      const prisma = getPrisma();
      if (opts.workspaceId) {
        await prisma.workspace.upsert({
          where: { id: opts.workspaceId },
          update: { lastSeenAt: generatedAt },
          create: { id: opts.workspaceId },
        });
      }
      const saved = await prisma.briefing.create({
        data: {
          workspaceId: opts.workspaceId ?? null,
          edition: opts.edition,
          walletAddress,
          headline,
          marketMood: moodLabel,
          fearGreedValue: fg?.value ?? null,
          fearGreedClassification: fg?.sentiment ?? null,
          sections: validatedSections as unknown as object,
          evidencePacket: evidencePacket as unknown as object,
          generatedBy: 'deterministic_evidence',
          generatedAt,
        },
      });
      id = saved.id;
      persisted = true;
    } catch {
      persisted = false;
    }
  }

  return {
    id,
    persisted,
    edition: opts.edition,
    walletAddress,
    headline,
    marketMood: moodLabel,
    fearGreedValue: fg?.value ?? null,
    fearGreedClassification: fg?.sentiment ?? null,
    sections: validatedSections,
    evidencePacket,
    generatedBy: 'deterministic_evidence',
    generatedAt: generatedAt.toISOString(),
  };
}

export async function listStoredBriefings(workspaceId?: string): Promise<{
  databaseConfigured: boolean;
  briefings: GeneratedBriefingView[];
}> {
  if (!config.databaseConfigured) {
    return { databaseConfigured: false, briefings: [] };
  }
  try {
    const prisma = getPrisma();
    const rows = await prisma.briefing.findMany({
      where: workspaceId ? { OR: [{ workspaceId }, { workspaceId: null }] } : { workspaceId: null },
      orderBy: { generatedAt: 'desc' },
      take: 15,
    });
    return {
      databaseConfigured: true,
      briefings: rows.map((r) => ({
        id: r.id,
        persisted: true,
        edition: r.edition as 'morning' | 'evening' | 'on_demand',
        walletAddress: r.walletAddress,
        headline: r.headline,
        marketMood: r.marketMood,
        fearGreedValue: r.fearGreedValue,
        fearGreedClassification: r.fearGreedClassification,
        sections: r.sections as unknown as BriefingSection[],
        evidencePacket: r.evidencePacket as unknown as EvidencePacket,
        generatedBy: r.generatedBy as 'deterministic_evidence' | 'llm_verified',
        generatedAt: r.generatedAt.toISOString(),
      })),
    };
  } catch {
    return { databaseConfigured: true, briefings: [] };
  }
}

function fmtCompact(n: number): string {
  const abs = Math.abs(n);
  if (abs >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)}B`;
  if (abs >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `${(n / 1_000).toFixed(2)}K`;
  return n.toFixed(0);
}
