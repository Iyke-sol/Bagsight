import crypto from 'node:crypto';
import { config } from '../../config/env.js';
import { isValidSolanaAddress } from '../../lib/validation.js';
import { AppError, notConfigured } from '../../lib/errors.js';
import { analyzeSolanaWallet, type WalletIntelligenceReport } from '../walletIntelligence.js';
import { getHoldingIntelligence, type HoldingIntelligenceReport } from '../holdingIntelligence.js';
import { coingeckoService } from '../coingecko/client.js';
import { toNum } from '../coingecko/types.js';
import { validateCitedProse, type CitedStatement, type EvidenceItem, type EvidencePacket } from '../evidence.js';

/**
 * Bagsight research agent (rule-based, no LLM).
 *
 * 1. Classifies the question into an intent with plain keyword rules.
 * 2. Runs only the read-only CoinGecko data tools that intent needs. Each tool adds numbered
 *    evidence items (receipts) to the request's EvidencePacket.
 * 3. Writes the answer from those results with sentence templates. Every sentence cites the
 *    receipts it was built from, and the whole answer still passes `validateCitedProse`, so a
 *    sentence without a valid receipt cannot reach the user.
 *
 * Nothing here calls a language model: the same question on the same data gives the same answer.
 */

export interface AgentQueryInput {
  question: string;
  walletAddress?: string;
  tokenAddress?: string;
  workspaceId?: string;
}

export interface AgentToolCallRecord {
  tool: string;
  args: Record<string, unknown>;
  evidenceAdded: number;
}

export type AgentIntent =
  | 'wallet_risks'
  | 'riskiest_holding'
  | 'why_moved'
  | 'unusual_activity'
  | 'paper_vs_exit'
  | 'market'
  | 'rwa';

export interface AgentResponsePayload {
  mode: 'rule_based_evidence';
  intent: AgentIntent;
  question: string;
  answerMarkdown: string;
  statements: CitedStatement[];
  toolCalls: AgentToolCallRecord[];
  validation: {
    valid: boolean;
    usedEvidenceIds: string[];
    rejectedCitationIds: string[];
    rejectedUncitedCount: number;
    causalRewritesCount: number;
  };
  evidencePacket: EvidencePacket;
  generatedAt: string;
  disclosure: string;
}

export const SUGGESTED_AGENT_QUESTIONS: string[] = [
  'What should worry me in this wallet?',
  'Which holding has the highest liquidity risk?',
  'Why did my largest holding move over the last 24 hours?',
  'Which assets in this portfolio are experiencing unusual trading activity?',
  'Explain my portfolio paper value versus realistic exit value.',
  'Summarize current market sentiment, Fear & Greed, and RWA activity.',
];

const DISCLOSURE =
  'Answer written by fixed rules from live CoinGecko data. Every sentence links to the receipt it was built from. Informational only, not financial advice.';

// ---------------------------------------------------------------- intent rules

const RISKIEST_RE = /(highest|most|biggest|greatest)\s+(liquidity\s+)?risk|riskiest|least liquid|hardest to sell|can'?t sell|illiquid/;

