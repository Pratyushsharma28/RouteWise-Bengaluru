import type { SupabaseClient } from '@supabase/supabase-js';
import {
  isValidSupabaseUrl,
  resolveSupabaseConfig,
  type ResolvedSupabaseConfig,
} from '../../config/env.js';
import { getSupabaseClient } from '../../database/supabase.js';
import {
  BENGALURU_TIMEZONE,
  getBengaluruServiceDate,
  parseGtfsTime,
} from '../gtfs/gtfs.time.js';
import { MetroTtlCache } from './metro.cache.js';
import type {
  IMetroService,
  MetroConnection,
  MetroDatasetMetadata,
  MetroDeparture,
  MetroDeparturesPayload,
  MetroDeparturesQuery,
  MetroFareQuote,
  MetroGeoJsonLineString,
  MetroIntegrationResult,
  MetroJourneyLeg,
  MetroJourneyOption,
  MetroJourneySearchQuery,
  MetroLine,
  MetroRouteShape,
  MetroServiceAlert,
  MetroStation,
  MetroStationSearchOptions,
  MetroTimetableEntry,
} from './metro.types.js';

const STATIC_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes for active metadata, lines, stations, shapes
const SCHEDULE_CACHE_TTL_MS = 30 * 1000; // 30 seconds for departures & journey queries
const METADATA_TTL_MS = 60 * 1000; // 1 minute to detect newly activated GTFS imports promptly
const DEFAULT_RPC_TIMEOUT_MS = 7000;

const SCHEDULED_SOURCE_MESSAGE =
  'Scheduled Namma Metro data served from the active community-maintained GTFS dataset in Supabase PostgreSQL. Not an official live feed.';
const NO_ACTIVE_DATASET_MESSAGE =
  'No active Namma Metro GTFS dataset is currently activated in Supabase.';
const NOT_CONFIGURED_MESSAGE =
  'Supabase credentials are not configured on the backend. Set SUPABASE_URL and SUPABASE_SECRET_KEY (or SUPABASE_SERVICE_ROLE_KEY) to enable Namma Metro GTFS data.';
const SCHEMA_PENDING_MESSAGE =
  'Metro GTFS RPC functions are not installed in Supabase yet. Execute database/migrations/004_metro_gtfs_functions.sql in the Supabase SQL Editor.';

const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const SHORT_TIME_PATTERN = /^(\d{1,3}):([0-5]\d)$/;

interface MetadataRpcRow {
  import_id: string;
  provider: string;
  feed_version: string | null;
  feed_start_date: string | null;
  feed_end_date: string | null;
  feed_timezone: string | null;
  source_url: string | null;
  license_name: string | null;
  license_url: string | null;
  attribution: string | null;
  is_community_maintained: boolean;
  is_official_live_feed: boolean;
  record_counts: Record<string, number> | null;
  activated_at: string | null;
}

interface LineRpcRow {
  route_id: string;
  code: string;
  name: string;
  long_name: string | null;
  description: string | null;
  route_type: number | null;
  color_hex: string | null;
  text_color_hex: string | null;
  trip_count: number;
  stop_count: number;
}

interface StationRpcRow {
  stop_id: string;
  stop_code: string | null;
  stop_name: string;
  parent_station: string | null;
  location_type: number;
  platform_code: string | null;
  wheelchair_boarding: number;
  lat: number;
  lng: number;
  line_codes: string[] | null;
  route_ids: string[] | null;
  is_interchange: boolean;
}

interface ConnectionRpcRow {
  from_station_id: string;
  from_station_name: string;
  to_station_id: string;
  to_station_name: string;
  route_id: string;
  line_code: string;
  direction: string;
  duration_minutes: number;
  distance_meters: number;
  trip_count: number;
}

interface DepartureRpcRow {
  trip_id: string;
  route_id: string;
  line_code: string;
  route_name: string;
  color_hex: string | null;
  direction_id: number | null;
  headsign: string | null;
  stop_id: string;
  stop_name: string;
  platform_code: string | null;
  arrival_time: string | null;
  departure_time: string;
  departure_seconds: number;
  day_offset: number;
  effective_seconds: number;
  service_date: string;
  service_id: string;
  shape_id: string | null;
}

interface TimetableRpcRow {
  station_id: string;
  route_id: string;
  line_code: string;
  direction: string;
  first_train_time: string;
  last_train_time: string;
  peak_frequency_minutes: number | string | null;
  off_peak_frequency_minutes: number | string | null;
  trip_count: number;
  service_date: string;
}

interface RouteShapeRpcRow {
  route_id: string;
  line_code: string;
  route_name: string;
  color_hex: string | null;
  shape_id: string;
  direction_id: number | null;
  headsign: string | null;
  point_count: number;
  total_distance_meters: number;
  geojson: unknown;
}

interface JourneyLegRaw {
  tripId: string;
  routeId: string;
  lineCode: string;
  routeName: string;
  colorHex: string | null;
  directionId: number | null;
  headsign: string | null;
  fromStopId: string;
  fromStopName: string;
  toStopId: string;
  toStopName: string;
  departureTime: string;
  arrivalTime: string;
  departureSeconds: number;
  arrivalSeconds: number;
  durationSeconds: number;
  stopsCount: number;
  stops?: Array<{
    stopId: string;
    stopName: string;
    arrivalTime: string | null;
    departureTime: string | null;
    stopSequence: number;
  }>;
  distanceMeters: number;
  shapeId: string | null;
  geometrySource: string;
  geometry: unknown;
}

