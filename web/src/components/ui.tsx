import React, { useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ExternalLink,
  FileCheck2,
  HelpCircle,
  Loader2,
  RefreshCw,
  Search,
  ShieldAlert,
  X,
} from 'lucide-react';
import { validateSolanaPublicInput, type EvidenceItem, type EvidencePacket, type ImpostorAssessment } from '../lib/api';
import { formatRelativeAge, formatTimestamp, shortenAddress } from '../lib/format';
import { useAppState } from '../context/AppStateContext';

export const COINGECKO_API_URL = 'https://www.coingecko.com/en/api';

/**
 * Hackathon rule: "Data by CoinGecko API" must be shown wherever CoinGecko data appears.
 * Always use this component; never hand-write the attribution.
 */
export function CoinGeckoAttribution({ className = '' }: { className?: string }) {
  return (
    <a
      href={COINGECKO_API_URL}
      target="_blank"
      rel="noreferrer"
      className={`inline-flex items-center gap-1 text-[10px] font-mono text-[#6E7B8F] hover:text-emerald-400 ${className}`}
    >
      Data by CoinGecko API
      <ExternalLink className="w-2.5 h-2.5" aria-hidden="true" />
    </a>
  );
}

/** True when the visitor asked the OS for reduced motion. */
function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
}

/**
 * Terminal-style "decode": when the text changes, its digits flicker through random digits,
 * glowing emerald, and lock in left to right. It waits `delayMs` first so the card has entered
 * and the effect is actually seen. Punctuation, currency signs and letters never change, so the
 * value's shape is stable and nothing shifts. Under reduced motion the real value shows at once;
 * the final text is always exactly `text`.
 */
