import { coingeckoService } from './coingecko/client.js';
import type { CoinMegafilterItem, RwaIssuerSummary, RwaMarketItem } from './coingecko/types.js';

/**
 * LONG TAIL — Real-World Asset (RWA) Intelligence Service
 *
 * Covers:
 *  - Tokenized Stocks (`/rwas/markets?asset_type=stock`)
 *  - Tokenized Commodities (`/rwas/markets?asset_type=commodity`)
 *  - Tokenized ETFs (`/rwas/markets?asset_type=etf`)
 *  - Tokenized Pre-IPO Equity (discovered dynamically via CoinGecko `/coins/categories/list`
 *    + `/coins/megafilter` and `/rwas/issuers/list`, since `/rwas/markets` `asset_type`
 *    enum only defines `stock | commodity | etf`).
 */

export const RWA_MANDATORY_DISCLOSURE =
  'CoinGecko RWA metrics represent the aggregated on-chain tokenized market across blockchain issuers. Displayed prices are NOT official spot quotes of underlying traditional equities, commodities, ETFs, or private shares. LONG TAIL does not integrate with brokerages and holding an on-chain RWA token does not necessarily confer legal ownership of the underlying off-chain asset.';

export interface NormalizedRwaAsset {
  id: string;
  symbol: string;
  name: string;
  category: 'stock' | 'commodity' | 'etf' | 'pre_ipo';
  sourceEndpoint: string;
  imageUrl: string | null;
  priceUsd: number | null;
  marketCapUsd: number | null;
  volume24hUsd: number | null;
  priceChange24hPct: number | null;
  priceChange7dPct: number | null;
  sparkline7d: number[];
  lastUpdated: string | null;
  isCoinFallback?: boolean;
}

export interface RwaOverviewPayload {
  fetchedAt: string;
  disclosure: string;
  issuers: RwaIssuerSummary[];
  stocks: NormalizedRwaAsset[];
  commodities: NormalizedRwaAsset[];
  etfs: NormalizedRwaAsset[];
  preIpo: {
    assets: NormalizedRwaAsset[];
    resolvedSource: string;
    note: string;
  };
}

function mapRwaMarketItem(item: RwaMarketItem, category: 'stock' | 'commodity' | 'etf'): NormalizedRwaAsset {
  const md = item.tokenized_market_data;
  const img =
    typeof item.image === 'string'
      ? item.image
      : item.image?.large ?? item.image?.small ?? item.image?.thumb ?? null;
  return {
    id: item.id,
    symbol: item.symbol.toUpperCase(),
    name: item.name,
    category,
    sourceEndpoint: `/rwas/markets?asset_type=${category}`,
    imageUrl: img,
    priceUsd: md?.current_price ?? null,
    marketCapUsd: md?.market_cap ?? null,
    volume24hUsd: md?.total_volume ?? null,
    priceChange24hPct: md?.price_change_percentage_24h ?? null,
    priceChange7dPct: md?.price_change_percentage_7d_in_currency ?? null,
    sparkline7d: md?.sparkline_in_7d?.price ?? [],
    lastUpdated: md?.last_updated ?? null,
  };
}

function mapCoinToPreIpo(c: CoinMegafilterItem, categoryId: string): NormalizedRwaAsset {
  return {
    id: c.id,
    symbol: c.symbol.toUpperCase(),
    name: c.name,
    category: 'pre_ipo',
    sourceEndpoint: `/coins/megafilter?category=${categoryId}`,
    imageUrl: c.image,
    priceUsd: c.current_price,
    marketCapUsd: c.market_cap ?? c.fully_diluted_valuation,
    volume24hUsd: c.total_volume,
    priceChange24hPct: c.price_change_percentage_24h,
    priceChange7dPct: null,
    sparkline7d: [],
    lastUpdated: c.last_updated,
    isCoinFallback: true,
  };
}