interface JourneyRpcRow {
  itinerary_id: string;
  transfers: number;
  service_date: string;
  departure_time: string;
  arrival_time: string;
  departure_seconds: number;
  arrival_seconds: number;
  total_duration_seconds: number;
  total_distance_meters: number;
  legs: JourneyLegRaw[] | null;
}

interface FareRpcRow {
  from_station_id: string;
  to_station_id: string;
  fare_id: string;
  price: number | string;
  currency: string;
}

interface SanitizedRpcError {
  code: string;
  message: string;
  isMissingFunction: boolean;
  isUnauthorized: boolean;
}

export interface MetroServiceDeps {
  getClient?: () => SupabaseClient | null;
  getConfig?: () => ResolvedSupabaseConfig;
  now?: () => Date;
  cache?: MetroTtlCache;
  timeoutMs?: number;
}

function sanitizeRpcError(err: unknown): SanitizedRpcError {
  const raw = err as {
    code?: string;
    message?: string;
    status?: number;
  } | null;

  const code = String(raw?.code ?? '');
  const rawMsg = String(raw?.message ?? 'Database query failed.');
  const lower = rawMsg.toLowerCase();

  const redacted = rawMsg
    .replace(/sb_secret_[A-Za-z0-9_-]+/g, '[redacted]')
    .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[redacted]');

  const isUnauthorized =
    raw?.status === 401 ||
    raw?.status === 403 ||
    code === '42501' ||
    lower.includes('invalid api key') ||
    lower.includes('permission denied') ||
    lower.includes('unauthorized');

  const isMissingFunction =
    code === 'PGRST202' ||
    code === '42883' ||
    lower.includes('could not find the function') ||
    (lower.includes('function') && lower.includes('does not exist'));

  if (isUnauthorized) {
    return {
      code: code || 'UNAUTHORIZED',
      message: 'Supabase rejected server credentials or denied execute permission for Metro GTFS RPCs.',
      isMissingFunction: false,
      isUnauthorized: true,
    };
  }

  if (lower.includes('timed out') || lower.includes('aborted')) {
    return {
      code: 'TIMEOUT',
      message: 'Metro GTFS database query timed out.',
      isMissingFunction: false,
      isUnauthorized: false,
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
      message: 'Unable to reach Supabase database for Metro GTFS data.',
      isMissingFunction: false,
      isUnauthorized: false,
    };
  }

  return {
    code: code || 'DB_ERROR',
    message: redacted.slice(0, 220),
    isMissingFunction,
    isUnauthorized: false,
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

export function isValidIsoDateString(value: string): boolean {
  const match = ISO_DATE_PATTERN.exec(value.trim());
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day
  );
}

export function parseTimeInputToSeconds(value: string | undefined): number | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;

  const full = parseGtfsTime(trimmed);
  if (full) return full.totalSeconds;

  const short = SHORT_TIME_PATTERN.exec(trimmed);
  if (short) {
    const hours = Number(short[1]);
    const minutes = Number(short[2]);
    if (Number.isInteger(hours) && hours >= 0 && hours <= 99) {
      return hours * 3600 + minutes * 60;
    }
  }

  return null;
}

export function formatSecondsAsHms(totalSeconds: number): string {
  const safe = Math.max(0, Math.trunc(totalSeconds));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function getBengaluruSecondsSinceMidnight(date: Date): number {
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: BENGALURU_TIMEZONE,
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const parts = formatter.formatToParts(date);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const hour = get('hour') % 24;
  return hour * 3600 + get('minute') * 60 + get('second');
}

function parseGeoJsonLineString(raw: unknown): MetroGeoJsonLineString | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as { type?: unknown; coordinates?: unknown };
  if (obj.type !== 'LineString' || !Array.isArray(obj.coordinates)) return null;
  const coords: [number, number][] = [];
  for (const pt of obj.coordinates) {
    if (!Array.isArray(pt) || pt.length < 2) return null;
    const lng = Number(pt[0]);
    const lat = Number(pt[1]);
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;
    coords.push([lng, lat]);
  }
  if (coords.length < 2) return null;
  return { type: 'LineString', coordinates: coords };
}

function normalizeRecordCounts(raw: Record<string, number> | null | undefined): Record<string, number> {
  if (!raw || typeof raw !== 'object') return {};
  const result: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw)) {
    const n = Number(v);
    if (Number.isFinite(n)) result[k] = n;
  }
  return result;
}

/**
 * Real Supabase PostgreSQL + PostGIS GTFS-backed Namma Metro integration service.
 * - Uses parameterized RPC functions (Migration 004) so 94k+ stop_times are never
 *   loaded into Node memory.
 * - Respects GTFS service calendars, calendar_dates exceptions, and >= 24:00:00 trips.
 * - Returns actual GTFS shape geometries whenever available.
 * - Never fabricates stations, schedules, fares, or live service alerts.
 */
export class MetroService implements IMetroService {
  private readonly getClientFn: () => SupabaseClient | null;
  private readonly getConfigFn: () => ResolvedSupabaseConfig;
  private readonly nowFn: () => Date;
  private readonly cache: MetroTtlCache;
  private readonly timeoutMs: number;

