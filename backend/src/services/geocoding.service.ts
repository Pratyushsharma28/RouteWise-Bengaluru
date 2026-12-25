import { env } from '../config/env.js';
import {
  GeocodingTtlCache,
  normalizeReverseKey,
  normalizeSearchQueryKey,
} from '../integrations/geocoding/geocoding.cache.js';
import { OutboundRequestThrottler } from '../integrations/geocoding/geocoding.throttle.js';
import {
  BENGALURU_BIAS,
  GeocodingProviderError,
  OSM_ATTRIBUTION,
  type GeocodingHealthData,
  type GeocodingHealthState,
  type GeocodingProvider,
  type GeocodingResult,
  type GeocodingReverseData,
  type GeocodingSearchData,
} from '../integrations/geocoding/geocoding.types.js';
import { PhotonGeocodingProvider } from '../integrations/geocoding/photon.provider.js';

export interface GeocodingServiceOptions {
  provider: GeocodingProvider;
  cacheTtlMs?: number;
  minIntervalMs?: number;
  maxConcurrency?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Coordinates caching, request coalescing, outbound throttling, Bengaluru query
 * enrichment, reverse geocoding, and honest health state tracking.
 */
export class GeocodingService {
  private readonly provider: GeocodingProvider;
  private readonly searchCache: GeocodingTtlCache<GeocodingResult[]>;
  private readonly reverseCache: GeocodingTtlCache<GeocodingResult | null>;
  private readonly throttler: OutboundRequestThrottler;
  private readonly inFlightSearches = new Map<string, Promise<GeocodingResult[]>>();
  private readonly inFlightReverses = new Map<string, Promise<GeocodingResult | null>>();
  private readonly now: () => number;

  private verifiedOperational = false;
  private lastSuccessfulRequestAt: string | null = null;
  private lastCheckedAt: string | null = null;
  private lastLatencyMs: number | null = null;
  private lastFailureNote: string | null = null;

  constructor(options: GeocodingServiceOptions) {
    this.provider = options.provider;
    this.now = options.now ?? (() => Date.now());
    const ttlMs = options.cacheTtlMs ?? 300_000;

    this.searchCache = new GeocodingTtlCache<GeocodingResult[]>({
      ttlMs,
      maxEntries: 250,
      now: this.now,
    });
    this.reverseCache = new GeocodingTtlCache<GeocodingResult | null>({
      ttlMs,
      maxEntries: 250,
      now: this.now,
    });
    this.throttler = new OutboundRequestThrottler({
      minIntervalMs: options.minIntervalMs ?? 150,
      maxConcurrency: options.maxConcurrency ?? 2,
      now: this.now,
      sleep: options.sleep,
    });
  }

  async search(params: {
    query: string;
    limit: number;
    lat?: number;
    lng?: number;
  }): Promise<GeocodingSearchData> {
    if (!this.provider.configured) {
      throw new GeocodingProviderError(
        'Geocoding provider is not configured on the server.',
        'PROVIDER_NOT_CONFIGURED',
        503,
      );
    }

    const cleanedQuery = params.query.trim().replace(/\s+/g, ' ');
    const cacheKey = normalizeSearchQueryKey(
      cleanedQuery,
      params.limit,
      params.lat,
      params.lng,
    );

    const cached = this.searchCache.get(cacheKey);
    if (cached !== undefined) {
      return {
        query: cleanedQuery,
        results: cached,
        provider: this.provider.name,
        cached: true,
        attribution: OSM_ATTRIBUTION,
      };
    }

    let pending = this.inFlightSearches.get(cacheKey);
    if (!pending) {
      pending = this.throttler.schedule(async () => {
        const startedAt = this.now();
        try {
          const results = await this.provider.search({
            query: cleanedQuery,
            limit: params.limit,
            lat: params.lat,
            lng: params.lng,
          });
          this.recordSuccess(this.now() - startedAt);
          this.searchCache.set(cacheKey, results);
          return results;
        } catch (error) {
          this.recordFailure(error);
          throw error;
        }
      });

      this.inFlightSearches.set(cacheKey, pending);
      const cleanup = () => {
        if (this.inFlightSearches.get(cacheKey) === pending) {
          this.inFlightSearches.delete(cacheKey);
        }
      };
      pending.then(cleanup, cleanup);
    }

    const results = await pending;
    return {
      query: cleanedQuery,
      results,
      provider: this.provider.name,
      cached: false,
      attribution: OSM_ATTRIBUTION,
    };
  }

  async reverse(params: {
    lat: number;
    lng: number;
  }): Promise<GeocodingReverseData> {
    if (!this.provider.configured) {
      throw new GeocodingProviderError(
        'Geocoding provider is not configured on the server.',
        'PROVIDER_NOT_CONFIGURED',
        503,
      );
    }

    const cacheKey = normalizeReverseKey(params.lat, params.lng);
    const cached = this.reverseCache.get(cacheKey);
    if (cached !== undefined) {
      return this.formatReverseResponse(params.lat, params.lng, cached, true);
    }

    let pending = this.inFlightReverses.get(cacheKey);
    if (!pending) {
      pending = this.throttler.schedule(async () => {
        const startedAt = this.now();
        try {
          const result = await this.provider.reverse({
            lat: params.lat,
            lng: params.lng,
          });
          this.recordSuccess(this.now() - startedAt);
          this.reverseCache.set(cacheKey, result);
          return result;
        } catch (error) {
          this.recordFailure(error);
          throw error;
        }
      });

      this.inFlightReverses.set(cacheKey, pending);
      const cleanup = () => {
        if (this.inFlightReverses.get(cacheKey) === pending) {
          this.inFlightReverses.delete(cacheKey);
        }
      };
      pending.then(cleanup, cleanup);
    }

    const result = await pending;
    return this.formatReverseResponse(params.lat, params.lng, result, false);
  }

