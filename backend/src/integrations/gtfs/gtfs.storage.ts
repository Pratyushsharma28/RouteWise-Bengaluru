import type { SupabaseClient } from '@supabase/supabase-js';
import { resolveSupabaseConfig } from '../../config/env.js';
import { getSupabaseClient } from '../../database/supabase.js';
import type {
  GtfsAgencyRow,
  GtfsCalendarDateRow,
  GtfsCalendarRow,
  GtfsFareAttributeRow,
  GtfsFareRuleRow,
  GtfsFeedInfoRow,
  GtfsImportCounts,
  GtfsImportRecord,
  GtfsImportRejectionRow,
  GtfsImportStatus,
  GtfsProvider,
  GtfsRouteRow,
  GtfsShapePointRow,
  GtfsShapeRow,
  GtfsStopRow,
  GtfsStopTimeRow,
  GtfsTransferRow,
  GtfsTripRow,
  GtfsValidationStatus,
} from './gtfs.types.js';

export type GtfsBatchTable =
  | 'gtfs_feed_info'
  | 'gtfs_agencies'
  | 'gtfs_stops'
  | 'gtfs_routes'
  | 'gtfs_calendar'
  | 'gtfs_calendar_dates'
  | 'gtfs_shapes'
  | 'gtfs_shape_points'
  | 'gtfs_trips'
  | 'gtfs_stop_times'
  | 'gtfs_transfers'
  | 'gtfs_fare_attributes'
  | 'gtfs_fare_rules'
  | 'gtfs_import_rejections';

export type GtfsTableRowMap = {
  gtfs_feed_info: GtfsFeedInfoRow;
  gtfs_agencies: GtfsAgencyRow;
  gtfs_stops: GtfsStopRow;
  gtfs_routes: GtfsRouteRow;
  gtfs_calendar: GtfsCalendarRow;
  gtfs_calendar_dates: GtfsCalendarDateRow;
  gtfs_shapes: GtfsShapeRow;
  gtfs_shape_points: GtfsShapePointRow;
  gtfs_trips: GtfsTripRow;
  gtfs_stop_times: GtfsStopTimeRow;
  gtfs_transfers: GtfsTransferRow;
  gtfs_fare_attributes: GtfsFareAttributeRow;
  gtfs_fare_rules: GtfsFareRuleRow;
  gtfs_import_rejections: GtfsImportRejectionRow;
};

export interface CreateImportInput {
  provider: GtfsProvider;
  sourceUrl: string;
  licenseName: string;
  licenseUrl: string;
  attribution: string;
  isCommunityMaintained: boolean;
  isOfficialLiveFeed: boolean;
  archiveFilename: string;
  archiveSha256: string;
  archiveSizeBytes: number;
  feedVersion: string | null;
  feedStartDate: string | null;
  feedEndDate: string | null;
  feedTimezone: string;
  validationStatus: GtfsValidationStatus;
  recordCounts: GtfsImportCounts;
  rejectedCounts: Record<string, number>;
  validatedAt: string;
}

export interface ActivationResult {
  importId: string;
  provider: GtfsProvider;
  status: 'active';
  activatedAt: string;
  previousActiveImportId: string | null;
}

export interface GtfsStorageAdapter {
  isAuthorized(): boolean;
  findExistingImport(
    provider: GtfsProvider,
    archiveSha256: string,
  ): Promise<GtfsImportRecord | null>;
  createImportRecord(input: CreateImportInput): Promise<GtfsImportRecord>;
  insertBatch<T extends GtfsBatchTable>(
    table: T,
    rows: GtfsTableRowMap[T][],
    onConflict?: string,
  ): Promise<void>;
  updateImportStatus(
    importId: string,
    patch: {
      status: GtfsImportStatus;
      validationStatus?: GtfsValidationStatus;
      recordCounts?: GtfsImportCounts;
      rejectedCounts?: Record<string, number>;
      errorSummary?: string | null;
    },
  ): Promise<void>;
  getImportById(importId: string): Promise<GtfsImportRecord | null>;
  listIncompleteImports(): Promise<GtfsImportRecord[]>;
  buildShapeGeometries(importId: string): Promise<number>;
  getImportRowCounts(importId: string): Promise<GtfsImportCounts>;
  rollbackImport(importId: string, reason: string): Promise<void>;
  activateImport(importId: string): Promise<ActivationResult>;
}

