/**
 * LONG TAIL — Paper Value vs Exit Value Engine
 *
 * Signature methodology:
 *  1. Never confuses total pool TVL (`reserve_in_usd`) with one-sided executable exit
 *     liquidity (`quote_token_liquidity_usd` or `base_token_liquidity_usd` on the counter side).
 *  2. Uses KKT water-filling optimal order splitting across discovered Solana DEX pools
 *     under hyperbolic constant-product / concentrated-reserve execution:
 *        out_i(s_i) = Q_i * s_i * (1 - f_i) / (Q_i + s_i * (1 - f_i))
 *     where Q_i is the counter-side USD reserve in pool i, s_i is paper USD routed to pool i,
 *     and f_i is pool swap fee.
 *  3. Applies disclosed route quality haircuts when counter-assets are non-hard tokens
 *     or when 24h trading volume is stagnant relative to position size.
 *  4. Never invents an exit price when liquidity data is absent — returns
 *     `methodology: 'insufficient_liquidity_data'` and `estimatedExitValueUsd: null`.
 */

export const HARD_QUOTE_MINTS = new Set<string>([
  'So11111111111111111111111111111111111111112', // Wrapped SOL
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', // USDC
  'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', // USDT
  'mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So', // mSOL
  'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn', // JitoSOL
  'bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1', // bSOL
  'USDH1SM1ojwWUga67PGrgFWUHibbjqMvuMaDkRJTgkX', // USDH
  '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo', // PYUSD
]);

export type LiquidationMethodology =
  | 'multi_pool_amm_depth'
  | 'single_pool_amm_depth'
  | 'aggregate_reserve_indicator'
  | 'insufficient_liquidity_data';

export type LiquidityRiskLevel = 'low' | 'moderate' | 'high' | 'critical' | 'unverified';

export interface DiscoveredPoolDepth {
  poolAddress: string;
  poolName: string;
  dexId: string;
  /** True if the held token is `base_token` in this pool; false if `quote_token`. */
  heldTokenIsBase: boolean;
  counterTokenAddress: string | null;
  /** USD value of the held token side of the pool, if composition was returned. */
  tokenSideReserveUsd: number | null;
  /** USD value of the counter-asset side (the side the seller actually receives!). */
  counterSideReserveUsd: number | null;
  /** Total two-sided pool TVL (`reserve_in_usd`). */
  totalPoolReserveUsd: number | null;
  volume24hUsd: number | null;
  /** Pool fee as fraction (e.g. 0.003 = 0.30%). Null when unreported by DEX. */
  feeFraction: number | null;
}

export interface RouteAllocation {
  poolAddress: string;
  poolName: string;
  dexId: string;
  allocatedPaperUsd: number;
  expectedOutUsd: number;
  counterSideReserveUsd: number;
  effectiveFeePct: number;
  isHardQuote: boolean;
}

export interface HoldingLiquidationAnalysis {
  tokenAddress: string;
  symbol: string;
  name: string;
  quantity: number;
  priceUsd: number | null;
  paperValueUsd: number | null;
  estimatedExitValueUsd: number | null;
  effectiveExitPriceUsd: number | null;
  liquidationGapUsd: number | null;
  liquidationGapPct: number | null;
  estimatedPriceImpactPct: number | null;
  executableLiquidityUsd: number | null;
  totalPoolTvlUsd: number | null;
  volume24hUsd: number | null;
  positionToLiquidityRatio: number | null;
  methodology: LiquidationMethodology;
  confidence: 'high_pool_composition' | 'indicator_estimate' | 'unavailable';
  riskLevel: LiquidityRiskLevel;
  routes: RouteAllocation[];
  explanation: string;
  limitations: string[];
}

export interface PortfolioLiquidationSummary {
  totalPaperValueUsd: number;
  estimatedExitValueUsd: number;
  verifiedPaperValueUsd: number;
  unverifiedPaperValueUsd: number;
  unverifiedHoldingsCount: number;
  liquidationGapUsd: number;
  liquidationGapPct: number;
  overallRisk: LiquidityRiskLevel;
  methodologyNote: string;
  holdings: HoldingLiquidationAnalysis[];
}

