interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

/**
 * Lightweight bounded in-memory TTL cache with LRU-style eviction.
 * Prevents repeated Supabase queries for static GTFS metadata, lines,
 * stations, and route shapes without introducing external dependencies.
 */
export class MetroTtlCache {
  private readonly store = new Map<string, CacheEntry<unknown>>();
  private readonly maxEntries: number;
  private activeImportId: string | null = null;

  constructor(maxEntries = 200) {
    this.maxEntries = Math.max(10, Math.trunc(maxEntries));
  }

  /**
   * Automatically flushes all cached entries whenever the active Metro GTFS
   * import changes (e.g., when a new feed version is activated).
   */
  syncImportVersion(importId: string | null): void {
    if (this.activeImportId !== null && this.activeImportId !== importId) {
      this.store.clear();
    }
    this.activeImportId = importId;
  }

  get<T>(key: string, now = Date.now()): T | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= now) {
      this.store.delete(key);
      return undefined;
    }
    // Refresh insertion order for basic LRU eviction
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.value as T;
  }

  set<T>(key: string, value: T, ttlMs: number, now = Date.now()): void {
    if (ttlMs <= 0) return;
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
      }
    }
    this.store.set(key, { value, expiresAt: now + ttlMs });
  }

  clear(): void {
    this.store.clear();
    this.activeImportId = null;
  }

  get size(): number {
    return this.store.size;
  }
}