  constructor(deps: MetroServiceDeps = {}) {
    this.getClientFn = deps.getClient ?? getSupabaseClient;
    this.getConfigFn = deps.getConfig ?? resolveSupabaseConfig;
    this.nowFn = deps.now ?? (() => new Date());
    this.cache = deps.cache ?? new MetroTtlCache(250);
    this.timeoutMs = deps.timeoutMs ?? DEFAULT_RPC_TIMEOUT_MS;
  }

  isConfigured(): boolean {
    const cfg = this.getConfigFn();
    return cfg.configured && isValidSupabaseUrl(cfg.url);
  }

  clearCache(): void {
    this.cache.clear();
  }

  private getAuthorizedClient(): SupabaseClient | null {
    if (!this.isConfigured()) return null;
    try {
      return this.getClientFn();
    } catch {
      return null;
    }
  }

  private unavailableResult<T>(
    emptyData: T,
    message: string,
    options: { configured?: boolean; errorCode?: string } = {},
  ): MetroIntegrationResult<T> {
    return {
      configured: options.configured ?? this.isConfigured(),
      freshness: 'unavailable',
      source: 'none',
      message,
      data: emptyData,
      errorCode: options.errorCode,
    };
  }

  private mapRpcFailure<T>(emptyData: T, error: unknown): MetroIntegrationResult<T> {
    const sanitized = sanitizeRpcError(error);
    if (sanitized.isMissingFunction) {
      return this.unavailableResult(emptyData, SCHEMA_PENDING_MESSAGE, {
        configured: true,
        errorCode: 'SCHEMA_PENDING',
      });
    }
    return this.unavailableResult(emptyData, sanitized.message, {
      configured: true,
      errorCode: sanitized.code,
    });
  }

  private async callRpc<TRow>(
    client: SupabaseClient,
    fnName: string,
    params: Record<string, unknown> = {},
  ): Promise<{ ok: true; rows: TRow[] } | { ok: false; error: unknown }> {
    try {
      const response = await withTimeout(client.rpc(fnName, params), this.timeoutMs);
      if (response.error) {
        return { ok: false, error: response.error };
      }
      const rows = Array.isArray(response.data)
        ? (response.data as TRow[])
        : response.data
          ? [response.data as TRow]
          : [];
      return { ok: true, rows };
    } catch (err) {
      return { ok: false, error: err };
    }
  }

  async getDatasetMetadata(): Promise<MetroIntegrationResult<MetroDatasetMetadata | null>> {
    const client = this.getAuthorizedClient();
    if (!client) {
      return this.unavailableResult(null, NOT_CONFIGURED_MESSAGE, { configured: false });
    }

    const nowMs = this.nowFn().getTime();
    const cached = this.cache.get<MetroDatasetMetadata | null>('metro:metadata', nowMs);
    if (cached !== undefined) {
      if (!cached) {
        return this.unavailableResult(null, NO_ACTIVE_DATASET_MESSAGE, {
          configured: true,
          errorCode: 'NO_ACTIVE_DATASET',
        });
      }
      return {
        configured: true,
        freshness: 'scheduled',
        source: 'supabase_gtfs',
        importId: cached.importId,
        feedVersion: cached.feedVersion,
        cached: true,
        message: SCHEDULED_SOURCE_MESSAGE,
        data: cached,
      };
    }

    const res = await this.callRpc<MetadataRpcRow>(client, 'get_active_metro_gtfs_metadata');
    if (!res.ok) {
      return this.mapRpcFailure(null, res.error);
    }

    const row = res.rows[0];
    if (!row) {
      this.cache.syncImportVersion(null);
      this.cache.set('metro:metadata', null, METADATA_TTL_MS, nowMs);
      return this.unavailableResult(null, NO_ACTIVE_DATASET_MESSAGE, {
        configured: true,
        errorCode: 'NO_ACTIVE_DATASET',
      });
    }

    const metadata: MetroDatasetMetadata = {
      importId: row.import_id,
      provider: 'metro',
      feedVersion: row.feed_version ?? null,
      feedStartDate: row.feed_start_date ?? null,
      feedEndDate: row.feed_end_date ?? null,
      feedTimezone: row.feed_timezone ?? BENGALURU_TIMEZONE,
      sourceUrl: row.source_url ?? null,
      licenseName: row.license_name ?? null,
      licenseUrl: row.license_url ?? null,
      attribution: row.attribution ?? null,
      isCommunityMaintained: Boolean(row.is_community_maintained),
      isOfficialLiveFeed: Boolean(row.is_official_live_feed),
      recordCounts: normalizeRecordCounts(row.record_counts),
      activatedAt: row.activated_at ?? null,
    };

    this.cache.syncImportVersion(metadata.importId);
    this.cache.set('metro:metadata', metadata, METADATA_TTL_MS, nowMs);

    return {
      configured: true,
      freshness: 'scheduled',
      source: 'supabase_gtfs',
      importId: metadata.importId,
      feedVersion: metadata.feedVersion,
      cached: false,
      message: SCHEDULED_SOURCE_MESSAGE,
      data: metadata,
    };
  }

  private async resolveActiveMetadata(client: SupabaseClient): Promise<
    | { ok: true; meta: MetroDatasetMetadata }
    | { ok: false; failure: MetroIntegrationResult<null> }
  > {
    const metaRes = await this.getDatasetMetadata();
    if (!metaRes.data) {
      return { ok: false, failure: { ...metaRes, data: null } };
    }
    void client;
    return { ok: true, meta: metaRes.data };
  }

