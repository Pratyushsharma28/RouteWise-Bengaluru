import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import {
  isValidSupabaseUrl,
  resolveSupabaseConfig,
  type ResolvedSupabaseConfig,
} from '../config/env.js';
import {
  getSupabaseClient,
  type DatabaseStatus,
} from './supabase.js';

export const nearbyQuerySchema = z.object({
  lat: z.number().finite().min(-90).max(90),
  lng: z.number().finite().min(-180).max(180),
  radiusMeters: z.number().finite().min(50).max(25000).default(1200),
  limit: z.number().int().min(1).max(100).default(20),
});

export type NearbyQueryInput = z.input<typeof nearbyQuerySchema>;

export interface NearbyBusStopRecord {
  id: string;
  external_stop_id: string | null;
  name: string;
  name_kn: string | null;
  locality: string | null;
  lat: number;
  lng: number;
  distance_meters: number;
  is_shelter_available: boolean;
  is_accessible: boolean;
  source_name: string;
}

export interface NearbyMetroStationRecord {
  id: string;
  external_station_id: string | null;
  station_code: string | null;
  name: string;
  name_kn: string | null;
  is_interchange: boolean;
  has_parking: boolean;
  has_feeder_bus: boolean;
  lat: number;
  lng: number;
  distance_meters: number;
  source_name: string;
}

export interface NearbyTransitLocationRecord {
  id: string;
  kind: 'bus_stop' | 'metro_station';
  name: string;
  locality: string | null;
  lat: number;
  lng: number;
  distance_meters: number;
  source_name: string;
}

export interface PostgisHealthRow {
  postgis_version: string;
  bus_stops_exists: boolean;
  metro_stations_exists: boolean;
  schema_ready: boolean;
}

export interface DatabaseQueryResult<T> {
  configured: boolean;
  ok: boolean;
  state: DatabaseStatus['state'];
  data: T;
  message: string;
}

export interface DatabaseServiceDeps {
  getClient?: () => SupabaseClient | null;
  getConfig?: () => ResolvedSupabaseConfig;
}

function sanitizeDbError(err: unknown): {
  code: string;
  message: string;
  isUnauthorized: boolean;
  isMissingFunction: boolean;
} {
  const raw = err as {
    code?: string;
    message?: string;
    details?: string;
    status?: number;
  } | null;

  const code = String(raw?.code ?? '');
  const rawMsg = String(raw?.message ?? 'Database request failed.');
  const lower = rawMsg.toLowerCase();

  const isInvalidKey =
    raw?.status === 401 ||
    lower.includes('invalid api key') ||
    lower.includes('jwt');

  const isPermissionDenied =
    raw?.status === 403 ||
    code === '42501' ||
    lower.includes('permission denied');

  const isUnauthorized = isInvalidKey || isPermissionDenied || lower.includes('unauthorized');

  const isMissingFunction =
    code === 'PGRST202' ||
    code === '42883' ||
    lower.includes('could not find the function') ||
    lower.includes('does not exist');

  // Strip accidental key-like substrings from unexpected errors
  const redacted = rawMsg
    .replace(/sb_secret_[A-Za-z0-9_-]+/g, '[redacted]')
    .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[redacted]');

  if (isInvalidKey) {
    return {
      code: code || 'UNAUTHORIZED',
      message: 'Supabase rejected the server credentials. Verify SUPABASE_SECRET_KEY or SUPABASE_SERVICE_ROLE_KEY.',
      isUnauthorized: true,
      isMissingFunction: false,
    };
  }

  if (isPermissionDenied) {
    return {
      code: code || 'FORBIDDEN',
      message: `Database permission denied${code ? ` (${code})` : ''}: ${redacted.slice(0, 180)}`,
      isUnauthorized: true,
      isMissingFunction: false,
    };
  }

  if (isUnauthorized) {
    return {
      code: code || 'UNAUTHORIZED',
      message: 'Supabase rejected the server credentials. Verify SUPABASE_SECRET_KEY or SUPABASE_SERVICE_ROLE_KEY.',
      isUnauthorized: true,
      isMissingFunction: false,
    };
  }

  if (lower.includes('timeout') || lower.includes('aborted')) {
    return {
      code: 'TIMEOUT',
      message: 'Supabase database connectivity check timed out.',
      isUnauthorized: false,
      isMissingFunction: false,
    };
  }

  if (
    lower.includes('fetch failed') ||
    lower.includes('enotfound') ||
    lower.includes('econnrefused') ||
    lower.includes('network')
  ) {
    return {
      code: 'UNAVAILABLE',
      message: 'Unable to reach the Supabase database endpoint.',
      isUnauthorized: false,
      isMissingFunction: false,
    };
  }

  return {
    code: code || 'DB_ERROR',
    message: redacted.slice(0, 220),
    isUnauthorized: false,
    isMissingFunction,
  };
}