  /**
   * Never reports operational merely because the provider is configured.
   * Only marks operational after an actual successful upstream request or an
   * explicit ?probe=true check succeeds.
   */
  async getHealth(options: { probe?: boolean } = {}): Promise<GeocodingHealthData> {
    if (!this.provider.configured) {
      return {
        provider: this.provider.name,
        configured: false,
        operational: false,
        status: 'not_configured',
        lastSuccessfulRequestAt: this.lastSuccessfulRequestAt,
        lastCheckedAt: this.lastCheckedAt,
        latencyMs: this.lastLatencyMs,
        cacheEntries: this.searchCache.size() + this.reverseCache.size(),
        note: 'Geocoding provider is disabled or missing a valid server-side URL.',
      };
    }

    if (options.probe) {
      try {
        const startedAt = this.now();
        await this.throttler.schedule(() =>
          this.provider.reverse({
            lat: BENGALURU_BIAS.lat,
            lng: BENGALURU_BIAS.lng,
          }),
        );
        this.recordSuccess(this.now() - startedAt);
      } catch (error) {
        this.recordFailure(error);
      }
    }

    let status: GeocodingHealthState;
    let note: string;

    if (this.verifiedOperational && this.lastSuccessfulRequestAt) {
      status = 'operational';
      note =
        'Geocoding provider responded successfully to a verified request. Public Photon demo servers have no availability SLA.';
    } else if (this.lastFailureNote) {
      status = 'unavailable';
      note = this.lastFailureNote;
    } else {
      status = 'configured_unverified';
      note =
        'Geocoding provider is configured server-side but has not yet been verified by a successful request. Pass ?probe=true to run a live check.';
    }

    return {
      provider: this.provider.name,
      configured: true,
      operational: status === 'operational',
      status,
      lastSuccessfulRequestAt: this.lastSuccessfulRequestAt,
      lastCheckedAt: this.lastCheckedAt,
      latencyMs: this.lastLatencyMs,
      cacheEntries: this.searchCache.size() + this.reverseCache.size(),
      note,
    };
  }

  private formatReverseResponse(
    requestedLat: number,
    requestedLng: number,
    result: GeocodingResult | null,
    cached: boolean,
  ): GeocodingReverseData {
    if (!result) {
      return {
        found: false,
        latitude: requestedLat,
        longitude: requestedLng,
        name: null,
        displayName: null,
        category: null,
        address: {},
        provider: this.provider.name,
        cached,
        attribution: OSM_ATTRIBUTION,
      };
    }

    return {
      found: true,
      latitude: result.latitude,
      longitude: result.longitude,
      name: result.name,
      displayName: result.displayName,
      category: result.category,
      address: result.address,
      provider: result.provider,
      ...(result.providerId ? { providerId: result.providerId } : {}),
      cached,
      attribution: OSM_ATTRIBUTION,
    };
  }

  private recordSuccess(latencyMs: number): void {
    const iso = new Date(this.now()).toISOString();
    this.verifiedOperational = true;
    this.lastSuccessfulRequestAt = iso;
    this.lastCheckedAt = iso;
    this.lastLatencyMs = Math.max(0, Math.round(latencyMs));
    this.lastFailureNote = null;
  }

  private recordFailure(error: unknown): void {
    this.verifiedOperational = false;
    this.lastCheckedAt = new Date(this.now()).toISOString();
    this.lastLatencyMs = null;
    this.lastFailureNote =
      error instanceof GeocodingProviderError
        ? error.message
        : 'The geocoding provider could not be reached.';
  }
}

function buildDefaultProvider(): GeocodingProvider {
  if (env.GEOCODING_PROVIDER === 'disabled' || !env.isGeocodingConfigured) {
    return {
      name: env.GEOCODING_PROVIDER,
      configured: false,
      async search() {
        throw new GeocodingProviderError(
          'Geocoding provider is disabled on this server.',
          'PROVIDER_NOT_CONFIGURED',
          503,
        );
      },
      async reverse() {
        throw new GeocodingProviderError(
          'Geocoding provider is disabled on this server.',
          'PROVIDER_NOT_CONFIGURED',
          503,
        );
      },
    };
  }

  return new PhotonGeocodingProvider({
    baseUrl: env.PHOTON_BASE_URL,
    apiKey: env.GEOCODING_API_KEY,
    timeoutMs: env.GEOCODING_TIMEOUT_MS,
  });
}

export const geocodingService = new GeocodingService({
  provider: buildDefaultProvider(),
  cacheTtlMs: env.GEOCODING_CACHE_TTL_MS,
  minIntervalMs: env.GEOCODING_MIN_INTERVAL_MS,
  maxConcurrency: env.GEOCODING_MAX_CONCURRENCY,
});