export function DecodeText({
  text,
  durationMs = 1200,
  delayMs = 350,
}: {
  text: string;
  durationMs?: number;
  delayMs?: number;
}) {
  const scramble = (src: string) => src.replace(/\d/g, () => String(Math.floor(Math.random() * 10)));
  const animate = !prefersReducedMotion() && /\d/.test(text);
  const [shown, setShown] = useState(() => (animate ? scramble(text) : text));
  const [decoding, setDecoding] = useState(animate);
  React.useEffect(() => {
    if (prefersReducedMotion() || !/\d/.test(text)) {
      setShown(text);
      setDecoding(false);
      return;
    }
    const chars = [...text];
    const digitIdx = chars.map((c, i) => (/\d/.test(c) ? i : -1)).filter((i) => i >= 0);
    setDecoding(true);
    let raf = 0;
    let started = 0;
    let lastFrame = 0;
    const tick = (now: number) => {
      if (!started) started = now + delayMs;
      // Re-roll digits at ~30fps so the flicker is readable rather than a blur.
      if (now - lastFrame >= 33) {
        lastFrame = now;
        const p = now < started ? 0 : Math.min(1, (now - started) / durationMs);
        const eased = 1 - Math.pow(1 - p, 2);
        const locked = Math.floor(eased * digitIdx.length);
        const out = [...chars];
        digitIdx.forEach((ci, k) => {
          if (k >= locked) out[ci] = String(Math.floor(Math.random() * 10));
        });
        setShown(out.join(''));
        if (p >= 1) {
          setShown(text);
          setDecoding(false);
          return;
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [text, durationMs, delayMs]);
  return (
    <span aria-label={text}>
      <span aria-hidden="true" className={decoding ? 'bs-decoding' : undefined} style={{ transition: 'color 400ms ease-out, text-shadow 600ms ease-out' }}>
        {shown}
      </span>
    </span>
  );
}

/**
 * The product in one sentence: what the wallet is worth on paper vs what it could realistically
 * be sold for, with the sellable share as a bar. Numbers decode in; the bar fills from zero.
 */
export function ExitHeadline({
  paperUsd,
  exitUsd,
  label,
}: {
  paperUsd: number;
  exitUsd: number;
  label?: string | null;
}) {
  if (!(paperUsd > 0)) return null;
  const pct = Math.max(0, Math.min(100, (exitUsd / paperUsd) * 100));
  const fmt = (v: number) =>
    v.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: v >= 1000 ? 0 : 2 });
  const tone = pct < 50 ? 'text-red-300' : pct < 90 ? 'text-amber-300' : 'text-emerald-300';
  const bar = pct < 50 ? 'bg-red-400 text-red-400' : pct < 90 ? 'bg-amber-400 text-amber-400' : 'bg-emerald-400 text-emerald-400';
  return (
    <section className="bs-card bs-sweep relative overflow-hidden bg-[#0E1217] border border-[#1C232D] rounded-md px-5 py-5 sm:px-6">
      <div className="text-[11px] font-mono uppercase tracking-[0.18em] text-[#6E7B8F]">
        {label ? `${label} · ` : ''}Paper value vs exit value
      </div>
      <p className="mt-2 text-xl sm:text-2xl font-semibold leading-snug text-[#C6D0DC]">
        Worth{' '}
        <span className="font-mono tabular-nums text-[#EEF2F6]">
          <DecodeText text={fmt(paperUsd)} durationMs={1400} delayMs={400} />
        </span>{' '}
        on paper.{' '}
        <span className="whitespace-nowrap">Realistically sellable for</span>{' '}
        <span className={`font-mono tabular-nums ${tone}`}>
          <DecodeText text={fmt(exitUsd)} durationMs={1900} delayMs={500} />
        </span>
        .
      </p>
      <div className="mt-4 h-1.5 rounded-full bg-[#1A222D] overflow-hidden" aria-hidden="true">
        <div className={`bs-fill h-full rounded-full ${bar}`} style={{ width: `${pct}%` }} />
      </div>
      <div className="mt-1.5 flex justify-between text-[10px] font-mono uppercase tracking-wider text-[#6E7B8F]">
        <span>{pct.toFixed(1)}% sellable at current pool depth</span>
        <CoinGeckoAttribution />
      </div>
    </section>
  );
}

export function Panel({
  title,
  subtitle,
  right,
  children,
  className = '',
  noPadding = false,
  attribution = true,
}: {
  title?: React.ReactNode;
  subtitle?: React.ReactNode;
  right?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  noPadding?: boolean;
  /** Show "Data by CoinGecko API". Set false only for panels that render no CoinGecko data (forms, config). */
  attribution?: boolean;
}) {
  // On phones the header's right-hand controls wrap under the title instead of widening the page.
  return (
    <section className={`bs-card bg-[#0E1217] border border-[#1C232D] rounded-md ${className}`}>
      {(title || right) && (
        <header className="px-4 py-3 border-b border-[#1C232D] flex flex-wrap items-start sm:items-center justify-between gap-x-3 gap-y-2">
          <div className="min-w-0 flex-1 basis-48">
            {title && <h2 className="text-xs font-semibold uppercase tracking-wider text-[#C6D0DC] break-words">{title}</h2>}
            {subtitle && <p className="text-xs text-[#6E7B8F] mt-0.5 break-words">{subtitle}</p>}
          </div>
          {right && <div className="flex flex-wrap items-center gap-2 min-w-0 max-w-full sm:shrink-0">{right}</div>}
        </header>
      )}
      <div className={noPadding ? '' : 'p-4'}>{children}</div>
      {attribution && (
        <footer className="px-4 py-1.5 border-t border-[#161C24] flex justify-end">
          <CoinGeckoAttribution />
        </footer>
      )}
    </section>
  );
}

export function MetricCard({
  label,
  value,
  subValue,
  deltaPct,
  tooltip,
  accent = 'default',
  meter,
}: {
  label: string;
  value: React.ReactNode;
  subValue?: React.ReactNode;
  deltaPct?: number | null;
  tooltip?: string;
  accent?: 'default' | 'emerald' | 'amber' | 'red';
  /** Optional 0–100 bar under the value (e.g. exit value as % of paper value). */
  meter?: { pct: number; caption: string } | null;
}) {
  const borderAccent =
    accent === 'emerald'
      ? 'border-l-2 border-l-emerald-500'
      : accent === 'amber'
        ? 'border-l-2 border-l-amber-500'
        : accent === 'red'
          ? 'border-l-2 border-l-red-500'
          : '';

  return (
    <div className={`bs-card bg-[#0E1217] border border-[#1C232D] rounded-md p-3.5 ${borderAccent}`}>
      <div className="flex items-center justify-between gap-1.5 text-[11px] font-medium uppercase tracking-wider text-[#7A8799]">
        <span>{label}</span>
        {tooltip && <TooltipInfo text={tooltip} />}
      </div>
      <div className="mt-1.5 flex flex-wrap items-baseline gap-x-2 min-w-0">
        <span className="min-w-0 [overflow-wrap:anywhere] text-xl xl:text-lg 2xl:text-xl font-semibold font-mono tabular-nums text-[#EEF2F6]">
          {typeof value === 'string' || typeof value === 'number' ? <DecodeText text={String(value)} /> : value}
        </span>
        {deltaPct !== undefined && deltaPct !== null && Number.isFinite(deltaPct) && (
          <span
            className={`text-xs font-mono tabular-nums ${
              deltaPct > 0 ? 'text-emerald-400' : deltaPct < 0 ? 'text-red-400' : 'text-[#7A8799]'
            }`}
          >
            {deltaPct > 0 ? '+' : ''}
            {deltaPct.toFixed(2)}%
          </span>
        )}
      </div>
      {subValue && <div className="mt-1 text-xs text-[#7A8799] font-mono">{subValue}</div>}
      {meter && Number.isFinite(meter.pct) && (
        <div className="mt-2.5">
          <div
            className="h-1 rounded-full bg-[#1A222D] overflow-hidden"
            role="meter"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(meter.pct)}
            aria-label={meter.caption}
          >
            <div
              key={Math.round(meter.pct * 10)}
              className={`bs-fill h-full rounded-full ${
                accent === 'red'
                  ? 'bg-red-400 text-red-400'
                  : accent === 'amber'
                    ? 'bg-amber-400 text-amber-400'
                    : 'bg-emerald-400 text-emerald-400'
              }`}
              style={{ width: `${Math.max(0, Math.min(100, meter.pct))}%` }}
            />
          </div>
          <div className="mt-1 text-[10px] font-mono uppercase tracking-wider text-[#6E7B8F]">{meter.caption}</div>
        </div>
      )}
    </div>
  );
}

export function TooltipInfo({ text }: { text: string }) {
  return (
    <span className="relative group inline-flex items-center cursor-help">
      <HelpCircle className="w-3.5 h-3.5 text-[#586577] group-hover:text-[#94A0B2] transition-colors" />
      <span className="pointer-events-none opacity-0 group-hover:opacity-100 transition-opacity absolute bottom-full right-0 mb-2 w-64 p-2.5 rounded bg-[#161C24] border border-[#283241] text-[11px] normal-case tracking-normal font-normal text-[#CFD7E2] shadow-xl z-50 leading-relaxed">
        {text}
      </span>
    </span>
  );
}

export function RiskBadge({ risk }: { risk: 'low' | 'moderate' | 'high' | 'critical' | 'unverified' | string }) {
  const styles: Record<string, string> = {
    low: 'bg-emerald-500/10 text-emerald-400 border-emerald-500/25',
    moderate: 'bg-teal-500/10 text-teal-300 border-teal-500/25',
    high: 'bg-amber-500/10 text-amber-400 border-amber-500/25',
    critical: 'bg-red-500/10 text-red-400 border-red-500/25',
    unverified: 'bg-slate-500/10 text-slate-400 border-slate-500/25',
  };
  const labels: Record<string, string> = {
    low: 'LOW IMPACT',
    moderate: 'MODERATE',
    high: 'HIGH IMPACT',
    critical: 'CRITICAL GAP',
    unverified: 'UNVERIFIED LIQ',
  };
  return (
    <span
      className={`inline-flex items-center px-2 py-0.5 rounded text-[10px] font-mono font-medium border ${
        styles[risk] ?? styles.unverified
      }`}
    >
      {labels[risk] ?? risk.toUpperCase()}
    </span>
  );
}

export const WALLET_LOADING_STEPS = [
  'Reading wallet balances',
  'Loading PnL and recent trades',
  'Measuring DEX pool depth for each holding',
  'Checking for copycat tokens',
  'Classifying wallet behaviour',
];

export const HOLDING_LOADING_STEPS = [
  'Loading token price and pools',
  'Reading buy/sell flow and liquidity events',
  'Checking holders and safety score',
  'Collecting news and market mood',
  'Writing the cited "why it moved" summary',
];

/**
 * Loading state that says what is being fetched instead of showing blank boxes. Steps advance
 * on a timer (the API is one request, so this is the usual order of work, not live progress);
 * the last step stays until the data arrives.
 */
export function LoadingSteps({ title, steps, stepMs = 2200 }: { title: string; steps: string[]; stepMs?: number }) {
  const [elapsed, setElapsed] = useState(0);
  React.useEffect(() => {
    const started = Date.now();
    const t = setInterval(() => setElapsed(Date.now() - started), 250);
    return () => clearInterval(t);
  }, []);
  const current = Math.min(Math.floor(elapsed / stepMs), steps.length - 1);
  return (
    <div className="bs-scanline bg-[#0E1217] border border-[#1C232D] rounded-md p-5" role="status" aria-live="polite">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-sm font-medium text-[#E6EAEF]">
          <Loader2 className="w-4 h-4 animate-spin text-emerald-400" aria-hidden="true" />
          {title}
        </div>
        <span className="text-[11px] font-mono text-[#6E7B8F]">{Math.floor(elapsed / 1000)}s</span>
      </div>
      <ol className="mt-3 space-y-1.5 text-xs">
        {steps.map((s, i) => (
          <li
            key={s}
            className={`flex items-center gap-2 ${
              i < current ? 'text-[#6E7B8F]' : i === current ? 'text-emerald-300' : 'text-[#3E4A5A]'
            }`}
          >
            {i < current ? (
              <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
            ) : i === current ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <span className="w-3.5 h-3.5 rounded-full border border-current inline-block" aria-hidden="true" />
            )}
            {s}
          </li>
        ))}
      </ol>
      <p className="mt-3 text-[11px] text-[#556274]">Live CoinGecko data. First load of a wallet or token usually takes 5–15 seconds.</p>
    </div>
  );
}

export function Skeleton({ className = 'h-4 w-full' }: { className?: string }) {
  return <div className={`bs-skeleton rounded ${className}`} />;
}

export function SetupNotice({
  title,
  description,
  envVars,
  actionLabel,
  onRetry,
}: {
  title: string;
  description: string;
  envVars: string[];
  actionLabel?: string;
  onRetry?: () => void;
}) {
  return (
    <div className="bg-[#0E1217] border border-amber-500/30 rounded-md p-5">
      <div className="flex items-start gap-3">
        <ShieldAlert className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
        <div className="flex-1 min-w-0">
          <h3 className="text-sm font-semibold text-[#EEF2F6]">{title}</h3>
          <p className="text-xs text-[#94A0B2] mt-1 leading-relaxed">{description}</p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <span className="text-[11px] text-[#6E7B8F]">Required in server/.env:</span>
            {envVars.map((v) => (
              <code
                key={v}
                className="px-2 py-0.5 rounded bg-[#141920] border border-[#242E3D] text-[11px] font-mono text-emerald-300"
              >
                {v}
              </code>
            ))}
          </div>
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="mt-3 inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#161D26] hover:bg-[#1E2733] border border-[#283241] text-xs font-medium text-[#DCE3EC] cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              {actionLabel ?? 'Re-check Connection'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export function ErrorBanner({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="bg-red-950/25 border border-red-500/30 rounded-md px-4 py-3 flex items-center justify-between gap-3">
      <div className="flex items-center gap-2.5 min-w-0">
        <AlertTriangle className="w-4 h-4 text-red-400 shrink-0" />
        <span className="text-xs text-red-200 break-words">{message}</span>
      </div>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-red-500/15 hover:bg-red-500/25 border border-red-500/30 text-xs text-red-200 shrink-0 cursor-pointer"
        >
          <RefreshCw className="w-3 h-3" />
          Retry
        </button>
      )}
    </div>
  );
}

