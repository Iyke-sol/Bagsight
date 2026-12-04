import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Bell, CheckCheck, Plus, RefreshCw, Search, Trash2 } from 'lucide-react';
import { useAppState } from '../context/AppStateContext';
import { api, ApiClientError } from '../lib/api';
import { EmptyState, ErrorBanner, Panel, SetupNotice, Skeleton } from '../components/ui';
import { formatPct, formatRelativeAge, formatTokenPrice, formatUsd, shortenAddress } from '../lib/format';

interface WatchItem {
  id: string;
  tokenAddress: string;
  symbol: string;
  name: string;
  imageUrl: string | null;
  addedAt: string;
  live: {
    status: 'live' | 'stale' | 'unavailable';
    fetchedAt: string | null;
    priceUsd: number | null;
    priceChange24hPct: number | null;
    priceDeltaSinceAddedPct: number | null;
    volume24hUsd: number | null;
    totalReserveUsd: number | null;
    liquidityDeltaSinceAddedPct: number | null;
  };
}

export function WatchlistPage() {
  const { status, refreshStatus, refreshUnreadAlerts } = useAppState();
  const [items, setItems] = useState<WatchItem[]>([]);
  const [rules, setRules] = useState<Array<Record<string, unknown>>>([]);
  const [notifications, setNotifications] = useState<Array<Record<string, unknown>>>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Add token search / mint input
  const [searchQ, setSearchQ] = useState('');
  const [searchResults, setSearchResults] = useState<
    Array<{ tokenAddress: string; symbol: string; name: string; priceUsd: number | null; reserveUsd: number | null }>
  >([]);
  const [mintInput, setMintInput] = useState('');

  // Alert rule form
  const [ruleMint, setRuleMint] = useState('');
  const [ruleMetric, setRuleMetric] = useState('price_below');
  const [ruleThreshold, setRuleThreshold] = useState('');
  const [actionFeedback, setActionFeedback] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!status?.database.reachable) return;
    setLoading(true);
    setError(null);
    try {
      const res = await api.getWatchlist();
      const loadedItems = (res.items as WatchItem[]) ?? [];
      setItems(loadedItems);
      setRules((res.rules as Array<Record<string, unknown>>) ?? []);
      setNotifications((res.notifications as Array<Record<string, unknown>>) ?? []);
      if (loadedItems.length > 0 && !ruleMint) setRuleMint(loadedItems[0]!.tokenAddress);
      void refreshUnreadAlerts();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Failed to load persistent watchlist.');
    } finally {
      setLoading(false);
    }
  }, [status?.database.reachable, ruleMint, refreshUnreadAlerts]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!searchQ.trim()) return;
    try {
      const res = await api.searchTokens(searchQ.trim());
      setSearchResults(res.results);
    } catch (err) {
      setActionFeedback(err instanceof ApiClientError ? err.message : 'Token search failed.');
    }
  };

  const handleAddMint = async (mint: string) => {
    try {
      await api.addWatchlistToken(mint.trim());
      setMintInput('');
      setSearchResults([]);
      setActionFeedback('Added token to PostgreSQL watchlist.');
      await load();
    } catch (err) {
      setActionFeedback(err instanceof ApiClientError ? err.message : 'Could not add token.');
    }
  };

  const handleRemoveItem = async (id: string) => {
    await api.removeWatchlistToken(id);
    await load();
  };

  const handleCreateRule = async (e: React.FormEvent) => {
    e.preventDefault();
    const num = Number(ruleThreshold);
    if (!ruleMint || !Number.isFinite(num)) return;
    try {
      const match = items.find((i) => i.tokenAddress === ruleMint);
      await api.createAlertRule({
        tokenAddress: ruleMint,
        symbol: match?.symbol,
        metric: ruleMetric,
        threshold: num,
      });
      setRuleThreshold('');
      setActionFeedback('Created alert rule and evaluated live market data.');
      await load();
    } catch (err) {
      setActionFeedback(err instanceof ApiClientError ? err.message : 'Failed to create alert rule.');
    }
  };

  const handleEvaluateNow = async () => {
    try {
      const res = await api.checkAlertsNow();
      setActionFeedback(`Checked ${res.checkedRules} rule(s) against CoinGecko; ${res.triggeredCount} triggered.`);
      await load();
    } catch (err) {
      setActionFeedback(err instanceof ApiClientError ? err.message : 'Alert check failed.');
    }
  };

  const handleMarkRead = async () => {
    await api.markNotificationsRead();
    await load();
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold text-[#EEF2F6]">Watchlist, Alert Thresholds & Notification Centre</h1>
          <p className="text-xs text-[#7A8799] mt-0.5">
            PostgreSQL-persisted Solana token monitoring with real-data price, liquidity, and volume alert triggers.
          </p>
        </div>
        {status?.database.reachable && (
          <button
            type="button"
            onClick={() => void handleEvaluateNow()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#141A22] hover:bg-[#1B232E] border border-[#253040] text-xs text-[#DCE3EC] cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" /> Evaluate Alerts Now
          </button>
        )}
      </div>

      {/* Honest Database Setup Screen when PostgreSQL is unconfigured/unreachable */}
      {status && !status.database.reachable && (
        <SetupNotice
          title="PostgreSQL Database Required for Persistent Watchlists & Alerts"
          description={
            status.database.message ??
            'LONG TAIL never fakes persistence in memory. Start PostgreSQL (or run `npm run db:local --workspace server` + `npm run db:push --workspace server`) and set DATABASE_URL in server/.env.'
          }
          envVars={['DATABASE_URL']}
          onRetry={() => void refreshStatus()}
        />
      )}

      {error && <ErrorBanner message={error} onRetry={() => void load()} />}
      {actionFeedback && (
        <div className="px-3.5 py-2 rounded bg-emerald-950/35 border border-emerald-500/30 text-xs text-emerald-200">
          {actionFeedback}
        </div>
      )}

      {status?.database.reachable && (
        <>
          {/* Add Token by Search or Mint */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <Panel title="Search Solana Tokens (CoinGecko Onchain)" subtitle="Find any indexed Solana SPL token">
              <form onSubmit={handleSearch} className="flex gap-2">
                <div className="relative flex-1">
                  <Search className="w-3.5 h-3.5 text-[#5D6B7E] absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={searchQ}
                    onChange={(e) => setSearchQ(e.target.value)}
                    placeholder="Search symbol or name (e.g. BONK, JUP, SOL)…"
                    className="w-full pl-8 pr-3 py-1.5 bg-[#090B0E] border border-[#242E3D] rounded text-xs text-[#EEF2F6]"
                  />
                </div>
                <button
                  type="submit"
                  className="px-3 py-1.5 rounded bg-[#161E29] hover:bg-[#1E2836] border border-[#283445] text-xs font-medium text-[#DCE3EC] cursor-pointer"
                >
                  Search
                </button>
              </form>
              {searchResults.length > 0 && (
                <div className="mt-3 divide-y divide-[#18202A] border border-[#1C232D] rounded max-h-48 overflow-y-auto">
                  {searchResults.map((r) => (
                    <div key={r.tokenAddress} className="px-3 py-2 flex items-center justify-between text-xs">
                      <div>
                        <span className="font-semibold text-[#EEF2F6]">{r.symbol}</span>{' '}
                        <span className="text-[#7A8799]">{r.name}</span>
                        <div className="text-[10px] font-mono text-[#6E7B8F]">
                          {formatTokenPrice(r.priceUsd)} · Pool TVL {formatUsd(r.reserveUsd, { compact: true })}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleAddMint(r.tokenAddress)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-[11px] font-semibold text-[#04130D] cursor-pointer"
                      >
                        <Plus className="w-3 h-3" /> Add
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </Panel>

            <Panel title="Add Directly by Solana Mint Address" attribution={false} subtitle="Validates 32-byte base58 SPL mint">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleAddMint(mintInput);
                }}
                className="flex gap-2"
              >
                <input
                  type="text"
                  value={mintInput}
                  onChange={(e) => setMintInput(e.target.value)}
                  placeholder="Paste Solana token mint address…"
                  className="flex-1 px-3 py-1.5 bg-[#090B0E] border border-[#242E3D] rounded text-xs font-mono text-[#EEF2F6]"
                />
                <button
                  type="submit"
                  className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-[#04130D] cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" /> Track Mint
                </button>
              </form>
            </Panel>
          </div>

          {loading && <Skeleton className="h-52" />}

          {/* Watchlist Table */}
          <Panel title={`Tracked Watchlist (${items.length})`} noPadding>
            {items.length === 0 ? (
              <div className="p-6">
                <EmptyState
                  title="Watchlist Empty"
                  description="Search or paste a Solana token mint above, or click '+' next to any portfolio holding."
                />
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left font-mono">
                  <thead className="bg-[#0B0E13] text-[10px] uppercase text-[#6E7B8F] border-b border-[#1C232D]">
                    <tr>
                      <th className="px-4 py-2.5">Asset</th>
                      <th className="px-3 py-2.5">Data Status</th>
                      <th className="px-3 py-2.5 text-right">Live Price</th>
                      <th className="px-3 py-2.5 text-right">24h Change</th>
                      <th className="px-3 py-2.5 text-right">Since Added</th>
                      <th className="px-3 py-2.5 text-right">Pool Reserve</th>
                      <th className="px-3 py-2.5 text-right">24h Volume</th>
                      <th className="px-4 py-2.5 text-right">Remove</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#161C24]">
                    {items.map((it) => (
                      <tr key={it.id} className="hover:bg-[#121720]">
                        <td className="px-4 py-2.5 font-sans">
                          <Link
                            to={`/tokens/${encodeURIComponent(it.tokenAddress)}`}
                            className="font-semibold text-[#EEF2F6] hover:text-emerald-400"
                          >
                            {it.symbol}
                          </Link>
                          <div className="text-[10px] font-mono text-[#6E7B8F]">
                            {shortenAddress(it.tokenAddress)}
                          </div>
                        </td>
                        <td className="px-3 py-2.5">
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] uppercase ${
                              it.live.status === 'live'
                                ? 'bg-emerald-500/15 text-emerald-400'
                                : it.live.status === 'stale'
                                  ? 'bg-amber-500/15 text-amber-300'
                                  : 'bg-slate-500/15 text-slate-400'
                            }`}
                          >
                            {it.live.status}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 text-right text-[#EEF2F6]">
                          {formatTokenPrice(it.live.priceUsd)}
                        </td>
                        <td
                          className={`px-3 py-2.5 text-right ${
                            (it.live.priceChange24hPct ?? 0) >= 0 ? 'text-emerald-400' : 'text-red-400'
                          }`}
                        >
                          {formatPct(it.live.priceChange24hPct)}
                        </td>
                        <td
                          className={`px-3 py-2.5 text-right ${
                            (it.live.priceDeltaSinceAddedPct ?? 0) >= 0 ? 'text-emerald-400' : 'text-red-400'
                          }`}
                        >
                          {formatPct(it.live.priceDeltaSinceAddedPct)}
                        </td>
                        <td className="px-3 py-2.5 text-right text-[#B8C4D4]">
                          {formatUsd(it.live.totalReserveUsd, { compact: true })}
                        </td>
                        <td className="px-3 py-2.5 text-right text-[#B8C4D4]">
                          {formatUsd(it.live.volume24hUsd, { compact: true })}
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          <button
                            type="button"
                            onClick={() => void handleRemoveItem(it.id)}
                            className="p-1 rounded hover:bg-red-500/15 text-[#7A8799] hover:text-red-400 cursor-pointer"
                            aria-label={`Remove ${it.symbol}`}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>

          {/* Configure Alert Thresholds + In-App Notification Centre */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <Panel title="Configure Alert Threshold" attribution={false} className="lg:col-span-5">
              <form onSubmit={handleCreateRule} className="space-y-3 text-xs">
                <div>
                  <label className="block text-[11px] text-[#7A8799] mb-1">Token Mint Address</label>
                  <input
                    type="text"
                    value={ruleMint}
                    onChange={(e) => setRuleMint(e.target.value)}
                    placeholder="Solana mint address"
                    className="w-full px-3 py-1.5 bg-[#090B0E] border border-[#242E3D] rounded font-mono text-[#EEF2F6]"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[11px] text-[#7A8799] mb-1">Condition</label>
                    <select
                      value={ruleMetric}
                      onChange={(e) => setRuleMetric(e.target.value)}
                      className="w-full px-2.5 py-1.5 bg-[#090B0E] border border-[#242E3D] rounded text-[#EEF2F6]"
                    >
                      <option value="price_above">Price &gt;= USD</option>
                      <option value="price_below">Price &lt;= USD</option>
                      <option value="price_change_24h_pct_above">24h % &gt;=</option>
                      <option value="price_change_24h_pct_below">24h % &lt;=</option>
                      <option value="liquidity_below_usd">Pool Reserve &lt;= USD</option>
                      <option value="liquidity_drop_pct">Reserve Drop &gt;= %</option>
                      <option value="volume_24h_above_usd">24h Vol &gt;= USD</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] text-[#7A8799] mb-1">Threshold</label>
                    <input
                      type="number"
                      step="any"
                      value={ruleThreshold}
                      onChange={(e) => setRuleThreshold(e.target.value)}
                      placeholder="e.g. 150"
                      className="w-full px-3 py-1.5 bg-[#090B0E] border border-[#242E3D] rounded font-mono text-[#EEF2F6]"
                    />
                  </div>
                </div>
                <button
                  type="submit"
                  className="w-full py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 font-semibold text-[#04130D] cursor-pointer"
                >
                  Create Persistent Alert Rule
                </button>
              </form>

              {rules.length > 0 && (
                <div className="mt-4 pt-3 border-t border-[#1C232D] space-y-1.5">
                  <div className="text-[10px] font-mono uppercase text-[#6E7B8F]">Active Rules ({rules.length})</div>
                  {rules.map((r) => (
                    <div
                      key={String(r.id)}
                      className="px-2.5 py-1.5 rounded bg-[#10151D] border border-[#1C232D] flex items-center justify-between text-xs font-mono"
                    >
                      <span>
                        <strong className="text-[#EEF2F6]">{String(r.symbol)}</strong> · {String(r.metric)} :{' '}
                        {String(r.threshold)}
                      </span>
                      <button
                        type="button"
                        onClick={async () => {
                          await api.deleteAlertRule(String(r.id));
                          await load();
                        }}
                        className="text-[#7A8799] hover:text-red-400 cursor-pointer"
                        aria-label="Delete alert rule"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </Panel>

            <Panel
              title={`In-App Notification Centre (${notifications.length})`}
              subtitle="Triggered strictly when live CoinGecko market metrics satisfy configured thresholds"
              className="lg:col-span-7"
              right={
                notifications.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => void handleMarkRead()}
                    className="inline-flex items-center gap-1 text-xs text-emerald-400 hover:underline cursor-pointer"
                  >
                    <CheckCheck className="w-3.5 h-3.5" /> Mark All Read
                  </button>
                ) : undefined
              }
            >
              {notifications.length === 0 ? (
                <EmptyState
                  title="No Triggered Alerts Yet"
                  description="Configured rules are checked periodically by the background worker and whenever you click 'Evaluate Alerts Now'."
                />
              ) : (
                <div className="space-y-2 max-h-80 overflow-y-auto">
                  {notifications.map((n) => {
                    const unread = n.readAt === null;
                    return (
                      <div
                        key={String(n.id)}
                        className={`p-3 rounded border text-xs ${
                          unread
                            ? 'bg-emerald-950/20 border-emerald-500/35'
                            : 'bg-[#10151D] border-[#1C232D]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5 font-semibold text-[#EEF2F6]">
                            <Bell className="w-3.5 h-3.5 text-emerald-400" />
                            {String(n.symbol)} Alert Triggered
                          </span>
                          <span className="text-[10px] font-mono text-[#6E7B8F]">
                            {formatRelativeAge(String(n.triggeredAt))}
                          </span>
                        </div>
                        <p className="mt-1 text-[#C6D0DC] font-mono text-[11px]">{String(n.message)}</p>
                      </div>
                    );
                  })}
                </div>
              )}
            </Panel>
          </div>
        </>
      )}
    </div>
  );
}
