/**
 * Verified TypeScript definitions for CoinGecko Pro API v3 & Onchain (GeckoTerminal) endpoints.
 * Numeric fields in Onchain JSON:API responses arrive as decimal strings and may be null.
 */

export interface TimeframeMetricsString {
  m5?: string | null;
  m15?: string | null;
  m30?: string | null;
  h1?: string | null;
  h6?: string | null;
  h24?: string | null;
}

export interface TimeframeTxBreakdown {
  buys: number;
  sells: number;
  buyers: number;
  sellers: number;
}

export interface WalletBalanceItem {
  network: string;
  address: string;
  token_type: string;
  /** Null for many long-tail tokens with no indexed metadata. */
  name: string | null;
  symbol: string | null;
  decimals: number;
  coingecko_coin_id: string | null;
  balance_raw: string;
  balance: string | null;
  price_usd: string | null;
  value_usd: string | null;
  h24_price_change_percentage: string | null;
  total_reserve_in_usd: string | null;
}

export interface WalletBalancesResponse {
  data: {
    id: string;
    type: string;
    attributes: {
      wallet_address: string;
      total_value_usd: string;
      total_holdings: number;
      networks: Array<{
        network: string;
        value_usd: string;
        holdings: number;
        last_updated_at: string;
      }>;
      balances: WalletBalanceItem[];
    };
  };
}

export interface WalletPnlTokenStat {
  network: string;
  address: string;
  name: string;
  symbol: string;
  decimals: number;
  realized_pnl_usd: string | null;
  unrealized_pnl_usd: string | null;
  average_buy_price_usd: string | null;
  average_sell_price_usd: string | null;
  total_buy_count: number;
  total_sell_count: number;
  total_buy_token_amount: string | null;
  total_sell_token_amount: string | null;
  total_buy_usd: string | null;
  total_sell_usd: string | null;
}

export interface WalletPnlResponse {
  data: {
    id: string;
    type: string;
    attributes: {
      wallet_address: string;
      total_realized_pnl_usd: string | null;
      total_unrealized_pnl_usd: string | null;
      total_tokens: number;
      networks: Array<{
        network: string;
        realized_pnl_usd: string | null;
        unrealized_pnl_usd: string | null;
        tokens: number;
      }>;
      token_stats: WalletPnlTokenStat[];
    };
  };
}

export interface WalletTradeItem {
  id: string;
  type: string;
  attributes: {
    pool_address: string;
    pool_dex: string;
    block_number: number;
    block_timestamp: string;
    tx_hash: string;
    tx_from_address: string;
    kind: 'buy' | 'sell' | string;
    from_token_address: string;
    to_token_address: string;
    from_token_amount: string;
    to_token_amount: string;
    price_from_in_usd: string | null;
    price_to_in_usd: string | null;
    volume_in_usd: string | null;
    is_anomalous?: boolean;
  };
}

export interface WalletTradesResponse {
  data: WalletTradeItem[];
  meta?: { next_cursor?: string | null };
}

export interface WalletTransferItem {
  id: string;
  type: string;
  attributes: {
    block_number: number;
    tx_hash: string;
    direction: 'in' | 'out' | string;
    token_address: string;
    amount_raw: string;
    amount: string | null;
    block_timestamp: string;
    from_address: string;
    to_address: string;
    name: string | null;
    symbol: string | null;
    decimals: number | null;
  };
}

export interface WalletTransfersResponse {
  data: WalletTransferItem[];
  meta?: { next_cursor?: string | null };
}

export interface OnchainPoolAttributes {
  address: string;
  name: string;
  pool_name?: string;
  pool_fee_percentage?: string | null;
  pool_created_at: string | null;
  base_token_price_usd: string | null;
  quote_token_price_usd: string | null;
  base_token_balance?: string | null;
  base_token_liquidity_usd?: string | null;
  quote_token_balance?: string | null;
  quote_token_liquidity_usd?: string | null;
  fdv_usd: string | null;
  market_cap_usd: string | null;
  reserve_in_usd: string | null;
  locked_liquidity_percentage?: string | null;
  price_change_percentage?: TimeframeMetricsString;
  volume_usd?: TimeframeMetricsString;
  buy_volume_usd?: TimeframeMetricsString;
  sell_volume_usd?: TimeframeMetricsString;
  net_buy_volume_usd?: TimeframeMetricsString;
  transactions?: {
    m5?: TimeframeTxBreakdown;
    m15?: TimeframeTxBreakdown;
    m30?: TimeframeTxBreakdown;
    h1?: TimeframeTxBreakdown;
    h6?: TimeframeTxBreakdown;
    h24?: TimeframeTxBreakdown;
  };
  launchpad_details?: {
    graduation_percentage?: number | null;
    completed?: boolean | null;
    completed_at?: string | null;
    migrated_destination_pool_address?: string | null;
  } | null;
}

