interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

/**
 * Normalizes a free-text query string so differences in case or repeated
 * whitespace share the same cache entry.
 */
export function normalizeSearchQueryKey(
  query: string,
  limit: number,
  lat?: number,
  lng?: number,
): string {
  const normalizedQuery = query.trim().toLowerCase().replace(/\s+/g, ' ');
  const biasKey =
    lat !== undefined && lng !== undefined
      ? `${lat.toFixed(3)},${lng.toFixed(3)}`
      : 'default';
  return `search:${normalizedQuery}|l:${limit}|b:${biasKey}`;
}

/**
 * Rounds coordinates slightly (~11m) to avoid duplicate reverse lookups for
 * identical map clicks or negligible GPS jitter.
 */
export function normalizeReverseKey(lat: number, lng: number): string {
  return `reverse:${lat.toFixed(4)},${lng.toFixed(4)}`;
}

export interface TtlCacheOptions {
  ttlMs: number;
  maxEntries?: number;
  now?: () => number;
}

export class GeocodingTtlCache<T> {
  private readonly store = new Map<string, CacheEntry<T>>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;

  constructor(options: TtlCacheOptions) {
    this.ttlMs = options.ttlMs;
    this.maxEntries = options.maxEntries ?? 250;
    this.now = options.now ?? (() => Date.now());
  }

  get(key: string): T | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;

    if (entry.expiresAt <= this.now()) {
      this.store.delete(key);
      return undefined;
    }

    // Refresh insertion order for lightweight LRU behavior
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.value;
  }

  set(key: string, value: T, ttlOverrideMs?: number): void {
    const effectiveTtl = ttlOverrideMs ?? this.ttlMs;
    if (effectiveTtl <= 0) return;

    this.pruneExpired();

    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
      }
    }

    this.store.set(key, {
      value,
      expiresAt: this.now() + effectiveTtl,
    });
  }

  size(): number {
    this.pruneExpired();
    return this.store.size;
  }

  clear(): void {
    this.store.clear();
  }

  private pruneExpired(): void {
    const current = this.now();
    for (const [key, entry] of this.store.entries()) {
      if (entry.expiresAt <= current) {
        this.store.delete(key);
      }
    }
  }
}
