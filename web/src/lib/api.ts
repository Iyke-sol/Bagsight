/**
 * Bagsight — Typed Browser API Client
 *
 * All CoinGecko & LLM calls happen strictly on the Node backend under `/api`.
 * Zero API keys or third-party credentials ever exist in browser code.
 */

export class ApiClientError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status: number,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ApiClientError';
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api${path}`, {
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...(init?.headers ?? {}),
    },
    ...init,
  });

  const text = await res.text();
  let json: Record<string, unknown> = {};
  if (text) {
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      throw new ApiClientError('PARSE_ERROR', `Unexpected non-JSON response (HTTP ${res.status}).`, res.status);
    }
  }

  if (!res.ok) {
    const errObj = (json.error ?? {}) as { code?: string; message?: string; details?: Record<string, unknown> };
    throw new ApiClientError(
      errObj.code ?? 'HTTP_ERROR',
      errObj.message ?? `Request failed with status ${res.status}.`,
      res.status,
      errObj.details,
    );
  }

  return json as T;
}

/** Client-side Solana public address pre-validation (prevents submitting invalid input or secrets). */
const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const BASE58_INDEX: Record<string, number> = Object.fromEntries([...BASE58_ALPHABET].map((c, i) => [c, i]));

export function validateSolanaPublicInput(raw: string): { valid: boolean; error?: string; normalized: string } {
  const v = raw.trim();
  if (!v) return { valid: false, error: 'Enter a public Solana wallet address.', normalized: v };

  const words = v.split(/\s+/);
  if (words.length >= 12 && words.every((w) => /^[a-z]+$/.test(w))) {
    return {
      valid: false,
      error: 'Security block: Input resembles a recovery phrase. Never paste seed phrases or private keys.',
      normalized: '',
    };
  }
  if (/^\[\s*\d{1,3}(\s*,\s*\d{1,3}){63}\s*\]$/.test(v) || v.length >= 80) {
    return {
      valid: false,
      error: 'Security block: Input resembles a private keypair. Bagsight only accepts public 32-byte addresses.',
      normalized: '',
    };
  }
  if (v.length < 32 || v.length > 44 || !/^[1-9A-HJ-NP-Za-km-z]+$/.test(v)) {
    return { valid: false, error: 'Invalid Solana address format (expected 32–44 base58 characters).', normalized: v };
  }

  const bytes: number[] = [0];
  for (const ch of v) {
    const val = BASE58_INDEX[ch];
    if (val === undefined) return { valid: false, error: 'Invalid base58 character.', normalized: v };
    let carry = val;
    for (let j = 0; j < bytes.length; j++) {
      carry += bytes[j]! * 58;
      bytes[j] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  let leadingZeros = 0;
  for (const ch of v) {
    if (ch === '1') leadingZeros++;
    else break;
  }
  while (bytes.length > 1 && bytes[bytes.length - 1] === 0) bytes.pop();
  const decodedLen = (bytes.length === 1 && bytes[0] === 0 ? 0 : bytes.length) + leadingZeros;
  if (decodedLen !== 32) {
    return { valid: false, error: `Decoded key is ${decodedLen} bytes; expected a 32-byte Solana public key.`, normalized: v };
  }

  return { valid: true, normalized: v };
}

export interface EvidenceItem {
  id: string;
  source: string;
  subject: string;
  retrievedAt: string;
  metric: string;
  observedValue: string;
  rawValue?: number | string | boolean | null;
  context?: string;
  sourceRef: string;
}

export interface EvidencePacket {
  packetId: string;
  subjectType: string;
  subjectId: string;
  generatedAt: string;
  items: EvidenceItem[];
}

export interface CitedStatement {
  text: string;
  evidenceIds: string[];
  category?: string;
}

export interface SystemStatus {
  environment: string;
  coingecko: { configured: boolean; plan: string };
  llm: { configured: boolean; provider: string | null; model: string | null };
  solana: { cluster: 'devnet' | 'testnet' | 'mainnet-beta' | 'localnet'; customRpc: boolean };
  database: { configured: boolean; reachable: boolean; lastCheckedAt: string | null; message?: string };
  websocket: { enabled: boolean; connected: boolean; trackedTokens: number; fallbackMode: string };
  workers: {
    enabled: boolean;
    activeJobs: number;
    timezone: string;
    schedules: { morningBrief: string; eveningBrief: string; alertAndCacheRefresh: string };
    telemetry: {
      morningBriefLastRunAt: string | null;
      eveningBriefLastRunAt: string | null;
      alertCheckLastRunAt: string | null;
      lastAlertTriggeredCount: number;
    };
  };
  coingeckoTelemetry: {
    callsLastMinute: number;
    localLimitPerMinute: number;
    totalUpstreamCalls: number;
    cache: { entries: number; hits: number; misses: number; inflight: number };
    apiUsage: {
      plan: string;
      rateLimitPerMinute: number;
      monthlyCreditsRemaining: number;
      monthlyCreditsTotal: number;
      fetchedAt: string;
    } | null;
    endpointHealth: Array<{
      endpoint: string;
      status: string;
      httpStatus?: number;
      lastCheckedAt: string;
      lastOkAt?: string;
      message?: string;
    }>;
  };
  serverTime: string;
}

export interface HoldingLiquidation {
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
  methodology: string;
  confidence: 'high_pool_composition' | 'indicator_estimate' | 'unavailable';
  riskLevel: 'low' | 'moderate' | 'high' | 'critical' | 'unverified';
  routes: Array<{
    poolAddress: string;
    poolName: string;
    dexId: string;
    allocatedPaperUsd: number;
    expectedOutUsd: number;
    counterSideReserveUsd: number;
    effectiveFeePct: number;
    isHardQuote: boolean;
  }>;
  explanation: string;
  limitations: string[];
}

export interface ImpostorAssessment {
  suspected: true;
  likelyOriginal: { address: string; symbol: string; name: string; coinId: string | null; reserveUsd: number | null };
  reason: string;
}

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
  unrealizedPnlSource: string;
  realizedPnlUsd: number | null;
  averageBuyPriceUsd: number | null;
  totalBuyUsd: number | null;
  totalSellUsd: number | null;
  fdvUsd: number | null;
  marketCapUsd: number | null;
  liquidation: HoldingLiquidation;
  impostor: ImpostorAssessment | null;
}

export interface WalletReport {
  walletAddress: string;
  customLabel: string | null;
  fetchedAt: string;
  lastUpdatedNetworkAt: string | null;
  summary: {
    totalPaperValueUsd: number;
    estimatedExitValueUsd: number;
    liquidationGapUsd: number;
    liquidationGapPct: number;
    overallLiquidityRisk: 'low' | 'moderate' | 'high' | 'critical' | 'unverified';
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
  liquidationSummary: {
    totalPaperValueUsd: number;
    estimatedExitValueUsd: number;
    verifiedPaperValueUsd: number;
    unverifiedPaperValueUsd: number;
    unverifiedHoldingsCount: number;
    liquidationGapUsd: number;
    liquidationGapPct: number;
    overallRisk: 'low' | 'moderate' | 'high' | 'critical' | 'unverified';
    methodologyNote: string;
  };
  archetype: {
    archetype: string;
    title: string;
    summary: string;
    secondaryTraits: string[];
    metrics: {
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
      activeSpanDays: number | null;
      top1ConcentrationPct: number | null;
      top3ConcentrationPct: number | null;
      launchpadDexTradeSharePct: number | null;
      realizedPnlUsd: number | null;
      unrealizedPnlUsd: number | null;
      grossProfitUsd: number;
      grossLossUsd: number;
      profitFactor: number | null;
    };
    triggeredRules: Array<{ ruleId: string; label: string; observed: string; threshold: string }>;
  };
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

export interface MarketOverviewPayload {
  fetchedAt: string;
  global: {
    activeCryptocurrencies: number;
    markets: number;
    totalMarketCapUsd: number | null;
    totalVolume24hUsd: number | null;
    marketCapChange24hPct: number;
    volumeChange24hPct: number | null;
    btcDominancePct: number | null;
    ethDominancePct: number | null;
    solDominancePct: number | null;
    fearAndGreed: { value: number; sentiment: string } | null;
  };
  fearAndGreedHistory: Array<{ timestamp: string; value: number; sentiment: string }>;
  trendingSolanaPools: Array<{
    poolAddress: string;
    name: string;
    dex: string;
    baseTokenAddress: string;
    baseTokenSymbol: string;
    baseTokenImageUrl: string | null;
    priceUsd: number | null;
    priceChange24hPct: number | null;
    volume24hUsd: number | null;
    reserveUsd: number | null;
    buys24h: number | null;
    sells24h: number | null;
  }>;
  news: Array<{ title: string; url: string; sourceName: string | null; postedAt: string }>;
  insights: Array<{ title: string; description: string; postedAt: string }>;
}

export const api = {
  getSystemStatus: () => request<SystemStatus>('/system/status'),
  getMarketOverview: () => request<MarketOverviewPayload>('/market/overview'),
  getWalletIntelligence: (address: string) =>
    request<WalletReport>(`/wallets/${encodeURIComponent(address)}/intelligence`),
  getSavedWallets: () =>
    request<{ profiles: Array<{ id: string; address: string; label: string; notes: string | null; updatedAt: string }> }>(
      '/wallets/saved',
    ),
  saveWalletLabel: (address: string, label: string, notes?: string) =>
    request<{ profile: { id: string; address: string; label: string; notes: string | null } }>(
      `/wallets/${encodeURIComponent(address)}/label`,
      { method: 'PUT', body: JSON.stringify({ label, notes }) },
    ),
  searchTokens: (q: string) =>
    request<{
      fetchedAt: string;
      results: Array<{
        tokenAddress: string;
        symbol: string;
        name: string;
        imageUrl: string | null;
        priceUsd: number | null;
        reserveUsd: number | null;
        volume24hUsd: number | null;
        poolName: string;
      }>;
    }>(`/tokens/search?q=${encodeURIComponent(q)}`),
  getHoldingIntelligence: (address: string) =>
    request<Record<string, unknown>>(`/tokens/${encodeURIComponent(address)}/intelligence`),
  getAgentSuggestions: () => request<{ suggestions: string[]; llmConfigured: boolean }>('/agent/suggestions'),
  queryAgent: (body: { question: string; walletAddress?: string; tokenAddress?: string }) =>
    request<{
      mode: string;
      llmConfigured: boolean;
      question: string;
      answerMarkdown: string;
      statements: CitedStatement[];
      toolCalls: Array<{ tool: string; args: Record<string, unknown>; evidenceAdded: number }>;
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
    }>('/agent/query', { method: 'POST', body: JSON.stringify(body) }),
  getRwaOverview: () => request<Record<string, unknown>>('/rwa/overview'),
  getRwaAssetDetail: (id: string, days = '30') =>
    request<Record<string, unknown>>(`/rwa/assets/${encodeURIComponent(id)}?days=${encodeURIComponent(days)}`),
  getRwaIssuerDetail: (id: string) =>
    request<Record<string, unknown>>(`/rwa/issuers/${encodeURIComponent(id)}`),
  getWatchlist: () => request<Record<string, unknown>>('/watchlist'),
  addWatchlistToken: (tokenAddress: string) =>
    request<{ item: unknown }>('/watchlist', { method: 'POST', body: JSON.stringify({ tokenAddress }) }),
  removeWatchlistToken: (id: string) => request<{ deleted: boolean }>(`/watchlist/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  createAlertRule: (body: {
    tokenAddress: string;
    symbol?: string;
    metric: string;
    threshold: number;
    cooldownMinutes?: number;
  }) => request<{ rule: unknown }>('/alerts/rules', { method: 'POST', body: JSON.stringify(body) }),
  deleteAlertRule: (id: string) =>
    request<{ deleted: boolean }>(`/alerts/rules/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  checkAlertsNow: () => request<{ checkedRules: number; triggeredCount: number }>('/alerts/check', { method: 'POST' }),
  markNotificationsRead: () => request<{ ok: boolean }>('/alerts/notifications/read', { method: 'POST' }),
  getBriefings: () => request<{ databaseConfigured: boolean; briefings: Array<Record<string, unknown>> }>('/briefings'),
  generateBriefing: (edition: 'morning' | 'evening' | 'on_demand', walletAddress?: string) =>
    request<{ briefing: Record<string, unknown> }>('/briefings/generate', {
      method: 'POST',
      body: JSON.stringify({ edition, walletAddress }),
    }),
};