const CONFLICT_TARGETS: Partial<Record<GtfsBatchTable, string>> = {
  gtfs_feed_info: 'import_id',
  gtfs_agencies: 'import_id,agency_id',
  gtfs_stops: 'import_id,stop_id',
  gtfs_routes: 'import_id,route_id',
  gtfs_calendar: 'import_id,service_id',
  gtfs_calendar_dates: 'import_id,service_id,service_date',
  gtfs_shapes: 'import_id,shape_id',
  gtfs_shape_points: 'import_id,shape_id,shape_pt_sequence',
  gtfs_trips: 'import_id,trip_id',
  gtfs_stop_times: 'import_id,trip_id,stop_sequence',
  gtfs_transfers: 'import_id,transfer_key',
  gtfs_fare_attributes: 'import_id,fare_id',
  gtfs_fare_rules: 'import_id,rule_key',
};

function mapImportDbRow(row: Record<string, unknown>): GtfsImportRecord {
  return {
    id: String(row.id),
    provider: row.provider as GtfsProvider,
    sourceUrl: String(row.source_url ?? ''),
    licenseName: String(row.license_name ?? ''),
    licenseUrl: String(row.license_url ?? ''),
    attribution: String(row.attribution ?? ''),
    isCommunityMaintained: Boolean(row.is_community_maintained),
    isOfficialLiveFeed: Boolean(row.is_official_live_feed),
    archiveFilename: String(row.archive_filename ?? ''),
    archiveSha256: String(row.archive_sha256 ?? ''),
    archiveSizeBytes: Number(row.archive_size_bytes ?? 0),
    feedVersion: (row.feed_version as string | null) ?? null,
    feedStartDate: (row.feed_start_date as string | null) ?? null,
    feedEndDate: (row.feed_end_date as string | null) ?? null,
    feedTimezone: String(row.feed_timezone ?? 'Asia/Kolkata'),
    status: row.status as GtfsImportStatus,
    validationStatus: row.validation_status as GtfsValidationStatus,
    isActive: Boolean(row.is_active),
    recordCounts: row.record_counts as GtfsImportCounts,
    rejectedCounts: (row.rejected_counts as Record<string, number>) ?? {},
    errorSummary: (row.error_summary as string | null) ?? null,
    importedAt: String(row.imported_at ?? ''),
    validatedAt: (row.validated_at as string | null) ?? null,
    activatedAt: (row.activated_at as string | null) ?? null,
    supersededAt: (row.superseded_at as string | null) ?? null,
  };
}

export const DEFAULT_MAX_BATCH_BYTES = 512 * 1024; // 512 KB exact ceiling for PostgREST HTTP JSON array bodies
export const DEFAULT_GTFS_BATCH_SIZE = 500;
export const MAX_GTFS_BATCH_SIZE = 2000;

/**
 * Raised when a single serialized GTFS row (wrapped in its JSON array `[{...}]`)
 * exceeds the configured PostgREST payload byte limit.
 */
export class GtfsPayloadBudgetExceededError extends Error {
  public readonly table?: string;
  public readonly rowIndex?: number;
  public readonly rowBytes: number;
  public readonly maxBytes: number;

  constructor(options: {
    table?: string;
    rowIndex?: number;
    rowBytes: number;
    maxBytes: number;
  }) {
    const location = options.table
      ? options.rowIndex !== undefined
        ? `table "${options.table}" (row index ${options.rowIndex})`
        : `table "${options.table}"`
      : options.rowIndex !== undefined
        ? `row index ${options.rowIndex}`
        : 'single row';
    super(
      `GTFS batch payload budget exceeded: ${location} serializes to ${options.rowBytes} bytes (including JSON array brackets), which exceeds the configured limit of ${options.maxBytes} bytes.`,
    );
    this.name = 'GtfsPayloadBudgetExceededError';
    this.table = options.table;
    this.rowIndex = options.rowIndex;
    this.rowBytes = options.rowBytes;
    this.maxBytes = options.maxBytes;
  }
}

