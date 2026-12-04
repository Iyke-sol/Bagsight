import { toNum, type WalletBalanceItem, type WalletPnlResponse, type WalletTradeItem } from './coingecko/types.js';

/**
 * Bagsight — Deterministic Wallet Behaviour & Archetype Engine
 *
 * Strictly rule-based (zero LLM involvement). Evaluates real retrieved trades,
 * per-token PnL statistics, and holding concentration. When trade history is too
 * sparse to classify responsibly, returns `insufficient_history`.
 */

export type WalletArchetypeId =
  | 'high_frequency_bot'
  | 'sniper'
  | 'active_trader'
  | 'rotator'
  | 'high_concentration_holder'
  | 'long_term_holder'
  | 'balanced_participant'
  | 'insufficient_history';

export interface WalletBehaviourMetrics {
  tradesSampled: number;
  pnlTokensTracked: number;
  totalBuyCount: number;
  totalSellCount: number;
  winRatePct: number | null;
  profitableTokens: number;
  closedOrTradedTokens: number;
  avgHoldingDurationHours: number | null;
  medianHoldingDurationHours: number | null;
  matchedRoundTrips: number;
  tradesPerActiveDay: number | null;
  /** Sampled swaps per hour across the sampled window (null with < 2 timestamps). */
  swapsPerHour: number | null;
  activeSpanDays: number | null;
  top1ConcentrationPct: number | null;
  top3ConcentrationPct: number | null;
  launchpadDexTradeSharePct: number | null;
  realizedPnlUsd: number | null;
  unrealizedPnlUsd: number | null;
  grossProfitUsd: number;
  grossLossUsd: number;
  profitFactor: number | null;
}

export interface TriggeredArchetypeRule {
  ruleId: string;
  label: string;
  observed: string;
  threshold: string;
}

export interface WalletArchetypeResult {
  archetype: WalletArchetypeId;
  title: string;
  summary: string;
  secondaryTraits: string[];
  metrics: WalletBehaviourMetrics;
  triggeredRules: TriggeredArchetypeRule[];
}

const SOL_AND_STABLES = new Set([
  'So11111111111111111111111111111111111111112',
  '11111111111111111111111111111111',
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
  'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
]);

/** Bot thresholds: far beyond any human cadence, so humans are not mislabelled. */
const BOT_LIFETIME_SWAPS = 100_000;
const BOT_SWAPS_PER_HOUR = 40;
const BOT_MIN_SAMPLE = 50;

