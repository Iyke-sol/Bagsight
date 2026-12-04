import { config } from '../../config/env.js';
import { TtlCache } from '../../lib/cache.js';
import { AppError, notConfigured } from '../../lib/errors.js';
import { logger, scrubSecrets } from '../../lib/logger.js';

/**
 * Low-level CoinGecko Pro API transport.
 *
 *  - API key is attached server-side only (header `x-cg-pro-api-key`).
 *  - Base URL is fixed by configuration; callers pass an endpoint id + path segments,
 *    never a URL → no SSRF surface.
 *  - Local rate limiting (sliding window), request timeout, retries with exponential
 *    backoff + jitter for 429/5xx/timeouts, in-flight de-duplication and TTL caching.
 *  - Per-endpoint health is recorded so the UI can show honest connection status.
 */

export type EndpointStatus = 'ok' | 'unauthorized' | 'plan_restricted' | 'not_found' | 'rate_limited' | 'error' | 'timeout';

interface EndpointHealth {
  endpoint: string;
  status: EndpointStatus;
  httpStatus?: number;
  lastCheckedAt: string;
  lastOkAt?: string;
  message?: string;
}

export interface CgResult<T> {
  data: T;
  fetchedAt: string;
  cache: 'hit' | 'miss' | 'stale';
  endpoint: string;
}

const cache = new TtlCache(8000);
const health = new Map<string, EndpointHealth>();

// ---- sliding-window limiter ---------------------------------------------------------
const windowMs = 60_000;
const callTimes: number[] = [];
let totalCalls = 0;

async function acquireSlot(): Promise<void> {
  for (;;) {
    const now = Date.now();
    while (callTimes.length && now - callTimes[0]! > windowMs) callTimes.shift();
    if (callTimes.length < config.COINGECKO_RATE_LIMIT_PER_MIN) {
      callTimes.push(now);
      totalCalls++;
      return;
    }
    const waitMs = windowMs - (now - callTimes[0]!) + 25;
    await sleep(Math.min(waitMs, 5000));
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function segment(value: string | number): string {
  const s = String(value);
  if (!/^[A-Za-z0-9_.,\-]+$/.test(s)) {
    throw new AppError('VALIDATION_ERROR', 'Invalid identifier supplied.', 400);
  }
  return encodeURIComponent(s).replace(/%2C/gi, ',');
}

export type QueryValue = string | number | boolean | undefined | null;

export function buildPath(template: string, params: Record<string, string | number> = {}): string {
  return template.replace(/\{(\w+)\}/g, (_, k: string) => {
    const v = params[k];
    if (v === undefined) throw new Error(`Missing path param ${k}`);
    return segment(v);
  });
}

function buildUrl(path: string, query: Record<string, QueryValue> = {}): URL {
  const base = config.COINGECKO_BASE_URL.replace(/\/$/, '');
  const url = new URL(base + path);
  // Ensure the final URL still points at the configured host (defence in depth).
  if (url.origin !== new URL(base).origin) throw new AppError('VALIDATION_ERROR', 'Invalid upstream path.', 400);
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined || v === null || v === '') continue;
    url.searchParams.set(k, String(v));
  }
  return url;
}

function recordHealth(endpoint: string, status: EndpointStatus, httpStatus?: number, message?: string) {
  const prev = health.get(endpoint);
  const now = new Date().toISOString();
  health.set(endpoint, {
    endpoint,
    status,
    httpStatus,
    lastCheckedAt: now,
    lastOkAt: status === 'ok' ? now : prev?.lastOkAt,
    message,
  });
}

function mapHttpError(endpoint: string, status: number, bodyText: string): AppError {
  const snippet = scrubSecrets(bodyText).slice(0, 300);
  if (status === 401) {
    recordHealth(endpoint, 'unauthorized', status, snippet);
    return new AppError('UPSTREAM_UNAUTHORIZED', 'CoinGecko rejected the API key (401). Check COINGECKO_API_KEY on the server.', 502, { endpoint });
  }
  if (status === 403 || /10005|plan|upgrade|not available/i.test(snippet) && status < 500 && status !== 404 && status !== 429) {
    recordHealth(endpoint, 'plan_restricted', status, snippet);
    return new AppError('UPSTREAM_FORBIDDEN_PLAN', `This CoinGecko endpoint is not available on the current API plan (HTTP ${status}).`, 502, { endpoint });
  }
  if (status === 404) {
    recordHealth(endpoint, 'not_found', status, snippet);
    return new AppError('UPSTREAM_NOT_FOUND', 'CoinGecko has no data for this identifier.', 404, { endpoint });
  }
  if (status === 429) {
    recordHealth(endpoint, 'rate_limited', status);
    return new AppError('UPSTREAM_RATE_LIMITED', 'CoinGecko rate limit reached. Retry shortly.', 503, { endpoint });
  }
  if (status === 400 || status === 422) {
    recordHealth(endpoint, 'error', status, snippet);
    return new AppError('UPSTREAM_ERROR', `CoinGecko rejected the request parameters (HTTP ${status}).`, 400, { endpoint, upstream: snippet });
  }
  recordHealth(endpoint, 'error', status, snippet);
  return new AppError('UPSTREAM_ERROR', `CoinGecko returned an error (HTTP ${status}).`, 502, { endpoint });
}