  async listLines(
    options: { includeShapes?: boolean } = {},
  ): Promise<MetroIntegrationResult<MetroLine[]>> {
    const includeShapes = Boolean(options.includeShapes);
    const client = this.getAuthorizedClient();
    if (!client) {
      return this.unavailableResult([], NOT_CONFIGURED_MESSAGE, { configured: false });
    }

    const active = await this.resolveActiveMetadata(client);
    if (!active.ok) {
      return { ...active.failure, data: [] };
    }

    const cacheKey = `metro:lines:${active.meta.importId}:${includeShapes ? 'shapes' : 'base'}`;
    const nowMs = this.nowFn().getTime();
    const cached = this.cache.get<MetroLine[]>(cacheKey, nowMs);
    if (cached) {
      return {
        configured: true,
        freshness: 'scheduled',
        source: 'supabase_gtfs',
        importId: active.meta.importId,
        feedVersion: active.meta.feedVersion,
        cached: true,
        message: SCHEDULED_SOURCE_MESSAGE,
        data: cached,
      };
    }

    const res = await this.callRpc<LineRpcRow>(client, 'get_metro_gtfs_lines');
    if (!res.ok) {
      return this.mapRpcFailure([], res.error);
    }

    let shapesByRoute = new Map<string, MetroRouteShape[]>();
    if (includeShapes) {
      const shapesRes = await this.getRouteShapes();
      if (shapesRes.data.length > 0) {
        const grouped = new Map<string, MetroRouteShape[]>();
        for (const s of shapesRes.data) {
          const list = grouped.get(s.routeId) ?? [];
          list.push(s);
          grouped.set(s.routeId, list);
        }
        shapesByRoute = grouped;
      }
    }

    const lines: MetroLine[] = res.rows.map((row) => ({
      lineId: row.route_id,
      routeId: row.route_id,
      code: row.code,
      name: row.name,
      longName: row.long_name ?? null,
      description: row.description ?? null,
      routeType: row.route_type ?? null,
      colorHex: row.color_hex ?? '#64748B',
      textColorHex: row.text_color_hex ?? null,
      isOperational: row.trip_count > 0,
      tripCount: Number(row.trip_count ?? 0),
      stopCount: Number(row.stop_count ?? 0),
      ...(includeShapes ? { shapes: shapesByRoute.get(row.route_id) ?? [] } : {}),
    }));

    this.cache.set(cacheKey, lines, STATIC_CACHE_TTL_MS, nowMs);

    return {
      configured: true,
      freshness: 'scheduled',
      source: 'supabase_gtfs',
      importId: active.meta.importId,
      feedVersion: active.meta.feedVersion,
      cached: false,
      message:
        lines.length > 0
          ? SCHEDULED_SOURCE_MESSAGE
          : 'No Metro routes found in the active GTFS dataset.',
      data: lines,
    };
  }

  async listStations(lineCode?: string): Promise<MetroIntegrationResult<MetroStation[]>> {
    return this.searchStations({ lineCode, limit: 600 });
  }

  async searchStations(
    options: MetroStationSearchOptions = {},
  ): Promise<MetroIntegrationResult<MetroStation[]>> {
    const client = this.getAuthorizedClient();
    if (!client) {
      return this.unavailableResult([], NOT_CONFIGURED_MESSAGE, { configured: false });
    }

    const active = await this.resolveActiveMetadata(client);
    if (!active.ok) {
      return { ...active.failure, data: [] };
    }

    const cleanLine = options.lineCode?.trim() || null;
    const cleanQuery = options.query?.trim() || null;
    const limit = Math.min(600, Math.max(1, Math.trunc(options.limit ?? 200)));
    const includeNodes = Boolean(options.includeNodes);

    const cacheKey = `metro:stations:${active.meta.importId}:${(cleanLine ?? '').toLowerCase()}:${(cleanQuery ?? '').toLowerCase()}:${limit}:${includeNodes ? 1 : 0}`;
    const nowMs = this.nowFn().getTime();
    const cached = this.cache.get<MetroStation[]>(cacheKey, nowMs);
    if (cached) {
      return {
        configured: true,
        freshness: 'scheduled',
        source: 'supabase_gtfs',
        importId: active.meta.importId,
        feedVersion: active.meta.feedVersion,
        cached: true,
        message: SCHEDULED_SOURCE_MESSAGE,
        data: cached,
      };
    }

    const res = await this.callRpc<StationRpcRow>(client, 'get_metro_gtfs_stations', {
      p_line_code: cleanLine,
      p_search: cleanQuery,
      p_limit: limit,
      p_include_nodes: includeNodes,
    });

    if (!res.ok) {
      return this.mapRpcFailure([], res.error);
    }

    const stations: MetroStation[] = res.rows.map((row) => ({
      stationId: row.stop_id,
      stationCode: row.stop_code ?? undefined,
      name: row.stop_name,
      lineCodes: Array.isArray(row.line_codes) ? row.line_codes : [],
      routeIds: Array.isArray(row.route_ids) ? row.route_ids : [],
      isInterchange: Boolean(row.is_interchange),
      parentStationId: row.parent_station ?? null,
      locationType: Number(row.location_type ?? 0),
      platformCode: row.platform_code ?? null,
      wheelchairBoarding: Number(row.wheelchair_boarding ?? 0),
      coordinates: {
        lat: Number(row.lat),
        lng: Number(row.lng),
      },
    }));

    this.cache.set(cacheKey, stations, STATIC_CACHE_TTL_MS, nowMs);

    return {
      configured: true,
      freshness: 'scheduled',
      source: 'supabase_gtfs',
      importId: active.meta.importId,
      feedVersion: active.meta.feedVersion,
      cached: false,
      message:
        stations.length > 0
          ? SCHEDULED_SOURCE_MESSAGE
          : 'No matching Namma Metro stations found in the active GTFS dataset.',
      data: stations,
    };
  }