export function EmptyState({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="py-10 px-4 text-center border border-dashed border-[#1E2632] rounded-md bg-[#0B0E13]">
      <p className="text-sm font-medium text-[#C6D0DC]">{title}</p>
      <p className="text-xs text-[#6E7B8F] mt-1 max-w-md mx-auto leading-relaxed">{description}</p>
      {children && <div className="mt-4 flex justify-center">{children}</div>}
    </div>
  );
}

export function EvidencePill({
  id,
  onClick,
}: {
  id: string;
  onClick?: (id: string) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onClick?.(id)}
      className="inline-flex items-center gap-1 px-1.5 py-0.5 mx-0.5 rounded bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/30 text-[10px] font-mono text-emerald-300 align-baseline cursor-pointer transition-colors"
      title={`Inspect evidence receipt ${id}`}
    >
      <FileCheck2 className="w-2.5 h-2.5" />
      {id}
    </button>
  );
}

/**
 * Minimal inline markdown for agent and brief text: `**bold**` only, plus a leading "- " bullet marker
 * stripped (statements are already rendered as list rows). Built as React nodes, never as HTML,
 * so model or token-name text can't inject markup.
 */
function renderInlineMarkdown(text: string): React.ReactNode {
  const cleaned = text.replace(/^\s*[-*]\s+/, '');
  const pieces = cleaned.split(/(\*\*[^*]+\*\*)/g);
  return pieces.map((p, i) =>
    /^\*\*[^*]+\*\*$/.test(p) ? (
      <strong key={i} className="font-semibold text-[#EEF2F6]">
        {p.slice(2, -2)}
      </strong>
    ) : (
      <React.Fragment key={i}>{p}</React.Fragment>
    ),
  );
}