/** Exported for tests. Order matters: the first matching rule wins. */
export function classifyAgentIntent(question: string, ctx: { hasWallet: boolean; hasToken: boolean }): AgentIntent {
  const q = question.toLowerCase();
  if (/\b(rwa|rwas|tokeni[sz]ed|stocks?|commodit|gold|etfs?|pre-?ipo)\b/.test(q) && !/\bworry|risk\b/.test(q)) return 'rwa';
  // Wallet questions keep their intent even with no wallet loaded, so the answer can say
  // "paste a wallet first" instead of answering a different question.
  if (RISKIEST_RE.test(q)) return !ctx.hasWallet && ctx.hasToken ? 'why_moved' : 'riskiest_holding';
  if (/\bwhy\b|\bmoved?\b|\bmoving\b|pump|dump|\bdrop|declin|rall(y|ied)|\bspike/.test(q)) return 'why_moved';
  if (/unusual|activity|volume|trending|hot\b/.test(q)) return 'unusual_activity';
  if (/paper|exit|sellable|liquidat|realistic|actually (get|sell)|worth/.test(q)) {
    return !ctx.hasWallet && ctx.hasToken ? 'why_moved' : 'paper_vs_exit';
  }
  if (/market|sentiment|fear|greed|news|macro|overall|global/.test(q) && !ctx.hasWallet && !ctx.hasToken) return 'market';
  if (/market|sentiment|fear|greed|news|macro/.test(q) && !/wallet|portfolio|holding|my\b/.test(q)) return 'market';
  if (ctx.hasWallet) return 'wallet_risks';
  if (ctx.hasToken) return 'why_moved';
  return 'market';
}

// ---------------------------------------------------------------- formatting

