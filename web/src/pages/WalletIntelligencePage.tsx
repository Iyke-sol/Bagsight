import React, { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Check, ExternalLink, Fingerprint, Tag } from 'lucide-react';
import { useAppState } from '../context/AppStateContext';
import { api, ApiClientError } from '../lib/api';
import {
  EmptyState,
  ErrorBanner,
  MetricCard,
  Panel,
  SetupNotice,
  Skeleton,
  WalletSearchBar,
  LoadingSteps, WALLET_LOADING_STEPS,
} from '../components/ui';
import {
  formatQuantity,
  formatRelativeAge,
  formatSignedUsd,
  formatUsd,
  shortenAddress,
} from '../lib/format';

export function WalletIntelligencePage() {
  const [searchParams] = useSearchParams();
  const { status, walletReport, walletLoading, walletError, analyzeWallet, refreshSavedWallets } = useAppState();

  const [labelInput, setLabelInput] = useState('');
  const [labelMsg, setLabelMsg] = useState<string | null>(null);
  const [ledgerTab, setLedgerTab] = useState<'trades' | 'transfers'>('trades');

  const inspectAddr = searchParams.get('inspect');
  useEffect(() => {
    if (inspectAddr && inspectAddr !== walletReport?.walletAddress) {
      void analyzeWallet(inspectAddr);
    }
  }, [inspectAddr, walletReport?.walletAddress, analyzeWallet]);

  useEffect(() => {
    setLabelInput(walletReport?.customLabel ?? '');
  }, [walletReport?.customLabel, walletReport?.walletAddress]);

  const handleSaveLabel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!walletReport) return;
    try {
      await api.saveWalletLabel(walletReport.walletAddress, labelInput);
      setLabelMsg('Saved custom wallet label to PostgreSQL.');
      await refreshSavedWallets();
      void analyzeWallet(walletReport.walletAddress);
    } catch (err) {
      setLabelMsg(err instanceof ApiClientError ? err.message : 'Failed to save wallet label.');
    }
  };

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-lg font-semibold text-[#EEF2F6]">Wallet Behaviour & Deterministic Archetypes</h1>
        <p className="text-xs text-[#7A8799] mt-0.5">
          Rule-based behavioural classification computed strictly from retrieved Solana DEX trades, PnL records, and holding concentration. No AI is involved in the label.
        </p>
      </div>

      <WalletSearchBar />

      {walletError && <ErrorBanner message={walletError} />}
      {walletLoading && <LoadingSteps title="Analyzing wallet" steps={WALLET_LOADING_STEPS} />}

      {!walletReport && !walletLoading && (
        <EmptyState
          title="No Wallet Selected"
          description="Paste any public Solana wallet address above to evaluate trading cadence, win rate, round-trip hold duration, and deterministic archetype rules."
        />
      )}

      {walletReport && !walletLoading && (
        <>
          {/* Archetype Classification Card + Custom Wallet Naming */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <Panel
              title="Deterministic Archetype Classification"
              className="lg:col-span-8"
              right={<Fingerprint className="w-4 h-4 text-emerald-400" />}
            >
              <div className="space-y-3">
                <div className="flex flex-wrap items-center gap-2.5">
                  <span className="px-3 py-1 rounded bg-emerald-500/15 border border-emerald-500/35 text-sm font-semibold text-emerald-300">
                    {walletReport.archetype.title}
                  </span>
                  {walletReport.archetype.secondaryTraits.map((tr) => (
                    <span
                      key={tr}
                      className="px-2 py-0.5 rounded bg-[#141A23] border border-[#242F3E] text-[11px] font-mono text-[#9BA7B8]"
                    >
                      {tr}
                    </span>
                  ))}
                </div>

                <p className="text-xs text-[#C6D0DC] leading-relaxed">{walletReport.archetype.summary}</p>

                {walletReport.archetype.triggeredRules.length > 0 && (
                  <div className="pt-2 space-y-2">
                    <div className="text-[10px] font-mono uppercase tracking-wider text-[#6E7B8F]">
                      Triggered Rule Thresholds
                    </div>
                    {walletReport.archetype.triggeredRules.map((r) => (
                      <div
                        key={r.ruleId}
                        className="p-2.5 rounded bg-[#10151D] border border-[#1C232D] flex flex-col sm:flex-row sm:items-center justify-between gap-1 text-xs font-mono"
                      >
                        <div>
                          <span className="text-emerald-400">{r.ruleId}</span> ·{' '}
                          <span className="font-sans text-[#E6EAEF]">{r.label}</span>
                        </div>
                        <div className="text-[11px] text-[#94A0B2]">
                          Observed: <strong className="text-[#EEF2F6]">{r.observed}</strong> (Rule: {r.threshold})
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </Panel>

            <Panel title="Custom Wallet Name" subtitle="Persisted in PostgreSQL workspace" className="lg:col-span-4">
              {status && !status.database.reachable ? (
                <SetupNotice
                  title="Database Required for Custom Labels"
                  description="Set DATABASE_URL in server/.env (or run `npm run db:local --workspace server`) to persist custom wallet names."
                  envVars={['DATABASE_URL']}
                />
              ) : (
                <form onSubmit={handleSaveLabel} className="space-y-3">
                  <div>
                    <label className="block text-[11px] text-[#7A8799] mb-1 font-mono">
                      Address: {shortenAddress(walletReport.walletAddress, 6)}
                    </label>
                    <div className="relative">
                      <Tag className="w-3.5 h-3.5 text-[#5D6B7E] absolute left-2.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={labelInput}
                        onChange={(e) => setLabelInput(e.target.value)}
                        placeholder="e.g. Main Treasury / Whale Alpha"
                        maxLength={64}
                        className="w-full pl-8 pr-3 py-1.5 bg-[#090B0E] border border-[#242E3D] rounded text-xs text-[#EEF2F6]"
                      />
                    </div>
                  </div>
                  <button
                    type="submit"
                    className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-[#04130D] cursor-pointer"
                  >
                    <Check className="w-3.5 h-3.5" /> Save Wallet Name
                  </button>
                  {labelMsg && <p className="text-[11px] text-emerald-300">{labelMsg}</p>}
                </form>
              )}
            </Panel>
          </div>

          {/* Behavioural Metrics Grid */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            <MetricCard
              label="Token Win Rate"
              value={
                walletReport.archetype.metrics.winRatePct !== null
                  ? `${walletReport.archetype.metrics.winRatePct.toFixed(1)}%`
                  : 'Insufficient'
              }
              subValue={`${walletReport.archetype.metrics.profitableTokens}/${walletReport.archetype.metrics.closedOrTradedTokens} exited tokens`}
            />
            <MetricCard
              label="Avg Hold Duration"
              value={
                walletReport.archetype.metrics.avgHoldingDurationHours !== null
                  ? walletReport.archetype.metrics.avgHoldingDurationHours >= 24
                    ? `${(walletReport.archetype.metrics.avgHoldingDurationHours / 24).toFixed(1)}d`
                    : `${walletReport.archetype.metrics.avgHoldingDurationHours.toFixed(1)}h`
                  : 'N/A'
              }
              subValue={`${walletReport.archetype.metrics.matchedRoundTrips} matched round-trips`}
            />
            <MetricCard
              label="Trade Frequency"
              value={
                walletReport.archetype.metrics.tradesPerActiveDay !== null
                  ? `${walletReport.archetype.metrics.tradesPerActiveDay.toFixed(1)} / day`
                  : `${walletReport.archetype.metrics.tradesSampled} swaps`
              }
              subValue={`${walletReport.archetype.metrics.totalBuyCount}B / ${walletReport.archetype.metrics.totalSellCount}S lifetime`}
            />
            <MetricCard
              label="Top-1 Concentration"
              value={
                walletReport.archetype.metrics.top1ConcentrationPct !== null
                  ? `${walletReport.archetype.metrics.top1ConcentrationPct.toFixed(1)}%`
                  : '—'
              }
              subValue={`Top-3: ${(walletReport.archetype.metrics.top3ConcentrationPct ?? 0).toFixed(1)}%`}
            />
            <MetricCard
              label="Launchpad DEX Share"
              value={
                walletReport.archetype.metrics.launchpadDexTradeSharePct !== null
                  ? `${walletReport.archetype.metrics.launchpadDexTradeSharePct.toFixed(1)}%`
                  : '—'
              }
              subValue="Pump.fun / PumpSwap / DBC"
            />
            <MetricCard
              label="Profit Factor"
              value={
                walletReport.archetype.metrics.profitFactor !== null
                  ? `${walletReport.archetype.metrics.profitFactor.toFixed(2)}x`
                  : '—'
              }
              subValue={`Realized: ${formatSignedUsd(walletReport.archetype.metrics.realizedPnlUsd, true)}`}
            />
          </div>

          {/* DEX Trades & SPL Transfers Ledger */}
          <Panel
            title="On-Chain Activity Ledger"
            noPadding
            right={
              <div className="inline-flex rounded bg-[#090B0E] p-0.5 border border-[#1E2632] text-xs">
                <button
                  type="button"
                  onClick={() => setLedgerTab('trades')}
                  className={`px-2.5 py-1 rounded cursor-pointer ${
                    ledgerTab === 'trades' ? 'bg-[#18212D] text-[#EEF2F6]' : 'text-[#7A8799]'
                  }`}
                >
                  DEX Trades ({walletReport.recentTrades.length})
                </button>
                <button
                  type="button"
                  onClick={() => setLedgerTab('transfers')}
                  className={`px-2.5 py-1 rounded cursor-pointer ${
                    ledgerTab === 'transfers' ? 'bg-[#18212D] text-[#EEF2F6]' : 'text-[#7A8799]'
                  }`}
                >
                  SPL Transfers ({walletReport.recentTransfers.length})
                </button>
              </div>
            }
          >
            {ledgerTab === 'trades' ? (
              walletReport.recentTrades.length === 0 ? (
                <div className="p-5 text-xs text-[#7A8799]">
                  No DEX trades returned by CoinGecko for this wallet in the default lookback window.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left font-mono">
                    <thead className="bg-[#0B0E13] text-[10px] uppercase text-[#6E7B8F] border-b border-[#1C232D]">
                      <tr>
                        <th className="px-4 py-2">Time</th>
                        <th className="px-4 py-2">Side</th>
                        <th className="px-4 py-2">Venue</th>
                        <th className="px-4 py-2">Sold → Bought</th>
                        <th className="px-4 py-2 text-right">Volume USD</th>
                        <th className="px-4 py-2 text-right">Solscan</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#161C24]">
                      {walletReport.recentTrades.map((t) => (
                        <tr key={t.id} className="hover:bg-[#121720]">
                          <td className="px-4 py-2 text-[#8896A8]">{formatRelativeAge(t.timestamp)}</td>
                          <td className="px-4 py-2">
                            <span className={t.kind === 'buy' ? 'text-emerald-400 uppercase' : 'text-red-400 uppercase'}>
                              {t.kind}
                            </span>
                          </td>
                          <td className="px-4 py-2 text-[#B8C4D4]">{t.dex}</td>
                          <td className="px-4 py-2 text-[#C6D0DC]">
                            {formatQuantity(t.fromAmount)} ({shortenAddress(t.fromTokenAddress, 3)}) →{' '}
                            {formatQuantity(t.toAmount)} ({shortenAddress(t.toTokenAddress, 3)})
                          </td>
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
              )
            ) : walletReport.recentTransfers.length === 0 ? (
              <div className="p-5 text-xs text-[#7A8799]">
                No SPL token transfers returned in the 7-day CoinGecko window. Note: CoinGecko excludes native SOL transfers from the SPL transfers endpoint.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left font-mono">
                  <thead className="bg-[#0B0E13] text-[10px] uppercase text-[#6E7B8F] border-b border-[#1C232D]">
                    <tr>
                      <th className="px-4 py-2">Time</th>
                      <th className="px-4 py-2">Dir</th>
                      <th className="px-4 py-2">Token</th>
                      <th className="px-4 py-2 text-right">Amount</th>
                      <th className="px-4 py-2">Counterparty</th>
                      <th className="px-4 py-2 text-right">Solscan</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#161C24]">
                    {walletReport.recentTransfers.map((tr) => (
                      <tr key={tr.id} className="hover:bg-[#121720]">
                        <td className="px-4 py-2 text-[#8896A8]">{formatRelativeAge(tr.timestamp)}</td>
                        <td className="px-4 py-2">
                          <span className={tr.direction === 'in' ? 'text-emerald-400 uppercase' : 'text-amber-400 uppercase'}>
                            {tr.direction}
                          </span>
                        </td>
                        <td className="px-4 py-2 text-[#EEF2F6] font-sans">{tr.symbol ?? shortenAddress(tr.tokenAddress)}</td>
                        <td className="px-4 py-2 text-right text-[#C6D0DC]">{formatQuantity(tr.amount)}</td>
                        <td className="px-4 py-2 text-[#8896A8]">
                          {shortenAddress(tr.direction === 'in' ? tr.fromAddress : tr.toAddress, 5)}
                        </td>
                        <td className="px-4 py-2 text-right">
                          <a
                            href={`https://solscan.io/tx/${tr.txHash}`}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-[#7A8799] hover:text-emerald-400"
                          >
                            {shortenAddress(tr.txHash, 4)} <ExternalLink className="w-3 h-3" />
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
    </div>
  );
}