export function normalizePayloadByteLimit(maxBytes: number): number {
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) {
    throw new RangeError(`maxBatchBytes must be a finite positive integer (received ${maxBytes}).`);
  }
  const normalized = Math.trunc(maxBytes);
  if (normalized <= 0) {
    throw new RangeError(`maxBatchBytes must be at least 1 byte (received ${maxBytes}).`);
  }
  return normalized;
}

/**
 * Measures the exact UTF-8 byte length of a single row serialized with JSON.stringify().
 * Handles escaped quotes, backslashes, newlines, control characters, multibyte Unicode,
 * property names, null/undefined handling, arrays, and nested objects accurately.
 * Note: This allocates the JSON string to guarantee an exact measurement rather than
 * risking under-counting via heuristic estimation.
 */
export function estimateRowJsonBytes(row: object): number {
  const serialized = JSON.stringify(row);
  return Buffer.byteLength(serialized ?? 'null', 'utf8');
}

/**
 * Splits a batch of rows into JSON array chunks whose exact serialized UTF-8 byte
 * length (`[${r1},${r2},...]`, including `[`, `]`, and `,` separators) never exceeds
 * maxBytes. Throws GtfsPayloadBudgetExceededError if any single row (including when
 * rows.length === 1) cannot fit within maxBytes.
 */
export function splitRowsByPayloadBudget<T extends object>(
  rows: T[],
  maxBytes: number = DEFAULT_MAX_BATCH_BYTES,
  context?: { table?: string },
): T[][] {
  const budget = normalizePayloadByteLimit(maxBytes);
  if (rows.length === 0) return [];

  const chunks: T[][] = [];
  let current: T[] = [];
  let currentBytes = 2; // '[' + ']'

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    const rowBytes = estimateRowJsonBytes(row);
    const singleArrayBytes = 2 + rowBytes;

    if (singleArrayBytes > budget) {
      throw new GtfsPayloadBudgetExceededError({
        table: context?.table,
        rowIndex: i,
        rowBytes: singleArrayBytes,
        maxBytes: budget,
      });
    }

    const separatorBytes = current.length === 0 ? 0 : 1; // ',' between consecutive array elements
    if (current.length > 0 && currentBytes + separatorBytes + rowBytes > budget) {
      chunks.push(current);
      current = [row];
      currentBytes = singleArrayBytes;
    } else {
      current.push(row);
      currentBytes += separatorBytes + rowBytes;
    }
  }

  if (current.length > 0) {
    chunks.push(current);
  }
  return chunks;
}

/**
 * Server-side-only Supabase PostGIS storage adapter for the GTFS CLI importer.
 *
 * NOTE: PostgREST executes batch HTTP upserts rather than a single multi-request
 * SQL transaction. Safety is guaranteed by:
 *   1. Writing exclusively into an unactivated staged import_id.
 *   2. Capping every HTTP batch payload via splitRowsByPayloadBudget().
 *   3. Calling public.rollback_gtfs_import() RPC (atomic SQL transaction) on failure.
 *   4. Calling public.activate_gtfs_import() RPC (atomic SQL transaction) only
 *      after review & explicit activation.
 */
export class SupabaseGtfsStorageAdapter implements GtfsStorageAdapter {
  private readonly getClientFn: () => SupabaseClient | null;
  private readonly maxBatchBytes: number;

  constructor(
    getClientFn: () => SupabaseClient | null = getSupabaseClient,
    maxBatchBytes: number = DEFAULT_MAX_BATCH_BYTES,
  ) {
    if (typeof (globalThis as { window?: unknown }).window !== 'undefined') {
      throw new Error('GTFS storage adapter must never be used in a browser context.');
    }
    this.getClientFn = getClientFn;
    this.maxBatchBytes = normalizePayloadByteLimit(maxBatchBytes);
  }