function usd(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return 'an unknown amount';
  const a = Math.abs(v);
  const sign = v < 0 ? '-' : '';
  if (a >= 1e9) return `${sign}$${(a / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `${sign}$${(a / 1e6).toFixed(2)}M`;
  if (a >= 1000) return `${sign}$${Math.round(a).toLocaleString('en-US')}`;
  return `${sign}$${a.toFixed(2)}`;
}

function pct(v: number | null | undefined, digits = 1): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return 'n/a';
  return `${v.toFixed(digits)}%`;
}

function signedPct(v: number): string {
  return `${v > 0 ? '+' : ''}${v.toFixed(1)}%`;
}

function listJoin(parts: string[]): string {
  if (parts.length <= 1) return parts[0] ?? '';
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

const cite = (...ids: Array<string | undefined>) =>
  ids
    .filter((x): x is string => Boolean(x))
    .map((id) => `[${id}]`)
    .join('');

// ---------------------------------------------------------------- agent

export async function runIntelligenceAgent(input: AgentQueryInput): Promise<AgentResponsePayload> {
  if (!config.coingeckoConfigured) {
    throw notConfigured('CoinGecko Analyst API', ['COINGECKO_API_KEY']);
  }

  const question = input.question.trim();
  if (!question || question.length > 1000) {
    throw new AppError('VALIDATION_ERROR', 'Question must be between 1 and 1000 characters.', 400);
  }
  if (input.walletAddress && !isValidSolanaAddress(input.walletAddress)) {
    throw new AppError('VALIDATION_ERROR', 'Invalid Solana wallet address supplied to the research agent.', 400);
  }
  if (input.tokenAddress && !isValidSolanaAddress(input.tokenAddress)) {
    throw new AppError('VALIDATION_ERROR', 'Invalid Solana token mint address supplied to the research agent.', 400);
  }

  const intent = classifyAgentIntent(question, { hasWallet: Boolean(input.walletAddress), hasToken: Boolean(input.tokenAddress) });

  const items: EvidenceItem[] = [];
  const toolCalls: AgentToolCallRecord[] = [];
  let seq = 1;

  /** Copies a tool's evidence into this answer's packet; returns original-ID -> new-ID. */
  const adopt = (source: EvidenceItem[], prefix: string): Map<string, string> => {
    const map = new Map<string, string>();
    for (const ev of source) {
      const id = `EV-${prefix}-${seq++}`;
      map.set(ev.id, id);
      items.push({ ...ev, id });
    }
    return map;
  };
  const push = (ev: Omit<EvidenceItem, 'id'>, prefix: string): string => {
    const id = `EV-${prefix}-${seq++}`;
    items.push({ id, ...ev });
    return id;
  };
  const record = (tool: string, args: Record<string, unknown>, before: number) =>
    toolCalls.push({ tool, args, evidenceAdded: items.length - before });

  // ---- tools (read-only, CoinGecko-backed)
  const inspectWallet = async (addr: string) => {
    const before = items.length;
    const report = await analyzeSolanaWallet(addr, { workspaceId: input.workspaceId });
    const ids = adopt(report.evidencePacket.items, 'WAL');
    record('inspect_wallet_portfolio', { wallet_address: addr }, before);
    return { report, ids };
  };
  const inspectToken = async (mint: string) => {
    const before = items.length;
    const detail = await getHoldingIntelligence(mint);
    const ids = adopt(detail.evidencePacket.items, 'TOK');
    record('inspect_holding_intelligence', { token_address: mint }, before);
    return { detail, ids };
  };
  const inspectMarket = async () => {
    const before = items.length;
    const [glob, news] = await Promise.all([
      coingeckoService.getGlobalMarket().catch(() => null),
      coingeckoService.getNews({ perPage: 5 }).catch(() => null),
    ]);
    let macroId: string | undefined;
    let macro: { mcapT: number; mcapChg: number; volB: number; fg: number | null; fgLabel: string | null } | null = null;
    if (glob) {
      const g = glob.data.data;
      macro = {
        mcapT: (g.total_market_cap.usd ?? 0) / 1e12,
        mcapChg: g.market_cap_change_percentage_24h_usd,
        volB: (g.total_volume.usd ?? 0) / 1e9,
        fg: g.fear_and_greed_index?.value ?? null,
        fgLabel: g.fear_and_greed_index?.sentiment ?? null,
      };
      macroId = push(
        {
          source: 'CoinGecko Pro /global',
          subject: 'global_market',
          retrievedAt: glob.fetchedAt,
          metric: 'Global Crypto Market Cap, Volume & Fear/Greed',
          observedValue: `Total market cap $${macro.mcapT.toFixed(2)}T (${macro.mcapChg.toFixed(2)}% 24h) | 24h volume $${macro.volB.toFixed(2)}B | Fear & Greed ${macro.fg ?? 'N/A'}/100 (${macro.fgLabel ?? 'N/A'})`,
          rawValue: macro.fg,
          sourceRef: '/global',
        },
        'MAC',
      );
    }
    const headlines: Array<{ id: string; title: string; source: string; postedAt: string }> = [];
    for (const n of (news?.data ?? []).slice(0, 3)) {
      const id = push(
        {
          source: 'CoinGecko Pro /news',
          subject: 'crypto_market',
          retrievedAt: news!.fetchedAt,
          metric: `News (${n.source_name ?? 'Press'})`,
          observedValue: `"${n.title}" (${n.posted_at})`,
          sourceRef: n.url,
        },
        'NWS',
      );
      headlines.push({ id, title: n.title, source: n.source_name ?? 'news', postedAt: n.posted_at });
    }
    record('inspect_global_market_and_news', {}, before);
    return { macro, macroId, headlines };
  };
  const inspectRwa = async () => {
    const before = items.length;
    const rwa = await coingeckoService.getRwaMarkets({ perPage: 8 });
    const rows = rwa.data.slice(0, 5).map((r) => {
      const md = r.tokenized_market_data;
      const id = push(
        {
          source: 'CoinGecko Pro /rwas/markets',
          subject: `${r.name} (${(r.symbol ?? '').toUpperCase()})`,
          retrievedAt: rwa.fetchedAt,
          metric: `On-Chain Tokenized RWA (${r.asset_type})`,
          observedValue: `${r.name}: tokenized price $${md?.current_price?.toFixed(2) ?? 'N/A'} | tokenized market cap $${((md?.market_cap ?? 0) / 1e6).toFixed(2)}M | 24h change ${md?.price_change_percentage_24h?.toFixed(2) ?? 'N/A'}%`,
          context: 'Aggregated on-chain tokenized market price, not a traditional exchange spot price.',
          sourceRef: `/rwas/${r.id}`,
        },
        'RWA',
      );
      return { id, name: r.name, type: r.asset_type, mcap: md?.market_cap ?? null, chg: md?.price_change_percentage_24h ?? null };
    });
    record('inspect_rwa_markets', {}, before);
    return rows;
  };
  const inspectTrending = async () => {
    const before = items.length;
    const tr = await coingeckoService.getTrendingPools('24h');
    const rows = tr.data.data.slice(0, 5).map((p) => {
      const vol = toNum(p.attributes.volume_usd?.h24);
      const reserve = toNum(p.attributes.reserve_in_usd);
      const chg = toNum(p.attributes.price_change_percentage?.h24);
      const id = push(
        {
          source: 'CoinGecko Pro /onchain/networks/solana/trending_pools',
          subject: p.attributes.name,
          retrievedAt: tr.fetchedAt,
          metric: 'Trending Solana Pool (24h)',
          observedValue: `${p.attributes.name}: 24h volume $${(vol ?? 0).toFixed(0)} | reserve $${(reserve ?? 0).toFixed(0)} | 24h change ${chg ?? 0}%`,
          sourceRef: `/onchain/networks/solana/pools/${p.attributes.address}`,
        },
        'TRD',
      );
      return { id, name: p.attributes.name, vol, reserve, chg };
    });
    record('inspect_solana_trending_pools', { duration: '24h' }, before);
    return rows;
  };

  // ---- shared wallet sentences
  const holdingId = (ids: Map<string, string>, report: WalletIntelligenceReport, address: string) => {
    const idx = report.holdings.slice(0, 12).findIndex((h) => h.address === address);
    return idx >= 0 ? ids.get(`EV-HOLD-${idx + 1}`) : undefined;
  };
  const inEvidence = (report: WalletIntelligenceReport) => report.holdings.slice(0, 12).filter((h) => (h.paperValueUsd ?? 0) > 0);
  const hasPools = (h: WalletIntelligenceReport['holdings'][number]) =>
    h.liquidation.methodology !== 'insufficient_liquidity_data' && h.liquidation.estimatedExitValueUsd !== null;
  /** Has enough real liquidity that its price moves mean something (>= $1,000 a seller could get out). */
  const actuallyTrades = (h: WalletIntelligenceReport['holdings'][number]) =>
    hasPools(h) && h.priceUsd !== null && (h.liquidation.executableLiquidityUsd ?? 0) >= 1000;

  const gapSentence = (r: WalletIntelligenceReport, ids: Map<string, string>) => {
    const s = r.summary;
    const sellablePct = s.totalPaperValueUsd > 0 ? (s.estimatedExitValueUsd / s.totalPaperValueUsd) * 100 : 0;
    return (
      `On paper this wallet holds ${usd(s.totalPaperValueUsd)} across ${s.totalHoldingsCount} tokens ${cite(ids.get('EV-WAL-1'))}, ` +
      `but only about ${usd(s.estimatedExitValueUsd)} (${pct(sellablePct)}) could realistically be sold at current Solana pool depth ${cite(ids.get('EV-WAL-2'))}.`
    );
  };
  const unverifiedSentence = (r: WalletIntelligenceReport, ids: Map<string, string>) => {
    const s = r.summary;
    if (s.unverifiedHoldingsCount <= 0) return null;
    return `${s.unverifiedHoldingsCount} holdings worth ${usd(s.unverifiedPaperValueUsd)} have no measurable pool liquidity, so they count as $0 at exit ${cite(ids.get('EV-WAL-2'))}.`;
  };
  const illiquidSentence = (r: WalletIntelligenceReport, ids: Map<string, string>) => {
    const dead = inEvidence(r).filter((h) => !hasPools(h)).slice(0, 3);
    if (dead.length === 0) return null;
    const names = dead.map((h) => `${h.symbol} (${usd(h.paperValueUsd)}, ${pct(h.portfolioWeightPct)} of the wallet)`);
    return `The largest of these are ${listJoin(names)} ${cite(...dead.map((h) => holdingId(ids, r, h.address)))}.`;
  };
  const impostorSentence = (r: WalletIntelligenceReport, ids: Map<string, string>) => {
    const imp = inEvidence(r).filter((h) => h.impostor);
    if (imp.length === 0) return null;
    const names = listJoin(imp.slice(0, 3).map((h) => h.symbol));
    return `${names} ${imp.length === 1 ? 'looks' : 'look'} like ${imp.length === 1 ? 'a copycat' : 'copycats'}: not listed on CoinGecko, while a different Solana mint with the same symbol is listed or far more liquid ${cite(...imp.slice(0, 3).map((h) => holdingId(ids, r, h.address)))}.`;
  };
  const concentrationSentence = (r: WalletIntelligenceReport, ids: Map<string, string>) => {
    const top = inEvidence(r).slice(0, 3);
    const share = top.reduce((a, h) => a + h.portfolioWeightPct, 0);
    if (top.length < 2 || share < 50) return null;
    return `The top ${top.length} holdings make up ${pct(share)} of paper value, so a few tokens decide most of the outcome ${cite(...top.map((h) => holdingId(ids, r, h.address)))}.`;
  };
  const archetypeSentence = (r: WalletIntelligenceReport, ids: Map<string, string>) => {
    const a = r.archetype;
    if (a.archetype === 'insufficient_history') return null;
    const extra = a.archetype === 'high_frequency_bot' ? ', so its PnL reflects an automated trading strategy rather than a person\'s portfolio' : '';
    return `Its trading pattern matches the ${a.title} profile${extra} ${cite(ids.get('EV-WAL-ARCH'))}.`;
  };
  const pnlSentence = (r: WalletIntelligenceReport, ids: Map<string, string>) => {
    const u = r.summary.unrealizedPnlUsd;
    if (!ids.get('EV-WAL-PNL') || u === null || u > -1) return null;
    return `CoinGecko reports unrealized PnL of ${usd(u)} on the wallet's open positions ${cite(ids.get('EV-WAL-PNL'))}.`;
  };
  const riskiestSentence = (r: WalletIntelligenceReport, ids: Map<string, string>) => {
    const candidates = inEvidence(r).filter((h) => (h.paperValueUsd ?? 0) >= 10);
    const unsellable = candidates.filter((h) => !hasPools(h));
    if (unsellable.length > 0) {
      const h = unsellable[0]!;
      return `${h.symbol} carries the most liquidity risk: ${usd(h.paperValueUsd)} on paper (${pct(h.portfolioWeightPct)} of the wallet) with no pool depth CoinGecko can measure, so there is no realistic exit price ${cite(holdingId(ids, r, h.address))}.`;
    }
    const worst = [...candidates].sort((a, b) => (b.liquidation.liquidationGapPct ?? 0) - (a.liquidation.liquidationGapPct ?? 0))[0];
    if (!worst) return null;
    return `${worst.symbol} carries the most liquidity risk: selling its ${usd(worst.paperValueUsd)} position would return about ${usd(worst.liquidation.estimatedExitValueUsd)}, a ${pct(worst.liquidation.liquidationGapPct)} haircut from price impact and fees ${cite(holdingId(ids, r, worst.address))}.`;
  };

  // ---- token sentences (reuse the token report's own cited "why it moved" text)
  const tokenWhySentences = (detail: HoldingIntelligenceReport, ids: Map<string, string>): string[] =>
    detail.whyItMoved.statements.map((st) =>
      st.text.replace(/\[(EV-[A-Z0-9_-]+)\]/g, (full, id: string) => (ids.has(id) ? `[${ids.get(id)}]` : full)),
    );

  // ---- compose the answer for the intent
  const lines: string[] = [];
  try {
    if (intent === 'market' || intent === 'rwa') {
      const wantRwa = intent === 'rwa' || /rwa|tokeni[sz]ed|stock|etf|commodit/i.test(question);
      if (intent === 'market' || /market|sentiment|fear|greed|news/i.test(question)) {
        const m = await inspectMarket();
        if (m.macro && m.macroId) {
          lines.push(
            `The total crypto market is worth $${m.macro.mcapT.toFixed(2)}T, ${m.macro.mcapChg >= 0 ? 'up' : 'down'} ${Math.abs(m.macro.mcapChg).toFixed(2)}% over 24 hours, on $${m.macro.volB.toFixed(2)}B of trading volume ${cite(m.macroId)}.`,
          );
          if (m.macro.fg !== null) {
            lines.push(`The Crypto Fear & Greed index reads ${m.macro.fg}/100 (${(m.macro.fgLabel ?? '').replace('_', ' ')}) ${cite(m.macroId)}.`);
          }
        }
        if (m.headlines.length > 0) {
          lines.push(
            `Latest CoinGecko headlines: ${m.headlines.map((h) => `"${h.title}" (${h.source})`).join('; ')} ${cite(...m.headlines.map((h) => h.id))}.`,
          );
        }
      }
      if (wantRwa) {
        const rows = await inspectRwa();
        if (rows.length > 0) {
          const desc = rows
            .slice(0, 3)
            .map((r) => `${r.name} (${r.type}, ${usd(r.mcap)} tokenized${r.chg !== null ? `, ${signedPct(r.chg)} in 24h` : ''})`);
          lines.push(`The largest tokenized real-world assets right now are ${listJoin(desc)} ${cite(...rows.slice(0, 3).map((r) => r.id))}.`);
          lines.push(`These are aggregated on-chain tokenized prices, not traditional exchange spot prices ${cite(rows[0]!.id)}.`);
        }
      }
    } else if (input.walletAddress) {
      const { report, ids } = await inspectWallet(input.walletAddress);

      // A question can ask for two things ("what should worry me and which holding is riskiest?").
      const alsoRiskiest = RISKIEST_RE.test(question.toLowerCase());
      const alsoRisks = /worry|concern|red flag|danger/i.test(question);

      if (intent === 'wallet_risks' || (intent === 'riskiest_holding' && alsoRisks)) {
        lines.push(gapSentence(report, ids));
        if (alsoRiskiest) {
          const r = riskiestSentence(report, ids);
          if (r) lines.push(r);
        }
        const skipIlliquid = alsoRiskiest; // the riskiest-holding sentence already names the biggest illiquid one
        for (const s of [unverifiedSentence(report, ids), skipIlliquid ? null : illiquidSentence(report, ids), impostorSentence(report, ids), concentrationSentence(report, ids), pnlSentence(report, ids), archetypeSentence(report, ids)]) {
          if (s) lines.push(s);
        }
      } else if (intent === 'riskiest_holding') {
        const s = riskiestSentence(report, ids);
        if (s) lines.push(s);
        const imp = impostorSentence(report, ids);
        if (imp) lines.push(imp);
        lines.push(gapSentence(report, ids));
      } else if (intent === 'paper_vs_exit') {
        lines.push(gapSentence(report, ids));
        lines.push(
          `Paper value is price times quantity. Exit value prices each sale against the SOL or stablecoin actually sitting in that token's Solana pools, after price impact and swap fees ${cite(ids.get('EV-WAL-2'))}.`,
        );
        for (const s of [unverifiedSentence(report, ids), illiquidSentence(report, ids)]) if (s) lines.push(s);
      } else if (intent === 'unusual_activity') {
        const movers = inEvidence(report)
          .filter((h) => h.priceChange24hPct !== null && Math.abs(h.priceChange24hPct) >= 10)
          .sort((a, b) => Math.abs(b.priceChange24hPct!) - Math.abs(a.priceChange24hPct!))
          .slice(0, 4);
        if (movers.length > 0) {
          lines.push(
            `The biggest 24-hour moves among the wallet's larger holdings are ${listJoin(movers.map((h) => `${h.symbol} (${signedPct(h.priceChange24hPct!)})`))} ${cite(...movers.map((h) => holdingId(ids, report, h.address)))}.`,
          );
          const target = movers.find(actuallyTrades);
          if (target) {
            const { detail, ids: tIds } = await inspectToken(target.lookupMint);
            const flow = tokenWhySentences(detail, tIds).find((t) => /buy|sell|volume|flow/i.test(t));
            if (flow) lines.push(`For ${target.symbol}: ${flow}`);
          }
        } else {
          lines.push(`None of the wallet's twelve largest holdings moved more than 10% in the last 24 hours ${cite(ids.get('EV-HOLD-1'))}.`);
        }
      } else if (intent === 'why_moved') {
        const pool = inEvidence(report);
        const largest = pool[0];
        const target = input.tokenAddress
          ? pool.find((h) => h.lookupMint === input.tokenAddress) ?? null
          : pool.find((h) => actuallyTrades(h) && !h.impostor) ?? null;
        if (!input.tokenAddress && largest && target && largest.address !== target.address) {
          lines.push(
            `The largest holding, ${largest.symbol}, has ${hasPools(largest) ? 'almost no' : 'no'} pool liquidity CoinGecko can measure, so there is no real trading flow to explain its move ${cite(holdingId(ids, report, largest.address))}. Looking at ${target.symbol}, the largest holding with real liquidity:`,
          );
        }
        const mint = input.tokenAddress ?? target?.lookupMint;
        if (mint) {
          const { detail, ids: tIds } = await inspectToken(mint);
          lines.push(...tokenWhySentences(detail, tIds));
        }
      }
    } else if (input.tokenAddress) {
      const { detail, ids } = await inspectToken(input.tokenAddress);
      lines.push(...tokenWhySentences(detail, ids));
    } else if (intent === 'unusual_activity') {
      const rows = await inspectTrending();
      if (rows.length > 0) {
        lines.push(
          `The most active Solana pools in the last 24 hours are ${listJoin(rows.slice(0, 3).map((r) => `${r.name} (${usd(r.vol)} volume${r.chg !== null ? `, ${signedPct(r.chg)}` : ''})`))} ${cite(...rows.slice(0, 3).map((r) => r.id))}.`,
        );
      }
    }
  } catch (err) {
    lines.push(`Insufficient data: a CoinGecko request needed for this answer failed (${(err as Error).message}).`);
  }

  // Wallet-specific question with no wallet selected.
  if (lines.length === 0 && !input.walletAddress && !input.tokenAddress && intent !== 'market' && intent !== 'rwa') {
    lines.push('Insufficient data: paste a Solana wallet address or open a token first, then ask again.');
  }
  if (lines.length === 0) {
    lines.push('Insufficient evidence in retrieved CoinGecko data to answer this question.');
  }

  const evidencePacket: EvidencePacket = {
    packetId: `pkt-ag-${crypto.randomUUID().slice(0, 8)}`,
    subjectType: 'agent',
    subjectId: input.walletAddress ?? input.tokenAddress ?? 'market',
    generatedAt: new Date().toISOString(),
    items,
  };

  const check = validateCitedProse(lines.join('\n'), evidencePacket);

  return {
    mode: 'rule_based_evidence',
    intent,
    question,
    answerMarkdown: check.cleanedText,
    statements: check.acceptedStatements,
    toolCalls,
    validation: {
      valid: check.valid,
      usedEvidenceIds: check.usedEvidenceIds,
      rejectedCitationIds: check.rejectedCitationIds,
      rejectedUncitedCount: check.rejectedUncitedStatements.length,
      causalRewritesCount: check.causalRewritesCount,
    },
    evidencePacket,
    generatedAt: evidencePacket.generatedAt,
    disclosure: DISCLOSURE,
  };
}