export function classifyWalletBehaviour(input: {
  balances: WalletBalanceItem[];
  totalPortfolioUsd: number;
  pnl: WalletPnlResponse['data']['attributes'] | null;
  trades: WalletTradeItem[];
}): WalletArchetypeResult {
  const { balances, totalPortfolioUsd, pnl, trades } = input;
  const tokenStats = pnl?.token_stats ?? [];

  // 1. Portfolio concentration
  const sortedValues = balances
    .map((b) => toNum(b.value_usd) ?? 0)
    .filter((v) => v > 0)
    .sort((a, b) => b - a);
  const top1ConcentrationPct =
    totalPortfolioUsd > 0 && sortedValues.length > 0 ? (sortedValues[0]! / totalPortfolioUsd) * 100 : null;
  const top3Sum = sortedValues.slice(0, 3).reduce((a, b) => a + b, 0);
  const top3ConcentrationPct =
    totalPortfolioUsd > 0 && sortedValues.length > 0 ? (top3Sum / totalPortfolioUsd) * 100 : null;

  // 2. Aggregate PnL & Win-rate across token_stats
  let totalBuyCount = 0;
  let totalSellCount = 0;
  let profitableTokens = 0;
  let closedOrTradedTokens = 0;
  let grossProfitUsd = 0;
  let grossLossUsd = 0;

  for (const st of tokenStats) {
    totalBuyCount += st.total_buy_count ?? 0;
    totalSellCount += st.total_sell_count ?? 0;
    const realized = toNum(st.realized_pnl_usd);
    if ((st.total_sell_count ?? 0) > 0 && realized !== null) {
      closedOrTradedTokens++;
      if (realized > 0) {
        profitableTokens++;
        grossProfitUsd += realized;
      } else if (realized < 0) {
        grossLossUsd += Math.abs(realized);
      }
    }
  }

  const winRatePct = closedOrTradedTokens >= 3 ? (profitableTokens / closedOrTradedTokens) * 100 : null;
  const profitFactor = grossLossUsd > 0 ? grossProfitUsd / grossLossUsd : grossProfitUsd > 0 ? null : null;

  // 3. Trade timestamps, cadence, launchpad exposure, and round-trip holding durations
  const timestampsMs: number[] = [];
  let launchpadTrades = 0;
  const firstBuyByToken = new Map<string, number>();
  const lastSellByToken = new Map<string, number>();

  // Process oldest to newest
  const chronological = [...trades].sort(
    (a, b) => Date.parse(a.attributes.block_timestamp) - Date.parse(b.attributes.block_timestamp),
  );

  for (const t of chronological) {
    const ts = Date.parse(t.attributes.block_timestamp);
    if (Number.isFinite(ts)) timestampsMs.push(ts);

    const dex = (t.attributes.pool_dex ?? '').toLowerCase();
    if (dex.includes('pump') || dex.includes('moonshot') || dex.includes('launchpad') || dex.includes('meteora-dbc')) {
      launchpadTrades++;
    }

    const kind = (t.attributes.kind ?? '').toLowerCase();
    // Identify which non-quote token is being bought or sold
    const fromAddr = t.attributes.from_token_address;
    const toAddr = t.attributes.to_token_address;
    if (kind === 'buy' || (SOL_AND_STABLES.has(fromAddr) && !SOL_AND_STABLES.has(toAddr))) {
      const target = !SOL_AND_STABLES.has(toAddr) ? toAddr : fromAddr;
      if (!firstBuyByToken.has(target) && Number.isFinite(ts)) {
        firstBuyByToken.set(target, ts);
      }
    } else if (kind === 'sell' || (!SOL_AND_STABLES.has(fromAddr) && SOL_AND_STABLES.has(toAddr))) {
      const target = !SOL_AND_STABLES.has(fromAddr) ? fromAddr : toAddr;
      if (Number.isFinite(ts)) {
        lastSellByToken.set(target, ts);
      }
    }
  }

  const holdHours: number[] = [];
  for (const [token, buyTs] of firstBuyByToken.entries()) {
    const sellTs = lastSellByToken.get(token);
    if (sellTs !== undefined && sellTs >= buyTs) {
      holdHours.push((sellTs - buyTs) / (1000 * 3600));
    }
  }
  holdHours.sort((a, b) => a - b);

  const avgHoldingDurationHours =
    holdHours.length > 0 ? holdHours.reduce((a, b) => a + b, 0) / holdHours.length : null;
  const medianHoldingDurationHours =
    holdHours.length > 0 ? holdHours[Math.floor(holdHours.length / 2)]! : null;

  let activeSpanDays: number | null = null;
  let tradesPerActiveDay: number | null = null;
  let swapsPerHour: number | null = null;
  if (timestampsMs.length >= 2) {
    // Floor at 15 minutes so a burst of a few swaps in the same block can't look infinite.
    const rawSpanHours = (timestampsMs[timestampsMs.length - 1]! - timestampsMs[0]!) / 3_600_000;
    swapsPerHour = trades.length / Math.max(rawSpanHours, 0.25);
    const spanMs = Math.max(timestampsMs[timestampsMs.length - 1]! - timestampsMs[0]!, 3600_000);
    activeSpanDays = spanMs / (1000 * 3600 * 24);
    tradesPerActiveDay = trades.length / Math.max(activeSpanDays, 1);
  }

  const launchpadDexTradeSharePct = trades.length > 0 ? (launchpadTrades / trades.length) * 100 : null;
  const realizedPnlUsd = toNum(pnl?.total_realized_pnl_usd);
  const unrealizedPnlUsd = toNum(pnl?.total_unrealized_pnl_usd);

  const metrics: WalletBehaviourMetrics = {
    tradesSampled: trades.length,
    pnlTokensTracked: tokenStats.length,
    totalBuyCount,
    totalSellCount,
    winRatePct,
    profitableTokens,
    closedOrTradedTokens,
    avgHoldingDurationHours,
    medianHoldingDurationHours,
    matchedRoundTrips: holdHours.length,
    tradesPerActiveDay,
    swapsPerHour,
    activeSpanDays,
    top1ConcentrationPct,
    top3ConcentrationPct,
    launchpadDexTradeSharePct,
    realizedPnlUsd,
    unrealizedPnlUsd,
    grossProfitUsd,
    grossLossUsd,
    profitFactor,
  };

  // Secondary traits
  const secondaryTraits: string[] = [];
  if (winRatePct !== null && winRatePct >= 60) secondaryTraits.push('High Win-Rate Executor');
  if (launchpadDexTradeSharePct !== null && launchpadDexTradeSharePct >= 35) secondaryTraits.push('Launchpad / Bonding-Curve Participant');
  if (top1ConcentrationPct !== null && top1ConcentrationPct >= 60) secondaryTraits.push('Concentrated Conviction');
  if (realizedPnlUsd !== null && realizedPnlUsd > 10_000) secondaryTraits.push('Net Realized Profitable');

  const totalObservedSwaps = Math.max(trades.length, totalBuyCount + totalSellCount);

  // Guard: Insufficient data
  if (totalObservedSwaps < 3 && tokenStats.length < 2 && sortedValues.length === 0) {
    return {
      archetype: 'insufficient_history',
      title: 'Insufficient History to Classify Wallet',
      summary:
        'CoinGecko returned fewer than 3 historical DEX trades and insufficient token PnL records on Solana to assign a deterministic behavioural archetype.',
      secondaryTraits: [],
      metrics,
      triggeredRules: [],
    };
  }

  const triggeredRules: TriggeredArchetypeRule[] = [];

  // Rule 0: HIGH-FREQUENCY BOT — checked first because every other rule reads a bot's last
  // hour of trades as "behaviour" and flips between labels from one sample to the next.
  // Lifetime counts come from CoinGecko PnL token stats and do not depend on the sample.
  const lifetimeSwaps = totalBuyCount + totalSellCount;
  const botByLifetime = lifetimeSwaps >= BOT_LIFETIME_SWAPS;
  const botByPace = trades.length >= BOT_MIN_SAMPLE && swapsPerHour !== null && swapsPerHour >= BOT_SWAPS_PER_HOUR;
  if (botByLifetime || botByPace) {
    if (botByLifetime) {
      triggeredRules.push({
        ruleId: 'R-BOT-LIFETIME',
        label: 'Machine-scale lifetime swap count',
        observed: `${lifetimeSwaps.toLocaleString('en-US')} lifetime swaps across ${tokenStats.length} tracked tokens`,
        threshold: `>= ${BOT_LIFETIME_SWAPS.toLocaleString('en-US')} lifetime swaps`,
      });
    }
    if (botByPace) {
      triggeredRules.push({
        ruleId: 'R-BOT-PACE',
        label: 'Sustained machine-speed execution',
        observed: `${swapsPerHour!.toFixed(0)} swaps/hour across the latest ${trades.length} swaps`,
        threshold: `>= ${BOT_SWAPS_PER_HOUR} swaps/hour over >= ${BOT_MIN_SAMPLE} sampled swaps`,
      });
    }
    return {
      archetype: 'high_frequency_bot',
      title: 'High-Frequency Bot',
      summary:
        'Trades at a pace and volume no person sustains, typical of an automated trading or market-making program. Its PnL and holdings reflect that strategy, not a human portfolio.',
      secondaryTraits,
      metrics,
      triggeredRules,
    };
  }

  // Rule 1: SNIPER — rapid sub-3h round-trip flips + launchpad participation
  if (
    totalObservedSwaps >= 8 &&
    ((medianHoldingDurationHours !== null && medianHoldingDurationHours <= 3 && holdHours.length >= 3) ||
      (launchpadDexTradeSharePct !== null && launchpadDexTradeSharePct >= 50 && (tradesPerActiveDay ?? 0) >= 4))
  ) {
    if (medianHoldingDurationHours !== null && medianHoldingDurationHours <= 3) {
      triggeredRules.push({
        ruleId: 'R-SNIPER-HOLD',
        label: 'Rapid round-trip exit velocity',
        observed: `${medianHoldingDurationHours.toFixed(2)}h median hold (${holdHours.length} matched round-trips)`,
        threshold: '<= 3.0h median hold with >= 3 matched round-trips',
      });
    }
    if (launchpadDexTradeSharePct !== null && launchpadDexTradeSharePct >= 50) {
      triggeredRules.push({
        ruleId: 'R-SNIPER-LAUNCHPAD',
        label: 'High launchpad pool execution share',
        observed: `${launchpadDexTradeSharePct.toFixed(1)}% of swaps on launchpad DEXes`,
        threshold: '>= 50% launchpad DEX share & >= 4 swaps/day',
      });
    }
    return {
      archetype: 'sniper',
      title: 'Sniper',
      summary:
        'Executes rapid entries and exits in newly launched or fast-moving Solana liquidity pools with short holding windows.',
      secondaryTraits,
      metrics,
      triggeredRules,
    };
  }

  // Rule 2: ACTIVE TRADER — high swap cadence across active window
  if ((tradesPerActiveDay !== null && tradesPerActiveDay >= 6 && trades.length >= 15) || totalObservedSwaps >= 120) {
    triggeredRules.push({
      ruleId: 'R-ACTIVE-CADENCE',
      label: 'Elevated DEX execution frequency',
      observed:
        tradesPerActiveDay !== null
          ? `${tradesPerActiveDay.toFixed(1)} swaps/day (${totalObservedSwaps} lifetime swaps tracked)`
          : `${totalObservedSwaps} lifetime swaps tracked`,
      threshold: '>= 6 swaps/day (min 15 recent trades) or >= 120 lifetime swaps',
    });
    return {
      archetype: 'active_trader',
      title: 'Active Trader',
      summary:
        'Maintains high swap turnover on Solana DEXes, actively scaling into and out of positions across market sessions.',
      secondaryTraits,
      metrics,
      triggeredRules,
    };
  }

  // Rule 3: ROTATOR — wide multi-token dispersion with frequent realized exits
  if (tokenStats.length >= 10 && totalSellCount >= 10 && (top1ConcentrationPct === null || top1ConcentrationPct < 65)) {
    triggeredRules.push({
      ruleId: 'R-ROTATOR-BREADTH',
      label: 'Multi-token capital rotation',
      observed: `${tokenStats.length} distinct tokens traded with ${totalSellCount} sell executions`,
      threshold: '>= 10 tokens traded, >= 10 sells, and top position < 65% of portfolio',
    });
    return {
      archetype: 'rotator',
      title: 'Rotator',
      summary:
        'Cycles capital across multiple Solana tokens, realizing gains or cutting laggards rather than anchoring in a single asset.',
      secondaryTraits,
      metrics,
      triggeredRules,
    };
  }

  // Rule 4: HIGH-CONCENTRATION HOLDER — single dominant asset >= 65% with low swap frequency
  if (top1ConcentrationPct !== null && top1ConcentrationPct >= 65 && totalPortfolioUsd >= 50) {
    triggeredRules.push({
      ruleId: 'R-CONC-DOMINANCE',
      label: 'Single-asset portfolio dominance',
      observed: `Largest holding represents ${top1ConcentrationPct.toFixed(1)}% of portfolio value`,
      threshold: '>= 65% in largest single position',
    });
    return {
      archetype: 'high_concentration_holder',
      title: 'High-Concentration Holder',
      summary:
        'Concentrates the majority of portfolio value in a single high-conviction Solana asset with restrained DEX churn.',
      secondaryTraits,
      metrics,
      triggeredRules,
    };
  }

  // Rule 5: LONG-TERM HOLDER — low sell-to-buy ratio or multi-week holding duration
  const sellRatio = totalBuyCount > 0 ? totalSellCount / totalBuyCount : 0;
  if (
    (totalPortfolioUsd > 0 && totalObservedSwaps >= 3 && sellRatio <= 0.35) ||
    (avgHoldingDurationHours !== null && avgHoldingDurationHours >= 168)
  ) {
    triggeredRules.push({
      ruleId: 'R-LTH-RETENTION',
      label: 'Low exit turnover / extended hold horizon',
      observed:
        avgHoldingDurationHours !== null && avgHoldingDurationHours >= 168
          ? `${(avgHoldingDurationHours / 24).toFixed(1)}d average matched hold`
          : `Sell-to-buy count ratio ${sellRatio.toFixed(2)} (${totalSellCount} sells vs ${totalBuyCount} buys)`,
      threshold: 'Average hold >= 7 days or sell/buy count ratio <= 0.35',
    });
    return {
      archetype: 'long_term_holder',
      title: 'Long-Term Holder',
      summary:
        'Accumulates Solana positions with low sell turnover and multi-week holding horizons.',
      secondaryTraits,
      metrics,
      triggeredRules,
    };
  }

  // Fallback when trades >= 3 exist but none of the extreme thresholds fired
  if (totalObservedSwaps < 3) {
    return {
      archetype: 'insufficient_history',
      title: 'Insufficient History to Classify Wallet',
      summary:
        'Wallet holds balances on Solana, but fewer than 3 historical DEX swaps were returned by CoinGecko to classify trading behaviour.',
      secondaryTraits,
      metrics,
      triggeredRules: [],
    };
  }

  triggeredRules.push({
    ruleId: 'R-BALANCED-PROFILE',
    label: 'Moderate diversification and trade cadence',
    observed: `${tokenStats.length} tokens tracked, ${totalObservedSwaps} swaps, top holding ${(top1ConcentrationPct ?? 0).toFixed(1)}%`,
    threshold: '>= 3 swaps without extreme concentration, sniping, or high-frequency churn',
  });

  return {
    archetype: 'balanced_participant',
    title: 'Balanced On-Chain Participant',
    summary:
      'Exhibits moderate position sizing and periodic DEX rebalancing without extreme concentration or sub-hour sniping.',
    secondaryTraits,
    metrics,
    triggeredRules,
  };
}