  isAuthorized(): boolean {
    const cfg = resolveSupabaseConfig();
    return cfg.configured && Boolean(this.getClientFn());
  }

  private requireClient(): SupabaseClient {
    if (!this.isAuthorized()) {
      throw new Error(
        'Unauthorized: SUPABASE_URL and SUPABASE_SECRET_KEY (or legacy SUPABASE_SERVICE_ROLE_KEY) are required for GTFS import operations.',
      );
    }
    const client = this.getClientFn();
    if (!client) {
      throw new Error('Supabase client could not be initialized.');
    }
    return client;
  }

  async findExistingImport(
    provider: GtfsProvider,
    archiveSha256: string,
  ): Promise<GtfsImportRecord | null> {
    const client = this.requireClient();
    const { data, error } = await client
      .from('gtfs_imports')
      .select('*')
      .eq('provider', provider)
      .eq('archive_sha256', archiveSha256)
      .in('status', ['staged', 'active'])
      .order('imported_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error) {
      throw new Error(`Failed checking existing GTFS imports: ${error.message}`);
    }
    return data ? mapImportDbRow(data as Record<string, unknown>) : null;
  }

  async createImportRecord(input: CreateImportInput): Promise<GtfsImportRecord> {
    const client = this.requireClient();
    const { data, error } = await client
      .from('gtfs_imports')
      .insert({
        provider: input.provider,
        source_url: input.sourceUrl,
        license_name: input.licenseName,
        license_url: input.licenseUrl,
        attribution: input.attribution,
        is_community_maintained: input.isCommunityMaintained,
        is_official_live_feed: input.isOfficialLiveFeed,
        archive_filename: input.archiveFilename,
        archive_sha256: input.archiveSha256,
        archive_size_bytes: input.archiveSizeBytes,
        feed_version: input.feedVersion,
        feed_start_date: input.feedStartDate,
        feed_end_date: input.feedEndDate,
        feed_timezone: input.feedTimezone,
        status: 'staging',
        validation_status: input.validationStatus,
        is_active: false,
        record_counts: input.recordCounts,
        rejected_counts: input.rejectedCounts,
        validated_at: input.validatedAt,
      })
      .select('*')
      .single();

    if (error || !data) {
      throw new Error(`Failed creating gtfs_imports record: ${error?.message ?? 'unknown error'}`);
    }

    return mapImportDbRow(data as Record<string, unknown>);
  }

  async insertBatch<T extends GtfsBatchTable>(
    table: T,
    rows: GtfsTableRowMap[T][],
    onConflict?: string,
  ): Promise<void> {
    if (rows.length === 0) return;
    const client = this.requireClient();
    const conflictTarget = onConflict ?? CONFLICT_TARGETS[table];
    const chunks = splitRowsByPayloadBudget(rows, this.maxBatchBytes, { table });

    for (const chunk of chunks) {
      const query = conflictTarget
        ? client.from(table).upsert(chunk, { onConflict: conflictTarget, ignoreDuplicates: false })
        : client.from(table).insert(chunk);

      const { error } = await query;
      if (error) {
        throw new Error(`Batch insert failed for ${table}: ${error.message}`);
      }
    }
  }

  async updateImportStatus(
    importId: string,
    patch: {
      status: GtfsImportStatus;
      validationStatus?: GtfsValidationStatus;
      recordCounts?: GtfsImportCounts;
      rejectedCounts?: Record<string, number>;
      errorSummary?: string | null;
    },
  ): Promise<void> {
    const client = this.requireClient();
    const update: Record<string, unknown> = { status: patch.status };
    if (patch.validationStatus !== undefined) update.validation_status = patch.validationStatus;
    if (patch.recordCounts !== undefined) update.record_counts = patch.recordCounts;
    if (patch.rejectedCounts !== undefined) update.rejected_counts = patch.rejectedCounts;
    if (patch.errorSummary !== undefined) update.error_summary = patch.errorSummary;

    const { error } = await client
      .from('gtfs_imports')
      .update(update)
      .eq('id', importId);

    if (error) {
      throw new Error(`Failed updating gtfs_imports status: ${error.message}`);
    }
  }