/**
 * "Possible impostor" marker. Heuristic, not a verdict: the tooltip explains why it was raised.
 * Plain span (no link) so it can sit inside rows that are themselves links.
 */
export function ImpostorBadge({ impostor }: { impostor: ImpostorAssessment | null | undefined }) {
  if (!impostor) return null;
  const o = impostor.likelyOriginal;
  return (
    <span
      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-amber-500/40 bg-amber-500/10 text-[9px] font-mono font-semibold uppercase tracking-wider text-amber-300 whitespace-nowrap"
      title={`${impostor.reason} The listed ${o.symbol} (${o.name}) is mint ${o.address}. Two projects can share a ticker, so verify the mint before trusting this price.`}
    >
      <ShieldAlert className="w-2.5 h-2.5" aria-hidden="true" />
      Possible impostor
    </span>
  );
}

/** Renders text containing `[EV-...]` citations as interactive receipt pills. */
export function CitedText({
  text,
  onSelectEvidence,
}: {
  text: string;
  onSelectEvidence?: (id: string) => void;
}) {
  const parts = text.split(/(\[EV-[A-Z0-9_-]+\])/g);
  return (
    <span>
      {parts.map((part, idx) => {
        const m = /^\[(EV-[A-Z0-9_-]+)\]$/.exec(part);
        if (m) {
          return <EvidencePill key={`${m[1]}-${idx}`} id={m[1]!} onClick={onSelectEvidence} />;
        }
        return <React.Fragment key={idx}>{renderInlineMarkdown(part)}</React.Fragment>;
      })}
    </span>
  );
}

