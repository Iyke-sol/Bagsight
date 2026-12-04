import React, { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { ArrowLeft, Bot, ExternalLink, FileCheck2, PlusCircle, ShieldCheck } from 'lucide-react';
import { api, ApiClientError, type CitedStatement, type EvidencePacket, type ImpostorAssessment } from '../lib/api';
import {
  CitedText,
  EmptyState,
  ErrorBanner,
  EvidenceDrawer,
  MetricCard,
  Panel,
  Skeleton,
  ImpostorBadge,
  LoadingSteps, HOLDING_LOADING_STEPS,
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

export function HoldingDetailPage() {
  const { address = '' } = useParams();
  const [data, setData] = useState<Record<string, unknown> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [watchMsg, setWatchMsg] = useState<string | null>(null);
  const [drawerPacket, setDrawerPacket] = useState<EvidencePacket | null>(null);
  const [highlightEv, setHighlightEv] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!address) return;
    setLoading(true);
    setError(null);
    try {
      const res = await api.getHoldingIntelligence(address);
      setData(res);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Failed to load token intelligence.');
    } finally {
      setLoading(false);
    }
  }, [address]);

  useEffect(() => {
    void load();
  }, [load]);

  const addToWatchlist = async () => {
    try {
      await api.addWatchlistToken(address);
      setWatchMsg('Added token to persistent Watchlist.');
    } catch (err) {
      setWatchMsg(err instanceof ApiClientError ? err.message : 'Failed to add to Watchlist.');
    }
  };

  if (loading) {
    return (
      <div className="space-y-4">
        <LoadingSteps title="Analyzing token" steps={HOLDING_LOADING_STEPS} />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="space-y-4">
        <Link to="/portfolio" className="inline-flex items-center gap-1.5 text-xs text-[#94A0B2] hover:text-[#EEF2F6]">
          <ArrowLeft className="w-3.5 h-3.5" /> Back to Portfolio
        </Link>
        <ErrorBanner message={error ?? 'Token intelligence unavailable.'} onRetry={() => void load()} />
      </div>
    );
  }

  const impostor = (data.impostor as ImpostorAssessment | null | undefined) ?? null;
  const token = data.token as {
    address: string;
    name: string;
    symbol: string;
    imageUrl: string | null;
    priceUsd: number | null;
    marketCapUsd: number | null;
    fdvUsd: number | null;
    totalReserveUsd: number | null;
    volume24hUsd: number | null;
    description: string | null;
    websites: string[];
  };
  const perf = data.pricePerformance as {
    m5Pct: number | null;
    h1Pct: number | null;
    h6Pct: number | null;
    h24Pct: number | null;
  };
  const flow = data.orderFlow as {
    primaryPoolAddress: string | null;
    primaryPoolName: string | null;
    primaryDex: string | null;
    poolReserveUsd: number | null;
    baseLiquidityUsd: number | null;
    quoteLiquidityUsd: number | null;
    lockedLiquidityPct: number | null;
    buyVolume24hUsd: number | null;
    sellVolume24hUsd: number | null;
    netBuyVolume24hUsd: number | null;
    buys24h: number | null;
    sells24h: number | null;
    buyers24h: number | null;
    sellers24h: number | null;
  };
  const why = data.whyItMoved as {
    generatedBy: string;
    headline: string;
    statements: CitedStatement[];
    validationSummary: { valid: boolean; usedEvidenceIds: string[]; causalRewritesCount: number };
  };
  const packet = data.evidencePacket as EvidencePacket;
  const ohlcv = (data.ohlcv as Array<{ timestamp: string; close: number; volume: number }>) ?? [];
  const safety = data.safety as {
    gtScore: number | null;
    gtScoreDetails: Record<string, number | null>;
    mintAuthority: string | null;
    freezeAuthority: string | null;
    isHoneypot: string | null;
    holderCount: number | null;
    top10HoldersPct: number | null;
    restHoldersPct: number | null;
    developerHoldingPct: number | null;
  };
  const lpEvents = data.liquidityEvents as {
    supported: boolean;
    note: string | null;
    addUsdSampled: number;
    removeUsdSampled: number;
    events: Array<{ id: string; txHash: string; timestamp: string; kind: string; volumeUsd: number | null }>;
  };
  const holders = data.holders as {
    topHolders: Array<{
      rank: number;
      address: string;
      label: string | null;
      percentage: number | null;
      valueUsd: number | null;
      realizedPnlUsd: number | null;
      unrealizedPnlUsd: number | null;
      explorerUrl: string | null;
    }>;
    holdersHistory: Array<{ timestamp: string; count: number }>;
    topTraders: Array<{
      address: string;
      label: string | null;
      realizedPnlUsd: number | null;
      totalBuyUsd: number | null;
      totalSellUsd: number | null;
    }>;
  };
  const narratives = data.narratives as {
    news: Array<{ title: string; url: string; sourceName: string | null; postedAt: string }>;
    insights: Array<{ title: string; description: string; postedAt: string }>;
  };

  const totalFlowVol = (flow.buyVolume24hUsd ?? 0) + (flow.sellVolume24hUsd ?? 0);
  const buyRatioPct = totalFlowVol > 0 ? ((flow.buyVolume24hUsd ?? 0) / totalFlowVol) * 100 : 50;

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Link
            to="/portfolio"
            className="p-1.5 rounded bg-[#11161E] border border-[#1E2632] text-[#94A0B2] hover:text-[#EEF2F6]"
          >
            <ArrowLeft className="w-4 h-4" />
          </Link>
          {token.imageUrl && <img src={token.imageUrl} alt={token.symbol} className="w-9 h-9 rounded-full" />}
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-lg font-semibold text-[#EEF2F6]">
                {token.name} <span className="text-[#7A8799] font-mono">({token.symbol})</span>
              </h1>
              <a
                href={`https://solscan.io/token/${token.address}`}
                target="_blank"
                rel="noreferrer"
                className="text-[11px] font-mono text-[#6E7B8F] hover:text-emerald-400 inline-flex items-center gap-1"
              >
                {shortenAddress(token.address, 6)} <ExternalLink className="w-3 h-3" />
              </a>
            </div>
            <p className="text-[11px] font-mono text-[#6E7B8F]">
              Updated {formatRelativeAge(String(data.fetchedAt ?? ''))} · Primary DEX: {flow.primaryDex ?? 'Solana'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void addToWatchlist()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#141A22] hover:bg-[#1A222D] border border-[#263140] text-xs text-[#DCE3EC] cursor-pointer"
          >
            <PlusCircle className="w-3.5 h-3.5 text-emerald-400" /> Watch Token
          </button>
          <Link
            to={`/agent?token=${encodeURIComponent(token.address)}`}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-[#04130D]"
          >
            <Bot className="w-3.5 h-3.5" /> Ask AI About {token.symbol}
          </Link>
        </div>
      </div>

      {watchMsg && (
        <div className="px-3.5 py-2 rounded bg-emerald-950/40 border border-emerald-500/30 text-xs text-emerald-200">
          {watchMsg}
        </div>
      )}

      {impostor && (
        <div className="px-4 py-3 rounded-md border border-amber-500/40 bg-amber-950/30 text-xs text-amber-100 flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1 max-w-3xl">
            <ImpostorBadge impostor={impostor} />
            <p>
              {impostor.reason} Two projects can share a ticker, so check the mint address before trusting this
              token&apos;s price or exit value.
            </p>
          </div>
          <Link
            to={`/tokens/${encodeURIComponent(impostor.likelyOriginal.address)}`}
            className="shrink-0 px-2.5 py-1 rounded border border-amber-500/40 hover:bg-amber-500/15 text-[11px] font-mono text-amber-200"
          >
            View listed {impostor.likelyOriginal.symbol} →
          </Link>
        </div>
      )}

      {/* Top Metrics */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <MetricCard
          label="Spot Price (USD)"
          value={formatTokenPrice(token.priceUsd)}
          deltaPct={perf.h24Pct}
          subValue={`1h: ${formatPct(perf.h1Pct)} · 6h: ${formatPct(perf.h6Pct)}`}
        />
        <MetricCard
          label="Market Cap / FDV"
          value={formatUsd(token.marketCapUsd ?? token.fdvUsd, { compact: true })}
          subValue={`FDV: ${formatUsd(token.fdvUsd, { compact: true })}`}
        />
        <MetricCard
          label="24h DEX Volume"
          value={formatUsd(token.volume24hUsd, { compact: true })}
          subValue={`${flow.buys24h ?? 0} buys / ${flow.sells24h ?? 0} sells`}
        />
        <MetricCard
          label="Primary Pool Reserve"
          value={formatUsd(flow.poolReserveUsd, { compact: true })}
          subValue={`Quote side: ${formatUsd(flow.quoteLiquidityUsd, { compact: true })}`}
        />
        <MetricCard
          label="GT Safety Score"
          value={safety.gtScore !== null ? `${safety.gtScore.toFixed(1)} / 100` : 'Unscored'}
          subValue={`Holders: ${safety.holderCount?.toLocaleString() ?? '—'}`}
          accent={(safety.gtScore ?? 0) >= 70 ? 'emerald' : (safety.gtScore ?? 100) < 45 ? 'amber' : 'default'}
        />
      </div>

      {/* Prominent Section: "Why did this token move?" */}
      <Panel
        title="Why did this token move?"
        subtitle="Correlation-safe synthesis locked strictly to retrieved CoinGecko evidence receipts"
        className="border-emerald-500/30"
        right={
          <button
            type="button"
            onClick={() => {
              setDrawerPacket(packet);
              setHighlightEv(null);
            }}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/30 text-[11px] font-mono text-emerald-300 cursor-pointer"
          >
            <FileCheck2 className="w-3.5 h-3.5" />
            Inspect {packet.items.length} Evidence Receipts
          </button>
        }
      >
        <div className="space-y-2.5">
          <div className="text-sm font-semibold text-[#EEF2F6]">{why.headline}</div>
          <ul className="bs-stagger space-y-2 text-xs text-[#C6D0DC] leading-relaxed">
            {why.statements.map((st, idx) => (
              <li key={idx} className="pl-3 border-l-2 border-[#253243]">
                <CitedText
                  text={st.text}
                  onSelectEvidence={(id) => {
                    setDrawerPacket(packet);
                    setHighlightEv(id);
                  }}
                />
              </li>
            ))}
          </ul>
          <p className="pt-2 text-[11px] text-[#6E7B8F]">
            Validator status: {why.validationSummary.usedEvidenceIds.length} verified citation(s) referenced · Mode:{' '}
            <span className="font-mono">{why.generatedBy}</span> · Observational correlation only, not proof of causation.
          </p>
        </div>
      </Panel>

      {/* Price Chart + Order Flow & Token Safety */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <Panel title="Historical Hourly Price (USD)" subtitle="CoinGecko Onchain OHLCV" className="lg:col-span-8">
          {ohlcv.length > 1 ? (
            <div className="h-72 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={ohlcv}>
                  <defs>
                    <linearGradient id="ltTokenFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#14B8A6" stopOpacity={0.22} />
                      <stop offset="95%" stopColor="#14B8A6" stopOpacity={0} />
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
                    tickFormatter={(v: number) => formatTokenPrice(v)}
                    stroke="#586577"
                    fontSize={11}
                    width={82}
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
                    formatter={(val) => [formatTokenPrice(Number(val)), 'Close Price']}
                  />
                  <Area type="monotone" dataKey="close" stroke="#14B8A6" strokeWidth={1.75} fill="url(#ltTokenFill)" />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <EmptyState title="No Hourly OHLCV Returned" description="CoinGecko returned insufficient candles for this mint." />
          )}
        </Panel>

        <div className="lg:col-span-4 space-y-4">
          {/* Buy / Sell Pressure */}
          <Panel title="24h Buy / Sell Pressure" subtitle={flow.primaryPoolName ?? 'Primary Pool'}>
            <div className="space-y-3 text-xs font-mono">
              <div className="flex justify-between">
                <span className="text-emerald-400">Buy: {formatUsd(flow.buyVolume24hUsd, { compact: true })}</span>
                <span className="text-red-400">Sell: {formatUsd(flow.sellVolume24hUsd, { compact: true })}</span>
              </div>
              <div className="h-2.5 rounded overflow-hidden bg-red-500/35 flex">
                <div className="bg-emerald-500 h-full" style={{ width: `${Math.min(100, Math.max(0, buyRatioPct))}%` }} />
              </div>
              <div className="flex justify-between text-[11px] text-[#8896A8]">
                <span>
                  {flow.buys24h ?? 0} buys ({flow.buyers24h ?? '—'} buyers)
                </span>
                <span>
                  {flow.sells24h ?? 0} sells ({flow.sellers24h ?? '—'} sellers)
                </span>
              </div>
              <div className="pt-2 border-t border-[#1A222D] flex justify-between">
                <span className="text-[#7A8799] font-sans">Net 24h Buy Flow</span>
                <span
                  className={
                    (flow.netBuyVolume24hUsd ?? 0) >= 0 ? 'text-emerald-400 font-semibold' : 'text-red-400 font-semibold'
                  }
                >
                  {formatSignedUsd(flow.netBuyVolume24hUsd, true)}
                </span>
              </div>
            </div>
          </Panel>

          {/* Token Safety */}
          <Panel
            title="Token Safety & Authorities"
            right={<ShieldCheck className="w-4 h-4 text-emerald-400" />}
          >
            <dl className="space-y-2 text-xs">
              <div className="flex justify-between">
                <dt className="text-[#7A8799]">Mint Authority Revoked</dt>
                <dd className="font-mono text-[#E6EAEF]">
                  {safety.mintAuthority === 'no' ? 'YES (Safe)' : safety.mintAuthority ?? 'Unknown'}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-[#7A8799]">Freeze Authority Revoked</dt>
                <dd className="font-mono text-[#E6EAEF]">
                  {safety.freezeAuthority === 'no' ? 'YES (Safe)' : safety.freezeAuthority ?? 'Unknown'}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-[#7A8799]">Honeypot Flag</dt>
                <dd className="font-mono text-[#E6EAEF]">{safety.isHoneypot ?? 'Unknown'}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-[#7A8799]">Top-10 Holders Share</dt>
                <dd className="font-mono text-[#E6EAEF]">
                  {safety.top10HoldersPct !== null ? `${safety.top10HoldersPct.toFixed(2)}%` : '—'}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-[#7A8799]">Developer Holding</dt>
                <dd className="font-mono text-[#E6EAEF]">
                  {safety.developerHoldingPct !== null ? `${safety.developerHoldingPct.toFixed(2)}%` : '—'}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-[#7A8799]">Locked Liquidity</dt>
                <dd className="font-mono text-[#E6EAEF]">
                  {flow.lockedLiquidityPct !== null ? `${flow.lockedLiquidityPct.toFixed(1)}%` : 'Unreported'}
                </dd>
              </div>
            </dl>
          </Panel>
        </div>
      </div>

      {/* Liquidity Events + Holders & Narratives */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <Panel
          title="Pool Liquidity Additions & Removals"
          subtitle="CoinGecko /pools/{address}/liquidity_events"
          className="lg:col-span-6"
          noPadding
        >
          {lpEvents.supported && lpEvents.events.length > 0 ? (
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left font-mono">
                <thead className="bg-[#0B0E13] text-[10px] uppercase text-[#6E7B8F] border-b border-[#1C232D]">
                  <tr>
                    <th className="px-4 py-2">Time</th>
                    <th className="px-4 py-2">Event</th>
                    <th className="px-4 py-2 text-right">USD Value</th>
                    <th className="px-4 py-2 text-right">Tx</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#161C24]">
                  {lpEvents.events.slice(0, 8).map((ev) => (
                    <tr key={ev.id} className="hover:bg-[#121720]">
                      <td className="px-4 py-2 text-[#8896A8]">{formatRelativeAge(ev.timestamp)}</td>
                      <td className="px-4 py-2">
                        <span className={ev.kind === 'add' ? 'text-emerald-400 uppercase' : 'text-amber-400 uppercase'}>
                          {ev.kind}
                        </span>
                      </td>
                      <td className="px-4 py-2 text-right text-[#EEF2F6]">{formatUsd(ev.volumeUsd)}</td>
                      <td className="px-4 py-2 text-right">
                        <a
                          href={`https://solscan.io/tx/${ev.txHash}`}
                          target="_blank"
                          rel="noreferrer"
                          className="text-[#7A8799] hover:text-emerald-400"
                        >
                          {shortenAddress(ev.txHash, 4)}
                        </a>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="p-4 text-xs text-[#8C99AB] leading-relaxed">
              {lpEvents.note ?? 'No recent LP add/remove events returned for this pool.'}
            </div>
          )}
        </Panel>

        <Panel
          title="30-Day Holder Count Trajectory"
          subtitle="CoinGecko /tokens/{address}/holders_chart"
          className="lg:col-span-6"
        >
          {holders.holdersHistory.length > 1 ? (
            <div className="h-52 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={holders.holdersHistory}>
                  <CartesianGrid stroke="#18202A" strokeDasharray="3 3" vertical={false} />
                  <XAxis
                    dataKey="timestamp"
                    tickFormatter={(v: string) =>
                      new Date(v).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
                    }
                    stroke="#586577"
                    fontSize={10}
                  />
                  <YAxis stroke="#586577" fontSize={10} width={56} domain={['auto', 'auto']} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#0E1217',
                      borderColor: '#263140',
                      fontSize: '12px',
                      fontFamily: 'IBM Plex Mono, monospace',
                    }}
                  />
                  <Bar dataKey="count" fill="#10B981" radius={[2, 2, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <EmptyState
              title="Holder History Unavailable"
              description="CoinGecko did not return historical holder snapshots for this token."
            />
          )}
        </Panel>
      </div>

      {/* Top Holders & News/Insights */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <Panel title="Top On-Chain Holders & PnL" className="lg:col-span-7" noPadding>
          {holders.topHolders.length === 0 ? (
            <div className="p-4 text-xs text-[#7A8799]">Top holder records unavailable for this token.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left font-mono">
                <thead className="bg-[#0B0E13] text-[10px] uppercase text-[#6E7B8F] border-b border-[#1C232D]">
                  <tr>
                    <th className="px-4 py-2">#</th>
                    <th className="px-4 py-2">Holder</th>
                    <th className="px-4 py-2 text-right">Supply %</th>
                    <th className="px-4 py-2 text-right">USD Value</th>
                    <th className="px-4 py-2 text-right">Realized PnL</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#161C24]">
                  {holders.topHolders.slice(0, 10).map((h) => (
                    <tr key={h.address} className="hover:bg-[#121720]">
                      <td className="px-4 py-2 text-[#6E7B8F]">{h.rank}</td>
                      <td className="px-4 py-2">
                        <Link to={`/wallet?inspect=${encodeURIComponent(h.address)}`} className="text-[#DCE3EC] hover:text-emerald-400">
                          {h.label ? `${h.label} (${shortenAddress(h.address)})` : shortenAddress(h.address, 6)}
                        </Link>
                      </td>
                      <td className="px-4 py-2 text-right text-[#B8C4D4]">
                        {h.percentage !== null ? `${h.percentage.toFixed(2)}%` : '—'}
                      </td>
                      <td className="px-4 py-2 text-right text-[#EEF2F6]">
                        {formatUsd(h.valueUsd, { compact: true })}
                      </td>
                      <td
                        className={`px-4 py-2 text-right ${
                          h.realizedPnlUsd === null
                            ? 'text-[#5D6B7E]'
                            : h.realizedPnlUsd >= 0
                              ? 'text-emerald-400'
                              : 'text-red-400'
                        }`}
                      >
                        {h.realizedPnlUsd !== null ? formatSignedUsd(h.realizedPnlUsd, true) : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>

        <Panel title="CoinGecko News & Coin Insights" className="lg:col-span-5">
          {narratives.news.length === 0 && narratives.insights.length === 0 ? (
            <EmptyState
              title="No Coin-Specific News Indexed"
              description="No CoinGecko news articles or AI Coin Insights are tagged to this token's CoinGecko ID."
            />
          ) : (
            <div className="space-y-3 text-xs">
              {narratives.insights.map((ins, i) => (
                <div key={i} className="p-3 rounded bg-[#11161F] border border-[#1E2734]">
                  <div className="text-[10px] font-mono uppercase text-emerald-400">Coin Insight</div>
                  <div className="font-semibold text-[#EEF2F6] mt-0.5">{ins.title}</div>
                  <p className="text-[#9BA7B8] mt-1 leading-relaxed">{ins.description}</p>
                </div>
              ))}
              {narratives.news.map((n, i) => (
                <a
                  key={i}
                  href={n.url}
                  target="_blank"
                  rel="noreferrer"
                  className="block p-2.5 rounded hover:bg-[#131922] border border-[#1A222D]"
                >
                  <div className="font-medium text-[#E6EAEF] hover:text-emerald-400">{n.title}</div>
                  <div className="text-[10px] font-mono text-[#6E7B8F] mt-1">
                    {n.sourceName ?? 'Crypto News'} · {formatTimestamp(n.postedAt)}
                  </div>
                </a>
              ))}
            </div>
          )}
        </Panel>
      </div>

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