  async getConnections(stationId: string): Promise<MetroIntegrationResult<MetroConnection[]>> {
    const cleanId = stationId.trim();
    if (!cleanId) {
      return this.unavailableResult([], 'A valid station ID is required.', {
        errorCode: 'INVALID_STATION_ID',
      });
    }

    const client = this.getAuthorizedClient();
    if (!client) {
      return this.unavailableResult([], NOT_CONFIGURED_MESSAGE, { configured: false });
    }

    const active = await this.resolveActiveMetadata(client);
    if (!active.ok) {
      return { ...active.failure, data: [] };
    }

    const cacheKey = `metro:connections:${active.meta.importId}:${cleanId}`;
    const nowMs = this.nowFn().getTime();
    const cached = this.cache.get<MetroConnection[]>(cacheKey, nowMs);
    if (cached) {
      return {
        configured: true,
        freshness: 'scheduled',
        source: 'supabase_gtfs',
        importId: active.meta.importId,
        feedVersion: active.meta.feedVersion,
        cached: true,
        message: SCHEDULED_SOURCE_MESSAGE,
        data: cached,
      };
    }

    const res = await this.callRpc<ConnectionRpcRow>(client, 'get_metro_gtfs_connections', {
      p_stop_id: cleanId,
      p_limit: 50,
    });
    if (!res.ok) {
      return this.mapRpcFailure([], res.error);
    }

    const connections: MetroConnection[] = res.rows.map((row) => ({
      fromStationId: row.from_station_id,
      fromStationName: row.from_station_name,
      toStationId: row.to_station_id,
      toStationName: row.to_station_name,
      routeId: row.route_id,
      lineCode: row.line_code,
      direction: row.direction,
      durationMinutes: Number(row.duration_minutes ?? 0),
      distanceMeters: Number(row.distance_meters ?? 0),
      tripCount: Number(row.trip_count ?? 0),
    }));

    this.cache.set(cacheKey, connections, STATIC_CACHE_TTL_MS, nowMs);

    return {
      configured: true,
      freshness: 'scheduled',
      source: 'supabase_gtfs',
      importId: active.meta.importId,
      feedVersion: active.meta.feedVersion,
      cached: false,
      message:
        connections.length > 0
          ? SCHEDULED_SOURCE_MESSAGE
          : `No adjacent scheduled connections found for station "${cleanId}".`,
      data: connections,
    };
  }

  async getTimetable(
    stationId: string,
    serviceDate?: string,
  ): Promise<MetroIntegrationResult<MetroTimetableEntry[]>> {
    const cleanId = stationId.trim();
    if (!cleanId) {
      return this.unavailableResult([], 'A valid station ID is required.', {
        errorCode: 'INVALID_STATION_ID',
      });
    }

    const now = this.nowFn();
    const resolvedDate = serviceDate?.trim() || getBengaluruServiceDate(now);
    if (!isValidIsoDateString(resolvedDate)) {
      return this.unavailableResult([], `Invalid service date "${resolvedDate}". Expected YYYY-MM-DD.`, {
        errorCode: 'INVALID_DATE',
      });
    }

    const client = this.getAuthorizedClient();
    if (!client) {
      return this.unavailableResult([], NOT_CONFIGURED_MESSAGE, { configured: false });
    }

    const active = await this.resolveActiveMetadata(client);
    if (!active.ok) {
      return { ...active.failure, data: [] };
    }

    const cacheKey = `metro:timetable:${active.meta.importId}:${cleanId}:${resolvedDate}`;
    const nowMs = now.getTime();
    const cached = this.cache.get<MetroTimetableEntry[]>(cacheKey, nowMs);
    if (cached) {
      return {
        configured: true,
        freshness: 'scheduled',
        source: 'supabase_gtfs',
        importId: active.meta.importId,
        feedVersion: active.meta.feedVersion,
        serviceDate: resolvedDate,
        cached: true,
        message: SCHEDULED_SOURCE_MESSAGE,
        data: cached,
      };
    }

    const res = await this.callRpc<TimetableRpcRow>(client, 'get_metro_gtfs_timetable_summary', {
      p_stop_id: cleanId,
      p_service_date: resolvedDate,
    });
    if (!res.ok) {
      return this.mapRpcFailure([], res.error);
    }

    const entries: MetroTimetableEntry[] = res.rows.map((row) => {
      const peakNum = row.peak_frequency_minutes !== null ? Number(row.peak_frequency_minutes) : null;
      const offPeakNum =
        row.off_peak_frequency_minutes !== null ? Number(row.off_peak_frequency_minutes) : null;
      return {
        stationId: row.station_id,
        routeId: row.route_id,
        lineCode: row.line_code,
        direction: row.direction,
        firstTrainTime: row.first_train_time,
        lastTrainTime: row.last_train_time,
        peakFrequencyMinutes: peakNum !== null && Number.isFinite(peakNum) ? peakNum : 0,
        offPeakFrequencyMinutes:
          offPeakNum !== null && Number.isFinite(offPeakNum) ? offPeakNum : 0,
        peakFrequencyAvailable: peakNum !== null && Number.isFinite(peakNum),
        offPeakFrequencyAvailable: offPeakNum !== null && Number.isFinite(offPeakNum),
        tripCount: Number(row.trip_count ?? 0),
        serviceDate: row.service_date,
      };
    });

    this.cache.set(cacheKey, entries, STATIC_CACHE_TTL_MS, nowMs);

    return {
      configured: true,
      freshness: 'scheduled',
      source: 'supabase_gtfs',
      importId: active.meta.importId,
      feedVersion: active.meta.feedVersion,
      serviceDate: resolvedDate,
      cached: false,
      message:
        entries.length > 0
          ? SCHEDULED_SOURCE_MESSAGE
          : `No scheduled Metro timetable found for station "${cleanId}" on ${resolvedDate}.`,
      data: entries,
    };
  }