const DEFAULT_DEX_FEE = 0.003; // 0.30% standard AMM swap fee when pool_fee_percentage is null
const SECONDARY_QUOTE_HAIRCUT = 0.85; // 15% second-hop slippage/liquidity haircut if paired with non-hard quote token

interface EffectivePool {
  poolAddress: string;
  poolName: string;
  dexId: string;
  effectiveCounterUsd: number;
  rawCounterUsd: number;
  fee: number;
  isHardQuote: boolean;
  volume24hUsd: number;
}

/**
 * Solve KKT optimal allocation across M hyperbolic pools:
 *   maximize  sum_i  Q_i * s_i * a_i / (Q_i + s_i * a_i)
 *   s.t.      sum_i s_i = S,   s_i >= 0
 * where a_i = 1 - f_i.
 *
 * Marginal output: d(out_i)/ds_i = a_i * Q_i^2 / (Q_i + a_i * s_i)^2 = lambda
 * => s_i(lambda) = max(0, Q_i * (sqrt(a_i / lambda) - 1) / a_i)
 */
function allocateOptimalAcrossPools(totalPaperUsd: number, pools: EffectivePool[]): {
  allocations: Array<{ pool: EffectivePool; s: number; out: number }>;
  totalOut: number;
} {
  if (totalPaperUsd <= 0 || pools.length === 0) {
    return { allocations: [], totalOut: 0 };
  }

  // Upper bound on marginal rate is max_i(a_i); lower bound approaches 0 as S grows.
  const maxMarginal = Math.max(...pools.map((p) => 1 - p.fee));
  const sumAt = (lambda: number): number => {
    let acc = 0;
    for (const p of pools) {
      const a = 1 - p.fee;
      if (lambda >= a) continue;
      const s = (p.effectiveCounterUsd * (Math.sqrt(a / lambda) - 1)) / a;
      if (s > 0) acc += s;
    }
    return acc;
  };

  let hi = maxMarginal;
  let lo = 1e-12;
  while (sumAt(lo) < totalPaperUsd && lo > 1e-24) {
    lo *= 0.01;
  }

  for (let iter = 0; iter < 50; iter++) {
    const mid = Math.sqrt(lo * hi); // geometric bisection handles wide dynamic ranges cleanly
    if (sumAt(mid) > totalPaperUsd) lo = mid;
    else hi = mid;
  }

  const lambda = Math.sqrt(lo * hi);
  const rawS = pools.map((p) => {
    const a = 1 - p.fee;
    if (lambda >= a) return 0;
    return Math.max(0, (p.effectiveCounterUsd * (Math.sqrt(a / lambda) - 1)) / a);
  });
  const rawSum = rawS.reduce((a, b) => a + b, 0);
  const scale = rawSum > 0 ? totalPaperUsd / rawSum : 0;

  let totalOut = 0;
  const allocations = pools.map((pool, idx) => {
    const s = rawS[idx]! * scale;
    const a = 1 - pool.fee;
    const out = s > 0 ? (pool.effectiveCounterUsd * s * a) / (pool.effectiveCounterUsd + s * a) : 0;
    totalOut += out;
    return { pool, s, out };
  });

  return { allocations, totalOut };
}

function classifyRisk(gapPct: number | null, posToLiq: number | null, verified: boolean): LiquidityRiskLevel {
  if (!verified || gapPct === null) return 'unverified';
  if (gapPct >= 35 || (posToLiq !== null && posToLiq >= 0.5)) return 'critical';
  if (gapPct >= 12 || (posToLiq !== null && posToLiq >= 0.15)) return 'high';
  if (gapPct >= 3 || (posToLiq !== null && posToLiq >= 0.04)) return 'moderate';
  return 'low';
}