  async getImportById(importId: string): Promise<GtfsImportRecord | null> {
    const client = this.requireClient();
    const { data, error } = await client
      .from('gtfs_imports')
      .select('*')
      .eq('id', importId)
      .maybeSingle();

    if (error) {
      throw new Error(`Failed loading GTFS import ${importId}: ${error.message}`);
    }
    return data ? mapImportDbRow(data as Record<string, unknown>) : null;
  }

  async listIncompleteImports(): Promise<GtfsImportRecord[]> {
    const client = this.requireClient();
    const { data, error } = await client
      .from('gtfs_imports')
      .select('*')
      .eq('is_active', false)
      .in('status', ['pending', 'validating', 'staging', 'staged', 'failed'])
      .order('imported_at', { ascending: false });

    if (error) {
      throw new Error(`Failed listing incomplete GTFS imports: ${error.message}`);
    }
    return ((data ?? []) as Array<Record<string, unknown>>).map(mapImportDbRow);
  }

  async buildShapeGeometries(importId: string): Promise<number> {
    const client = this.requireClient();
    const { data, error } = await client.rpc('build_gtfs_shape_geometries', {
      p_import_id: importId,
    });

    if (error) {
      throw new Error(`Failed executing build_gtfs_shape_geometries RPC: ${error.message}`);
    }
    return Number(data ?? 0);
  }

  async getImportRowCounts(importId: string): Promise<GtfsImportCounts> {
    const client = this.requireClient();
    const { data, error } = await client.rpc('get_gtfs_import_counts', {
      p_import_id: importId,
    });

    if (error) {
      throw new Error(`Failed executing get_gtfs_import_counts RPC: ${error.message}`);
    }
    const raw = (data ?? {}) as Record<string, unknown>;
    return {
      agencies: Number(raw.agencies ?? 0),
      stops: Number(raw.stops ?? 0),
      routes: Number(raw.routes ?? 0),
      calendar: Number(raw.calendar ?? 0),
      calendarDates: Number(raw.calendarDates ?? 0),
      shapes: Number(raw.shapes ?? 0),
      shapePoints: Number(raw.shapePoints ?? 0),
      trips: Number(raw.trips ?? 0),
      stopTimes: Number(raw.stopTimes ?? 0),
      transfers: Number(raw.transfers ?? 0),
      fareAttributes: Number(raw.fareAttributes ?? 0),
      fareRules: Number(raw.fareRules ?? 0),
      feedInfo: Number(raw.feedInfo ?? 0),
    };
  }

  async rollbackImport(importId: string, reason: string): Promise<void> {
    const client = this.requireClient();
    const { error } = await client.rpc('rollback_gtfs_import', {
      p_import_id: importId,
      p_reason: reason.slice(0, 2000),
    });

    if (error) {
      throw new Error(`Failed executing rollback_gtfs_import RPC: ${error.message}`);
    }
  }

  async activateImport(importId: string): Promise<ActivationResult> {
    const client = this.requireClient();
    const { data, error } = await client.rpc('activate_gtfs_import', {
      p_import_id: importId,
    });

    if (error) {
      throw new Error(`Failed executing activate_gtfs_import RPC: ${error.message}`);
    }

    const row = (Array.isArray(data) ? data[0] : data) as {
      import_id: string;
      provider: GtfsProvider;
      status: 'active';
      activated_at: string;
      previous_active_import_id: string | null;
    };

    return {
      importId: row.import_id,
      provider: row.provider,
      status: row.status,
      activatedAt: row.activated_at,
      previousActiveImportId: row.previous_active_import_id,
    };
  }
}