export function EvidenceDrawer({
  packet,
  highlightedId,
  onClose,
}: {
  packet: EvidencePacket | null;
  highlightedId: string | null;
  onClose: () => void;
}) {
  if (!packet) return null;
  return (
    <div className="bs-backdrop fixed inset-0 z-50 flex justify-end bg-black/60">
      <div className="bs-drawer w-full max-w-lg bg-[#0C1015] border-l border-[#1E2632] h-full flex flex-col shadow-2xl">
        <div className="px-4 py-3.5 border-b border-[#1E2632] flex items-center justify-between">
          <div>
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-400" />
              <span className="text-xs font-semibold uppercase tracking-wider text-[#E6EAEF]">
                Verified Evidence Packet
              </span>
            </div>
            <p className="text-[11px] font-mono text-[#6E7B8F] mt-0.5">
              {packet.packetId} · {packet.items.length} receipts · {formatTimestamp(packet.generatedAt)}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded hover:bg-[#161D26] text-[#8B98A9] cursor-pointer"
            aria-label="Close evidence drawer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-2.5">
          {packet.items.map((item: EvidenceItem) => {
            const active = highlightedId === item.id;
            const isExternal = /^https?:\/\//.test(item.sourceRef);
            return (
              <div
                key={item.id}
                ref={active ? (el) => el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }) : undefined}
                className={`p-3 rounded border text-xs ${
                  active
                    ? 'bs-flash bg-emerald-950/25 border-emerald-500/50'
                    : 'bg-[#10151C] border-[#1C232D]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono font-semibold text-emerald-400">{item.id}</span>
                  <span className="font-mono text-[10px] text-[#6E7B8F]">{formatRelativeAge(item.retrievedAt)}</span>
                </div>
                <div className="mt-1 font-medium text-[#DCE3EC]">{item.metric}</div>
                <div className="mt-1 font-mono text-[11px] text-[#B8C4D4] break-words">{item.observedValue}</div>
                {item.context && <div className="mt-1 text-[11px] text-[#7A8799]">{item.context}</div>}
                <div className="mt-2 pt-2 border-t border-[#1A212B] flex items-center justify-between gap-2 text-[10px] font-mono text-[#616D7E]">
                  <span className="truncate">{item.source}</span>
                  {isExternal ? (
                    <a
                      href={item.sourceRef}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-emerald-400 hover:underline shrink-0"
                    >
                      Source <ExternalLink className="w-2.5 h-2.5" />
                    </a>
                  ) : (
                    <span className="truncate max-w-[200px]">{item.sourceRef}</span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
        <div className="px-4 py-2 border-t border-[#1E2632] flex justify-end">
          <CoinGeckoAttribution />
        </div>
      </div>
    </div>
  );
}

/**
 * Prominent public Solana wallet address analyzer bar (no wallet connection, no private keys).
 * Includes real public Solana addresses for one-click live API inspection when desired.
 */
const PUBLIC_EXAMPLE_WALLETS = [
  { label: 'Raydium Authority V4 (Public)', address: '5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1' },
  { label: 'Orca Whirlpool Vault (Public)', address: '7qbRF6YsyGuLUVs6Y1q64bdVrfe4ZcUUz1JRdoVNUJnm' },
];

export function WalletSearchBar({
  onAnalyzed,
  compact = false,
}: {
  onAnalyzed?: () => void;
  compact?: boolean;
}) {
  const {
    walletInput,
    setWalletInput,
    activeWallet,
    clearActiveWallet,
    walletReport,
    walletLoading,
    analyzeWallet,
    savedWallets,
  } = useAppState();
  const [validationError, setValidationError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const check = validateSolanaPublicInput(walletInput);
    if (!check.valid) {
      setValidationError(check.error ?? 'Invalid Solana address.');
      return;
    }
    setValidationError(null);
    const res = await analyzeWallet(check.normalized);
    if (res) onAnalyzed?.();
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    const pasted = e.clipboardData.getData('text').trim();
    if (!pasted) return;
    const check = validateSolanaPublicInput(pasted);
    if (check.valid) {
      e.preventDefault();
      setValidationError(null);
      setWalletInput(check.normalized);
      if (check.normalized !== walletReport?.walletAddress) {
        void analyzeWallet(check.normalized).then((res) => {
          if (res) onAnalyzed?.();
        });
      }
    }
  };

  const quickSelect = async (addr: string) => {
    setWalletInput(addr);
    setValidationError(null);
    const res = await analyzeWallet(addr);
    if (res) onAnalyzed?.();
  };

  const isDirtyUnanalyzed =
    walletInput.trim().length > 0 && walletInput.trim() !== (walletReport?.walletAddress ?? activeWallet);

  return (
    <div className={compact ? '' : 'bg-[#0E1217] border border-[#1C232D] rounded-md p-4'}>
      <form onSubmit={handleSubmit} className="flex flex-col sm:flex-row gap-2.5">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-[#5D6B7E] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={walletInput}
            onPaste={handlePaste}
            onChange={(e) => {
              setWalletInput(e.target.value);
              if (validationError) setValidationError(null);
            }}
            placeholder="Paste any public Solana wallet address (base58, read-only — no wallet connect)"
            aria-label="Solana public wallet address"
            data-testid="wallet-address-input"
            className="w-full pl-9 pr-8 py-2 bg-[#090B0E] border border-[#242E3D] focus:border-emerald-500/70 focus:outline-none rounded text-xs font-mono text-[#E6EAEF] placeholder:text-[#556274]"
          />
          {walletInput && (
            <button
              type="button"
              onClick={() => {
                clearActiveWallet();
                setValidationError(null);
              }}
              title="Clear wallet address"
              aria-label="Clear wallet address"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 p-0.5 rounded hover:bg-[#1A222D] text-[#6E7B8F] hover:text-[#DCE3EC] cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
        <button
          type="submit"
          disabled={walletLoading}
          data-testid="analyze-wallet-btn"
          className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-xs font-semibold text-[#04130D] transition-colors shrink-0 cursor-pointer"
        >
          {walletLoading ? (
            <>
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              Analyzing On-Chain…
            </>
          ) : (
            <>
              {isDirtyUnanalyzed ? 'Switch & Analyze' : 'Analyze Wallet'}
              <ArrowRight className="w-3.5 h-3.5" />
            </>
          )}
        </button>
      </form>

      {validationError && (
        <p className="mt-2 text-xs text-red-400 flex items-center gap-1.5" role="alert">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          {validationError}
        </p>
      )}

      {!compact && (
        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#6E7B8F]">
          <div className="flex flex-wrap items-center gap-1.5">
            <span>Inspect real public address:</span>
            {savedWallets.slice(0, 3).map((w) => (
              <button
                key={w.id}
                type="button"
                onClick={() => void quickSelect(w.address)}
                className="px-2 py-0.5 rounded bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/25 text-emerald-300 font-mono cursor-pointer"
              >
                {w.label} ({shortenAddress(w.address)})
              </button>
            ))}
            {PUBLIC_EXAMPLE_WALLETS.map((ex) => (
              <button
                key={ex.address}
                type="button"
                onClick={() => void quickSelect(ex.address)}
                className="px-2 py-0.5 rounded bg-[#141920] hover:bg-[#1A212B] border border-[#222B38] text-[#9BA7B8] font-mono cursor-pointer"
              >
                {ex.label}
              </button>
            ))}
          </div>
          <span className="text-[10px] text-[#586577]">Read-only · Never asks for keys or signatures</span>
        </div>
      )}
    </div>
  );
}
