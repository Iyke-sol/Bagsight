import { buildPath, cgGet, type CgResult, type QueryValue } from './http.js';
import type {
  ApiUsageResponse,
  CoinMegafilterItem,
  FearAndGreedChartResponse,
  GlobalMarketResponse,
  InsightItem,
  MultiTokensDataResponse,
  NewsItem,
  OhlcvResponse,
  OnchainSimplePriceResponse,
  PoolLiquidityEventsResponse,
  PoolsListResponse,
  RwaDetailResponse,
  RwaIssuerDetailResponse,
  RwaIssuerSummary,
  RwaMarketChartResponse,
  RwaMarketItem,
  RwaTickersResponse,
  SinglePoolResponse,
  TokenDataResponse,
  TokenHoldersChartResponse,
  TokenInfoResponse,
  TopTokenHoldersResponse,
  TopTokenTradersResponse,
  WalletBalancesResponse,
  WalletPnlResponse,
  WalletTradesResponse,
  WalletTransfersResponse,
} from './types.js';

/**
 * Dedicated CoinGecko Pro API v3 service for LONG TAIL (Solana-focused).
 *
 * Every endpoint path, query parameter, and response structure matches the
 * verified CoinGecko Pro API v3 OpenAPI specification.
 */

const NETWORK = 'solana';

const TTL = {
  FAST_PRICE: 25_000, // 25s
  WALLET: 45_000, // 45s
  POOL: 45_000, // 45s
  TOKEN: 60_000, // 1m
  TOKEN_INFO: 5 * 60_000, // 5m
  HOLDERS: 2 * 60_000, // 2m
  DISCOVERY: 90_000, // 90s
  RWA: 90_000, // 90s
  NARRATIVE: 3 * 60_000, // 3m
  GLOBAL: 2 * 60_000, // 2m
  STATIC_LIST: 30 * 60_000, // 30m
};