export async function getRwaOverview(): Promise<RwaOverviewPayload> {
  const [stocksRes, commoditiesRes, etfsRes, issuersSettled, categoriesSettled] = await Promise.all([
    coingeckoService.getRwaMarkets({ assetType: 'stock', perPage: 60, sparkline: true }),
    coingeckoService.getRwaMarkets({ assetType: 'commodity', perPage: 40, sparkline: true }),
    coingeckoService.getRwaMarkets({ assetType: 'etf', perPage: 40, sparkline: true }),
    coingeckoService.getRwaIssuersList().catch(() => null),
    coingeckoService.getCoinsCategoriesList().catch(() => null),
  ]);

  const issuers = issuersSettled?.data ?? [];

  // Resolve Tokenized Pre-IPO assets via CoinGecko's category taxonomy & pre-IPO issuers
  let preIpoAssets: NormalizedRwaAsset[] = [];
  let preIpoSource = 'unavailable';
  let preIpoNote =
    'CoinGecko `/rwas/markets` filters `asset_type` by `stock | commodity | etf`; Pre-IPO tokenized equity proxies are queried via CoinGecko category & issuer endpoints.';

  // 1. Check categories list for `pre-ipo` / `prestocks`
  const categories = categoriesSettled?.data ?? [];
  const preIpoCat = categories.find((c) =>
    /pre[-_\s]?ipo|prestocks/i.test(`${c.category_id} ${c.name}`),
  );

  if (preIpoCat) {
    const mega = await coingeckoService
      .getCoinsMegafilter({ category: preIpoCat.category_id, order: 'volume_desc' })
      .catch(() => null);
    if (mega && mega.data.length > 0) {
      preIpoAssets = mega.data.map((c) => mapCoinToPreIpo(c, preIpoCat.category_id));
      preIpoSource = `/coins/megafilter?category=${preIpoCat.category_id}`;
      preIpoNote = `Retrieved from CoinGecko category "${preIpoCat.name}" (${preIpoCat.category_id}). Tokenized pre-IPO instruments represent synthetic/SPV on-chain proxies, not direct private company shares.`;
    }
  }

  // 2. Also check RWA issuers list for PreStocks / pre-IPO issuer if category returned empty
  if (preIpoAssets.length === 0) {
    const preIssuer = issuers.find((i) => /prestock|pre[-_\s]?ipo|republic|opening[-_\s]?bell/i.test(`${i.id} ${i.name}`));
    if (preIssuer) {
      const byIssuer = await coingeckoService.getRwaMarkets({ issuer: preIssuer.id, perPage: 50 }).catch(() => null);
      if (byIssuer && byIssuer.data.length > 0) {
        preIpoAssets = byIssuer.data.map((item) => ({
          ...mapRwaMarketItem(item, 'stock'),
          category: 'pre_ipo',
          sourceEndpoint: `/rwas/markets?issuer=${preIssuer.id}`,
        }));
        preIpoSource = `/rwas/markets?issuer=${preIssuer.id}`;
        preIpoNote = `Retrieved from CoinGecko RWA issuer "${preIssuer.name}" (${preIssuer.id}).`;
      }
    }
  }

  if (preIpoAssets.length === 0) {
    preIpoNote =
      'No tokenized Pre-IPO category or issuer entries were returned by CoinGecko for this request window. Note that `/rwas/markets` restricts `asset_type` to `stock`, `commodity`, and `etf`.';
  }

  return {
    fetchedAt: stocksRes.fetchedAt,
    disclosure: RWA_MANDATORY_DISCLOSURE,
    issuers,
    stocks: stocksRes.data.map((i) => mapRwaMarketItem(i, 'stock')),
    commodities: commoditiesRes.data.map((i) => mapRwaMarketItem(i, 'commodity')),
    etfs: etfsRes.data.map((i) => mapRwaMarketItem(i, 'etf')),
    preIpo: {
      assets: preIpoAssets,
      resolvedSource: preIpoSource,
      note: preIpoNote,
    },
  };
}

export async function getRwaAssetDetail(rwaId: string, days = '30') {
  // Safe days param — never pass Enterprise-only `interval=5m`
  const safeDays = ['1', '7', '14', '30', '90', '180', '365', 'max'].includes(days) ? days : '30';

  const [detailRes, tickersSettled, chartSettled] = await Promise.all([
    coingeckoService.getRwaById(rwaId),
    coingeckoService.getRwaTickers(rwaId, 1).catch(() => null),
    coingeckoService.getRwaMarketChart(rwaId, safeDays).catch(() => null),
  ]);

  const d = detailRes.data;
  const chart = chartSettled?.data;

  return {
    fetchedAt: detailRes.fetchedAt,
    disclosure: RWA_MANDATORY_DISCLOSURE,
    asset: {
      id: d.id,
      symbol: d.symbol.toUpperCase(),
      name: d.name,
      assetType: d.asset_type,
      imageUrl: d.image?.large ?? d.image?.small ?? d.image?.thumb ?? null,
      marketData: d.tokenized_market_data ?? null,
      tokens: (d.tokens ?? []).map((t) => ({
        coinId: t.id,
        symbol: t.symbol.toUpperCase(),
        name: t.name,
        issuerId: t.issuer_details?.id ?? null,
        issuerName: t.issuer_details?.name ?? null,
        platforms: t.platforms ?? {},
        solanaMint: t.platforms?.solana ?? null,
      })),
      lastUpdated: d.last_updated ?? d.tokenized_market_data?.last_updated ?? null,
    },
    tickers: (tickersSettled?.data?.tickers ?? []).slice(0, 25).map((tk) => ({
      pair: `${tk.base} / ${tk.target}`,
      venue: tk.market.name,
      venueId: tk.market.identifier,
      priceUsd: tk.converted_last?.usd ?? tk.last,
      volume24hUsd: tk.converted_volume?.usd ?? tk.volume,
      spreadPct: tk.bid_ask_spread_percentage ?? null,
      depthPlus2PctUsd: tk.cost_to_move_up_usd ?? null,
      depthMinus2PctUsd: tk.cost_to_move_down_usd ?? null,
      isStale: Boolean(tk.is_stale),
      lastTradedAt: tk.last_traded_at ?? null,
      tradeUrl: tk.trade_url ?? null,
      coinId: tk.coin_id ?? null,
    })),
    chart: {
      days: safeDays,
      points: (chart?.tokenized_prices ?? []).map(([tsMs, price], idx) => ({
        timestamp: new Date(tsMs).toISOString(),
        priceUsd: price,
        marketCapUsd: chart?.tokenized_market_caps?.[idx]?.[1] ?? null,
        volumeUsd: chart?.tokenized_total_volumes?.[idx]?.[1] ?? null,
      })),
    },
  };
}

export async function getRwaIssuerDetail(issuerId: string) {
  const res = await coingeckoService.getRwaIssuerById(issuerId);
  return {
    fetchedAt: res.fetchedAt,
    disclosure: RWA_MANDATORY_DISCLOSURE,
    issuer: res.data,
  };
}