  async getScheduledDepartures(
    query: MetroDeparturesQuery,
  ): Promise<MetroIntegrationResult<MetroDeparturesPayload | null>> {
    const cleanId = query.stationId.trim();
    if (!cleanId) {
      return this.unavailableResult(null, 'A valid station ID is required.', {
        errorCode: 'INVALID_STATION_ID',
      });
    }

    const now = this.nowFn();
    const todayIst = getBengaluruServiceDate(now);
    const nowSecIst = getBengaluruSecondsSinceMidnight(now);

    const serviceDate = query.serviceDate?.trim() || todayIst;
    if (!isValidIsoDateString(serviceDate)) {
      return this.unavailableResult(
        null,
        `Invalid service date "${serviceDate}". Expected YYYY-MM-DD.`,
        { errorCode: 'INVALID_DATE' },
      );
    }

    let afterSeconds = nowSecIst;
    if (query.departureTime?.trim()) {
      const parsed = parseTimeInputToSeconds(query.departureTime);
      if (parsed === null) {
        return this.unavailableResult(
          null,
          `Invalid time "${query.departureTime}". Expected HH:MM or HH:MM:SS.`,
          { errorCode: 'INVALID_TIME' },
        );
      }
      afterSeconds = parsed;
    }

    const windowMinutes = Math.min(1440, Math.max(5, Math.trunc(query.windowMinutes ?? 120)));
    const windowSeconds = windowMinutes * 60;
    const cleanLine = query.lineCode?.trim() || null;
    const limit = Math.min(100, Math.max(1, Math.trunc(query.limit ?? 25)));

    const client = this.getAuthorizedClient();
    if (!client) {
      return this.unavailableResult(null, NOT_CONFIGURED_MESSAGE, { configured: false });
    }

    const active = await this.resolveActiveMetadata(client);
    if (!active.ok) {
      return active.failure;
    }

    // Bucket cache key to minute precision to keep cache hit rate high while staying accurate
    const afterBucket = Math.floor(afterSeconds / 60) * 60;
    const cacheKey = `metro:deps:${active.meta.importId}:${cleanId}:${serviceDate}:${afterBucket}:${windowSeconds}:${(cleanLine ?? '').toLowerCase()}:${limit}`;
    const nowMs = now.getTime();
    const cached = this.cache.get<MetroDeparturesPayload>(cacheKey, nowMs);
    if (cached) {
      return {
        configured: true,
        freshness: 'scheduled',
        source: 'supabase_gtfs',
        importId: active.meta.importId,
        feedVersion: active.meta.feedVersion,
        serviceDate,
        cached: true,
        message: SCHEDULED_SOURCE_MESSAGE,
        data: cached,
      };
    }

    const res = await this.callRpc<DepartureRpcRow>(client, 'get_metro_gtfs_departures', {
      p_stop_id: cleanId,
      p_service_date: serviceDate,
      p_after_seconds: afterSeconds,
      p_window_seconds: windowSeconds,
      p_line_code: cleanLine,
      p_limit: limit,
    });
    if (!res.ok) {
      return this.mapRpcFailure(null, res.error);
    }

    const isToday = serviceDate === todayIst;
    const departures: MetroDeparture[] = res.rows.map((row) => {
      const effectiveSeconds = Number(row.effective_seconds);
      const minutesUntil = isToday
        ? Math.max(0, Math.round((effectiveSeconds - nowSecIst) / 60))
        : null;
      return {
        tripId: row.trip_id,
        routeId: row.route_id,
        lineCode: row.line_code,
        routeName: row.route_name,
        colorHex: row.color_hex ?? null,
        directionId: row.direction_id ?? null,
        headsign: row.headsign ?? null,
        stopId: row.stop_id,
        stopName: row.stop_name,
        platformCode: row.platform_code ?? null,
        arrivalTime: row.arrival_time ?? null,
        departureTime: row.departure_time,
        departureSeconds: Number(row.departure_seconds),
        dayOffset: Number(row.day_offset ?? 0),
        effectiveSeconds,
        serviceDate: row.service_date,
        serviceId: row.service_id,
        shapeId: row.shape_id ?? null,
        minutesUntil,
      };
    });

    const payload: MetroDeparturesPayload = {
      stationId: cleanId,
      serviceDate,
      afterTime: formatSecondsAsHms(afterSeconds),
      windowMinutes,
      timezone: BENGALURU_TIMEZONE,
      departures,
    };

    this.cache.set(cacheKey, payload, SCHEDULE_CACHE_TTL_MS, nowMs);

    return {
      configured: true,
      freshness: 'scheduled',
      source: 'supabase_gtfs',
      importId: active.meta.importId,
      feedVersion: active.meta.feedVersion,
      serviceDate,
      cached: false,
      message:
        departures.length > 0
          ? SCHEDULED_SOURCE_MESSAGE
          : `No scheduled departures found for station "${cleanId}" on ${serviceDate} after ${payload.afterTime}.`,
      data: payload,
    };
  }

