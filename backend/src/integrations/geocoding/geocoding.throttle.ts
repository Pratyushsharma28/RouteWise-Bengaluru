import type { NextFunction, Request, Response } from 'express';
import { AppError } from '../../middleware/errorHandler.js';

export interface OutboundThrottleOptions {
  minIntervalMs: number;
  maxConcurrency: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Protects upstream geocoding providers (especially the public Photon demo server)
 * by bounding concurrent outbound calls and spacing consecutive dispatches.
 */
export class OutboundRequestThrottler {
  private readonly minIntervalMs: number;
  private readonly maxConcurrency: number;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;

  private activeCount = 0;
  private lastDispatchAt: number | null = null;
  private readonly queue: Array<() => void> = [];
  private drainScheduled = false;

  constructor(options: OutboundThrottleOptions) {
    this.minIntervalMs = Math.max(0, options.minIntervalMs);
    this.maxConcurrency = Math.max(1, options.maxConcurrency);
    this.now = options.now ?? (() => Date.now());
    this.sleep =
      options.sleep ??
      ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  async schedule<T>(task: () => Promise<T>): Promise<T> {
    await this.acquireSlot();
    try {
      return await task();
    } finally {
      this.activeCount = Math.max(0, this.activeCount - 1);
      this.drainQueue();
    }
  }

  private acquireSlot(): Promise<void> {
    return new Promise((resolve) => {
      this.queue.push(resolve);
      this.drainQueue();
    });
  }

  private drainQueue(): void {
    if (this.drainScheduled || this.queue.length === 0) return;
    if (this.activeCount >= this.maxConcurrency) return;

    const elapsed =
      this.lastDispatchAt === null ? Infinity : this.now() - this.lastDispatchAt;
    const waitMs =
      this.lastDispatchAt === null ? 0 : Math.max(0, this.minIntervalMs - elapsed);

    if (waitMs > 0) {
      this.drainScheduled = true;
      void this.sleep(waitMs).then(() => {
        this.drainScheduled = false;
        this.drainQueue();
      });
      return;
    }

    const next = this.queue.shift();
    if (!next) return;
    this.activeCount += 1;
    this.lastDispatchAt = this.now();
    next();

    if (this.queue.length > 0 && this.activeCount < this.maxConcurrency) {
      this.drainQueue();
    }
  }
}

export interface RateLimiterOptions {
  maxRequests: number;
  windowMs: number;
  now?: () => number;
}

/**
 * Lightweight sliding-window per-client rate limiter for geocoding endpoints.
 */
export function createClientRateLimiter(options: RateLimiterOptions) {
  const maxRequests = Math.max(1, options.maxRequests);
  const windowMs = Math.max(1000, options.windowMs);
  const now = options.now ?? (() => Date.now());
  const hits = new Map<string, number[]>();

  return (req: Request, res: Response, next: NextFunction): void => {
    const key = req.ip || req.socket.remoteAddress || 'unknown';
    const current = now();
    const cutoff = current - windowMs;

    const timestamps = (hits.get(key) ?? []).filter((ts) => ts > cutoff);

    if (timestamps.length >= maxRequests) {
      const retryAfterSec = Math.max(
        1,
        Math.ceil((timestamps[0] + windowMs - current) / 1000),
      );
      res.setHeader('Retry-After', String(retryAfterSec));
      next(
        new AppError(
          'Too many location search requests. Please wait a moment and try again.',
          429,
          'RATE_LIMITED',
        ),
      );
      return;
    }

    timestamps.push(current);
    hits.set(key, timestamps);

    // Opportunistic cleanup so stale IP keys cannot grow unbounded
    if (hits.size > 500) {
      for (const [entryKey, entryTimes] of hits.entries()) {
        if (entryTimes.every((ts) => ts <= cutoff)) {
          hits.delete(entryKey);
        }
      }
    }

    next();
  };
}
