import { LRUCache } from 'lru-cache';

export interface CacheEntry<T> {
  value: T;
  fetchedAt: number;
  expiresAt: number;
}

/**
 * TTL cache with in-flight request de-duplication and stale-while-error support.
 * Concurrent callers for the same key share one upstream request.
 */
export class TtlCache {
  private readonly store: LRUCache<string, CacheEntry<unknown>>;
  private readonly inflight = new Map<string, Promise<CacheEntry<unknown>>>();
  private hits = 0;
  private misses = 0;

  constructor(maxEntries = 5000) {
    // Entries are kept beyond their TTL (up to 24h) so they can serve as stale fallbacks.
    this.store = new LRUCache({ max: maxEntries, ttl: 24 * 60 * 60 * 1000, ttlAutopurge: false });
  }

  peek<T>(key: string): CacheEntry<T> | undefined {
    return this.store.get(key) as CacheEntry<T> | undefined;
  }

  async getOrLoad<T>(key: string, ttlMs: number, loader: () => Promise<T>): Promise<CacheEntry<T> & { cache: 'hit' | 'miss' }> {
    const existing = this.store.get(key) as CacheEntry<T> | undefined;
    if (existing && existing.expiresAt > Date.now()) {
      this.hits++;
      return { ...existing, cache: 'hit' };
    }
    this.misses++;
    let p = this.inflight.get(key) as Promise<CacheEntry<T>> | undefined;
    if (!p) {
      p = (async () => {
        const value = await loader();
        const now = Date.now();
        const entry: CacheEntry<T> = { value, fetchedAt: now, expiresAt: now + ttlMs };
        this.store.set(key, entry as CacheEntry<unknown>);
        return entry;
      })();
      this.inflight.set(key, p as Promise<CacheEntry<unknown>>);
      p.finally(() => this.inflight.delete(key)).catch(() => undefined);
    }
    const entry = await p;
    return { ...entry, cache: 'miss' };
  }

  delete(key: string) {
    this.store.delete(key);
  }

  stats() {
    return { entries: this.store.size, hits: this.hits, misses: this.misses, inflight: this.inflight.size };
  }
}