export interface OnchainPoolResource {
  id: string;
  type: 'pool' | string;
  attributes: OnchainPoolAttributes;
  relationships?: {
    base_token?: { data?: { id: string; type: string } };
    quote_token?: { data?: { id: string; type: string } };
    dex?: { data?: { id: string; type: string } };
    network?: { data?: { id: string; type: string } };
  };
}

export interface IncludedResource {
  id: string;
  type: string;
  attributes: Record<string, unknown>;
  relationships?: Record<string, unknown>;
}

export interface OnchainTokenAttributes {
  address: string;
  name: string;
  symbol: string;
  decimals: number;
  image_url: string | null;
  coingecko_coin_id: string | null;
  total_supply: string | null;
  normalized_total_supply?: string | null;
  price_usd: string | null;
  fdv_usd: string | null;
  total_reserve_in_usd: string | null;
  volume_usd?: { h24?: string | null };
  market_cap_usd: string | null;
  last_trade_timestamp?: string | number | null;
}

export interface TokenDataResponse {
  data: {
    id: string;
    type: string;
    attributes: OnchainTokenAttributes;
    relationships?: {
      top_pools?: { data?: Array<{ id: string; type: string }> };
    };
  };
  included?: IncludedResource[];
}

export interface MultiTokensDataResponse {
  data: Array<{
    id: string;
    type: string;
    attributes: OnchainTokenAttributes;
    relationships?: {
      top_pools?: { data?: Array<{ id: string; type: string }> };
    };
  }>;
  included?: IncludedResource[];
}

export interface TokenInfoResponse {
  data: {
    id: string;
    type: string;
    attributes: {
      address: string;
      name: string;
      symbol: string;
      decimals: number;
      image_url: string | null;
      coingecko_coin_id: string | null;
      websites?: string[];
      discord_url?: string | null;
      telegram_handle?: string | null;
      twitter_handle?: string | null;
      description?: string | null;
      gt_score?: number | null;
      gt_score_details?: {
        pool?: number | null;
        transaction?: number | null;
        creation?: number | null;
        info?: number | null;
        holders?: number | null;
      } | null;
      gt_verified?: boolean | null;
      categories?: string[];
      holders?: {
        count?: number | null;
        distribution_percentage?: {
          top_10?: string | null;
          '11_20'?: string | null;
          '21_40'?: string | null;
          rest?: string | null;
        } | null;
        last_updated?: string | null;
      } | null;
      mint_authority?: string | boolean | null;
      freeze_authority?: string | boolean | null;
      is_honeypot?: string | boolean | null;
      developer_address?: string | null;
      developer_holding_percentage?: string | null;
      launchpad_details?: {
        graduation_percentage?: number | null;
        completed?: boolean | null;
        completed_at?: string | null;
        migrated_destination_pool_address?: string | null;
      } | null;
    };
  };
}

export interface PoolsListResponse {
  data: OnchainPoolResource[];
  included?: IncludedResource[];
}

export interface SinglePoolResponse {
  data: OnchainPoolResource;
  included?: IncludedResource[];
}

export interface PoolLiquidityEventItem {
  id: string;
  type: string;
  attributes: {
    block_number: number;
    tx_hash: string;
    tx_from_address: string;
    block_timestamp: string;
    kind: 'add' | 'remove' | string;
    base_token_address: string;
    base_token_amount: string | null;
    quote_token_address: string;
    quote_token_amount: string | null;
    base_token_price_in_usd: string | null;
    quote_token_price_in_usd: string | null;
    volume_in_usd: string | null;
  };
}

export interface PoolLiquidityEventsResponse {
  data: PoolLiquidityEventItem[];
  meta?: { next_cursor?: string | null };
}

export interface TopTokenHoldersResponse {
  data: {
    id: string;
    type: string;
    attributes: {
      last_updated_at?: string | null;
      holders: Array<{
        rank: number;
        address: string;
        label: string | null;
        amount: string;
        percentage: string | null;
        value: string | null;
        average_buy_price_usd?: string | null;
        total_buy_count?: number | null;
        total_sell_count?: number | null;
        unrealized_pnl_usd?: string | null;
        unrealized_pnl_percentage?: string | null;
        realized_pnl_usd?: string | null;
        realized_pnl_percentage?: string | null;
        explorer_url?: string | null;
      }>;
    };
  };
}

export interface TokenHoldersChartResponse {
  data: {
    id: string;
    type: string;
    attributes: {
      token_holders_list: Array<[string, number]>;
    };
  };
}

export interface TopTokenTradersResponse {
  data: {
    id: string;
    type: string;
    attributes: {
      traders: Array<{
        address: string;
        name: string | null;
        label: string | null;
        type: string | null;
        realized_pnl_usd: string | null;
        unrealized_pnl_usd: string | null;
        token_balance: string | null;
        average_buy_price_usd: string | null;
        average_sell_price_usd: string | null;
        total_buy_count: number | null;
        total_sell_count: number | null;
        total_buy_token_amount: string | null;
        total_sell_token_amount: string | null;
        total_buy_usd: string | null;
        total_sell_usd: string | null;
        explorer_url?: string | null;
      }>;
    };
  };
}