export const coingeckoService = {
  // ---- Utility & Connectivity ------------------------------------------------
  ping(): Promise<CgResult<{ gecko_says: string }>> {
    return cgGet({ endpoint: 'ping-server', path: '/ping', ttlMs: 15_000 });
  },

  getApiUsage(): Promise<CgResult<ApiUsageResponse>> {
    return cgGet({ endpoint: 'api-usage', path: '/key', ttlMs: 30_000 });
  },

  // ---- A. Solana Wallet Intelligence ----------------------------------------
  getWalletBalances(
    address: string,
    opts: { page?: number; perPage?: number; valueUsdMin?: number } = {},
  ): Promise<CgResult<WalletBalancesResponse>> {
    return cgGet({
      endpoint: 'wallet-token-balances',
      path: buildPath('/onchain/wallets/{address}/balances', { address }),
      query: {
        networks: NETWORK,
        sort: 'value_usd_desc',
        page: opts.page ?? 1,
        per_page: opts.perPage ?? 100,
        value_usd_min: opts.valueUsdMin,
      },
      ttlMs: TTL.WALLET,
    });
  },

  getWalletPnl(
    address: string,
    opts: { page?: number; perPage?: number; sort?: 'realized_pnl_usd_desc' | 'unrealized_pnl_usd_desc' | 'total_buy_usd_desc' | 'total_sell_usd_desc' } = {},
  ): Promise<CgResult<WalletPnlResponse>> {
    return cgGet({
      endpoint: 'wallet-pnl',
      path: buildPath('/onchain/wallets/{address}/pnl', { address }),
      query: {
        networks: NETWORK,
        sort: opts.sort ?? 'realized_pnl_usd_desc',
        page: opts.page ?? 1,
        per_page: opts.perPage ?? 200,
      },
      ttlMs: TTL.WALLET,
    });
  },

  getWalletTrades(
    address: string,
    opts: { token?: string; cursor?: string; perPage?: number } = {},
  ): Promise<CgResult<WalletTradesResponse>> {
    return cgGet({
      endpoint: 'wallet-trades',
      path: buildPath('/onchain/networks/{network}/wallets/{address}/trades', { network: NETWORK, address }),
      query: {
        token: opts.token,
        cursor: opts.cursor,
        per_page: opts.perPage ?? 100,
        include_anomalous: false,
      },
      ttlMs: TTL.WALLET,
    });
  },

  getWalletTransfers(
    address: string,
    opts: { token?: string; direction?: 'in' | 'out'; cursor?: string; perPage?: number } = {},
  ): Promise<CgResult<WalletTransfersResponse>> {
    return cgGet({
      endpoint: 'wallet-token-transfers',
      path: buildPath('/onchain/networks/{network}/wallets/{address}/transfers', { network: NETWORK, address }),
      query: {
        token: opts.token,
        direction: opts.direction,
        cursor: opts.cursor,
        per_page: opts.perPage ?? 50,
      },
      ttlMs: TTL.WALLET,
    });
  },

  // ---- B. Token Intelligence -------------------------------------------------
  getTokenInfo(tokenAddress: string): Promise<CgResult<TokenInfoResponse>> {
    return cgGet({
      endpoint: 'token-info-contract-address',
      path: buildPath('/onchain/networks/{network}/tokens/{address}/info', {
        network: NETWORK,
        address: tokenAddress,
      }),
      ttlMs: TTL.TOKEN_INFO,
    });
  },

  getTokenData(
    tokenAddress: string,
    opts: { includeTopPools?: boolean; includeComposition?: boolean } = {},
  ): Promise<CgResult<TokenDataResponse>> {
    return cgGet({
      endpoint: 'token-data-contract-address',
      path: buildPath('/onchain/networks/{network}/tokens/{address}', {
        network: NETWORK,
        address: tokenAddress,
      }),
      query: {
        include: (opts.includeTopPools ?? true) ? 'top_pools' : undefined,
        include_composition: opts.includeComposition ?? true,
      },
      ttlMs: TTL.TOKEN,
    });
  },

  /**
   * Batched multi-token lookup with pool composition (`include=top_pools&include_composition=true`).
   * Automatically chunks into groups of 30 addresses (GeckoTerminal multi-endpoint limit).
   */
  async getMultiTokensWithPools(addresses: string[]): Promise<{
    tokens: MultiTokensDataResponse['data'];
    included: NonNullable<MultiTokensDataResponse['included']>;
    fetchedAt: string;
  }> {
    const unique = [...new Set(addresses.filter(Boolean))];
    if (unique.length === 0) return { tokens: [], included: [], fetchedAt: new Date().toISOString() };

    const chunks: string[][] = [];
    for (let i = 0; i < unique.length; i += 30) chunks.push(unique.slice(i, i + 30));

    const results = await Promise.allSettled(
      chunks.map((chunk) =>
        cgGet<MultiTokensDataResponse>({
          endpoint: 'tokens-data-contract-addresses',
          path: buildPath('/onchain/networks/{network}/tokens/multi/{addresses}', {
            network: NETWORK,
            addresses: chunk.join(','),
          }),
          query: { include: 'top_pools', include_composition: true },
          ttlMs: TTL.TOKEN,
        }),
      ),
    );

    const tokens: MultiTokensDataResponse['data'] = [];
    const included: NonNullable<MultiTokensDataResponse['included']> = [];
    let fetchedAt = new Date().toISOString();

    for (const r of results) {
      if (r.status === 'fulfilled') {
        tokens.push(...(r.value.data.data ?? []));
        if (r.value.data.included) included.push(...r.value.data.included);
        fetchedAt = r.value.fetchedAt;
      }
    }
    return { tokens, included, fetchedAt };
  },

  async getSimpleTokenPrices(addresses: string[]): Promise<CgResult<OnchainSimplePriceResponse>> {
    const unique = [...new Set(addresses.filter(Boolean))].slice(0, 30);
    return cgGet({
      endpoint: 'onchain-simple-price',
      path: buildPath('/onchain/simple/networks/{network}/token_price/{addresses}', {
        network: NETWORK,
        addresses: unique.join(','),
      }),
      query: {
        include_market_cap: true,
        mcap_fdv_fallback: true,
        include_24hr_vol: true,
        include_24hr_price_change: true,
        include_total_reserve_in_usd: true,
      },
      ttlMs: TTL.FAST_PRICE,
    });
  },

  // ---- C. Liquidity & Pool Intelligence -------------------------------------
  getTopPoolsByToken(
    tokenAddress: string,
    opts: { page?: number; sort?: 'h24_volume_usd_liquidity_desc' | 'h24_tx_count_desc' | 'h24_volume_usd_desc' } = {},
  ): Promise<CgResult<PoolsListResponse>> {
    return cgGet({
      endpoint: 'top-pools-contract-address',
      path: buildPath('/onchain/networks/{network}/tokens/{token_address}/pools', {
        network: NETWORK,
        token_address: tokenAddress,
      }),
      query: {
        include: 'base_token,quote_token,dex',
        page: opts.page ?? 1,
        sort: opts.sort ?? 'h24_volume_usd_liquidity_desc',
      },
      ttlMs: TTL.POOL,
    });
  },

  getPoolDetail(poolAddress: string): Promise<CgResult<SinglePoolResponse>> {
    return cgGet({
      endpoint: 'pool-address',
      path: buildPath('/onchain/networks/{network}/pools/{address}', {
        network: NETWORK,
        address: poolAddress,
      }),
      query: {
        include: 'base_token,quote_token,dex',
        include_volume_breakdown: true,
        include_composition: true,
      },
      ttlMs: TTL.POOL,
    });
  },

  getPoolLiquidityEvents(
    poolAddress: string,
    opts: { kind?: 'add' | 'remove'; perPage?: number; cursor?: string } = {},
  ): Promise<CgResult<PoolLiquidityEventsResponse>> {
    return cgGet({
      endpoint: 'pool-liquidity-events-contract-address',
      path: buildPath('/onchain/networks/{network}/pools/{pool_address}/liquidity_events', {
        network: NETWORK,
        pool_address: poolAddress,
      }),
      query: {
        kind: opts.kind,
        per_page: opts.perPage ?? 25,
        cursor: opts.cursor,
      },
      ttlMs: TTL.POOL,
    });
  },

  getTokenOhlcv(
    tokenAddress: string,
    timeframe: 'day' | 'hour' | 'minute' = 'hour',
    opts: { aggregate?: string; limit?: number } = {},
  ): Promise<CgResult<OhlcvResponse>> {
    return cgGet({
      endpoint: 'token-ohlcv-token-address',
      path: buildPath('/onchain/networks/{network}/tokens/{token_address}/ohlcv/{timeframe}', {
        network: NETWORK,
        token_address: tokenAddress,
        timeframe,
      }),
      query: {
        aggregate: opts.aggregate ?? '1',
        limit: opts.limit ?? 72,
        currency: 'usd',
      },
      ttlMs: TTL.TOKEN,
    });
  },

  // ---- D. Holder & Trader Intelligence --------------------------------------
  getTopTokenHolders(tokenAddress: string, holders = 20): Promise<CgResult<TopTokenHoldersResponse>> {
    return cgGet({
      endpoint: 'top-token-holders-token-address',
      path: buildPath('/onchain/networks/{network}/tokens/{address}/top_holders', {
        network: NETWORK,
        address: tokenAddress,
      }),
      query: {
        holders: String(holders),
        include_pnl_details: true,
      },
      ttlMs: TTL.HOLDERS,
    });
  },

  getTokenHoldersChart(tokenAddress: string, days: '7' | '30' | 'max' = '30'): Promise<CgResult<TokenHoldersChartResponse>> {
    return cgGet({
      endpoint: 'token-holders-chart-token-address',
      path: buildPath('/onchain/networks/{network}/tokens/{token_address}/holders_chart', {
        network: NETWORK,
        token_address: tokenAddress,
      }),
      query: { days },
      ttlMs: TTL.HOLDERS,
    });
  },

  getTopTokenTraders(
    tokenAddress: string,
    opts: { traders?: number; sort?: 'realized_pnl_usd_desc' | 'unrealized_pnl_usd_desc' | 'total_buy_usd_desc' } = {},
  ): Promise<CgResult<TopTokenTradersResponse>> {
    return cgGet({
      endpoint: 'top-token-traders-token-address',
      path: buildPath('/onchain/networks/{network_id}/tokens/{token_address}/top_traders', {
        network_id: NETWORK,
        token_address: tokenAddress,
      }),
      query: {
        traders: String(opts.traders ?? 15),
        sort: opts.sort ?? 'realized_pnl_usd_desc',
        include_address_label: true,
      },
      ttlMs: TTL.HOLDERS,
    });
  },

  // ---- E. Market Discovery (Solana-scoped) ----------------------------------
  getTrendingPools(duration: '5m' | '1h' | '6h' | '24h' = '24h', page = 1): Promise<CgResult<PoolsListResponse>> {
    return cgGet({
      endpoint: 'trending-pools-network',
      path: buildPath('/onchain/networks/{network}/trending_pools', { network: NETWORK }),
      query: {
        include: 'base_token,quote_token,dex',
        duration,
        page,
      },
      ttlMs: TTL.DISCOVERY,
    });
  },

  getPoolsMegafilter(filters: {
    sort?: string;
    reserveUsdMin?: number;
    h24VolumeUsdMin?: number;
    checks?: string;
    page?: number;
  } = {}): Promise<CgResult<PoolsListResponse>> {
    return cgGet({
      endpoint: 'pools-megafilter',
      path: '/onchain/pools/megafilter',
      query: {
        networks: NETWORK,
        include: 'base_token,quote_token,dex',
        sort: filters.sort ?? 'h6_trending',
        reserve_in_usd_min: filters.reserveUsdMin,
        h24_volume_usd_min: filters.h24VolumeUsdMin,
        checks: filters.checks,
        page: filters.page ?? 1,
      },
      ttlMs: TTL.DISCOVERY,
    });
  },

  getCoinsMegafilter(filters: {
    category?: string;
    assetPlatformId?: string;
    order?: string;
    page?: number;
  } = {}): Promise<CgResult<CoinMegafilterItem[]>> {
    return cgGet({
      endpoint: 'coins-megafilter',
      path: '/coins/megafilter',
      query: {
        vs_currency: 'usd',
        category: filters.category,
        asset_platform_id: filters.assetPlatformId,
        order: filters.order ?? 'market_cap_desc',
        price_change_percentage: '1h,24h,7d',
        page: filters.page ?? 1,
      },
      ttlMs: TTL.DISCOVERY,
    });
  },

  getCoinsCategoriesList(): Promise<CgResult<Array<{ category_id: string; name: string }>>> {
    return cgGet({
      endpoint: 'coins-categories-list',
      path: '/coins/categories/list',
      ttlMs: TTL.STATIC_LIST,
    });
  },

  searchPools(query: string): Promise<CgResult<PoolsListResponse>> {
    return cgGet({
      endpoint: 'search-pools',
      path: '/onchain/search/pools',
      query: { query, network: NETWORK, include: 'base_token,quote_token,dex', page: 1 },
      ttlMs: TTL.DISCOVERY,
    });
  },

  // ---- F. Real-World Asset (RWA) Intelligence -------------------------------
  getRwaList(assetType?: 'stock' | 'commodity' | 'etf'): Promise<CgResult<Array<{ id: string; symbol: string; name: string; asset_type: string }>>> {
    return cgGet({
      endpoint: 'rwas-list',
      path: '/rwas/list',
      query: { asset_type: assetType },
      ttlMs: TTL.STATIC_LIST,
    });
  },

  getRwaMarkets(opts: {
    assetType?: 'stock' | 'commodity' | 'etf';
    issuer?: string;
    order?: 'market_cap_desc' | 'volume_desc' | 'market_cap_asc' | 'volume_asc';
    perPage?: number;
    page?: number;
    sparkline?: boolean;
  } = {}): Promise<CgResult<RwaMarketItem[]>> {
    const query: Record<string, QueryValue> = {
      asset_type: opts.assetType,
      issuer: opts.issuer,
      order: opts.order ?? 'market_cap_desc',
      per_page: opts.perPage ?? 100,
      page: opts.page ?? 1,
      sparkline: opts.sparkline ?? true,
      price_change_percentage: '1h,24h,7d,30d',
    };
    return cgGet({
      endpoint: 'rwas-markets',
      path: '/rwas/markets',
      query,
      ttlMs: TTL.RWA,
    });
  },

  getRwaById(id: string): Promise<CgResult<RwaDetailResponse>> {
    return cgGet({
      endpoint: 'rwas-id',
      path: buildPath('/rwas/{id}', { id }),
      query: {
        tokens: true,
        tokenized_market_data: true,
        sparkline: true,
      },
      ttlMs: TTL.RWA,
    });
  },

  getRwaTickers(id: string, page = 1): Promise<CgResult<RwaTickersResponse>> {
    return cgGet({
      endpoint: 'rwas-id-tickers',
      path: buildPath('/rwas/{id}/tickers', { id }),
      query: {
        page,
        order: 'volume_desc',
        depth: true,
        dex_pair_format: 'symbol',
      },
      ttlMs: TTL.RWA,
    });
  },

  getRwaMarketChart(id: string, days = '30'): Promise<CgResult<RwaMarketChartResponse>> {
    return cgGet({
      endpoint: 'rwas-id-market-chart',
      path: buildPath('/rwas/{id}/market_chart', { id }),
      query: { days },
      ttlMs: TTL.RWA,
    });
  },

  getRwaIssuersList(): Promise<CgResult<RwaIssuerSummary[]>> {
    return cgGet({
      endpoint: 'rwas-issuers-list',
      path: '/rwas/issuers/list',
      ttlMs: TTL.STATIC_LIST,
    });
  },

  getRwaIssuerById(id: string): Promise<CgResult<RwaIssuerDetailResponse>> {
    return cgGet({
      endpoint: 'rwas-issuers-id',
      path: buildPath('/rwas/issuers/{id}', { id }),
      ttlMs: TTL.RWA,
    });
  },

  // ---- G. Market Narratives & Global Mood -----------------------------------
  getNews(opts: { coinId?: string; page?: number; perPage?: number } = {}): Promise<CgResult<NewsItem[]>> {
    return cgGet({
      endpoint: 'news',
      path: '/news',
      query: {
        coin_id: opts.coinId,
        language: 'en',
        type: 'news',
        page: opts.page ?? 1,
        per_page: opts.perPage ?? 12,
      },
      ttlMs: TTL.NARRATIVE,
    });
  },

  getInsights(opts: { coinId?: string; page?: number; perPage?: number } = {}): Promise<CgResult<InsightItem[]>> {
    return cgGet({
      endpoint: 'insights',
      path: '/insights',
      query: {
        coin_id: opts.coinId,
        page: opts.page ?? 1,
        per_page: opts.perPage ?? 10,
      },
      ttlMs: TTL.NARRATIVE,
    });
  },

  getGlobalMarket(): Promise<CgResult<GlobalMarketResponse>> {
    return cgGet({
      endpoint: 'crypto-global',
      path: '/global',
      ttlMs: TTL.GLOBAL,
    });
  },

  getFearAndGreedChart(days: '7' | '30' | '90' | '365' = '30'): Promise<CgResult<FearAndGreedChartResponse>> {
    return cgGet({
      endpoint: 'global-fear-and-greed-chart',
      path: '/global/fear_and_greed_chart',
      query: { days },
      ttlMs: TTL.GLOBAL,
    });
  },
};
