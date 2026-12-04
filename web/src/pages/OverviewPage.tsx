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
import { ArrowUpRight, ExternalLink, FileCheck2, RefreshCw } from 'lucide-react';
import { useAppState } from '../context/AppStateContext';
import { api, ApiClientError, type EvidencePacket, type MarketOverviewPayload } from '../lib/api';
import {
  CitedText,
  EmptyState,
  ErrorBanner,
  EvidenceDrawer,
  MetricCard,
  Panel,
  RiskBadge,
  SetupNotice,
  Skeleton,
  WalletSearchBar,
  ImpostorBadge,
  LoadingSteps, WALLET_LOADING_STEPS,
  ExitHeadline,
} from '../components/ui';
import {
  formatPct,
  formatRelativeAge,
  formatSignedUsd,
  formatTimestamp,
  formatTokenPrice,
  formatUsd,
  shortenAddress,
} from '../lib/format';

export function OverviewPage() {
  const { status, refreshStatus, walletReport, walletLoading, walletError, activeWallet, analyzeWallet } = useAppState();
  const [market, setMarket] = useState<MarketOverviewPayload | null>(null);
  const [marketLoading, setMarketLoading] = useState(false);
  const [marketError, setMarketError] = useState<string | null>(null);

  const [briefPreview, setBriefPreview] = useState<Record<string, unknown> | null>(null);
  const [drawerPacket, setDrawerPacket] = useState<EvidencePacket | null>(null);
  const [highlightEv, setHighlightEv] = useState<string | null>(null);

  const loadMarketAndBrief = useCallback(async () => {
    if (!status?.coingecko.configured) return;
    setMarketLoading(true);
    setMarketError(null);
    try {
      const [m, stored] = await Promise.all([
        api.getMarketOverview(),
        api.getBriefings().catch(() => ({ databaseConfigured: false, briefings: [] })),
      ]);
      setMarket(m);
      if (stored.briefings.length > 0) {
        setBriefPreview(stored.briefings[0]!);
      }
    } catch (err) {
      setMarketError(err instanceof ApiClientError ? err.message : 'Could not fetch CoinGecko market overview.');
    } finally {
      setMarketLoading(false);
    }
  }, [status?.coingecko.configured]);

  useEffect(() => {
    void loadMarketAndBrief();
  }, [loadMarketAndBrief]);

  const generateFreshBrief = async () => {
    try {
      const hour = new Date().getUTCHours();
      const edition = hour < 14 ? 'morning' : 'evening';
      const res = await api.generateBriefing(edition, walletReport?.walletAddress);
      setBriefPreview(res.briefing);
    } catch {
      // handled on Briefs page if needed
    }
  };

  return (
    <div className="space-y-5">
      {/* Identity & Primary Wallet Analyzer */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-[#EEF2F6]">
            Solana Portfolio & Liquidity Intelligence
          </h1>
          <p className="text-xs text-[#7A8799] mt-0.5">
            Know what your portfolio is worth on paper, what you can realistically exit with, and why the market is moving.
          </p>
        </div>
        {market && (
          <div className="text-[11px] font-mono text-[#6E7B8F]">
            Market snapshot updated {formatRelativeAge(market.fetchedAt)}
          </div>
        )}
      </div>

      <WalletSearchBar />

      {/* Explicit Setup Screen when COINGECKO_API_KEY is missing */}
      {status && !status.coingecko.configured && (
        <SetupNotice
          title="CoinGecko Analyst API Key Required"
          description="Bagsight enforces a strict zero-dummy-data policy. Configure your CoinGecko Analyst / Pro API key in server/.env to enable real-time Solana wallet valuation, pool reserve slippage modeling, RWA markets, and market briefings."
          envVars={['COINGECKO_API_KEY']}
          onRetry={() => void refreshStatus()}
        />
      )}

      {walletError && (
        <ErrorBanner
          message={walletError}
          onRetry={activeWallet ? () => void analyzeWallet(activeWallet) : undefined}
        />
      )}

      {/* Wallet Loading Skeleton */}
      {walletLoading && <LoadingSteps title="Analyzing wallet" steps={WALLET_LOADING_STEPS} />}

      {/* Tracked Wallet KPI Strip & Performance Chart */}
      {walletReport && !walletLoading && (
        <>
          <ExitHeadline
            paperUsd={walletReport.summary.totalPaperValueUsd}
            exitUsd={walletReport.summary.estimatedExitValueUsd}
            label={walletReport.customLabel}
          />
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-3">
            <MetricCard
              label="Paper Portfolio Value"
              value={formatUsd(walletReport.summary.totalPaperValueUsd)}
              subValue={`${walletReport.summary.pricedHoldingsCount}/${walletReport.summary.totalHoldingsCount} priced assets`}
              tooltip="Mark-to-market USD valuation multiplying current token balances by latest CoinGecko spot prices."
            />
            <MetricCard
              label="Estimated Exit Value"
              value={formatUsd(walletReport.summary.estimatedExitValueUsd)}
              meter={
                walletReport.summary.totalPaperValueUsd > 0
                  ? {
                      pct: (walletReport.summary.estimatedExitValueUsd / walletReport.summary.totalPaperValueUsd) * 100,
                      caption: `${((walletReport.summary.estimatedExitValueUsd / walletReport.summary.totalPaperValueUsd) * 100).toFixed(1)}% of paper value is sellable`,
                    }
                  : null
              }
              subValue={`Gap: -${formatUsd(walletReport.summary.liquidationGapUsd)} (${walletReport.summary.liquidationGapPct.toFixed(2)}%)`}
              accent={
                walletReport.summary.liquidationGapPct >= 25
                  ? 'red'
                  : walletReport.summary.liquidationGapPct >= 8
                    ? 'amber'
                    : 'emerald'
              }
              tooltip="Estimated recoverable USD after modeling constant-product / counter-side reserve slippage and DEX swap fees across verified Solana pools."
            />
            <MetricCard
              label="Unrealized PnL"
              value={
                walletReport.summary.unrealizedPnlUsd !== null
                  ? formatSignedUsd(walletReport.summary.unrealizedPnlUsd)
                  : 'Unavailable'
              }
              subValue="Solana open positions"
              tooltip="Unrealized profit/loss from CoinGecko Wallet PnL or average DEX buy cost basis where available."
            />
            <MetricCard
              label="Realized PnL"
              value={
                walletReport.summary.realizedPnlUsd !== null
                  ? formatSignedUsd(walletReport.summary.realizedPnlUsd)
                  : 'Unavailable'
              }
              subValue={`Archetype: ${walletReport.archetype.title}`}
              tooltip="Historical realized profit/loss reported by CoinGecko /onchain/wallets/{address}/pnl."
            />
            <MetricCard
              label="Portfolio Liquidity Risk"
              value={<RiskBadge risk={walletReport.summary.overallLiquidityRisk} />}
              subValue={
                walletReport.summary.unverifiedHoldingsCount > 0
                  ? `${walletReport.summary.unverifiedHoldingsCount} unverified (${formatUsd(walletReport.summary.unverifiedPaperValueUsd, { compact: true })})`
                  : 'All priced holdings indexed'
              }
              tooltip="Aggregate exit risk based on portfolio liquidation gap percentage and unverified long-tail reserves."
            />
          </div>

          {/* Performance Chart + Largest Holdings */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <Panel
              title="Portfolio Performance (7D Constant-Holdings Curve)"
              subtitle={walletReport.performanceCurve.methodology}
              className="lg:col-span-7"
              right={
                <button
                  type="button"
                  onClick={() => {
                    setDrawerPacket(walletReport.evidencePacket);
                    setHighlightEv(null);
                  }}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#141A22] hover:bg-[#1B232E] border border-[#253040] text-[11px] font-mono text-emerald-300 cursor-pointer"
                >
                  <FileCheck2 className="w-3 h-3" />
                  Receipts ({walletReport.evidencePacket.items.length})
                </button>
              }
            >
              {walletReport.performanceCurve.points.length > 1 ? (
                <div className="h-64 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={walletReport.performanceCurve.points}>
                      <defs>
                        <linearGradient id="ltPortfolioFill" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor="#10B981" stopOpacity={0.22} />
                          <stop offset="95%" stopColor="#10B981" stopOpacity={0} />
                        </linearGradient>
                      </defs>
                      <CartesianGrid stroke="#18202A" strokeDasharray="3 3" vertical={false} />
                      <XAxis
                        dataKey="timestamp"
                        tickFormatter={(v: string) =>
                          new Date(v).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
                        }
                        stroke="#586577"
                        fontSize={11}
                      />
                      <YAxis
                        tickFormatter={(v: number) => formatUsd(v, { compact: true })}
                        stroke="#586577"
                        fontSize={11}
                        width={72}
                        domain={['auto', 'auto']}
                      />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: '#0E1217',
                          borderColor: '#263140',
                          fontSize: '12px',
                          fontFamily: 'IBM Plex Mono, monospace',
                        }}
                        labelFormatter={(v) => formatTimestamp(String(v))}
                        formatter={(val) => [formatUsd(Number(val)), 'Mark-to-Market']}
                      />
                      <Area
                        type="monotone"
                        dataKey="estimatedValueUsd"
                        stroke="#10B981"
                        strokeWidth={1.75}
                        fill="url(#ltPortfolioFill)"
                      />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              ) : (
                <EmptyState
                  title="Insufficient OHLCV History"
                  description={walletReport.performanceCurve.methodology}
                />
              )}
            </Panel>

            <Panel
              title="Largest Holdings — Paper vs Exit"
              subtitle="Click any asset to inspect Why It Moved & pool safety"
              className="lg:col-span-5"
              noPadding
              right={
                <Link to="/portfolio" className="text-xs text-emerald-400 hover:underline inline-flex items-center gap-1">
                  Full Portfolio <ArrowUpRight className="w-3.5 h-3.5" />
                </Link>
              }
            >
              {walletReport.holdings.length === 0 ? (
                <div className="p-4">
                  <EmptyState
                    title="No Token Balances Returned"
                    description="CoinGecko reported 0 Solana holdings for this wallet address."
                  />
                </div>
              ) : (
                <div className="divide-y divide-[#181F28]">
                  {walletReport.holdings.slice(0, 6).map((h) => (
                    <Link
                      key={h.address}
                      to={`/tokens/${encodeURIComponent(h.lookupMint)}`}
                      className="px-4 py-2.5 flex items-center justify-between gap-3 hover:bg-[#131922] transition-colors"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        {h.imageUrl ? (
                          <img src={h.imageUrl} alt={h.symbol} className="w-6 h-6 rounded-full bg-[#18202A] shrink-0" />
                        ) : (
                          <div className="w-6 h-6 rounded-full bg-[#18202A] border border-[#263140] flex items-center justify-center text-[10px] font-mono text-[#8C99AB] shrink-0">
                            {h.symbol.slice(0, 2)}
                          </div>
                        )}
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="text-xs font-semibold text-[#E6EAEF] truncate">{h.symbol}</span>
                            <ImpostorBadge impostor={h.impostor} />
                            <span className="text-[10px] font-mono text-[#6E7B8F]">
                              {h.portfolioWeightPct.toFixed(1)}%
                            </span>
                          </div>
                          <div className="text-[11px] text-[#6E7B8F] truncate">{h.name}</div>
                        </div>
                      </div>

                      <div className="text-right font-mono shrink-0">
                        <div className="text-xs text-[#EEF2F6]">{formatUsd(h.paperValueUsd)}</div>
                        <div className="text-[11px] text-emerald-400">
                          {h.liquidation.estimatedExitValueUsd !== null
                            ? `${formatUsd(h.liquidation.estimatedExitValueUsd)} exit`
                            : 'Insufficient liq.'}
                        </div>
                      </div>
                    </Link>
                  ))}
                </div>
              )}
            </Panel>
          </div>

          {/* Recent Wallet Activity */}
          <Panel
            title="Recent On-Chain Wallet Swaps"
            subtitle={`Sampled from CoinGecko /onchain/networks/solana/wallets/${shortenAddress(walletReport.walletAddress)}/trades`}
            noPadding
            right={
              <Link to="/wallet" className="text-xs text-emerald-400 hover:underline inline-flex items-center gap-1">
                Archetype & Ledger <ArrowUpRight className="w-3.5 h-3.5" />
              </Link>
            }
          >
            {walletReport.recentTrades.length === 0 ? (
              <div className="p-4 text-xs text-[#7A8799]">
                No recent Solana DEX trades returned in the default 7-day CoinGecko trade window for this wallet.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-[#0B0E13] text-[10px] font-mono uppercase text-[#6E7B8F] border-b border-[#1C232D]">
                    <tr>
                      <th className="px-4 py-2">Time</th>
                      <th className="px-4 py-2">Side</th>
                      <th className="px-4 py-2">DEX</th>
                      <th className="px-4 py-2 text-right">Swap Notional</th>
                      <th className="px-4 py-2 text-right">Tx</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#161C24] font-mono">
                    {walletReport.recentTrades.slice(0, 6).map((t) => (
                      <tr key={t.id} className="hover:bg-[#121720]">
                        <td className="px-4 py-2 text-[#8896A8]">{formatRelativeAge(t.timestamp)}</td>
                        <td className="px-4 py-2">
                          <span
                            className={`uppercase text-[11px] font-semibold ${
                              t.kind === 'buy' ? 'text-emerald-400' : 'text-red-400'
                            }`}
                          >
                            {t.kind}
                          </span>
                        </td>
                        <td className="px-4 py-2 text-[#B8C4D4]">{t.dex}</td>
                        <td className="px-4 py-2 text-right text-[#EEF2F6]">{formatUsd(t.volumeUsd)}</td>
                        <td className="px-4 py-2 text-right">
                          <a
                            href={`https://solscan.io/tx/${t.txHash}`}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-[#7A8799] hover:text-emerald-400"
                          >
                            {shortenAddress(t.txHash, 4)} <ExternalLink className="w-3 h-3" />
                          </a>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        </>
      )}

      {/* Market Overview, Fear & Greed, Solana Trending Pools & Briefing Preview */}
      {marketError && <ErrorBanner message={marketError} onRetry={() => void loadMarketAndBrief()} />}

      {marketLoading && !market && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <Skeleton className="h-56" />
          <Skeleton className="h-56" />
          <Skeleton className="h-56" />
        </div>
      )}

      {market && (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <MetricCard
              label="Global Crypto Market Cap"
              value={formatUsd(market.global.totalMarketCapUsd, { compact: true })}
              deltaPct={market.global.marketCapChange24hPct}
              subValue={`${market.global.activeCryptocurrencies.toLocaleString()} active coins`}
            />
            <MetricCard
              label="Global 24h Trading Volume"
              value={formatUsd(market.global.totalVolume24hUsd, { compact: true })}
              deltaPct={market.global.volumeChange24hPct}
              subValue={`Across ${market.global.markets.toLocaleString()} venues`}
            />
            <MetricCard
              label="Crypto Fear & Greed Index"
              value={
                market.global.fearAndGreed
                  ? `${market.global.fearAndGreed.value} / 100`
                  : 'Unavailable'
              }
              subValue={
                market.global.fearAndGreed
                  ? market.global.fearAndGreed.sentiment.replace('_', ' ').toUpperCase()
                  : 'CoinGecko /global'
              }
              accent={
                (market.global.fearAndGreed?.value ?? 50) >= 60
                  ? 'emerald'
                  : (market.global.fearAndGreed?.value ?? 50) <= 35
                    ? 'amber'
                    : 'default'
              }
            />
            <MetricCard
              label="Market Dominance"
              value={`BTC ${(market.global.btcDominancePct ?? 0).toFixed(1)}%`}
              subValue={`ETH ${(market.global.ethDominancePct ?? 0).toFixed(1)}%${
                market.global.solDominancePct ? ` · SOL ${market.global.solDominancePct.toFixed(1)}%` : ''
              }`}
            />
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            {/* Trending Solana Pools */}
            <Panel
              title="Trending Solana DEX Pools (24h)"
              subtitle="Live on-chain liquidity & volume from GeckoTerminal / CoinGecko Pro"
              className="lg:col-span-7"
              noPadding
            >
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-[#0B0E13] text-[10px] font-mono uppercase text-[#6E7B8F] border-b border-[#1C232D]">
                    <tr>
                      <th className="px-4 py-2">Pool</th>
                      <th className="px-4 py-2 text-right">Price</th>
                      <th className="px-4 py-2 text-right">24h</th>
                      <th className="px-4 py-2 text-right">24h Vol</th>
                      <th className="px-4 py-2 text-right">Pool TVL</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#161C24] font-mono">
                    {market.trendingSolanaPools.slice(0, 7).map((p) => (
                      <tr key={p.poolAddress} className="hover:bg-[#121720]">
                        <td className="px-4 py-2.5 font-sans">
                          <Link
                            to={`/tokens/${encodeURIComponent(p.baseTokenAddress)}`}
                            className="font-medium text-[#E6EAEF] hover:text-emerald-400"
                          >
                            {p.name}
                          </Link>
                          <div className="text-[10px] font-mono text-[#6E7B8F]">{p.dex}</div>
                        </td>
                        <td className="px-4 py-2.5 text-right text-[#DCE3EC]">{formatTokenPrice(p.priceUsd)}</td>
                        <td
                          className={`px-4 py-2.5 text-right ${
                            (p.priceChange24hPct ?? 0) >= 0 ? 'text-emerald-400' : 'text-red-400'
                          }`}
                        >
                          {formatPct(p.priceChange24hPct)}
                        </td>
                        <td className="px-4 py-2.5 text-right text-[#B8C4D4]">
                          {formatUsd(p.volume24hUsd, { compact: true })}
                        </td>
                        <td className="px-4 py-2.5 text-right text-[#B8C4D4]">
                          {formatUsd(p.reserveUsd, { compact: true })}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Panel>

            {/* Market Briefing Preview & News */}
            <Panel
              title="Intelligence Briefing"
              subtitle={
                briefPreview
                  ? `Generated ${formatTimestamp(String(briefPreview.generatedAt ?? ''))}`
                  : 'Evidence-referenced Morning & Evening Briefs'
              }
              className="lg:col-span-5"
              right={
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void generateFreshBrief()}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#141A22] hover:bg-[#1B232E] border border-[#253040] text-[11px] text-[#DCE3EC] cursor-pointer"
                  >
                    <RefreshCw className="w-3 h-3" /> Generate
                  </button>
                  <Link to="/briefs" className="text-xs text-emerald-400 hover:underline">
                    All Briefs
                  </Link>
                </div>
              }
            >
              {briefPreview ? (
                <div className="space-y-3 text-xs">
                  <div className="font-semibold text-[#EEF2F6]">{String(briefPreview.headline ?? '')}</div>
                  {((briefPreview.sections as Array<{ id: string; title: string; statements: Array<{ text: string }> }>) ?? [])
                    .slice(0, 2)
                    .map((sec) => (
                      <div key={sec.id} className="space-y-1.5">
                        <div className="text-[10px] font-mono uppercase tracking-wider text-[#6E7B8F]">{sec.title}</div>
                        {sec.statements.slice(0, 2).map((st, idx) => (
                          <p key={idx} className="text-[#B8C4D4] leading-relaxed">
                            <CitedText
                              text={st.text}
                              onSelectEvidence={(id) => {
                                setDrawerPacket(briefPreview.evidencePacket as EvidencePacket);
                                setHighlightEv(id);
                              }}
                            />
                          </p>
                        ))}
                      </div>
                    ))}
                </div>
              ) : (
                <div className="space-y-3">
                  <p className="text-xs text-[#8C99AB] leading-relaxed">
                    Generate a live Morning or Evening Market Briefing backed by CoinGecko Global, Solana DEX liquidity, RWA markets, and News receipts.
                  </p>
                  <div className="pt-2 border-t border-[#18202A] space-y-2">
                    <div className="text-[10px] font-mono uppercase text-[#6E7B8F]">Latest CoinGecko Headlines</div>
                    {market.news.slice(0, 3).map((n, idx) => (
                      <a
                        key={idx}
                        href={n.url}
                        target="_blank"
                        rel="noreferrer"
                        className="block text-xs text-[#C6D0DC] hover:text-emerald-400 leading-snug"
                      >
                        {n.title}{' '}
                        <span className="text-[10px] font-mono text-[#687588]">
                          ({n.sourceName ?? 'News'} · {formatRelativeAge(n.postedAt)})
                        </span>
                      </a>
                    ))}
                  </div>
                </div>
              )}
            </Panel>
          </div>
        </>
      )}

      <EvidenceDrawer
        packet={drawerPacket}
        highlightedId={highlightEv}
        onClose={() => {
          setDrawerPacket(null);
          setHighlightEv(null);
        }}
      />
    </div>
  );
}