function withTimeout<T>(promise: PromiseLike<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;

  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`Database request timed out after ${timeoutMs}ms`));
    }, timeoutMs);
  });

  return Promise.race([Promise.resolve(promise), timeoutPromise]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/**
 * Reusable backend-only Supabase & PostGIS database service.
 * Handles connectivity checks and parameterized spatial RPC queries cleanly.
 */
export class SupabaseDatabaseService {
  private readonly getClientFn: () => SupabaseClient | null;
  private readonly getConfigFn: () => ResolvedSupabaseConfig;

  constructor(deps: DatabaseServiceDeps = {}) {
    this.getClientFn = deps.getClient ?? getSupabaseClient;
    this.getConfigFn = deps.getConfig ?? resolveSupabaseConfig;
  }

  isConfigured(): boolean {
    const cfg = this.getConfigFn();
    return cfg.configured && isValidSupabaseUrl(cfg.url);
  }

  async checkHealth(options: { timeoutMs?: number } = {}): Promise<DatabaseStatus> {
    const timeoutMs = options.timeoutMs ?? 4000;
    const cfg = this.getConfigFn();

    if (!cfg.configured) {
      return {
        provider: 'supabase-postgresql-postgis',
        configured: false,
        connected: false,
        state: 'not_configured',
        keySource: cfg.keySource,
        note: 'Supabase credentials are not configured. Set SUPABASE_URL and SUPABASE_SECRET_KEY (or legacy SUPABASE_SERVICE_ROLE_KEY) on the backend.',
      };
    }

    if (!isValidSupabaseUrl(cfg.url)) {
      return {
        provider: 'supabase-postgresql-postgis',
        configured: false,
        connected: false,
        state: 'unavailable',
        keySource: cfg.keySource,
        note: 'SUPABASE_URL format is invalid. Expected an http:// or https:// URL.',
      };
    }

    const startedAt = Date.now();
    let client: SupabaseClient | null;

    try {
      client = this.getClientFn();
    } catch (err) {
      const sanitized = sanitizeDbError(err);
      return {
        provider: 'supabase-postgresql-postgis',
        configured: true,
        connected: false,
        state: 'unavailable',
        keySource: cfg.keySource,
        latencyMs: Date.now() - startedAt,
        note: sanitized.message,
      };
    }

    if (!client) {
      return {
        provider: 'supabase-postgresql-postgis',
        configured: false,
        connected: false,
        state: 'not_configured',
        keySource: cfg.keySource,
        note: 'Supabase client could not be initialized.',
      };
    }

    try {
      const rpcRes = await withTimeout(
        client.rpc('get_postgis_health'),
        timeoutMs,
      );

      if (!rpcRes.error) {
        const rawRow = Array.isArray(rpcRes.data) ? rpcRes.data[0] : rpcRes.data;
        const row = rawRow as PostgisHealthRow | null;
        const schemaReady = Boolean(row?.schema_ready);
        return {
          provider: 'supabase-postgresql-postgis',
          configured: true,
          connected: true,
          state: schemaReady ? 'connected' : 'schema_pending',
          keySource: cfg.keySource,
          postgisVersion: row?.postgis_version ?? null,
          schemaReady,
          latencyMs: Date.now() - startedAt,
          note: schemaReady
            ? 'Connected to Supabase PostgreSQL with PostGIS and transit schema verified.'
            : 'Connected to Supabase PostgreSQL, but transit schema tables are missing. Run database/migrations/001_initial_schema.sql.',
        };
      }

      const rpcErr = sanitizeDbError(rpcRes.error);
      if (rpcErr.isUnauthorized) {
        return {
          provider: 'supabase-postgresql-postgis',
          configured: true,
          connected: false,
          state: 'unauthorized',
          keySource: cfg.keySource,
          latencyMs: Date.now() - startedAt,
          note: rpcErr.message,
        };
      }

      if (!rpcErr.isMissingFunction) {
        return {
          provider: 'supabase-postgresql-postgis',
          configured: true,
          connected: false,
          state: 'unavailable',
          keySource: cfg.keySource,
          latencyMs: Date.now() - startedAt,
          note: rpcErr.message,
        };
      }

      // Fallback probe: check if bus_stops table exists when 002_spatial_functions.sql is not yet applied
      const tableRes = await withTimeout(
        client.from('bus_stops').select('id', { count: 'exact', head: true }),
        timeoutMs,
      );

      if (!tableRes.error) {
        return {
          provider: 'supabase-postgresql-postgis',
          configured: true,
          connected: true,
          state: 'schema_pending',
          keySource: cfg.keySource,
          schemaReady: false,
          latencyMs: Date.now() - startedAt,
          note: 'Connected to Supabase PostgreSQL. Run database/migrations/002_spatial_functions.sql to enable PostGIS health and nearby-location RPC functions.',
        };
      }

      const tableErr = sanitizeDbError(tableRes.error);
      if (tableErr.isUnauthorized) {
        return {
          provider: 'supabase-postgresql-postgis',
          configured: true,
          connected: false,
          state: 'unauthorized',
          keySource: cfg.keySource,
          latencyMs: Date.now() - startedAt,
          note: tableErr.message,
        };
      }

      if (tableErr.isMissingFunction || tableErr.code === '42P01' || tableErr.code === 'PGRST205') {
        return {
          provider: 'supabase-postgresql-postgis',
          configured: true,
          connected: true,
          state: 'schema_pending',
          keySource: cfg.keySource,
          schemaReady: false,
          latencyMs: Date.now() - startedAt,
          note: 'Connected to Supabase PostgreSQL. Execute 001_initial_schema.sql and 002_spatial_functions.sql in the Supabase SQL Editor.',
        };
      }

      return {
        provider: 'supabase-postgresql-postgis',
        configured: true,
        connected: false,
        state: 'unavailable',
        keySource: cfg.keySource,
        latencyMs: Date.now() - startedAt,
        note: tableErr.message,
      };
    } catch (err) {
      const sanitized = sanitizeDbError(err);
      return {
        provider: 'supabase-postgresql-postgis',
        configured: true,
        connected: false,
        state: sanitized.isUnauthorized ? 'unauthorized' : 'unavailable',
        keySource: cfg.keySource,
        latencyMs: Date.now() - startedAt,
        note: sanitized.message,
      };
    }
  }

  private async runNearbyRpc<T>(
    rpcName:
      | 'find_nearby_bus_stops'
      | 'find_nearby_metro_stations'
      | 'find_nearby_transit_locations',
    input: NearbyQueryInput,
    timeoutMs = 5000,
  ): Promise<DatabaseQueryResult<T[]>> {
    const validated = nearbyQuerySchema.parse(input);
    const cfg = this.getConfigFn();

    if (!cfg.configured || !isValidSupabaseUrl(cfg.url)) {
      return {
        configured: false,
        ok: false,
        state: 'not_configured',
        data: [],
        message:
          'Supabase credentials are not configured. Set SUPABASE_URL and SUPABASE_SECRET_KEY (or SUPABASE_SERVICE_ROLE_KEY).',
      };
    }

    const client = this.getClientFn();
    if (!client) {
      return {
        configured: false,
        ok: false,
        state: 'not_configured',
        data: [],
        message: 'Supabase client is unavailable.',
      };
    }

    try {
      const response = await withTimeout(
        client.rpc(rpcName, {
          target_lat: validated.lat,
          target_lng: validated.lng,
          radius_meters: validated.radiusMeters,
          result_limit: validated.limit,
        }),
        timeoutMs,
      );

      if (response.error) {
        const sanitized = sanitizeDbError(response.error);
        return {
          configured: true,
          ok: false,
          state: sanitized.isUnauthorized
            ? 'unauthorized'
            : sanitized.isMissingFunction
              ? 'schema_pending'
              : 'unavailable',
          data: [],
          message: sanitized.isMissingFunction
            ? `Database function public.${rpcName} is missing. Run database/migrations/002_spatial_functions.sql in Supabase SQL Editor.`
            : sanitized.message,
        };
      }

      return {
        configured: true,
        ok: true,
        state: 'connected',
        data: (Array.isArray(response.data) ? response.data : []) as T[],
        message: 'Query executed successfully.',
      };
    } catch (err) {
      const sanitized = sanitizeDbError(err);
      return {
        configured: true,
        ok: false,
        state: sanitized.isUnauthorized ? 'unauthorized' : 'unavailable',
        data: [],
        message: sanitized.message,
      };
    }
  }

  findNearbyBusStops(
    input: NearbyQueryInput,
  ): Promise<DatabaseQueryResult<NearbyBusStopRecord[]>> {
    return this.runNearbyRpc<NearbyBusStopRecord>('find_nearby_bus_stops', input);
  }

  findNearbyMetroStations(
    input: NearbyQueryInput,
  ): Promise<DatabaseQueryResult<NearbyMetroStationRecord[]>> {
    return this.runNearbyRpc<NearbyMetroStationRecord>('find_nearby_metro_stations', input);
  }

  findNearbyTransitLocations(
    input: NearbyQueryInput,
  ): Promise<DatabaseQueryResult<NearbyTransitLocationRecord[]>> {
    return this.runNearbyRpc<NearbyTransitLocationRecord>(
      'find_nearby_transit_locations',
      input,
    );
  }
}

export const databaseService = new SupabaseDatabaseService();
