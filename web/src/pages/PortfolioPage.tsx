import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpDown, ChevronDown, ChevronUp, PlusCircle, Search } from 'lucide-react';
import { useAppState } from '../context/AppStateContext';
import { api, ApiClientError, type EnrichedHolding } from '../lib/api';
import {
  EmptyState,
  ErrorBanner,
  MetricCard,
  Panel,
  RiskBadge,
  SetupNotice,
  Skeleton,
  TooltipInfo,
  WalletSearchBar,
  ImpostorBadge,
  LoadingSteps, WALLET_LOADING_STEPS,
} from '../components/ui';
import { formatPct, formatQuantity, formatSignedUsd, formatTokenPrice, formatUsd, shortenAddress } from '../lib/format';

type SortField = 'value' | 'pnl' | 'liquidity' | 'size' | 'gap';

export function PortfolioPage() {
  const { status, refreshStatus, walletReport, walletLoading, walletError, activeWallet, analyzeWallet, refreshUnreadAlerts } =
    useAppState();

  const [sortBy, setSortBy] = useState<SortField>('value');
  const [sortAsc, setSortAsc] = useState(false);
  const [riskFilter, setRiskFilter] = useState<'all' | 'high_risk' | 'unverified' | 'liquid'>('all');
  const [search, setSearch] = useState('');
  const [expandedMint, setExpandedMint] = useState<string | null>(null);
  const [watchFeedback, setWatchFeedback] = useState<string | null>(null);

  const filteredHoldings = useMemo(() => {
    if (!walletReport) return [];
    const q = search.trim().toLowerCase();
    const list = walletReport.holdings.filter((h) => {
      if (q && !`${h.symbol} ${h.name} ${h.address}`.toLowerCase().includes(q)) return false;
      if (riskFilter === 'high_risk') return h.liquidation.riskLevel === 'critical' || h.liquidation.riskLevel === 'high';
      if (riskFilter === 'unverified') return h.liquidation.riskLevel === 'unverified';
      if (riskFilter === 'liquid') return h.liquidation.riskLevel === 'low' || h.liquidation.riskLevel === 'moderate';
      return true;
    });

    list.sort((a, b) => {
      let va = 0;
      let vb = 0;
      switch (sortBy) {
        case 'value':
          va = a.paperValueUsd ?? -1;
          vb = b.paperValueUsd ?? -1;
          break;
        case 'pnl':
          va = a.unrealizedPnlUsd ?? -1e15;
          vb = b.unrealizedPnlUsd ?? -1e15;
          break;
        case 'liquidity':
          va = a.liquidation.executableLiquidityUsd ?? -1;
          vb = b.liquidation.executableLiquidityUsd ?? -1;
          break;
        case 'size':
          va = a.portfolioWeightPct;
          vb = b.portfolioWeightPct;
          break;
        case 'gap':
          va = a.liquidation.liquidationGapPct ?? 101;
          vb = b.liquidation.liquidationGapPct ?? 101;
          break;
      }
      return sortAsc ? va - vb : vb - va;
    });
    return list;
  }, [walletReport, search, riskFilter, sortBy, sortAsc]);

  const toggleSort = (field: SortField) => {
    if (sortBy === field) setSortAsc((v) => !v);
    else {
      setSortBy(field);
      setSortAsc(false);
    }
  };

  const handleAddWatchlist = async (h: EnrichedHolding) => {
    try {
      await api.addWatchlistToken(h.lookupMint);
      setWatchFeedback(`Added ${h.symbol} to Watchlist.`);
      void refreshUnreadAlerts();
      setTimeout(() => setWatchFeedback(null), 3500);
    } catch (err) {
      setWatchFeedback(err instanceof ApiClientError ? err.message : 'Could not add to watchlist.');
    }
  };

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-lg font-semibold text-[#EEF2F6]">Portfolio Intelligence & Liquidation Analysis</h1>
        <p className="text-xs text-[#7A8799] mt-0.5">
          Asset-by-asset mark-to-market Paper Value versus realistic on-chain Exit Value across verified Solana DEX pools.
        </p>
      </div>

      <WalletSearchBar />

      {status && !status.coingecko.configured && (
        <SetupNotice
          title="CoinGecko Analyst API Not Configured"
          description="Set COINGECKO_API_KEY in server/.env to inspect real Solana wallet positions and pool liquidity."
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

      {watchFeedback && (
        <div className="px-3.5 py-2 rounded bg-emerald-950/40 border border-emerald-500/30 text-xs text-emerald-200">
          {watchFeedback}
        </div>
      )}

      {walletLoading && <LoadingSteps title="Analyzing wallet" steps={WALLET_LOADING_STEPS} />}

      {!walletReport && !walletLoading && status?.coingecko.configured && (
        <EmptyState
          title="Paste a Solana Wallet Address Above"
          description="Analyze any public Solana address to compare Paper Value against KKT multi-pool AMM Exit Value without connecting a wallet."
        />
      )}

      {walletReport && !walletLoading && (
        <>
          {/* Signature Feature: Paper Value vs Exit Value Summary */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <MetricCard
              label="Total Paper Value"
              value={formatUsd(walletReport.liquidationSummary.totalPaperValueUsd)}
              subValue="Spot price × token quantity"
              tooltip="Standard portfolio valuation using current market prices without accounting for pool depth or price impact."
            />
            <MetricCard
              label="Estimated Recoverable Exit Value"
              value={formatUsd(walletReport.liquidationSummary.estimatedExitValueUsd)}
              subValue={`Verified pool coverage: ${formatUsd(walletReport.liquidationSummary.verifiedPaperValueUsd)}`}
              meter={
                walletReport.liquidationSummary.totalPaperValueUsd > 0
                  ? {
                      pct:
                        (walletReport.liquidationSummary.estimatedExitValueUsd /
                          walletReport.liquidationSummary.totalPaperValueUsd) *
                        100,
                      caption: `${(
                        (walletReport.liquidationSummary.estimatedExitValueUsd /
                          walletReport.liquidationSummary.totalPaperValueUsd) *
                        100
                      ).toFixed(1)}% of paper value is sellable`,
                    }
                  : null
              }
              accent="emerald"
              tooltip="Estimated USD proceeds if positions were exited across discovered Solana DEX pools using one-sided counter-asset reserves."
            />
            <MetricCard
              label="Estimated Liquidation Gap"
              value={`-${formatUsd(walletReport.liquidationSummary.liquidationGapUsd)}`}
              deltaPct={-walletReport.liquidationSummary.liquidationGapPct}
              subValue="Slippage + swap fees + unverified tail"
              accent={walletReport.liquidationSummary.liquidationGapPct >= 15 ? 'red' : 'amber'}
              tooltip="Difference between mark-to-market Paper Value and realistic Exit Value. Unverified holdings without indexed pool depth contribute $0 to verified exit proceeds."
            />
            <MetricCard
              label="Overall Liquidity Risk"
              value={<RiskBadge risk={walletReport.liquidationSummary.overallRisk} />}
              subValue={
                walletReport.liquidationSummary.unverifiedHoldingsCount > 0
                  ? `${walletReport.liquidationSummary.unverifiedHoldingsCount} asset(s) lack liquidity data`
                  : '0 unverified priced assets'
              }
              tooltip={walletReport.liquidationSummary.methodologyNote}
            />
          </div>

          <div className="bg-[#0D1218] border border-[#1E2733] rounded-md px-4 py-3 text-xs text-[#94A0B2] flex items-start gap-2.5">
            <TooltipInfo text="Bagsight distinguishes two-sided pool TVL (reserve_in_usd) from actual counter-side exit liquidity (quote_token_liquidity_usd / base_token_liquidity_usd)." />
            <p className="leading-relaxed">
              <strong className="text-[#DCE3EC]">Methodology Disclosure:</strong>{' '}
              {walletReport.liquidationSummary.methodologyNote} Click any row's chevron to inspect pool-by-pool KKT route allocations, counter-side reserves, and calculation assumptions.
            </p>
          </div>

          {/* Filter & Search Controls */}
          <Panel
            title={`Holdings & Liquidation Matrix (${filteredHoldings.length})`}
            right={
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative flex-1 min-w-[9rem] sm:flex-none">
                  <Search className="w-3.5 h-3.5 text-[#5D6B7E] absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Filter symbol or mint…"
                    className="pl-8 pr-2.5 py-1 bg-[#090B0E] border border-[#242E3D] rounded text-xs font-mono text-[#E6EAEF] w-full sm:w-44 focus:outline-none focus:border-emerald-500/60"
                  />
                </div>
                <select
                  value={riskFilter}
                  onChange={(e) => setRiskFilter(e.target.value as typeof riskFilter)}
                  aria-label="Filter holdings by liquidity risk"
                  className="px-2.5 py-1 bg-[#090B0E] border border-[#242E3D] rounded text-xs text-[#C6D0DC]"
                >
                  <option value="all">All Risk Tiers</option>
                  <option value="high_risk">High / Critical Gap</option>
                  <option value="unverified">Insufficient Liquidity Data</option>
                  <option value="liquid">Liquid (Low / Moderate)</option>
                </select>
              </div>
            }
            noPadding
          >
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-[#0B0E13] text-[10px] font-mono uppercase text-[#6E7B8F] border-b border-[#1C232D]">
                  <tr>
                    <th className="px-4 py-2.5">Asset</th>
                    <th className="px-3 py-2.5 text-right">Quantity</th>
                    <th className="px-3 py-2.5 text-right">Spot Price</th>
                    <th className="px-3 py-2.5 text-right">
                      <button
                        type="button"
                        onClick={() => toggleSort('value')}
                        className="inline-flex items-center gap-1 hover:text-[#E6EAEF] cursor-pointer"
                      >
                        Paper Value <ArrowUpDown className="w-3 h-3" />
                      </button>
                    </th>
                    <th className="px-3 py-2.5 text-right">
                      <button
                        type="button"
                        onClick={() => toggleSort('size')}
                        className="inline-flex items-center gap-1 hover:text-[#E6EAEF] cursor-pointer"
                      >
                        Weight <ArrowUpDown className="w-3 h-3" />
                      </button>
                    </th>
                    <th className="px-3 py-2.5 text-right">
                      <button
                        type="button"
                        onClick={() => toggleSort('pnl')}
                        className="inline-flex items-center gap-1 hover:text-[#E6EAEF] cursor-pointer"
                      >
                        Unrealized PnL <ArrowUpDown className="w-3 h-3" />
                      </button>
                    </th>
                    <th className="px-3 py-2.5 text-right">
                      <button
                        type="button"
                        onClick={() => toggleSort('liquidity')}
                        className="inline-flex items-center gap-1 hover:text-[#E6EAEF] cursor-pointer"
                      >
                        Counter-Side Liq. <ArrowUpDown className="w-3 h-3" />
                      </button>
                    </th>
                    <th className="px-3 py-2.5 text-right">Est. Exit Value</th>
                    <th className="px-3 py-2.5 text-right">
                      <button
                        type="button"
                        onClick={() => toggleSort('gap')}
                        className="inline-flex items-center gap-1 hover:text-[#E6EAEF] cursor-pointer"
                      >
                        Exit Risk <ArrowUpDown className="w-3 h-3" />
                      </button>
                    </th>
                    <th className="px-3 py-2.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#161C24]">
                  {filteredHoldings.map((h) => {
                    const isExpanded = expandedMint === h.address;
                    return (
                      <React.Fragment key={h.address}>
                        <tr className="hover:bg-[#121720] font-mono">
                          <td className="px-4 py-3 font-sans">
                            <div className="flex items-center gap-2.5">
                              {h.imageUrl ? (
                                <img src={h.imageUrl} alt={h.symbol} className="w-6 h-6 rounded-full bg-[#18202A]" />
                              ) : (
                                <div className="w-6 h-6 rounded-full bg-[#18202A] border border-[#263140] flex items-center justify-center text-[10px] font-mono text-[#8C99AB]">
                                  {h.symbol.slice(0, 2)}
                                </div>
                              )}
                              <div>
                                <Link
                                  to={`/tokens/${encodeURIComponent(h.lookupMint)}`}
                                  className="font-semibold text-[#EEF2F6] hover:text-emerald-400"
                                >
                                  {h.symbol}
                                </Link>
                                <div className="text-[11px] text-[#6E7B8F] truncate max-w-[160px]">{h.name}</div>
                                {h.impostor && (
                                  <div className="mt-1 flex flex-col items-start gap-0.5">
                                    <ImpostorBadge impostor={h.impostor} />
                                    <Link
                                      to={`/tokens/${encodeURIComponent(h.impostor.likelyOriginal.address)}`}
                                      className="text-[10px] text-amber-300/80 hover:text-amber-200 underline underline-offset-2"
                                    >
                                      View listed {h.impostor.likelyOriginal.symbol}
                                    </Link>
                                  </div>
                                )}
                              </div>
                            </div>
                          </td>
                          <td className="px-3 py-3 text-right text-[#C6D0DC]">{formatQuantity(h.quantity)}</td>
                          <td className="px-3 py-3 text-right">
                            <div className="text-[#DCE3EC]">{formatTokenPrice(h.priceUsd)}</div>
                            <div
                              className={`text-[10px] ${
                                (h.priceChange24hPct ?? 0) >= 0 ? 'text-emerald-400' : 'text-red-400'
                              }`}
                            >
                              {formatPct(h.priceChange24hPct)}
                            </div>
                          </td>
                          <td className="px-3 py-3 text-right text-[#EEF2F6] font-medium">
                            {formatUsd(h.paperValueUsd)}
                          </td>
                          <td className="px-3 py-3 text-right text-[#94A0B2]">{h.portfolioWeightPct.toFixed(2)}%</td>
                          <td
                            className={`px-3 py-3 text-right ${
                              h.unrealizedPnlUsd === null
                                ? 'text-[#5D6B7E]'
                                : h.unrealizedPnlUsd >= 0
                                  ? 'text-emerald-400'
                                  : 'text-red-400'
                            }`}
                          >
                            {h.unrealizedPnlUsd !== null ? formatSignedUsd(h.unrealizedPnlUsd) : '—'}
                          </td>
                          <td className="px-3 py-3 text-right text-[#B8C4D4]">
                            {h.liquidation.executableLiquidityUsd !== null
                              ? formatUsd(h.liquidation.executableLiquidityUsd, { compact: true })
                              : 'Insufficient data'}
                          </td>
                          <td className="px-3 py-3 text-right">
                            {h.liquidation.estimatedExitValueUsd !== null ? (
                              <div>
                                <div className="text-emerald-300 font-semibold">
                                  {formatUsd(h.liquidation.estimatedExitValueUsd)}
                                </div>
                                <div className="text-[10px] text-[#7A8799]">
                                  -{h.liquidation.liquidationGapPct?.toFixed(2)}% impact
                                </div>
                              </div>
                            ) : (
                              <span className="text-[11px] text-amber-300/90 font-sans">
                                Insufficient liquidity data
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-3 text-right">
                            <RiskBadge risk={h.liquidation.riskLevel} />
                          </td>
                          <td className="px-3 py-3 text-right">
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => void handleAddWatchlist(h)}
                                title="Add to Watchlist"
                                className="p-1 rounded hover:bg-[#1B2430] text-[#8896A8] hover:text-emerald-400 cursor-pointer"
                              >
                                <PlusCircle className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setExpandedMint(isExpanded ? null : h.address)}
                                title="Inspect liquidation calculation"
                                className="p-1 rounded hover:bg-[#1B2430] text-[#8896A8] hover:text-[#EEF2F6] cursor-pointer"
                              >
                                {isExpanded ? (
                                  <ChevronUp className="w-3.5 h-3.5" />
                                ) : (
                                  <ChevronDown className="w-3.5 h-3.5" />
                                )}
                              </button>
                            </div>
                          </td>
                        </tr>

                        {isExpanded && (
                          <tr className="bg-[#0B0F14]">
                            <td colSpan={10} className="px-5 py-4 space-y-3 text-xs">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div>
                                  <span className="font-semibold text-[#EEF2F6]">
                                    Liquidation Calculation Breakdown — {h.symbol}
                                  </span>
                                  <span className="ml-2 font-mono text-[11px] text-[#6E7B8F]">
                                    Method: {h.liquidation.methodology} · Confidence: {h.liquidation.confidence}
                                  </span>
                                </div>
                                <Link
                                  to={`/tokens/${encodeURIComponent(h.lookupMint)}`}
                                  className="text-emerald-400 hover:underline font-medium"
                                >
                                  Open Full Holding Intelligence →
                                </Link>
                              </div>

                              <p className="text-[#B8C4D4] leading-relaxed">{h.liquidation.explanation}</p>

                              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 font-mono text-[11px]">
                                <div className="p-2.5 rounded bg-[#10151D] border border-[#1C232D]">
                                  <div className="text-[#6E7B8F]">Total Pool TVL</div>
                                  <div className="text-[#EEF2F6] mt-0.5">
                                    {formatUsd(h.liquidation.totalPoolTvlUsd, { compact: true })}
                                  </div>
                                </div>
                                <div className="p-2.5 rounded bg-[#10151D] border border-[#1C232D]">
                                  <div className="text-[#6E7B8F]">Counter-Side Exit Depth</div>
                                  <div className="text-emerald-300 mt-0.5">
                                    {formatUsd(h.liquidation.executableLiquidityUsd, { compact: true })}
                                  </div>
                                </div>
                                <div className="p-2.5 rounded bg-[#10151D] border border-[#1C232D]">
                                  <div className="text-[#6E7B8F]">24h Pool Volume</div>
                                  <div className="text-[#EEF2F6] mt-0.5">
                                    {formatUsd(h.liquidation.volume24hUsd, { compact: true })}
                                  </div>
                                </div>
                                <div className="p-2.5 rounded bg-[#10151D] border border-[#1C232D]">
                                  <div className="text-[#6E7B8F]">Effective Exit Price</div>
                                  <div className="text-[#EEF2F6] mt-0.5">
                                    {formatTokenPrice(h.liquidation.effectiveExitPriceUsd)}
                                  </div>
                                </div>
                              </div>

                              {h.liquidation.routes.length > 0 && (
                                <div className="space-y-1.5">
                                  <div className="text-[10px] font-mono uppercase text-[#6E7B8F]">
                                    Modeled KKT Pool Route Split
                                  </div>
                                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                                    {h.liquidation.routes.map((r) => (
                                      <div
                                        key={r.poolAddress}
                                        className="p-2.5 rounded bg-[#10151D] border border-[#1C232D] flex items-center justify-between font-mono text-[11px]"
                                      >
                                        <div>
                                          <div className="text-[#E6EAEF] font-sans font-medium">
                                            {r.poolName} <span className="text-[#6E7B8F]">({r.dexId})</span>
                                          </div>
                                          <div className="text-[10px] text-[#6E7B8F]">
                                            Pool {shortenAddress(r.poolAddress)} · Counter reserve{' '}
                                            {formatUsd(r.counterSideReserveUsd, { compact: true })} · Fee{' '}
                                            {r.effectiveFeePct.toFixed(2)}%
                                          </div>
                                        </div>
                                        <div className="text-right">
                                          <div className="text-[#B8C4D4]">
                                            In: {formatUsd(r.allocatedPaperUsd)}
                                          </div>
                                          <div className="text-emerald-400">
                                            Out: {formatUsd(r.expectedOutUsd)}
                                          </div>
                                        </div>
                                      </div>
                                    ))}
                                  </div>
                                </div>
                              )}

                              {h.liquidation.limitations.length > 0 && (
                                <ul className="list-disc list-inside text-[11px] text-[#7A8799] space-y-0.5">
                                  {h.liquidation.limitations.map((lim, i) => (
                                    <li key={i}>{lim}</li>
                                  ))}
                                </ul>
                              )}
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Panel>
        </>
      )}
    </div>
  );
}
