import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { AlertCircle, ExternalLink } from 'lucide-react';
import { useAppState } from '../context/AppStateContext';
import { api, ApiClientError } from '../lib/api';
import { EmptyState, ErrorBanner, Panel, SetupNotice, Skeleton } from '../components/ui';
import { formatPct, formatTimestamp, formatTokenPrice, formatUsd, shortenAddress } from '../lib/format';

interface RwaRow {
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
  isCoinFallback?: boolean;
}

export function RwaMarketsPage() {
  const { status, refreshStatus } = useAppState();
  const [overview, setOverview] = useState<Record<string, unknown> | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [tab, setTab] = useState<'stock' | 'commodity' | 'etf' | 'pre_ipo' | 'issuers'>('stock');
  const [selectedRwaId, setSelectedRwaId] = useState<string | null>(null);
  const [detail, setDetail] = useState<Record<string, unknown> | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const load = useCallback(async () => {
    if (!status?.coingecko.configured) return;
    setLoading(true);
    setError(null);
    try {
      const res = await api.getRwaOverview();
      setOverview(res);
      const stocks = (res.stocks as RwaRow[]) ?? [];
      if (stocks.length > 0 && !selectedRwaId) {
        setSelectedRwaId(stocks[0]!.id);
      }
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Failed to load CoinGecko RWA markets.');
    } finally {
      setLoading(false);
    }
  }, [status?.coingecko.configured, selectedRwaId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!selectedRwaId || !status?.coingecko.configured) return;
    setDetailLoading(true);
    api
      .getRwaAssetDetail(selectedRwaId, '30')
      .then((d) => setDetail(d))
      .catch(() => setDetail(null))
      .finally(() => setDetailLoading(false));
  }, [selectedRwaId, status?.coingecko.configured]);

  const stocks = ((overview?.stocks as RwaRow[]) ?? []);
  const commodities = ((overview?.commodities as RwaRow[]) ?? []);
  const etfs = ((overview?.etfs as RwaRow[]) ?? []);
  const preIpoObj = (overview?.preIpo as { assets: RwaRow[]; note: string; resolvedSource: string }) ?? {
    assets: [],
    note: '',
    resolvedSource: '',
  };
  const issuers = ((overview?.issuers as Array<{ id: string; name: string }>) ?? []);

  const currentRows =
    tab === 'stock'
      ? stocks
      : tab === 'commodity'
        ? commodities
        : tab === 'etf'
          ? etfs
          : tab === 'pre_ipo'
            ? preIpoObj.assets
            : [];

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-lg font-semibold text-[#EEF2F6]">Real-World Asset (RWA) Markets</h1>
        <p className="text-xs text-[#7A8799] mt-0.5">
          Tokenized equities, commodities, ETFs, and pre-IPO proxies tracked across on-chain issuers via CoinGecko RWA intelligence.
        </p>
      </div>

      {/* Mandatory Honesty Disclosure Banner */}
      <div className="bg-amber-950/20 border border-amber-500/35 rounded-md px-4 py-3 flex items-start gap-3">
        <AlertCircle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
        <p className="text-xs text-amber-100/90 leading-relaxed">
          <strong>On-Chain Tokenized Market Disclosure:</strong> CoinGecko RWA data represents the aggregated on-chain tokenized market across blockchain issuers. It is <strong>not</strong> the official spot quote of an underlying stock, commodity, ETF, or private company share. LONG TAIL provides no brokerage integration and does not imply ownership of underlying traditional securities.
        </p>
      </div>

      {status && !status.coingecko.configured && (
        <SetupNotice
          title="CoinGecko Analyst API Key Required"
          description="Configure COINGECKO_API_KEY in server/.env to query live RWA market caps, issuers, tickers, and tokenized price charts."
          envVars={['COINGECKO_API_KEY']}
          onRetry={() => void refreshStatus()}
        />
      )}

      {error && <ErrorBanner message={error} onRetry={() => void load()} />}
      {loading && <Skeleton className="h-80" />}

      {overview && !loading && (
        <>
          {/* Category Tabs */}
          <div className="flex flex-wrap items-center gap-1.5 border-b border-[#1C232D] pb-2.5">
            {(
              [
                { id: 'stock', label: `Tokenized Stocks (${stocks.length})` },
                { id: 'commodity', label: `Tokenized Commodities (${commodities.length})` },
                { id: 'etf', label: `Tokenized ETFs (${etfs.length})` },
                { id: 'pre_ipo', label: `Tokenized Pre-IPO (${preIpoObj.assets.length})` },
                { id: 'issuers', label: `RWA Issuers (${issuers.length})` },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`px-3 py-1.5 rounded text-xs font-medium cursor-pointer transition-colors ${
                  tab === t.id
                    ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/35'
                    : 'bg-[#0E1217] text-[#94A0B2] border border-[#1C232D] hover:text-[#EEF2F6]'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          {tab === 'pre_ipo' && (
            <div className="text-xs text-[#8C99AB] bg-[#0E1217] border border-[#1C232D] rounded px-3.5 py-2.5">
              {preIpoObj.note}
            </div>
          )}

          {tab === 'issuers' ? (
            <Panel title="Supported RWA Token Issuers" subtitle="CoinGecko /rwas/issuers/list">
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-2.5">
                {issuers.map((iss) => (
                  <div
                    key={iss.id}
                    className="p-3 rounded bg-[#10151D] border border-[#1C232D] flex items-center justify-between text-xs"
                  >
                    <div>
                      <div className="font-semibold text-[#EEF2F6]">{iss.name}</div>
                      <div className="text-[10px] font-mono text-[#6E7B8F]">{iss.id}</div>
                    </div>
                  </div>
                ))}
              </div>
            </Panel>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
              {/* RWA Assets Table */}
              <Panel
                title="Aggregated Tokenized RWA Markets"
                subtitle="Select an asset to inspect issuers, Solana mints & exchange depth"
                className="lg:col-span-7"
                noPadding
              >
                {currentRows.length === 0 ? (
                  <div className="p-6">
                    <EmptyState
                      title="No Tokenized Assets Returned"
                      description="CoinGecko returned 0 active tokenized assets for this RWA filter."
                    />
                  </div>
                ) : (
                  <div className="overflow-x-auto max-h-[560px]">
                    <table className="w-full text-xs text-left font-mono">
                      <thead className="bg-[#0B0E13] text-[10px] uppercase text-[#6E7B8F] border-b border-[#1C232D] sticky top-0">
                        <tr>
                          <th className="px-4 py-2.5">Asset</th>
                          <th className="px-3 py-2.5 text-right">Tokenized Price</th>
                          <th className="px-3 py-2.5 text-right">24h</th>
                          <th className="px-3 py-2.5 text-right">Tokenized Mcap</th>
                          <th className="px-4 py-2.5 text-right">24h Vol</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#161C24]">
                        {currentRows.map((row) => {
                          const selected = row.id === selectedRwaId && !row.isCoinFallback;
                          return (
                            <tr
                              key={row.id}
                              onClick={() => {
                                if (!row.isCoinFallback) setSelectedRwaId(row.id);
                              }}
                              className={`hover:bg-[#131A24] ${!row.isCoinFallback ? 'cursor-pointer' : ''} ${
                                selected ? 'bg-[#141E28]' : ''
                              }`}
                            >
                              <td className="px-4 py-2.5 font-sans">
                                <div className="flex items-center gap-2.5">
                                  {row.imageUrl && (
                                    <img src={row.imageUrl} alt={row.symbol} className="w-6 h-6 rounded-full" />
                                  )}
                                  <div>
                                    <div className="font-semibold text-[#EEF2F6]">{row.name}</div>
                                    <div className="text-[10px] font-mono text-[#6E7B8F]">{row.symbol}</div>
                                  </div>
                                </div>
                              </td>
                              <td className="px-3 py-2.5 text-right text-[#EEF2F6]">
                                {formatTokenPrice(row.priceUsd)}
                              </td>
                              <td
                                className={`px-3 py-2.5 text-right ${
                                  (row.priceChange24hPct ?? 0) >= 0 ? 'text-emerald-400' : 'text-red-400'
                                }`}
                              >
                                {formatPct(row.priceChange24hPct)}
                              </td>
                              <td className="px-3 py-2.5 text-right text-[#B8C4D4]">
                                {formatUsd(row.marketCapUsd, { compact: true })}
                              </td>
                              <td className="px-4 py-2.5 text-right text-[#B8C4D4]">
                                {formatUsd(row.volume24hUsd, { compact: true })}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </Panel>

              {/* RWA Inspector Panel */}
              <Panel
                title="RWA Asset Detail, Issuers & Venues"
                subtitle={selectedRwaId ? `CoinGecko /rwas/${selectedRwaId}` : 'Select an RWA row'}
                className="lg:col-span-5"
              >
                {detailLoading && <Skeleton className="h-64" />}
                {!detailLoading && detail && (() => {
                  const asset = detail.asset as {
                    id: string;
                    name: string;
                    symbol: string;
                    assetType: string;
                    tokens: Array<{
                      coinId: string;
                      symbol: string;
                      name: string;
                      issuerName: string | null;
                      solanaMint: string | null;
                    }>;
                  };
                  const chart = (detail.chart as { points: Array<{ timestamp: string; priceUsd: number }> })?.points ?? [];
                  const tickers = (detail.tickers as Array<{
                    pair: string;
                    venue: string;
                    priceUsd: number | null;
                    volume24hUsd: number | null;
                    spreadPct: number | null;
                    tradeUrl: string | null;
                  }>) ?? [];

                  return (
                    <div className="space-y-4 text-xs">
                      <div className="flex items-center justify-between">
                        <div>
                          <div className="text-sm font-semibold text-[#EEF2F6]">
                            {asset.name} <span className="font-mono text-[#7A8799]">({asset.symbol})</span>
                          </div>
                          <div className="text-[11px] font-mono text-[#6E7B8F] uppercase">{asset.assetType}</div>
                        </div>
                      </div>

                      {chart.length > 1 && (
                        <div className="h-44 w-full">
                          <ResponsiveContainer width="100%" height="100%">
                            <AreaChart data={chart}>
                              <CartesianGrid stroke="#18202A" strokeDasharray="3 3" vertical={false} />
                              <XAxis
                                dataKey="timestamp"
                                tickFormatter={(v: string) =>
                                  new Date(v).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
                                }
                                stroke="#586577"
                                fontSize={10}
                              />
                              <YAxis
                                tickFormatter={(v: number) => formatUsd(v, { compact: true })}
                                stroke="#586577"
                                fontSize={10}
                                width={64}
                                domain={['auto', 'auto']}
                              />
                              <Tooltip
                                contentStyle={{
                                  backgroundColor: '#0E1217',
                                  borderColor: '#263140',
                                  fontSize: '11px',
                                  fontFamily: 'IBM Plex Mono, monospace',
                                }}
                                labelFormatter={(v) => formatTimestamp(String(v))}
                                formatter={(val) => [formatTokenPrice(Number(val)), 'Tokenized Price']}
                              />
                              <Area
                                type="monotone"
                                dataKey="priceUsd"
                                stroke="#10B981"
                                strokeWidth={1.5}
                                fillOpacity={0.12}
                                fill="#10B981"
                              />
                            </AreaChart>
                          </ResponsiveContainer>
                        </div>
                      )}

                      {/* Underlying On-Chain Tokens & Issuers */}
                      {asset.tokens.length > 0 && (
                        <div className="space-y-1.5">
                          <div className="text-[10px] font-mono uppercase text-[#6E7B8F]">
                            Issued On-Chain Tokens ({asset.tokens.length})
                          </div>
                          {asset.tokens.map((t) => (
                            <div
                              key={t.coinId}
                              className="p-2.5 rounded bg-[#10151D] border border-[#1C232D] flex items-center justify-between gap-2"
                            >
                              <div>
                                <div className="font-medium text-[#EEF2F6]">
                                  {t.name} <span className="font-mono text-[#7A8799]">({t.symbol})</span>
                                </div>
                                <div className="text-[11px] text-[#7A8799]">
                                  Issuer: {t.issuerName ?? 'Unlisted'}
                                </div>
                              </div>
                              {t.solanaMint ? (
                                <Link
                                  to={`/tokens/${encodeURIComponent(t.solanaMint)}`}
                                  className="px-2 py-1 rounded bg-emerald-500/15 border border-emerald-500/30 text-[10px] font-mono text-emerald-300 hover:bg-emerald-500/25"
                                >
                                  Solana {shortenAddress(t.solanaMint, 4)} →
                                </Link>
                              ) : (
                                <span className="text-[10px] font-mono text-[#5D6B7E]">Non-Solana chain</span>
                              )}
                            </div>
                          ))}
                        </div>
                      )}

                      {/* Exchange & DEX Tickers */}
                      {tickers.length > 0 && (
                        <div className="space-y-1.5">
                          <div className="text-[10px] font-mono uppercase text-[#6E7B8F]">
                            Active CEX / DEX Tickers
                          </div>
                          <div className="space-y-1 max-h-48 overflow-y-auto">
                            {tickers.slice(0, 8).map((tk, i) => (
                              <div
                                key={i}
                                className="px-2.5 py-2 rounded bg-[#10151D] border border-[#1C232D] flex items-center justify-between font-mono text-[11px]"
                              >
                                <div>
                                  <div className="text-[#E6EAEF] font-sans font-medium">{tk.venue}</div>
                                  <div className="text-[10px] text-[#6E7B8F]">{tk.pair}</div>
                                </div>
                                <div className="text-right">
                                  <div className="text-[#EEF2F6]">{formatTokenPrice(tk.priceUsd)}</div>
                                  <div className="text-[10px] text-[#7A8799]">
                                    Vol {formatUsd(tk.volume24hUsd, { compact: true })}
                                    {tk.tradeUrl && (
                                      <a
                                        href={tk.tradeUrl}
                                        target="_blank"
                                        rel="noreferrer"
                                        className="ml-1.5 inline-flex text-emerald-400"
                                      >
                                        <ExternalLink className="w-2.5 h-2.5" />
                                      </a>
                                    )}
                                  </div>
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })()}
              </Panel>
            </div>
          )}
        </>
      )}
    </div>
  );
}
