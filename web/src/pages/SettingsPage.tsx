import React from 'react';
import { CheckCircle2, RefreshCw, Shield, XCircle } from 'lucide-react';
import { useAppState } from '../context/AppStateContext';
import { MetricCard, Panel } from '../components/ui';
import { formatTimestamp } from '../lib/format';

export function SettingsPage() {
  const { status, refreshStatus } = useAppState();

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-lg font-semibold text-[#EEF2F6]">System Status, Security & API Telemetry</h1>
          <p className="text-xs text-[#7A8799] mt-0.5">
            Real-time backend configuration health, CoinGecko Analyst credit usage, cache hit ratio, and background worker schedules.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void refreshStatus()}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#141A22] hover:bg-[#1B232E] border border-[#253040] text-xs text-[#DCE3EC] cursor-pointer"
        >
          <RefreshCw className="w-3.5 h-3.5" /> Refresh Diagnostics
        </button>
      </div>

      {status && (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <MetricCard
              label="CoinGecko Pro API"
              value={status.coingecko.configured ? 'Configured' : 'Missing Key'}
              subValue={
                status.coingeckoTelemetry.apiUsage
                  ? `Plan: ${status.coingeckoTelemetry.apiUsage.plan} (${status.coingeckoTelemetry.apiUsage.rateLimitPerMinute}/min)`
                  : status.coingecko.plan
              }
              accent={status.coingecko.configured ? 'emerald' : 'amber'}
            />
            <MetricCard
              label="Monthly API Credits Left"
              value={
                status.coingeckoTelemetry.apiUsage
                  ? status.coingeckoTelemetry.apiUsage.monthlyCreditsRemaining.toLocaleString()
                  : '—'
              }
              subValue={
                status.coingeckoTelemetry.apiUsage
                  ? `of ${status.coingeckoTelemetry.apiUsage.monthlyCreditsTotal.toLocaleString()} quota`
                  : 'Verified once COINGECKO_API_KEY is active'
              }
            />
            <MetricCard
              label="PostgreSQL Persistence"
              value={status.database.reachable ? 'Connected' : status.database.configured ? 'Unreachable' : 'Unconfigured'}
              subValue="Watchlists, labels, alerts & briefs"
              accent={status.database.reachable ? 'emerald' : 'amber'}
            />
            <MetricCard
              label="Cache Performance"
              value={`${status.coingeckoTelemetry.cache.hits} hits / ${status.coingeckoTelemetry.cache.misses} misses`}
              subValue={`${status.coingeckoTelemetry.callsLastMinute}/${status.coingeckoTelemetry.localLimitPerMinute} reqs last 60s`}
            />
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <Panel title="Integration & Worker Configuration" attribution={false}>
              <dl className="space-y-2.5 text-xs">
                <div className="flex justify-between">
                  <dt className="text-[#7A8799]">Environment</dt>
                  <dd className="font-mono text-[#EEF2F6]">{status.environment}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-[#7A8799]">AI Agent LLM Provider</dt>
                  <dd className="font-mono text-[#EEF2F6]">
                    {status.llm.configured ? `${status.llm.provider} (${status.llm.model})` : 'Not configured (Deterministic mode)'}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-[#7A8799]">Solana Cluster (own RPC)</dt>
                  <dd className={`font-mono ${status.solana.cluster === 'mainnet-beta' ? 'text-amber-400' : 'text-[#EEF2F6]'}`}>
                    {status.solana.cluster}
                    {status.solana.customRpc ? ' · custom RPC' : ''}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-[#7A8799]">Live Market Stream Mode</dt>
                  <dd className="font-mono text-[#EEF2F6]">{status.websocket.fallbackMode}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-[#7A8799]">Morning Brief Cron ({status.workers.timezone})</dt>
                  <dd className="font-mono text-[#EEF2F6]">{status.workers.schedules.morningBrief}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-[#7A8799]">Evening Brief Cron ({status.workers.timezone})</dt>
                  <dd className="font-mono text-[#EEF2F6]">{status.workers.schedules.eveningBrief}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-[#7A8799]">Alert & Cache Refresh Cron</dt>
                  <dd className="font-mono text-[#EEF2F6]">{status.workers.schedules.alertAndCacheRefresh}</dd>
                </div>
              </dl>
            </Panel>

            <Panel title="Security Posture" attribution={false} right={<Shield className="w-4 h-4 text-emerald-400" />}>
              <ul className="space-y-2 text-xs text-[#B8C4D4]">
                <li className="flex items-center gap-2">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  <span>API keys (`x-cg-pro-api-key`, `LLM_API_KEY`) isolated strictly on Node.js server.</span>
                </li>
                <li className="flex items-center gap-2">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  <span>Read-only public base58 Solana wallet analysis — zero wallet connection or private keys.</span>
                </li>
                <li className="flex items-center gap-2">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  <span>Client & server secret-phrase detector rejects accidental seed phrases or 64-byte keypairs.</span>
                </li>
                <li className="flex items-center gap-2">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  <span>Upstream SSRF lock (`pro-api.coingecko.com`), Helmet headers, CORS whitelist, and HMAC workspace cookie.</span>
                </li>
              </ul>
            </Panel>
          </div>

          <Panel
            title="Verified Upstream Endpoint Health Matrix"
            subtitle="Live per-endpoint status recorded from actual backend requests"
            noPadding
          >
            {status.coingeckoTelemetry.endpointHealth.length === 0 ? (
              <div className="p-4 text-xs text-[#7A8799]">
                No upstream CoinGecko calls recorded yet in this server process.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left font-mono">
                  <thead className="bg-[#0B0E13] text-[10px] uppercase text-[#6E7B8F] border-b border-[#1C232D]">
                    <tr>
                      <th className="px-4 py-2">Operation ID</th>
                      <th className="px-4 py-2">Status</th>
                      <th className="px-4 py-2">HTTP</th>
                      <th className="px-4 py-2">Last Checked</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#161C24]">
                    {status.coingeckoTelemetry.endpointHealth.map((ep) => (
                      <tr key={ep.endpoint} className="hover:bg-[#121720]">
                        <td className="px-4 py-2 text-[#EEF2F6]">{ep.endpoint}</td>
                        <td className="px-4 py-2">
                          <span
                            className={`inline-flex items-center gap-1 ${
                              ep.status === 'ok' ? 'text-emerald-400' : 'text-amber-400'
                            }`}
                          >
                            {ep.status === 'ok' ? (
                              <CheckCircle2 className="w-3 h-3" />
                            ) : (
                              <XCircle className="w-3 h-3" />
                            )}
                            {ep.status}
                          </span>
                        </td>
                        <td className="px-4 py-2 text-[#94A0B2]">{ep.httpStatus ?? '—'}</td>
                        <td className="px-4 py-2 text-[#7A8799]">{formatTimestamp(ep.lastCheckedAt)}</td>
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