export function analyzeHoldingLiquidation(input: {
  tokenAddress: string;
  symbol: string;
  name: string;
  tokenType?: string;
  quantity: number;
  priceUsd: number | null;
  paperValueUsd: number | null;
  reportedTotalReserveUsd: number | null;
  pools: DiscoveredPoolDepth[];
}): HoldingLiquidationAnalysis {
  const { tokenAddress, symbol, name, quantity, priceUsd } = input;
  const paperValueUsd =
    input.paperValueUsd !== null && input.paperValueUsd >= 0
      ? input.paperValueUsd
      : priceUsd !== null && quantity >= 0
        ? quantity * priceUsd
        : null;

  // Unpriced or zero holding
  if (priceUsd === null || priceUsd <= 0 || paperValueUsd === null || quantity <= 0) {
    return {
      tokenAddress,
      symbol,
      name,
      quantity,
      priceUsd,
      paperValueUsd,
      estimatedExitValueUsd: quantity === 0 ? 0 : null,
      effectiveExitPriceUsd: null,
      liquidationGapUsd: null,
      liquidationGapPct: null,
      estimatedPriceImpactPct: null,
      executableLiquidityUsd: null,
      totalPoolTvlUsd: input.reportedTotalReserveUsd,
      volume24hUsd: null,
      positionToLiquidityRatio: null,
      methodology: 'insufficient_liquidity_data',
      confidence: 'unavailable',
      riskLevel: 'unverified',
      routes: [],
      explanation: 'Insufficient liquidity data: CoinGecko has no active USD price or verifiable pool depth for this token.',
      limitations: ['No executable pool depth could be verified from CoinGecko Onchain endpoints.'],
    };
  }

  // Filter pools with measured counter-side liquidity (composition available)
  const composedPools: EffectivePool[] = [];
  let sumPoolTvl = 0;
  let sumVol24h = 0;
  let usedDefaultFee = false;

  for (const p of input.pools) {
    if (p.totalPoolReserveUsd && p.totalPoolReserveUsd > 0) sumPoolTvl += p.totalPoolReserveUsd;
    if (p.volume24hUsd && p.volume24hUsd > 0) sumVol24h += p.volume24hUsd;

    if (p.counterSideReserveUsd !== null && p.counterSideReserveUsd > 5) {
      const isHard = p.counterTokenAddress ? HARD_QUOTE_MINTS.has(p.counterTokenAddress) : true;
      const effectiveCounterUsd = p.counterSideReserveUsd * (isHard ? 1 : SECONDARY_QUOTE_HAIRCUT);
      if (p.feeFraction === null) usedDefaultFee = true;
      const fee = p.feeFraction !== null && p.feeFraction >= 0 && p.feeFraction < 0.1 ? p.feeFraction : DEFAULT_DEX_FEE;
      composedPools.push({
        poolAddress: p.poolAddress,
        poolName: p.poolName,
        dexId: p.dexId,
        effectiveCounterUsd,
        rawCounterUsd: p.counterSideReserveUsd,
        fee,
        isHardQuote: isHard,
        volume24hUsd: p.volume24hUsd ?? 0,
      });
    }
  }

  // Case A: Verified one-sided pool composition exists
  if (composedPools.length > 0) {
    composedPools.sort((a, b) => b.effectiveCounterUsd - a.effectiveCounterUsd);
    const activePools = composedPools.slice(0, 8);
    const executableLiquidityUsd = activePools.reduce((acc, p) => acc + p.effectiveCounterUsd, 0);
    const totalPoolTvlUsd = Math.max(sumPoolTvl, input.reportedTotalReserveUsd ?? 0);

    const { allocations, totalOut } = allocateOptimalAcrossPools(paperValueUsd, activePools);

    // Additional disclosed liquidity velocity penalty ONLY when 24h DEX volume is near-dead (<5% of position)
    // and position exceeds $250, signalling inactive/abandoned pool ticks.
    let velocityFactor = 1;
    const limitations: string[] = [
      'Estimated from CoinGecko on-chain pool reserve snapshots; live DEX aggregator routing (e.g. Jupiter) and concentrated-liquidity tick boundaries can differ at execution time.',
    ];
    if (usedDefaultFee) {
      limitations.push('One or more pools did not report an explicit fee tier; a standard 0.30% swap fee was assumed.');
    }
    if (activePools.some((p) => !p.isHardQuote)) {
      limitations.push('Pools paired against non-SOL/non-stablecoin quote assets include a 15% second-hop conversion haircut.');
    }
    if (paperValueUsd > 250 && sumVol24h < paperValueUsd * 0.05) {
      velocityFactor = 0.92;
      limitations.push(
        `24h pool volume ($${sumVol24h.toFixed(2)}) is below 5% of position size; an additional 8% illiquidity discount was applied for thin order turnover.`,
      );
    }

    const estimatedExitValueUsd = Math.min(paperValueUsd, Math.max(0, totalOut * velocityFactor));
    const effectiveExitPriceUsd = quantity > 0 ? estimatedExitValueUsd / quantity : null;
    const liquidationGapUsd = Math.max(0, paperValueUsd - estimatedExitValueUsd);
    const liquidationGapPct = paperValueUsd > 0 ? (liquidationGapUsd / paperValueUsd) * 100 : 0;
    const posToLiq = executableLiquidityUsd > 0 ? paperValueUsd / executableLiquidityUsd : null;

    const routes: RouteAllocation[] = allocations
      .filter((a) => a.s > 0.01)
      .map((a) => ({
        poolAddress: a.pool.poolAddress,
        poolName: a.pool.poolName,
        dexId: a.pool.dexId,
        allocatedPaperUsd: a.s,
        expectedOutUsd: a.out * velocityFactor,
        counterSideReserveUsd: a.pool.rawCounterUsd,
        effectiveFeePct: a.pool.fee * 100,
        isHardQuote: a.pool.isHardQuote,
      }));

    const methodology: LiquidationMethodology =
      routes.length > 1 ? 'multi_pool_amm_depth' : 'single_pool_amm_depth';
    const riskLevel = classifyRisk(liquidationGapPct, posToLiq, true);

    return {
      tokenAddress,
      symbol,
      name,
      quantity,
      priceUsd,
      paperValueUsd,
      estimatedExitValueUsd,
      effectiveExitPriceUsd,
      liquidationGapUsd,
      liquidationGapPct,
      estimatedPriceImpactPct: liquidationGapPct,
      executableLiquidityUsd,
      totalPoolTvlUsd,
      volume24hUsd: sumVol24h,
      positionToLiquidityRatio: posToLiq,
      methodology,
      confidence: 'high_pool_composition',
      riskLevel,
      routes,
      explanation: `Modeled across ${routes.length} Solana pool(s) with $${formatCompact(executableLiquidityUsd)} in verified counter-side exit reserve (out of $${formatCompact(totalPoolTvlUsd)} total pool TVL). Selling $${formatCompact(paperValueUsd)} incurs an estimated ${liquidationGapPct.toFixed(2)}% price impact + fee drag.`,
      limitations,
    };
  }

  // Case B: Fallback to aggregate pool TVL / reported token reserve (50% one-sided indicator)
  const fallbackTvl = sumPoolTvl > 0 ? sumPoolTvl : (input.reportedTotalReserveUsd ?? 0);
  if (fallbackTvl > 10) {
    // Note: total_reserve_in_usd in wallet balances is total TVL across pools; counter-side depth is ~50%
    const executableLiquidityUsd = fallbackTvl * 0.5;
    const out =
      (executableLiquidityUsd * paperValueUsd * (1 - DEFAULT_DEX_FEE)) /
      (executableLiquidityUsd + paperValueUsd * (1 - DEFAULT_DEX_FEE));
    const estimatedExitValueUsd = Math.min(paperValueUsd, Math.max(0, out));
    const liquidationGapUsd = Math.max(0, paperValueUsd - estimatedExitValueUsd);
    const liquidationGapPct = paperValueUsd > 0 ? (liquidationGapUsd / paperValueUsd) * 100 : 0;
    const posToLiq = paperValueUsd / executableLiquidityUsd;
    const riskLevel = classifyRisk(liquidationGapPct, posToLiq, true);

    return {
      tokenAddress,
      symbol,
      name,
      quantity,
      priceUsd,
      paperValueUsd,
      estimatedExitValueUsd,
      effectiveExitPriceUsd: quantity > 0 ? estimatedExitValueUsd / quantity : null,
      liquidationGapUsd,
      liquidationGapPct,
      estimatedPriceImpactPct: liquidationGapPct,
      executableLiquidityUsd,
      totalPoolTvlUsd: fallbackTvl,
      volume24hUsd: sumVol24h > 0 ? sumVol24h : null,
      positionToLiquidityRatio: posToLiq,
      methodology: 'aggregate_reserve_indicator',
      confidence: 'indicator_estimate',
      riskLevel,
      routes: [],
      explanation: `Estimated from aggregate pool reserve ($${formatCompact(fallbackTvl)} TVL → ~$${formatCompact(executableLiquidityUsd)} estimated counter-side depth assuming a 50/50 reserve split and 0.30% swap fee).`,
      limitations: [
        'Individual pool base/quote composition was not available; exit value is an indicator-based estimate rather than an on-chain route simulation.',
        'Concentrated or asymmetric pools may hold less withdrawable quote asset than 50% of TVL.',
      ],
    };
  }

  // Case C: Insufficient liquidity data
  return {
    tokenAddress,
    symbol,
    name,
    quantity,
    priceUsd,
    paperValueUsd,
    estimatedExitValueUsd: null,
    effectiveExitPriceUsd: null,
    liquidationGapUsd: null,
    liquidationGapPct: null,
    estimatedPriceImpactPct: null,
    executableLiquidityUsd: null,
    totalPoolTvlUsd: fallbackTvl > 0 ? fallbackTvl : null,
    volume24hUsd: sumVol24h > 0 ? sumVol24h : null,
    positionToLiquidityRatio: null,
    methodology: 'insufficient_liquidity_data',
    confidence: 'unavailable',
    riskLevel: 'unverified',
    routes: [],
    explanation: 'Insufficient liquidity data: CoinGecko reports negligible or unindexed pool reserves for this asset, so an exit price cannot be responsibly estimated.',
    limitations: ['Insufficient on-chain pool reserve data to estimate recoverable USD value.'],
  };
}