export interface OhlcvResponse {
  data: {
    id: string;
    type: string;
    attributes: {
      ohlcv_list: Array<[number, number, number, number, number, number]>;
    };
  };
  meta?: Record<string, unknown>;
}

export interface OnchainSimplePriceResponse {
  data: {
    id: string;
    type: string;
    attributes: {
      token_prices: Record<string, string | null>;
      market_cap_usd?: Record<string, string | null>;
      h24_volume_usd?: Record<string, string | null>;
      h24_price_change_percentage?: Record<string, string | null>;
      total_reserve_in_usd?: Record<string, string | null>;
      last_trade_timestamp?: Record<string, string | number | null>;
    };
  };
}

export interface RwaMarketItem {
  id: string;
  symbol: string;
  name: string;
  asset_type: 'stock' | 'commodity' | 'etf' | string;
  image?: string | { thumb?: string; small?: string; large?: string } | null;
  tokenized_market_data?: {
    current_price: number | null;
    market_cap: number | null;
    total_volume: number | null;
    high_24h: number | null;
    low_24h: number | null;
    price_change_24h: number | null;
    price_change_percentage_24h: number | null;
    market_cap_change_24h?: number | null;
    market_cap_change_percentage_24h?: number | null;
    last_updated?: string | null;
    sparkline_in_7d?: { price?: number[] } | null;
    price_change_percentage_7d_in_currency?: number | null;
    price_change_percentage_30d_in_currency?: number | null;
  } | null;
}

export interface RwaDetailResponse {
  id: string;
  symbol: string;
  name: string;
  asset_type: string;
  image?: { thumb?: string; small?: string; large?: string } | null;
  web_slug?: string | null;
  tokens?: Array<{
    id: string;
    symbol: string;
    name: string;
    platforms?: Record<string, string>;
    issuer_details?: { id: string; name: string } | null;
  }>;
  tokenized_market_data?: RwaMarketItem['tokenized_market_data'];
  last_updated?: string | null;
}

export interface RwaTickersResponse {
  name: string;
  tickers: Array<{
    base: string;
    target: string;
    market: { name: string; identifier: string; logo?: string | null };
    last: number | null;
    volume: number | null;
    cost_to_move_up_usd?: number | null;
    cost_to_move_down_usd?: number | null;
    converted_last?: { usd?: number | null };
    converted_volume?: { usd?: number | null };
    bid_ask_spread_percentage?: number | null;
    last_traded_at?: string | null;
    is_anomaly?: boolean;
    is_stale?: boolean;
    trade_url?: string | null;
    coin_id?: string | null;
    coin_mcap_usd?: number | null;
  }>;
}

export interface RwaMarketChartResponse {
  tokenized_prices: Array<[number, number]>;
  tokenized_market_caps: Array<[number, number]>;
  tokenized_total_volumes: Array<[number, number]>;
}

export interface RwaIssuerSummary {
  id: string;
  name: string;
}

export interface RwaIssuerDetailResponse {
  id: string;
  name: string;
  market_cap: number | null;
  market_cap_change_24h: number | null;
  volume_24h: number | null;
  image?: { thumb?: string; small?: string; large?: string } | null;
  tokens?: Array<{
    id: string;
    symbol: string;
    name: string;
    platforms?: Record<string, string>;
  }>;
  updated_at?: string | null;
}

export interface CoinMegafilterItem {
  id: string;
  symbol: string;
  name: string;
  image: string | null;
  current_price: number | null;
  market_cap: number | null;
  market_cap_rank: number | null;
  fully_diluted_valuation: number | null;
  total_volume: number | null;
  high_24h: number | null;
  low_24h: number | null;
  price_change_24h: number | null;
  price_change_percentage_24h: number | null;
  last_updated: string | null;
}

export interface NewsItem {
  title: string;
  url: string;
  image?: string | null;
  author?: string | null;
  posted_at: string;
  type?: string;
  source_name?: string | null;
  related_coin_ids?: string[];
}

export interface InsightItem {
  title: string;
  description: string;
  related_coin_ids?: string[];
  posted_at: string;
}

export interface GlobalMarketResponse {
  data: {
    active_cryptocurrencies: number;
    markets: number;
    total_market_cap: Record<string, number>;
    total_volume: Record<string, number>;
    market_cap_percentage: Record<string, number>;
    market_cap_change_percentage_24h_usd: number;
    volume_change_percentage_24h_usd?: number;
    updated_at: number;
    fear_and_greed_index?: {
      value: number;
      sentiment: string;
    } | null;
  };
}

export interface FearAndGreedChartResponse {
  fear_and_greed: Array<[number, number, string]>;
}

export interface ApiUsageResponse {
  plan: string;
  rate_limit_request_per_minute: number;
  monthly_call_credit: number;
  current_total_monthly_calls: number;
  current_remaining_monthly_calls: number;
}

/** Safe decimal-string to finite number helper (returns null when missing or non-numeric). */
export function toNum(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}
