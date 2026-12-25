import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { createRequire } from 'node:module';

export const DEFAULT_DEDUP_CACHE_MB = 16;
export const DEFAULT_DEDUP_COMMIT_INTERVAL = 25_000;

export interface CompositeKeyTrackerStats {
  label: string;
  uniqueCount: number;
  duplicateCount: number;
  diskBytes: number;
  cacheLimitMb: number;
  dbPath: string;
  closed: boolean;
}

export interface CompositeKeyTrackerOptions {
  /** Maximum SQLite page cache in megabytes (keeps RAM strictly bounded). */
  cacheLimitMb?: number;
  /** Number of unique inserts between SQLite transaction commits. */
  commitInterval?: number;
  /** Optional custom temp root (defaults to os.tmpdir()). */
  tempRoot?: string;
}

export interface CompositeKeyTrackerLifecycleEvent {
  label: string;
  action: 'open' | 'close';
  dbPath: string;
  stats?: CompositeKeyTrackerStats;
}

export type CompositeKeyTrackerLifecycleCallback = (
  event: CompositeKeyTrackerLifecycleEvent,
) => void;

type SqliteModule = typeof import('node:sqlite');

const require = createRequire(import.meta.url);

function loadNodeSqlite(): SqliteModule {
  try {
    return require('node:sqlite') as SqliteModule;
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Disk-backed GTFS duplicate detection requires Node.js built-in "node:sqlite" (Node >= 22.5). Unable to load module: ${detail}`,
    );
  }
}

function sanitizeLabel(label: string): string {
  return label.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48) || 'gtfs';
}

/**
 * Disk-backed, bounded-memory composite key tracker for (entity_id, seq) uniqueness
 * checks at multi-million-row GTFS scale (e.g., 4.2M BMTC shape points, 2.1M stop_times).
 *
 * Design guarantees:
 * - Uses SQLite WITHOUT ROWID composite PRIMARY KEY (entity_id, seq) for compact
 *   storage and fast uniqueness checks via INSERT OR IGNORE.
 * - Forces temp_store = FILE, journal_mode = OFF, synchronous = OFF, and caps
 *   page cache via PRAGMA cache_size so RAM remains bounded regardless of row count.
 * - Wraps inserts in periodic transactions for high throughput.
 * - Deletes its temporary directory and SQLite file deterministically on close()
 *   and defensively on process exit if interrupted unexpectedly.
 */
export class DiskBackedCompositeKeyTracker {
  public readonly label: string;
  public readonly dbPath: string;
  public readonly cacheLimitMb: number;

  private readonly tempDir: string;
  private readonly commitInterval: number;
  private readonly db: DatabaseSync;
  private readonly insertStmt: StatementSync;
  private readonly exitHandler: () => void;

  private uniqueCount = 0;
  private duplicateCount = 0;
  private uncommittedInserts = 0;
  private inTransaction = false;
  private closed = false;

  constructor(label: string, options: CompositeKeyTrackerOptions = {}) {
    const { DatabaseSync: SqliteDatabaseSync } = loadNodeSqlite();

    this.label = sanitizeLabel(label);
    this.cacheLimitMb = Math.max(2, Math.min(256, Math.trunc(options.cacheLimitMb ?? DEFAULT_DEDUP_CACHE_MB)));
    this.commitInterval = Math.max(100, Math.trunc(options.commitInterval ?? DEFAULT_DEDUP_COMMIT_INTERVAL));

    const tempRoot = options.tempRoot ?? os.tmpdir();
    this.tempDir = fs.mkdtempSync(path.join(tempRoot, `routewise-gtfs-dedup-${this.label}-`));
    this.dbPath = path.join(this.tempDir, `${this.label}.sqlite`);

    let openedDb: DatabaseSync | null = null;
    try {
      openedDb = new SqliteDatabaseSync(this.dbPath);
      const cacheKiB = this.cacheLimitMb * 1024;
      openedDb.exec(`
        PRAGMA journal_mode = OFF;
        PRAGMA synchronous = OFF;
        PRAGMA temp_store = FILE;
        PRAGMA locking_mode = EXCLUSIVE;
        PRAGMA cache_size = -${cacheKiB};
        CREATE TABLE seen_keys (
          entity_id TEXT NOT NULL,
          seq INTEGER NOT NULL,
          PRIMARY KEY (entity_id, seq)
        ) WITHOUT ROWID;
      `);
      this.insertStmt = openedDb.prepare(
        'INSERT OR IGNORE INTO seen_keys (entity_id, seq) VALUES (?, ?)',
      );
      this.db = openedDb;
      this.beginTransaction();
    } catch (err) {
      // Never leave open handles or orphaned temp files if initialization fails.
      try {
        openedDb?.close();
      } catch {
        // Best-effort close during constructor failure.
      }
      try {
        fs.rmSync(this.tempDir, { recursive: true, force: true });
      } catch {
        // Best-effort cleanup during constructor failure.
      }
      throw err;
    }

    this.exitHandler = () => {
      this.close();
    };
    process.once('exit', this.exitHandler);
  }

  private beginTransaction(): void {
    if (!this.inTransaction && !this.closed) {
      this.db.exec('BEGIN IMMEDIATE');
      this.inTransaction = true;
      this.uncommittedInserts = 0;
    }
  }

  private commitTransaction(): void {
    if (this.inTransaction) {
      this.db.exec('COMMIT');
      this.inTransaction = false;
      this.uncommittedInserts = 0;
    }
  }

  /**
   * Marks (entityId, seq) as seen.
   * Returns true if this is the first time the key was observed, false if duplicate.
   */
  markSeen(entityId: string, seq: number): boolean {
    if (this.closed) {
      throw new Error(`Composite key tracker "${this.label}" is already closed.`);
    }
    const result = this.insertStmt.run(entityId, seq);
    if (Number(result.changes) === 1) {
      this.uniqueCount += 1;
      this.uncommittedInserts += 1;
      if (this.uncommittedInserts >= this.commitInterval) {
        this.commitTransaction();
        this.beginTransaction();
      }
      return true;
    }
    this.duplicateCount += 1;
    return false;
  }

  getStats(): CompositeKeyTrackerStats {
    let diskBytes = 0;
    if (!this.closed) {
      try {
        diskBytes = fs.statSync(this.dbPath).size;
      } catch {
        diskBytes = 0;
      }
    }
    return {
      label: this.label,
      uniqueCount: this.uniqueCount,
      duplicateCount: this.duplicateCount,
      diskBytes,
      cacheLimitMb: this.cacheLimitMb,
      dbPath: this.dbPath,
      closed: this.closed,
    };
  }

  /**
   * Deterministically closes the SQLite connection and deletes the temporary
   * database file and directory. Safe to call multiple times.
   */
  close(): CompositeKeyTrackerStats {
    if (this.closed) {
      return {
        label: this.label,
        uniqueCount: this.uniqueCount,
        duplicateCount: this.duplicateCount,
        diskBytes: 0,
        cacheLimitMb: this.cacheLimitMb,
        dbPath: this.dbPath,
        closed: true,
      };
    }

    let diskBytesBeforeDelete = 0;
    try {
      this.commitTransaction();
    } catch {
      try {
        if (this.inTransaction) this.db.exec('ROLLBACK');
      } catch {
        // Ignore rollback failure during teardown.
      }
      this.inTransaction = false;
    }

    try {
      diskBytesBeforeDelete = fs.statSync(this.dbPath).size;
    } catch {
      diskBytesBeforeDelete = 0;
    }

    this.closed = true;
    try {
      this.db.close();
    } catch {
      // Ignore close error if handle was already torn down.
    }

    try {
      fs.rmSync(this.tempDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup race if temp dir was already removed.
    }

    process.removeListener('exit', this.exitHandler);

    return {
      label: this.label,
      uniqueCount: this.uniqueCount,
      duplicateCount: this.duplicateCount,
      diskBytes: diskBytesBeforeDelete,
      cacheLimitMb: this.cacheLimitMb,
      dbPath: this.dbPath,
      closed: true,
    };
  }
}

export function createCompositeKeyTracker(
  label: string,
  options?: CompositeKeyTrackerOptions,
  onLifecycle?: CompositeKeyTrackerLifecycleCallback,
): DiskBackedCompositeKeyTracker {
  const tracker = new DiskBackedCompositeKeyTracker(label, options);
  onLifecycle?.({ label: tracker.label, action: 'open', dbPath: tracker.dbPath });
  return tracker;
}

export function closeCompositeKeyTracker(
  tracker: DiskBackedCompositeKeyTracker | null | undefined,
  onLifecycle?: CompositeKeyTrackerLifecycleCallback,
): CompositeKeyTrackerStats | null {
  if (!tracker) return null;
  const stats = tracker.close();
  onLifecycle?.({ label: stats.label, action: 'close', dbPath: stats.dbPath, stats });
  return stats;
}