export function summarizePortfolioLiquidation(holdings: HoldingLiquidationAnalysis[]): PortfolioLiquidationSummary {
  let totalPaperValueUsd = 0;
  let estimatedExitValueUsd = 0;
  let verifiedPaperValueUsd = 0;
  let unverifiedPaperValueUsd = 0;
  let unverifiedHoldingsCount = 0;

  for (const h of holdings) {
    const paper = h.paperValueUsd ?? 0;
    totalPaperValueUsd += paper;
    if (h.estimatedExitValueUsd !== null) {
      estimatedExitValueUsd += h.estimatedExitValueUsd;
      verifiedPaperValueUsd += paper;
    } else if (paper > 0) {
      unverifiedPaperValueUsd += paper;
      unverifiedHoldingsCount++;
    }
  }

  const liquidationGapUsd = Math.max(0, totalPaperValueUsd - estimatedExitValueUsd);
  const liquidationGapPct = totalPaperValueUsd > 0 ? (liquidationGapUsd / totalPaperValueUsd) * 100 : 0;

  let overallRisk: LiquidityRiskLevel = 'low';
  if (totalPaperValueUsd === 0) overallRisk = 'unverified';
  else if (liquidationGapPct >= 35) overallRisk = 'critical';
  else if (liquidationGapPct >= 12) overallRisk = 'high';
  else if (liquidationGapPct >= 3) overallRisk = 'moderate';

  return {
    totalPaperValueUsd,
    estimatedExitValueUsd,
    verifiedPaperValueUsd,
    unverifiedPaperValueUsd,
    unverifiedHoldingsCount,
    liquidationGapUsd,
    liquidationGapPct,
    overallRisk,
    methodologyNote:
      'Exit value models constant-product / counter-side reserve slippage across verified Solana DEX pools via optimal KKT order splitting. Unverified positions without indexed liquidity contribute $0 to recoverable exit value and are flagged separately. Estimates do not guarantee execution prices.',
    holdings,
  };
}

function formatCompact(n: number): string {
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(2)}K`;
  return n.toFixed(2);
}
