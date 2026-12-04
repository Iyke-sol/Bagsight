import React, { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Bot, CheckCircle2, FileCheck2, Loader2, Send, ShieldCheck, Trash2, Wrench } from 'lucide-react';
import { useAppState } from '../context/AppStateContext';
import {
  api,
  ApiClientError,
  validateSolanaPublicInput,
  type CitedStatement,
  type EvidencePacket,
} from '../lib/api';
import { CitedText, ErrorBanner, Panel, SetupNotice, WalletSearchBar } from '../components/ui';
import { formatRelativeAge, shortenAddress } from '../lib/format';

interface ConversationTurn {
  id: string;
  walletAddress?: string;
  question: string;
  mode: string;
  statements: CitedStatement[];
  answerMarkdown: string;
  toolCalls: Array<{ tool: string; args: Record<string, unknown>; evidenceAdded: number }>;
  validation: {
    valid: boolean;
    usedEvidenceIds: string[];
    rejectedCitationIds: string[];
    rejectedUncitedCount: number;
    causalRewritesCount: number;
  };
  evidencePacket: EvidencePacket;
  generatedAt: string;
  disclosure: string;
}

export function AgentPage() {
  const [searchParams] = useSearchParams();
  const {
    status,
    refreshStatus,
    walletInput,
    activeWallet,
    walletReport,
    walletLoading,
    analyzeWallet,
  } = useAppState();
  const tokenParam = searchParams.get('token') ?? '';

  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [question, setQuestion] = useState('');
  const [turns, setTurns] = useState<ConversationTurn[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [activePacket, setActivePacket] = useState<EvidencePacket | null>(null);
  const [highlightEv, setHighlightEv] = useState<string | null>(null);

  // Whenever the active wallet changes to a different address, clear previous wallet's
  // conversation turns and receipts so old wallet data never shows under a newly entered wallet.
  const prevWalletRef = useRef<string>(activeWallet);
  useEffect(() => {
    if (prevWalletRef.current && prevWalletRef.current !== activeWallet) {
      setTurns([]);
      setActivePacket(null);
      setHighlightEv(null);
      setError(null);
    }
    prevWalletRef.current = activeWallet;
  }, [activeWallet]);

  useEffect(() => {
    api
      .getAgentSuggestions()
      .then((r) => setSuggestions(r.suggestions))
      .catch(() => undefined);
  }, []);

  const ask = async (q: string) => {
    const clean = q.trim();
    if (!clean) return;

    // Always prioritize whatever address is currently in the wallet input bar!
    // Never fall back to a stale `walletReport.walletAddress` when the input bar changed or was cleared.
    let targetWallet: string | undefined;
    const rawTyped = walletInput.trim();
    if (rawTyped.length > 0) {
      const check = validateSolanaPublicInput(rawTyped);
      if (!check.valid) {
        setError(check.error ?? 'Enter a valid Solana public wallet address or clear the wallet input.');
        return;
      }
      targetWallet = check.normalized;
      // Sync global portfolio state if the user typed/edited an address without clicking Analyze yet
      if (targetWallet !== walletReport?.walletAddress && !walletLoading) {
        void analyzeWallet(targetWallet);
      }
    }

    setLoading(true);
    setError(null);
    try {
      const res = await api.queryAgent({
        question: clean,
        walletAddress: targetWallet,
        tokenAddress: tokenParam || undefined,
      });
      const turn: ConversationTurn = {
        id: res.evidencePacket.packetId,
        walletAddress: targetWallet,
        question: res.question,
        mode: res.mode,
        statements: res.statements,
        answerMarkdown: res.answerMarkdown,
        toolCalls: res.toolCalls,
        validation: res.validation,
        evidencePacket: res.evidencePacket,
        generatedAt: res.generatedAt,
        disclosure: res.disclosure,
      };
      setTurns((prev) => [turn, ...prev.filter((t) => !targetWallet || t.walletAddress === targetWallet)]);
      setActivePacket(res.evidencePacket);
      setQuestion('');
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'AI Agent query failed.');
    } finally {
      setLoading(false);
    }
  };

  // Displayed wallet badge reflects current input / active wallet — never a stale previous wallet
  const displayedWallet = walletInput.trim() || activeWallet;

  return (
    <div className="space-y-5">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold text-[#EEF2F6]">Evidence-Locked AI Research Agent</h1>
          <p className="text-xs text-[#7A8799] mt-0.5">
            Answers strictly via verified CoinGecko backend tools. Every factual claim requires a valid{' '}
            <code className="text-emerald-300">[EV-…]</code> receipt; uncited or invalid claims are rejected.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono">
          <span className="px-2.5 py-1 rounded bg-[#10151D] border border-[#1E2734] text-[#9BA7B8]">
            LLM: {status?.llm.configured ? `${status.llm.provider} (${status.llm.model})` : 'Deterministic Tool Mode'}
          </span>
          {displayedWallet && (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-emerald-500/10 border border-emerald-500/30 text-emerald-300">
              {walletLoading && <Loader2 className="w-3 h-3 animate-spin" />}
              Wallet: {shortenAddress(displayedWallet)}
            </span>
          )}
          {tokenParam && (
            <span className="px-2.5 py-1 rounded bg-teal-500/10 border border-teal-500/30 text-teal-300">
              Token: {shortenAddress(tokenParam)}
            </span>
          )}
          {turns.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setTurns([]);
                setActivePacket(null);
              }}
              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#121720] hover:bg-[#19212D] border border-[#222B38] text-[#8896A8] hover:text-[#EEF2F6] cursor-pointer"
            >
              <Trash2 className="w-3 h-3" /> Clear
            </button>
          )}
        </div>
      </div>

      <WalletSearchBar compact />

      {status && !status.coingecko.configured && (
        <SetupNotice
          title="CoinGecko Analyst API Key Required"
          description="The AI Agent is forbidden from using unverified pretraining memory for prices or balances. Set COINGECKO_API_KEY in server/.env so its data tools can retrieve real evidence."
          envVars={['COINGECKO_API_KEY']}
          onRetry={() => void refreshStatus()}
        />
      )}

      {status && status.coingecko.configured && !status.llm.configured && (
        <div className="bg-[#0E1319] border border-[#222D3C] rounded-md px-4 py-2.5 text-xs text-[#94A0B2]">
          <strong className="text-[#DCE3EC]">LLM Note:</strong> Server variables{' '}
          <code className="text-emerald-300 font-mono">LLM_PROVIDER</code>,{' '}
          <code className="text-emerald-300 font-mono">LLM_API_KEY</code>, and{' '}
          <code className="text-emerald-300 font-mono">LLM_MODEL</code> are not currently set. Queries execute the exact backend CoinGecko tools and return deterministic, citation-validated evidence readouts.
        </div>
      )}

      {error && <ErrorBanner message={error} />}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Left: Query Composer & Conversation */}
        <div className="lg:col-span-7 space-y-4">
          <Panel title="Research Query" right={<Bot className="w-4 h-4 text-emerald-400" />}>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void ask(question);
              }}
              className="space-y-3"
            >
              <div className="flex gap-2">
                <input
                  type="text"
                  value={question}
                  onChange={(e) => setQuestion(e.target.value)}
                  disabled={loading || !status?.coingecko.configured}
                  placeholder="Ask about portfolio liquidity risks, largest holding moves, or unusual trading flow…"
                  data-testid="agent-question-input"
                  className="flex-1 px-3 py-2 bg-[#090B0E] border border-[#242E3D] focus:border-emerald-500/60 focus:outline-none rounded text-xs text-[#EEF2F6]"
                />
                <button
                  type="submit"
                  disabled={loading || !status?.coingecko.configured || !question.trim()}
                  data-testid="agent-submit-btn"
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-xs font-semibold text-[#04130D] cursor-pointer"
                >
                  {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                  Ask
                </button>
              </div>

              {suggestions.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {suggestions.map((s) => (
                    <button
                      key={s}
                      type="button"
                      disabled={loading || !status?.coingecko.configured}
                      onClick={() => void ask(s)}
                      className="px-2.5 py-1 rounded bg-[#121821] hover:bg-[#19212D] border border-[#222C3B] text-[11px] text-[#B8C4D4] cursor-pointer"
                    >
                      {s}
                    </button>
                  ))}
                </div>
              )}
            </form>
          </Panel>

          {/* Answers Feed */}
          {turns.map((turn) => (
            <Panel
              key={turn.id}
              title={`Q: ${turn.question}`}
              subtitle={`${formatRelativeAge(turn.generatedAt)}${
                turn.walletAddress ? ` · Wallet ${shortenAddress(turn.walletAddress)}` : ''
              } · ${turn.evidencePacket.items.length} evidence items retrieved`}
              right={
                <button
                  type="button"
                  onClick={() => {
                    setActivePacket(turn.evidencePacket);
                    setHighlightEv(null);
                  }}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-500/10 border border-emerald-500/30 text-[10px] font-mono text-emerald-300 cursor-pointer"
                >
                  <FileCheck2 className="w-3 h-3" /> Inspect Packet
                </button>
              }
            >
              <div className="space-y-3 text-xs">
                {/* Tool Trace */}
                {turn.toolCalls.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {turn.toolCalls.map((tc, i) => (
                      <span
                        key={i}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#111720] border border-[#222C3A] text-[10px] font-mono text-[#9BA7B8]"
                      >
                        <Wrench className="w-2.5 h-2.5 text-emerald-400" />
                        {tc.tool} (+{tc.evidenceAdded} EV)
                      </span>
                    ))}
                  </div>
                )}

                {/* Validated Statements */}
                {turn.statements.length > 0 ? (
                  <div className="bs-stagger space-y-2.5 text-[#D5DCE6] leading-relaxed">
                    {turn.statements.map((st, idx) => (
                      <p key={idx} className="pl-3 border-l-2 border-emerald-500/40">
                        <CitedText
                          text={st.text}
                          onSelectEvidence={(id) => {
                            setActivePacket(turn.evidencePacket);
                            setHighlightEv(id);
                          }}
                        />
                      </p>
                    ))}
                  </div>
                ) : (
                  <p className="text-[#B8C4D4]">{turn.answerMarkdown}</p>
                )}

                {/* Citation Validator Telemetry */}
                <div className="pt-2.5 border-t border-[#1A222D] flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-[#6E7B8F]">
                  <span className="inline-flex items-center gap-1 text-emerald-400">
                    <ShieldCheck className="w-3.5 h-3.5" />
                    Citation Validator: {turn.validation.usedEvidenceIds.length} verified IDs
                    {turn.validation.rejectedCitationIds.length > 0 &&
                      ` · ${turn.validation.rejectedCitationIds.length} invalid stripped`}
                    {turn.validation.rejectedUncitedCount > 0 &&
                      ` · ${turn.validation.rejectedUncitedCount} uncited dropped`}
                  </span>
                  <span>{turn.mode}</span>
                </div>
                <p className="text-[11px] text-[#687588]">{turn.disclosure}</p>
              </div>
            </Panel>
          ))}
        </div>

        {/* Right: Live Evidence Packet Inspector ("Receipts") */}
        <Panel
          title="Active Evidence Packet (Receipts)"
          subtitle={
            activePacket
              ? `${activePacket.packetId} · ${activePacket.items.length} retrieved items`
              : 'Run a research query to inspect retrieved CoinGecko receipts'
          }
          className="lg:col-span-5"
        >
          {!activePacket ? (
            <div className="py-12 text-center text-xs text-[#6E7B8F]">
              Every tool execution appends timestamped CoinGecko observations here so you can audit every number cited by the AI Agent.
            </div>
          ) : (
            <div className="space-y-2 max-h-[640px] overflow-y-auto pr-1">
              {activePacket.items.map((ev) => {
                const active = highlightEv === ev.id;
                return (
                  <div
                    key={ev.id}
                    className={`p-3 rounded border text-xs ${
                      active
                        ? 'bg-emerald-950/30 border-emerald-500/60'
                        : 'bg-[#10151D] border-[#1C232D]'
                    }`}
                  >
                    <div className="flex items-center justify-between font-mono text-[11px]">
                      <span className="inline-flex items-center gap-1 text-emerald-400 font-semibold">
                        <CheckCircle2 className="w-3 h-3" /> {ev.id}
                      </span>
                      <span className="text-[10px] text-[#6E7B8F]">{formatRelativeAge(ev.retrievedAt)}</span>
                    </div>
                    <div className="mt-1 font-medium text-[#EEF2F6]">{ev.metric}</div>
                    <div className="mt-0.5 font-mono text-[11px] text-[#B8C4D4] break-words">{ev.observedValue}</div>
                    {ev.context && <div className="mt-1 text-[11px] text-[#7A8799]">{ev.context}</div>}
                    <div className="mt-1.5 text-[10px] font-mono text-[#5D6B7E] truncate">{ev.source}</div>
                  </div>
                );
              })}
            </div>
          )}
        </Panel>
      </div>
    </div>
  );
}