interface RequestOptions {
  /** Logical endpoint id (docs operationId) used for health tracking & cache keys. */
  endpoint: string;
  path: string;
  query?: Record<string, QueryValue>;
  ttlMs: number;
  /** Max attempts including the first. */
  attempts?: number;
}

async function doFetch<T>(opts: RequestOptions): Promise<T> {
  if (!config.COINGECKO_API_KEY) throw notConfigured('CoinGecko API', ['COINGECKO_API_KEY']);
  const url = buildUrl(opts.path, opts.query);
  const attempts = opts.attempts ?? 3;
  let lastErr: unknown;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    await acquireSlot();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), config.COINGECKO_TIMEOUT_MS);
    const started = Date.now();
    try {
      const res = await fetch(url, {
        method: 'GET',
        headers: { accept: 'application/json', 'x-cg-pro-api-key': config.COINGECKO_API_KEY },
        signal: controller.signal,
        redirect: 'error',
      });
      const text = await res.text();
      const ms = Date.now() - started;
      if (!res.ok) {
        const err = mapHttpError(opts.endpoint, res.status, text);
        logger.warn({ endpoint: opts.endpoint, status: res.status, ms, attempt }, 'coingecko request failed');
        const retryable = res.status === 429 || res.status >= 500;
        if (retryable && attempt < attempts) {
          const retryAfter = Number(res.headers.get('retry-after'));
          await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter * 1000, 10_000) : backoff(attempt));
          lastErr = err;
          continue;
        }
        throw err;
      }
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        recordHealth(opts.endpoint, 'error', res.status, 'invalid JSON');
        throw new AppError('UPSTREAM_INVALID_RESPONSE', 'CoinGecko returned a malformed response.', 502, { endpoint: opts.endpoint });
      }
      recordHealth(opts.endpoint, 'ok', res.status);
      logger.debug({ endpoint: opts.endpoint, ms, attempt }, 'coingecko ok');
      return json as T;
    } catch (e) {
      if (e instanceof AppError) throw e;
      const aborted = (e as Error)?.name === 'AbortError';
      lastErr = aborted
        ? new AppError('UPSTREAM_TIMEOUT', 'CoinGecko did not respond in time.', 504, { endpoint: opts.endpoint })
        : new AppError('UPSTREAM_ERROR', 'Could not reach CoinGecko.', 502, { endpoint: opts.endpoint });
      recordHealth(opts.endpoint, aborted ? 'timeout' : 'error', undefined, scrubSecrets(String((e as Error)?.message ?? e)));
      logger.warn({ endpoint: opts.endpoint, attempt, aborted }, 'coingecko transport error');
      if (attempt < attempts) {
        await sleep(backoff(attempt));
        continue;
      }
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr instanceof AppError ? lastErr : new AppError('UPSTREAM_ERROR', 'CoinGecko request failed.', 502);
}

function backoff(attempt: number) {
  return Math.min(8000, 400 * 2 ** (attempt - 1)) + Math.floor(Math.random() * 250);
}

/**
 * Cached GET. Serves a stale cached copy (flagged `cache: 'stale'`) if the upstream
 * fails transiently and a previous successful response exists.
 */
export async function cgGet<T>(opts: RequestOptions): Promise<CgResult<T>> {
  const key = `${opts.endpoint}|${opts.path}|${JSON.stringify(opts.query ?? {})}`;
  try {
    const entry = await cache.getOrLoad<T>(key, opts.ttlMs, () => doFetch<T>(opts));
    return { data: entry.value, fetchedAt: new Date(entry.fetchedAt).toISOString(), cache: entry.cache, endpoint: opts.endpoint };
  } catch (e) {
    const transient = e instanceof AppError && ['UPSTREAM_TIMEOUT', 'UPSTREAM_ERROR', 'UPSTREAM_RATE_LIMITED'].includes(e.code);
    const stale = cache.peek<T>(key);
    if (transient && stale) {
      return { data: stale.value, fetchedAt: new Date(stale.fetchedAt).toISOString(), cache: 'stale', endpoint: opts.endpoint };
    }
    throw e;
  }
}

export function getEndpointHealth(): EndpointHealth[] {
  return [...health.values()].sort((a, b) => a.endpoint.localeCompare(b.endpoint));
}

export function getClientStats() {
  const now = Date.now();
  return {
    callsLastMinute: callTimes.filter((t) => now - t <= windowMs).length,
    localLimitPerMinute: config.COINGECKO_RATE_LIMIT_PER_MIN,
    totalUpstreamCalls: totalCalls,
    cache: cache.stats(),
  };
}

/** Test hook only. */
export function __resetForTests() {
  health.clear();
  callTimes.length = 0;
}
