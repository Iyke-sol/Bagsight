import React, { useCallback, useEffect, useState } from 'react';
import { FileCheck2, Loader2, Moon, RefreshCw, Sun } from 'lucide-react';
import { useAppState } from '../context/AppStateContext';
import { api, ApiClientError, type EvidencePacket } from '../lib/api';
import {
  CitedText,
  EmptyState,
  ErrorBanner,
  EvidenceDrawer,
  Panel,
  SetupNotice,
  Skeleton,
} from '../components/ui';
import { formatTimestamp, shortenAddress } from '../lib/format';

interface BriefRecord {
  id: string;
  persisted: boolean;
  edition: 'morning' | 'evening' | 'on_demand';
  walletAddress: string | null;
  headline: string;
  marketMood: string;
  fearGreedValue: number | null;
  fearGreedClassification: string | null;
  sections: Array<{ id: string; title: string; statements: Array<{ text: string; evidenceIds: string[] }> }>;
  evidencePacket: EvidencePacket;
  generatedAt: string;
}

export function BriefsPage() {
  const { status, refreshStatus, walletInput, activeWallet, walletReport } = useAppState();
  const [briefings, setBriefings] = useState<BriefRecord[]>([]);
  const [selected, setSelected] = useState<BriefRecord | null>(null);
  const [loading, setLoading] = useState(false);
  const [generating, setGenerating] = useState<'morning' | 'evening' | 'on_demand' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [drawerPacket, setDrawerPacket] = useState<EvidencePacket | null>(null);
  const [highlightEv, setHighlightEv] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getBriefings();
      const list = (res.briefings as unknown as BriefRecord[]) ?? [];
      setBriefings(list);
      if (list.length > 0 && !selected) setSelected(list[0]!);
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }, [selected]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleGenerate = async (edition: 'morning' | 'evening' | 'on_demand') => {
    setGenerating(edition);
    setError(null);
    try {
      const targetWallet = walletInput.trim() || activeWallet || walletReport?.walletAddress;
      const res = await api.generateBriefing(edition, targetWallet);
      const fresh = res.briefing as unknown as BriefRecord;
      setSelected(fresh);
      setBriefings((prev) => [fresh, ...prev.filter((b) => b.id !== fresh.id)]);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Briefing generation failed — no fabricated briefing will be shown.');
    } finally {
      setGenerating(null);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold text-[#EEF2F6]">Morning & Evening Market Briefings</h1>
          <p className="text-xs text-[#7A8799] mt-0.5">
            Scheduled and on-demand briefings synthesized strictly from live CoinGecko Global, Solana DEX liquidity, RWA, News, and tracked portfolio evidence.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={generating !== null || !status?.coingecko.configured}
            onClick={() => void handleGenerate('morning')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#141A22] hover:bg-[#1B232E] disabled:opacity-50 border border-[#253040] text-xs text-[#DCE3EC] cursor-pointer"
          >
            {generating === 'morning' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sun className="w-3.5 h-3.5 text-amber-300" />}
            Generate Morning Brief
          </button>
          <button
            type="button"
            disabled={generating !== null || !status?.coingecko.configured}
            onClick={() => void handleGenerate('evening')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-xs font-semibold text-[#04130D] cursor-pointer"
          >
            {generating === 'evening' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Moon className="w-3.5 h-3.5" />}
            Generate Evening Brief
          </button>
        </div>
      </div>

      {status && !status.coingecko.configured && (
        <SetupNotice
          title="CoinGecko API Key Required for Briefings"
          description="Briefings are never fabricated. Configure COINGECKO_API_KEY in server/.env to generate verified Morning & Evening Briefs."
          envVars={['COINGECKO_API_KEY']}
          onRetry={() => void refreshStatus()}
        />
      )}

      {error && <ErrorBanner message={error} />}
      {loading && <Skeleton className="h-64" />}

      {!loading && !selected && status?.coingecko.configured && (
        <EmptyState
          title="No Briefing Generated Yet"
          description="Scheduled workers run at 07:00 and 19:00 UTC, or click 'Generate Morning Brief' / 'Generate Evening Brief' above to compile one immediately from live CoinGecko data."
        >
          <button
            type="button"
            onClick={() => void handleGenerate('on_demand')}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-[#04130D] cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" /> Compile Live Briefing Now
          </button>
        </EmptyState>
      )}

      {selected && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* Active Briefing Reader */}
          <Panel
            title={selected.headline}
            subtitle={`Generated ${formatTimestamp(selected.generatedAt)} · Edition: ${selected.edition.toUpperCase()} · ${
              selected.persisted ? 'Stored in PostgreSQL' : 'Session snapshot (PostgreSQL unconfigured)'
            }${selected.walletAddress ? ` · Wallet ${shortenAddress(selected.walletAddress)}` : ''}`}
            className="lg:col-span-8"
            right={
              <button
                type="button"
                onClick={() => {
                  setDrawerPacket(selected.evidencePacket);
                  setHighlightEv(null);
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/30 text-[11px] font-mono text-emerald-300 cursor-pointer"
              >
                <FileCheck2 className="w-3.5 h-3.5" />
                Receipts ({selected.evidencePacket.items.length})
              </button>
            }
          >
            <div className="space-y-5">
              {selected.sections.map((sec) => (
                <div key={sec.id} className="space-y-2">
                  <h3 className="text-xs font-mono uppercase tracking-wider text-emerald-400 border-b border-[#1A222D] pb-1">
                    {sec.title}
                  </h3>
                  <ul className="bs-stagger space-y-2 text-xs text-[#C6D0DC] leading-relaxed">
                    {sec.statements.map((st, idx) => (
                      <li key={idx} className="pl-3 border-l-2 border-[#253243]">
                        <CitedText
                          text={st.text}
                          onSelectEvidence={(id) => {
                            setDrawerPacket(selected.evidencePacket);
                            setHighlightEv(id);
                          }}
                        />
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </Panel>

          {/* Briefing Archive */}
          <Panel
            title={`Briefing History (${briefings.length})`}
            subtitle={
              status?.database.reachable
                ? 'Persisted in PostgreSQL'
                : 'Configure DATABASE_URL to persist briefing history across restarts'
            }
            className="lg:col-span-4"
          >
            <div className="space-y-2 max-h-[520px] overflow-y-auto">
              {briefings.map((b) => (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => setSelected(b)}
                  className={`w-full text-left p-3 rounded border text-xs cursor-pointer transition-colors ${
                    b.id === selected.id
                      ? 'bg-[#141E28] border-emerald-500/40'
                      : 'bg-[#10151D] border-[#1C232D] hover:bg-[#141A24]'
                  }`}
                >
                  <div className="flex items-center justify-between font-mono text-[10px] text-[#6E7B8F]">
                    <span className="uppercase text-emerald-400">{b.edition}</span>
                    <span>{formatTimestamp(b.generatedAt)}</span>
                  </div>
                  <div className="mt-1 font-medium text-[#EEF2F6] line-clamp-2">{b.headline}</div>
                </button>
              ))}
            </div>
          </Panel>
        </div>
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
