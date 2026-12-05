/**
 * Institutional financial formatting helpers.
 */

export function formatUsd(value: number | null | undefined, opts: { compact?: boolean; decimals?: number } = {}): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const sign = value < 0 ? '-' : '';
  const abs = Math.abs(value);

  if (opts.compact) {
    if (abs >= 1_000_000_000_000) return `${sign}$${(abs / 1_000_000_000_000).toFixed(2)}T`;
    if (abs >= 1_000_000_000) return `${sign}$${(abs / 1_000_000_000).toFixed(2)}B`;
    if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(2)}M`;
    if (abs >= 10_000) return `${sign}$${(abs / 1_000).toFixed(2)}K`;
  }

  const dec = opts.decimals ?? (abs >= 100 ? 2 : abs >= 1 ? 2 : 4);
  return `${sign}$${abs.toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec })}`;
}

export function formatSignedUsd(value: number | null | undefined, compact = false): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const prefix = value > 0 ? '+' : '';
  return `${prefix}${formatUsd(value, { compact })}`;
}

export function formatTokenPrice(price: number | null | undefined): string {
  if (price === null || price === undefined || !Number.isFinite(price)) return '—';
  if (price === 0) return '$0.00';
  if (price >= 1000) return `$${price.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  if (price >= 1) return `$${price.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`;
  if (price >= 0.0001) return `$${price.toFixed(6)}`;
  // Tiny long-tail prices: plain decimals with 4 significant digits, never "9.504e-4".
  const decimals = Math.min(18, Math.ceil(-Math.log10(price)) + 3);
  return `$${price.toFixed(decimals)}`;
}

export function formatQuantity(qty: number | null | undefined): string {
  if (qty === null || qty === undefined || !Number.isFinite(qty)) return '—';
  if (qty >= 1_000_000_000) return `${(qty / 1_000_000_000).toFixed(2)}B`;
  if (qty >= 1_000_000) return `${(qty / 1_000_000).toFixed(2)}M`;
  if (qty >= 10_000) return qty.toLocaleString('en-US', { maximumFractionDigits: 2 });
  if (qty >= 1) return qty.toLocaleString('en-US', { maximumFractionDigits: 4 });
  return qty.toPrecision(4);
}

export function formatPct(pct: number | null | undefined, signed = true): string {
  if (pct === null || pct === undefined || !Number.isFinite(pct)) return '—';
  const prefix = signed && pct > 0 ? '+' : '';
  return `${prefix}${pct.toFixed(2)}%`;
}

export function shortenAddress(addr: string | null | undefined, chars = 4): string {
  if (!addr) return '—';
  if (addr.length <= chars * 2 + 3) return addr;
  return `${addr.slice(0, chars)}…${addr.slice(-chars)}`;
}

export function formatTimestamp(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-US', {
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

export function formatRelativeAge(iso: string | null | undefined): string {
  if (!iso) return '—';
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms)) return '—';
  const sec = Math.max(0, Math.floor(ms / 1000));
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 48) return `${hr}h ago`;
  return `${Math.floor(hr / 24)}d ago`;
}