  async getRouteShapes(routeId?: string): Promise<MetroIntegrationResult<MetroRouteShape[]>> {
    const client = this.getAuthorizedClient();
    if (!client) {
      return this.unavailableResult([], NOT_CONFIGURED_MESSAGE, { configured: false });
    }

    const active = await this.resolveActiveMetadata(client);
    if (!active.ok) {
      return { ...active.failure, data: [] };
    }

    const cleanRouteId = routeId?.trim() || null;
    const cacheKey = `metro:shapes:${active.meta.importId}:${(cleanRouteId ?? 'all').toLowerCase()}`;
    const nowMs = this.nowFn().getTime();
    const cached = this.cache.get<MetroRouteShape[]>(cacheKey, nowMs);
    if (cached) {
      return {
        configured: true,
        freshness: 'scheduled',
        source: 'supabase_gtfs',
        importId: active.meta.importId,
        feedVersion: active.meta.feedVersion,
        cached: true,
        message: SCHEDULED_SOURCE_MESSAGE,
        data: cached,
      };
    }

    const res = await this.callRpc<RouteShapeRpcRow>(client, 'get_metro_gtfs_route_shapes', {
      p_route_id: cleanRouteId,
    });
    if (!res.ok) {
      return this.mapRpcFailure([], res.error);
    }

    const shapes: MetroRouteShape[] = [];
    for (const row of res.rows) {
      const geometry = parseGeoJsonLineString(row.geojson);
      if (!geometry) continue;
      shapes.push({
        routeId: row.route_id,
        lineCode: row.line_code,
        routeName: row.route_name,
        colorHex: row.color_hex ?? null,
        shapeId: row.shape_id,
        directionId: row.direction_id ?? null,
        headsign: row.headsign ?? null,
        pointCount: Number(row.point_count ?? 0),
        totalDistanceMeters: Number(row.total_distance_meters ?? 0),
        geometry,
      });
    }

    this.cache.set(cacheKey, shapes, STATIC_CACHE_TTL_MS, nowMs);

    return {
      configured: true,
      freshness: 'scheduled',
      source: 'supabase_gtfs',
      importId: active.meta.importId,
      feedVersion: active.meta.feedVersion,
      cached: false,
      message:
        shapes.length > 0
          ? SCHEDULED_SOURCE_MESSAGE
          : 'No GTFS shape geometries found for the requested Metro route.',
      data: shapes,
    };
  }

  async findStationJourneys(
    query: MetroJourneySearchQuery,
  ): Promise<MetroIntegrationResult<MetroJourneyOption[]>> {
    const fromId = query.fromStationId.trim();
    const toId = query.toStationId.trim();
    if (!fromId || !toId) {
      return this.unavailableResult([], 'Both origin and destination station IDs are required.', {
        errorCode: 'INVALID_STATION_ID',
      });
    }
    if (fromId === toId) {
      return this.unavailableResult([], 'Origin and destination stations must be different.', {
        errorCode: 'SAME_STATION',
      });
    }

    const now = this.nowFn();
    const serviceDate = query.serviceDate?.trim() || getBengaluruServiceDate(now);
    if (!isValidIsoDateString(serviceDate)) {
      return this.unavailableResult(
        [],
        `Invalid service date "${serviceDate}". Expected YYYY-MM-DD.`,
        { errorCode: 'INVALID_DATE' },
      );
    }

    let afterSeconds = getBengaluruSecondsSinceMidnight(now);
    if (query.departureTime?.trim()) {
      const parsed = parseTimeInputToSeconds(query.departureTime);
      if (parsed === null) {
        return this.unavailableResult(
          [],
          `Invalid departure time "${query.departureTime}". Expected HH:MM or HH:MM:SS.`,
          { errorCode: 'INVALID_TIME' },
        );
      }
      afterSeconds = parsed;
    }

    const limit = Math.min(10, Math.max(1, Math.trunc(query.limit ?? 5)));

    const client = this.getAuthorizedClient();
    if (!client) {
      return this.unavailableResult([], NOT_CONFIGURED_MESSAGE, { configured: false });
    }

    const active = await this.resolveActiveMetadata(client);
    if (!active.ok) {
      return { ...active.failure, data: [] };
    }

    const afterBucket = Math.floor(afterSeconds / 60) * 60;
    const cacheKey = `metro:journeys:${active.meta.importId}:${fromId}:${toId}:${serviceDate}:${afterBucket}:${limit}`;
    const nowMs = now.getTime();
    const cached = this.cache.get<MetroJourneyOption[]>(cacheKey, nowMs);
    if (cached) {
      return {
        configured: true,
        freshness: 'scheduled',
        source: 'supabase_gtfs',
        importId: active.meta.importId,
        feedVersion: active.meta.feedVersion,
        serviceDate,
        cached: true,
        message: SCHEDULED_SOURCE_MESSAGE,
        data: cached,
      };
    }

    const res = await this.callRpc<JourneyRpcRow>(client, 'find_metro_gtfs_journeys', {
      p_from_stop_id: fromId,
      p_to_stop_id: toId,
      p_service_date: serviceDate,
      p_after_seconds: afterSeconds,
      p_limit: limit,
    });
    if (!res.ok) {
      return this.mapRpcFailure([], res.error);
    }

    const journeys: MetroJourneyOption[] = res.rows.map((row) => {
      const rawLegs = Array.isArray(row.legs) ? row.legs : [];
      const legs: MetroJourneyLeg[] = rawLegs.map((leg) => ({
        tripId: leg.tripId,
        routeId: leg.routeId,
        lineCode: leg.lineCode,
        routeName: leg.routeName,
        colorHex: leg.colorHex ?? null,
        directionId: leg.directionId ?? null,
        headsign: leg.headsign ?? null,
        fromStopId: leg.fromStopId,
        fromStopName: leg.fromStopName,
        toStopId: leg.toStopId,
        toStopName: leg.toStopName,
        departureTime: leg.departureTime,
        arrivalTime: leg.arrivalTime,
        departureSeconds: Number(leg.departureSeconds),
        arrivalSeconds: Number(leg.arrivalSeconds),
        durationSeconds: Number(leg.durationSeconds),
        stopsCount: Number(leg.stopsCount ?? 0),
        stops: Array.isArray(leg.stops)
          ? leg.stops.map((s) => ({
              stopId: String(s.stopId),
              stopName: String(s.stopName),
              arrivalTime: s.arrivalTime ?? null,
              departureTime: s.departureTime ?? null,
              stopSequence: Number(s.stopSequence ?? 0),
            }))
          : undefined,
        distanceMeters: Number(leg.distanceMeters ?? 0),
        shapeId: leg.shapeId ?? null,
        geometrySource: leg.geometrySource === 'gtfs_shape' ? 'gtfs_shape' : 'stop_sequence',
        geometry: parseGeoJsonLineString(leg.geometry),
      }));

      const totalDurationSeconds = Number(row.total_duration_seconds ?? 0);
      return {
        itineraryId: row.itinerary_id,
        transfers: Number(row.transfers ?? 0),
        serviceDate: row.service_date,
        departureTime: row.departure_time,
        arrivalTime: row.arrival_time,
        departureSeconds: Number(row.departure_seconds),
        arrivalSeconds: Number(row.arrival_seconds),
        totalDurationSeconds,
        totalDurationMinutes: Math.max(0, Math.round(totalDurationSeconds / 60)),
        totalDistanceMeters: Number(row.total_distance_meters ?? 0),
        legs,
      };
    });

    this.cache.set(cacheKey, journeys, SCHEDULE_CACHE_TTL_MS, nowMs);

    return {
      configured: true,
      freshness: 'scheduled',
      source: 'supabase_gtfs',
      importId: active.meta.importId,
      feedVersion: active.meta.feedVersion,
      serviceDate,
      cached: false,
      message:
        journeys.length > 0
          ? SCHEDULED_SOURCE_MESSAGE
          : `No scheduled Metro connection found between "${fromId}" and "${toId}" on ${serviceDate} after ${formatSecondsAsHms(afterSeconds)}.`,
      data: journeys,
    };
  }

  async estimateFare(
    fromStationId: string,
    toStationId: string,
  ): Promise<MetroIntegrationResult<MetroFareQuote | null>> {
    const fromId = fromStationId.trim();
    const toId = toStationId.trim();
    if (!fromId || !toId) {
      return this.unavailableResult(null, 'Both origin and destination station IDs are required.', {
        errorCode: 'INVALID_STATION_ID',
      });
    }

    const client = this.getAuthorizedClient();
    if (!client) {
      return this.unavailableResult(null, NOT_CONFIGURED_MESSAGE, { configured: false });
    }

    const active = await this.resolveActiveMetadata(client);
    if (!active.ok) {
      return active.failure;
    }

    const res = await this.callRpc<FareRpcRow>(client, 'get_metro_gtfs_fare', {
      p_from_stop_id: fromId,
      p_to_stop_id: toId,
    });
    if (!res.ok) {
      return this.mapRpcFailure(null, res.error);
    }

    const row = res.rows[0];
    if (!row) {
      return {
        configured: true,
        freshness: 'unavailable',
        source: 'supabase_gtfs',
        importId: active.meta.importId,
        feedVersion: active.meta.feedVersion,
        message: 'No verified fare rule exists in the active Namma Metro GTFS dataset for this station pair. Fares are not fabricated.',
        data: null,
      };
    }

    return {
      configured: true,
      freshness: 'scheduled',
      source: 'supabase_gtfs',
      importId: active.meta.importId,
      feedVersion: active.meta.feedVersion,
      message: SCHEDULED_SOURCE_MESSAGE,
      data: {
        fromStationId: row.from_station_id,
        toStationId: row.to_station_id,
        tokenFareInr: Number(row.price),
        currency: 'INR',
        fareId: row.fare_id,
      },
    };
  }

  async getServiceAlerts(): Promise<MetroIntegrationResult<MetroServiceAlert[]>> {
    return {
      configured: false,
      freshness: 'unavailable',
      source: 'none',
      message:
        'No live Namma Metro service alert feed is connected. Static GTFS schedules do not include real-time alerts.',
      data: [],
    };
  }
}

export const metroService = new MetroService();
