import crypto from 'node:crypto';
import { streamCsvRecords } from './gtfs.csv.js';
import {
  closeCompositeKeyTracker,
  createCompositeKeyTracker,
  type CompositeKeyTrackerLifecycleCallback,
} from './gtfs.dedup.js';
import {
  DEFAULT_GTFS_BATCH_SIZE,
  DEFAULT_MAX_BATCH_BYTES,
  GtfsPayloadBudgetExceededError,
  MAX_GTFS_BATCH_SIZE,
  estimateRowJsonBytes,
  normalizePayloadByteLimit,
  type ActivationResult,
  type GtfsBatchTable,
  type GtfsStorageAdapter,
  type GtfsTableRowMap,
} from './gtfs.storage.js';
import { parseGtfsDate, parseGtfsTime } from './gtfs.time.js';
import {
  GTFS_PROVIDER_METADATA,
  emptyImportCounts,
  type GtfsImportCounts,
  type GtfsImportRecord,
  type GtfsProgressCallback,
  type GtfsProvider,
  type GtfsValidationReport,
} from './gtfs.types.js';
import {
  isValidLatLon,
  parseStrictFiniteNumber,
  parseStrictInteger,
  validateGtfsArchive,
} from './gtfs.validator.js';
import { StreamingGtfsZip, validateLocalArchivePath } from './gtfs.zip.js';

export interface GtfsImportOptions {
  provider: GtfsProvider;
  filePath: string;
  storage: GtfsStorageAdapter;
  batchSize?: number;
  maxBatchBytes?: number;
  dedupCacheLimitMb?: number;
  dryRun?: boolean;
  onProgress?: GtfsProgressCallback;
  onDedupTrackerEvent?: CompositeKeyTrackerLifecycleCallback;
}

export interface GtfsCountDiscrepancy {
  table: keyof GtfsImportCounts;
  expected: number;
  actual: number;
  critical: boolean;
}

export interface GtfsCountVerification {
  matches: boolean;
  criticalMismatch: boolean;
  discrepancies: GtfsCountDiscrepancy[];
}

export interface GtfsImportOutcome {
  outcome: 'staged' | 'skipped_duplicate' | 'dry_run_passed' | 'validation_failed';
  importRecord: GtfsImportRecord | null;
  validation: GtfsValidationReport;
  verification?: GtfsCountVerification;
  shapeGeometriesBuilt?: number;
  message: string;
}

export interface GtfsCleanupResult {
  importId: string;
  provider: GtfsProvider;
  previousStatus: GtfsImportRecord['status'];
  status: 'rolled_back';
  message: string;
}

const PROGRESS_INTERVAL_LARGE_FILE = 100_000;
const PROGRESS_INTERVAL_TRIPS = 25_000;

const CRITICAL_COUNT_KEYS: ReadonlyArray<keyof GtfsImportCounts> = [
  'agencies',
  'stops',
  'routes',
  'trips',
  'stopTimes',
];

const ALL_COUNT_KEYS: ReadonlyArray<keyof GtfsImportCounts> = [
  'agencies',
  'stops',
  'routes',
  'calendar',
  'calendarDates',
  'shapes',
  'shapePoints',
  'trips',
  'stopTimes',
  'transfers',
  'fareAttributes',
  'fareRules',
  'feedInfo',
];

function makeHashKey(parts: Array<string | null | undefined>): string {
  return crypto
    .createHash('sha256')
    .update(parts.map((p) => p ?? '').join('|'))
    .digest('hex')
    .slice(0, 32);
}

function toPointEwkt(lat: number, lon: number): string {
  return `SRID=4326;POINT(${lon} ${lat})`;
}

function formatProgressMetrics(processed: number, startedAtMs: number, duplicates?: number): string {
  const elapsedSec = Math.max(0.001, (Date.now() - startedAtMs) / 1000);
  const rate = Math.round(processed / elapsedSec);
  const mem = process.memoryUsage();
  const heapMb = (mem.heapUsed / (1024 * 1024)).toFixed(1);
  const rssMb = (mem.rss / (1024 * 1024)).toFixed(1);
  const dupPart = duplicates && duplicates > 0 ? `, ${duplicates.toLocaleString()} dup skipped` : '';
  return `${rate.toLocaleString()} rows/s, ${elapsedSec.toFixed(1)}s, heap ${heapMb} MB, rss ${rssMb} MB${dupPart}`;
}

/**
 * Pure helper that builds a valid PostGIS LINESTRING EWKT strictly when at least
 * two distinct valid coordinates exist after ordering by shape_pt_sequence.
 * Returns null for fewer than 2 valid points or degenerate identical points.
 */
export function buildShapeLineStringEwkt(
  points: ReadonlyArray<{ seq: number; lat: number; lon: number }>,
): string | null {
  const validOrdered = points
    .filter((p) => Number.isInteger(p.seq) && p.seq >= 0 && isValidLatLon(p.lat, p.lon))
    .sort((a, b) => a.seq - b.seq);

  if (validOrdered.length < 2) {
    return null;
  }

  // Deduplicate identical consecutive sequences (first wins) and count distinct coords
  const seenSeq = new Set<number>();
  const distinctCoords = new Set<string>();
  const vertices: Array<{ lat: number; lon: number }> = [];

  for (const pt of validOrdered) {
    if (seenSeq.has(pt.seq)) continue;
    seenSeq.add(pt.seq);
    distinctCoords.add(`${pt.lon},${pt.lat}`);
    vertices.push({ lat: pt.lat, lon: pt.lon });
  }

  if (vertices.length < 2 || distinctCoords.size < 2) {
    return null;
  }

  const coords = vertices.map((v) => `${v.lon} ${v.lat}`).join(', ');
  return `SRID=4326;LINESTRING(${coords})`;
}

/**
 * Compares expected staged record counts against actual database counts.
 * Any mismatch on core tables sets criticalMismatch = true.
 */
export function compareImportCounts(
  expected: GtfsImportCounts,
  actual: GtfsImportCounts,
): GtfsCountVerification {
  const discrepancies: GtfsCountDiscrepancy[] = [];
  let criticalMismatch = false;

  for (const key of ALL_COUNT_KEYS) {
    const exp = Number(expected[key] ?? 0);
    const act = Number(actual[key] ?? 0);
    if (exp !== act) {
      const critical = CRITICAL_COUNT_KEYS.includes(key);
      if (critical) criticalMismatch = true;
      discrepancies.push({ table: key, expected: exp, actual: act, critical });
    }
  }

  return {
    matches: discrepancies.length === 0,
    criticalMismatch,
    discrepancies,
  };
}

function formatDiscrepancies(discrepancies: GtfsCountDiscrepancy[]): string {
  return discrepancies
    .map((d) => `${d.table}: expected ${d.expected}, actual ${d.actual}${d.critical ? ' (critical)' : ''}`)
    .join('; ');
}

/**
 * Dual-bound batch buffer that flushes when EITHER the row count limit OR the
 * exact serialized UTF-8 JSON array byte payload ceiling (`[${r1},${r2},...]`)
 * would be exceeded. Rejects any single row exceeding maxBytes before writing.
 */
class DualBoundBatchBuffer<T extends GtfsBatchTable> {
  private rows: GtfsTableRowMap[T][] = [];
  private estimatedBytes = 2; // '[' + ']'
  private readonly storage: GtfsStorageAdapter;
  private readonly table: T;
  private readonly maxRows: number;
  private readonly maxBytes: number;
  private readonly beforeFlush?: () => Promise<void>;

  constructor(options: {
    storage: GtfsStorageAdapter;
    table: T;
    maxRows: number;
    maxBytes: number;
    beforeFlush?: () => Promise<void>;
  }) {
    this.storage = options.storage;
    this.table = options.table;
    this.maxRows = Math.max(1, options.maxRows);
    this.maxBytes = normalizePayloadByteLimit(options.maxBytes);
    this.beforeFlush = options.beforeFlush;
  }

  async push(row: GtfsTableRowMap[T]): Promise<void> {
    const rowBytes = estimateRowJsonBytes(row);
    const singleArrayBytes = 2 + rowBytes;

    if (singleArrayBytes > this.maxBytes) {
      throw new GtfsPayloadBudgetExceededError({
        table: this.table,
        rowIndex: this.rows.length,
        rowBytes: singleArrayBytes,
        maxBytes: this.maxBytes,
      });
    }

    const separatorBytes = this.rows.length === 0 ? 0 : 1; // ',' between consecutive array elements
    // Flush BEFORE pushing if adding this row would exceed the exact array byte budget
    if (this.rows.length > 0 && this.estimatedBytes + separatorBytes + rowBytes > this.maxBytes) {
      await this.flush(true);
    }

    const nextSeparator = this.rows.length === 0 ? 0 : 1;
    this.rows.push(row);
    this.estimatedBytes += nextSeparator + rowBytes;
    if (this.rows.length >= this.maxRows) {
      await this.flush(true);
    }
  }

  async flush(force = false): Promise<void> {
    if (this.rows.length === 0) return;
    if (!force && this.rows.length < this.maxRows && this.estimatedBytes < this.maxBytes) return;
    if (this.beforeFlush) {
      await this.beforeFlush();
    }
    const batch = this.rows;
    this.rows = [];
    this.estimatedBytes = 2;
    await this.storage.insertBatch(this.table, batch);
  }
}

/**
 * Streams a validated GTFS archive into a new staged import version in batches.
 * - Never mutates or activates an existing active dataset during staging.
 * - Skips duplicate identical archives (idempotency via provider + archive SHA-256).
 * - Uses disk-backed bounded-memory SQLite duplicate trackers for shapes.txt and
 *   stop_times.txt and releases every tracking structure immediately after its
 *   corresponding file-processing phase completes.
 * - Stages shapes.txt in a SINGLE streaming pass (header-first FK-safe flushing,
 *   final point_count/distance upsert at end of file) to avoid an extra 4.2M-row scan.
 * - Caps every batch by both row count and estimated JSON payload bytes.
 * - Protects every operation after staging record creation (including ZIP open,
 *   shape geometry build, and row-count verification) with automatic rollback.
 */
export async function importGtfsArchive(
  options: GtfsImportOptions,
): Promise<GtfsImportOutcome> {
  const {
    provider,
    filePath,
    storage,
    dryRun = false,
    onProgress,
    dedupCacheLimitMb,
    onDedupTrackerEvent,
  } = options;
  const batchSize = Math.min(
    MAX_GTFS_BATCH_SIZE,
    Math.max(1, Math.trunc(options.batchSize ?? DEFAULT_GTFS_BATCH_SIZE)),
  );
  const maxBatchBytes = normalizePayloadByteLimit(options.maxBatchBytes ?? DEFAULT_MAX_BATCH_BYTES);

  if (!dryRun && !storage.isAuthorized()) {
    throw new Error(
      'Unauthorized: server-side database credentials are required to run a GTFS import.',
    );
  }

  // Pass 1: streaming validation & SHA-256 checksum (bounded-memory dedup)
  const validation = await validateGtfsArchive({
    provider,
    filePath,
    onProgress,
    dedupCacheLimitMb,
    onDedupTrackerEvent,
  });

  if (validation.validationStatus === 'failed') {
    return {
      outcome: 'validation_failed',
      importRecord: null,
      validation,
      message: `Validation failed (${validation.errors.join(' ')}). Nothing was written to the database.`,
    };
  }

  if (dryRun) {
    return {
      outcome: 'dry_run_passed',
      importRecord: null,
      validation,
      message: 'Dry-run validation passed. No database records were created.',
    };
  }

  // Idempotency: check if this exact archive SHA-256 was already staged or activated
  const existing = await storage.findExistingImport(provider, validation.archiveSha256);
  if (existing) {
    return {
      outcome: 'skipped_duplicate',
      importRecord: existing,
      validation,
      message: `Archive already imported for provider "${provider}" (import ID ${existing.id}, status: ${existing.status}). Skipped duplicate insertion.`,
    };
  }

  const meta = GTFS_PROVIDER_METADATA[provider];
  const importRecord = await storage.createImportRecord({
    provider,
    sourceUrl: meta.sourceUrl,
    licenseName: meta.licenseName,
    licenseUrl: meta.licenseUrl,
    attribution: meta.attribution,
    isCommunityMaintained: meta.isCommunityMaintained,
    isOfficialLiveFeed: meta.isOfficialLiveFeed,
    archiveFilename: validation.archiveFilename,
    archiveSha256: validation.archiveSha256,
    archiveSizeBytes: validation.archiveSizeBytes,
    feedVersion: validation.feedVersion,
    feedStartDate: validation.feedStartDate,
    feedEndDate: validation.feedEndDate,
    feedTimezone: validation.feedTimezone,
    validationStatus: validation.validationStatus,
    recordCounts: validation.recordCounts,
    rejectedCounts: validation.rejectedCounts,
    validatedAt: validation.validatedAt,
  });

  const importId = importRecord.id;
  const insertedCounts = emptyImportCounts();
  let zip: StreamingGtfsZip | null = null;
  let shapeGeometriesBuilt = 0;

  // Reference sets cleared explicitly as soon as their last consumer phase ends.
  const agencyIds = new Set<string>();
  const stopIds = new Set<string>();
  const routeIds = new Set<string>();
  const serviceIds = new Set<string>();
  const shapeIds = new Set<string>();
  const tripIds = new Set<string>();
  const fareIds = new Set<string>();

  // Every operation after staging record creation is protected by rollback + safe ZIP close.
  try {
    const { resolvedPath } = validateLocalArchivePath(filePath);
    zip = await StreamingGtfsZip.open(resolvedPath);

    // Store captured rejection audit rows (already capped during validation)
    if (validation.rejections.length > 0) {
      await storage.insertBatch(
        'gtfs_import_rejections',
        validation.rejections.map((rej) => ({
          import_id: importId,
          provider,
          file_name: rej.fileName,
          row_number: rej.rowNumber ?? null,
          record_key: rej.recordKey ?? null,
          reason_code: rej.reasonCode,
          reason: rej.reason,
        })),
      );
    }

    // 1. feed_info.txt
    if (zip.has('feed_info.txt')) {
      const stream = await zip.openStream('feed_info.txt');
      for await (const { record } of streamCsvRecords(stream)) {
        await storage.insertBatch('gtfs_feed_info', [
          {
            import_id: importId,
            provider,
            feed_publisher_name: record.feed_publisher_name || null,
            feed_publisher_url: record.feed_publisher_url || null,
            feed_lang: record.feed_lang || null,
            default_lang: record.default_lang || null,
            feed_start_date: parseGtfsDate(record.feed_start_date),
            feed_end_date: parseGtfsDate(record.feed_end_date),
            feed_version: record.feed_version || null,
            feed_contact_email: record.feed_contact_email || null,
            feed_contact_url: record.feed_contact_url || null,
          },
        ]);
        insertedCounts.feedInfo = 1;
        break;
      }
    }

    // 2. agency.txt
    {
      onProgress?.({ stage: 'stage', fileName: 'agency.txt', message: 'Staging agency.txt...' });
      const buffer = new DualBoundBatchBuffer({
        storage,
        table: 'gtfs_agencies',
        maxRows: batchSize,
        maxBytes: maxBatchBytes,
      });
      const stream = await zip.openStream('agency.txt');
      for await (const { record } of streamCsvRecords(stream)) {
        const agencyId = record.agency_id || 'default';
        if (!record.agency_name || agencyIds.has(agencyId)) continue;
        agencyIds.add(agencyId);
        await buffer.push({
          import_id: importId,
          provider,
          agency_id: agencyId,
          source_agency_key: `${provider}:${agencyId}`,
          agency_name: record.agency_name,
          agency_url: record.agency_url || null,
          agency_timezone: record.agency_timezone || 'Asia/Kolkata',
          agency_lang: record.agency_lang || null,
          agency_phone: record.agency_phone || null,
          agency_fare_url: record.agency_fare_url || null,
          agency_email: record.agency_email || null,
        });
        insertedCounts.agencies += 1;
      }
      await buffer.flush(true);
    }

    // 3. stops.txt
    {
      onProgress?.({ stage: 'stage', fileName: 'stops.txt', message: 'Staging stops.txt...' });
      const buffer = new DualBoundBatchBuffer({
        storage,
        table: 'gtfs_stops',
        maxRows: batchSize,
        maxBytes: maxBatchBytes,
      });
      const stream = await zip.openStream('stops.txt');
      for await (const { record } of streamCsvRecords(stream)) {
        const stopId = record.stop_id;
        const lat = parseStrictFiniteNumber(record.stop_lat);
        const lon = parseStrictFiniteNumber(record.stop_lon);
        if (!stopId || !record.stop_name || stopIds.has(stopId)) continue;
        if (lat === null || lon === null || !isValidLatLon(lat, lon)) continue;

        stopIds.add(stopId);
        const locType = parseStrictInteger(record.location_type) ?? 0;
        const wheelchair = parseStrictInteger(record.wheelchair_boarding) ?? 0;
        await buffer.push({
          import_id: importId,
          provider,
          stop_id: stopId,
          source_stop_key: `${provider}:${stopId}`,
          stop_code: record.stop_code || null,
          stop_name: record.stop_name,
          tts_stop_name: record.tts_stop_name || null,
          stop_desc: record.stop_desc || null,
          stop_lat: lat,
          stop_lon: lon,
          location: toPointEwkt(lat, lon),
          zone_id: record.zone_id || null,
          stop_url: record.stop_url || null,
          location_type: locType >= 0 && locType <= 4 ? locType : 0,
          parent_station: record.parent_station || null,
          stop_timezone: record.stop_timezone || null,
          wheelchair_boarding: wheelchair >= 0 && wheelchair <= 2 ? wheelchair : 0,
          platform_code: record.platform_code || null,
        });
        insertedCounts.stops += 1;
      }
      await buffer.flush(true);
    }

    // 4. routes.txt
    const defaultAgencyId = agencyIds.size === 1 ? [...agencyIds][0] : null;
    {
      onProgress?.({ stage: 'stage', fileName: 'routes.txt', message: 'Staging routes.txt...' });
      const buffer = new DualBoundBatchBuffer({
        storage,
        table: 'gtfs_routes',
        maxRows: batchSize,
        maxBytes: maxBatchBytes,
      });
      const stream = await zip.openStream('routes.txt');
      for await (const { record } of streamCsvRecords(stream)) {
        const routeId = record.route_id;
        const routeType = parseStrictInteger(record.route_type);
        const agencyId = record.agency_id || defaultAgencyId;
        if (!routeId || routeType === null || routeIds.has(routeId)) continue;
        if (agencyId && !agencyIds.has(agencyId)) continue;

        routeIds.add(routeId);
        await buffer.push({
          import_id: importId,
          provider,
          route_id: routeId,
          source_route_key: `${provider}:${routeId}`,
          agency_id: agencyId || null,
          route_short_name: record.route_short_name || null,
          route_long_name: record.route_long_name || null,
          route_desc: record.route_desc || null,
          route_type: routeType,
          route_url: record.route_url || null,
          route_color: record.route_color || null,
          route_text_color: record.route_text_color || null,
          route_sort_order: parseStrictInteger(record.route_sort_order),
          continuous_pickup: parseStrictInteger(record.continuous_pickup),
          continuous_drop_off: parseStrictInteger(record.continuous_drop_off),
        });
        insertedCounts.routes += 1;
      }
      await buffer.flush(true);
    }

    // 5. calendar.txt
    if (zip.has('calendar.txt')) {
      onProgress?.({ stage: 'stage', fileName: 'calendar.txt', message: 'Staging calendar.txt...' });
      const buffer = new DualBoundBatchBuffer({
        storage,
        table: 'gtfs_calendar',
        maxRows: batchSize,
        maxBytes: maxBatchBytes,
      });
      const stream = await zip.openStream('calendar.txt');
      for await (const { record } of streamCsvRecords(stream)) {
        const serviceId = record.service_id;
        const startDate = parseGtfsDate(record.start_date);
        const endDate = parseGtfsDate(record.end_date);
        if (!serviceId || !startDate || !endDate || endDate < startDate || serviceIds.has(serviceId)) {
          continue;
        }
        serviceIds.add(serviceId);
        await buffer.push({
          import_id: importId,
          provider,
          service_id: serviceId,
          source_service_key: `${provider}:${serviceId}`,
          monday: record.monday === '1',
          tuesday: record.tuesday === '1',
          wednesday: record.wednesday === '1',
          thursday: record.thursday === '1',
          friday: record.friday === '1',
          saturday: record.saturday === '1',
          sunday: record.sunday === '1',
          start_date: startDate,
          end_date: endDate,
        });
        insertedCounts.calendar += 1;
      }
      await buffer.flush(true);
    }

    // 6. calendar_dates.txt
    if (zip.has('calendar_dates.txt')) {
      onProgress?.({
        stage: 'stage',
        fileName: 'calendar_dates.txt',
        message: 'Staging calendar_dates.txt...',
      });
      const seen = new Set<string>();
      const buffer = new DualBoundBatchBuffer({
        storage,
        table: 'gtfs_calendar_dates',
        maxRows: batchSize,
        maxBytes: maxBatchBytes,
      });
      try {
        const stream = await zip.openStream('calendar_dates.txt');
        for await (const { record } of streamCsvRecords(stream)) {
          const serviceId = record.service_id;
          const serviceDate = parseGtfsDate(record.date);
          const exceptionType = parseStrictInteger(record.exception_type);
          if (!serviceId || !serviceDate || (exceptionType !== 1 && exceptionType !== 2)) continue;
          const key = `${serviceId}::${serviceDate}`;
          if (seen.has(key)) continue;
          seen.add(key);
          serviceIds.add(serviceId);
          await buffer.push({
            import_id: importId,
            provider,
            service_id: serviceId,
            source_service_key: `${provider}:${serviceId}`,
            service_date: serviceDate,
            exception_type: exceptionType,
          });
          insertedCounts.calendarDates += 1;
        }
        await buffer.flush(true);
      } finally {
        seen.clear();
      }
    }

    // 7. shapes & shape_points (single streaming pass + disk-backed bounded-memory dedup)
    if (zip.has('shapes.txt')) {
      onProgress?.({ stage: 'stage', fileName: 'shapes.txt', message: 'Staging shapes.txt (single pass)...' });
      const shapeStartedAt = Date.now();
      const shapeStats = new Map<string, { count: number; maxDist: number | null }>();
      const shapeTracker = createCompositeKeyTracker(
        'stage-shapes',
        { cacheLimitMb: dedupCacheLimitMb },
        onDedupTrackerEvent,
      );

      const pendingShapesBuffer = new DualBoundBatchBuffer({
        storage,
        table: 'gtfs_shapes',
        maxRows: batchSize,
        maxBytes: maxBatchBytes,
      });
      // FK safety invariant: flush newly discovered gtfs_shapes headers BEFORE gtfs_shape_points.
      const ptBuffer = new DualBoundBatchBuffer({
        storage,
        table: 'gtfs_shape_points',
        maxRows: batchSize,
        maxBytes: maxBatchBytes,
        beforeFlush: async () => {
          await pendingShapesBuffer.flush(true);
        },
      });

      try {
        const stream = await zip.openStream('shapes.txt');
        for await (const { record } of streamCsvRecords(stream)) {
          const shapeId = record.shape_id;
          const lat = parseStrictFiniteNumber(record.shape_pt_lat);
          const lon = parseStrictFiniteNumber(record.shape_pt_lon);
          const seq = parseStrictInteger(record.shape_pt_sequence);
          if (!shapeId || seq === null || seq < 0 || lat === null || lon === null || !isValidLatLon(lat, lon)) {
            continue;
          }
          if (!shapeTracker.markSeen(shapeId, seq)) {
            continue;
          }

          const dist = parseStrictFiniteNumber(record.shape_dist_traveled);
          let stat = shapeStats.get(shapeId);
          if (!stat) {
            stat = { count: 0, maxDist: null };
            shapeStats.set(shapeId, stat);
            shapeIds.add(shapeId);
            await pendingShapesBuffer.push({
              import_id: importId,
              provider,
              shape_id: shapeId,
              source_shape_key: `${provider}:${shapeId}`,
              point_count: 0,
              total_distance_traveled: null,
            });
          }
          stat.count += 1;
          if (dist !== null && (stat.maxDist === null || dist > stat.maxDist)) {
            stat.maxDist = dist;
          }

          await ptBuffer.push({
            import_id: importId,
            provider,
            shape_id: shapeId,
            shape_pt_sequence: seq,
            shape_pt_lat: lat,
            shape_pt_lon: lon,
            location: toPointEwkt(lat, lon),
            shape_dist_traveled: dist,
          });
          insertedCounts.shapePoints += 1;

          if (insertedCounts.shapePoints % PROGRESS_INTERVAL_LARGE_FILE === 0) {
            const trackerStats = shapeTracker.getStats();
            onProgress?.({
              stage: 'stage',
              fileName: 'shapes.txt',
              processedRows: insertedCounts.shapePoints,
              message: `Staged ${insertedCounts.shapePoints.toLocaleString()} shape points (${formatProgressMetrics(insertedCounts.shapePoints, shapeStartedAt, trackerStats.duplicateCount)})...`,
            });
          }
        }

        // Flush remaining parent headers, then remaining child points
        await pendingShapesBuffer.flush(true);
        await ptBuffer.flush(true);

        // Finalize exact point_count & total_distance_traveled on gtfs_shapes via upsert
        insertedCounts.shapes = shapeStats.size;
        const shapeFinalizeBuffer = new DualBoundBatchBuffer({
          storage,
          table: 'gtfs_shapes',
          maxRows: batchSize,
          maxBytes: maxBatchBytes,
        });
        for (const [shapeId, stat] of shapeStats.entries()) {
          await shapeFinalizeBuffer.push({
            import_id: importId,
            provider,
            shape_id: shapeId,
            source_shape_key: `${provider}:${shapeId}`,
            point_count: stat.count,
            total_distance_traveled: stat.maxDist,
          });
        }
        await shapeFinalizeBuffer.flush(true);
      } finally {
        // Release shape tracking structures strictly BEFORE buildShapeGeometries / trips / stop_times.
        shapeStats.clear();
        closeCompositeKeyTracker(shapeTracker, onDedupTrackerEvent);
      }

      // Construct valid PostGIS LINESTRING geographies server-side (>= 2 distinct points only)
      if (insertedCounts.shapes > 0) {
        onProgress?.({
          stage: 'stage',
          fileName: 'shapes.txt',
          message: 'Building PostGIS LINESTRING geometries for shapes with >= 2 distinct points...',
        });
        shapeGeometriesBuilt = await storage.buildShapeGeometries(importId);
      }
    }

    // 8. trips.txt
    {
      onProgress?.({ stage: 'stage', fileName: 'trips.txt', message: 'Staging trips.txt...' });
      const tripsStartedAt = Date.now();
      const buffer = new DualBoundBatchBuffer({
        storage,
        table: 'gtfs_trips',
        maxRows: batchSize,
        maxBytes: maxBatchBytes,
      });
      const stream = await zip.openStream('trips.txt');
      for await (const { record } of streamCsvRecords(stream)) {
        const tripId = record.trip_id;
        const routeId = record.route_id;
        const serviceId = record.service_id;
        const shapeId = record.shape_id || null;
        if (!tripId || !routeId || !serviceId || tripIds.has(tripId)) continue;
        if (!routeIds.has(routeId) || !serviceIds.has(serviceId)) continue;
        if (shapeId && shapeIds.size > 0 && !shapeIds.has(shapeId)) continue;

        tripIds.add(tripId);
        const dirId = parseStrictInteger(record.direction_id);
        await buffer.push({
          import_id: importId,
          provider,
          trip_id: tripId,
          source_trip_key: `${provider}:${tripId}`,
          route_id: routeId,
          service_id: serviceId,
          trip_headsign: record.trip_headsign || null,
          trip_short_name: record.trip_short_name || null,
          direction_id: dirId === 0 || dirId === 1 ? dirId : null,
          block_id: record.block_id || null,
          shape_id: shapeId && shapeIds.has(shapeId) ? shapeId : null,
          wheelchair_accessible: parseStrictInteger(record.wheelchair_accessible),
          bikes_allowed: parseStrictInteger(record.bikes_allowed),
        });
        insertedCounts.trips += 1;
        if (insertedCounts.trips % PROGRESS_INTERVAL_TRIPS === 0) {
          onProgress?.({
            stage: 'stage',
            fileName: 'trips.txt',
            processedRows: insertedCounts.trips,
            message: `Staged ${insertedCounts.trips.toLocaleString()} trips (${formatProgressMetrics(insertedCounts.trips, tripsStartedAt)})...`,
          });
        }
      }
      await buffer.flush(true);
    }
    // serviceIds and shapeIds are no longer referenced after trips.txt.
    serviceIds.clear();
    shapeIds.clear();

    // 9. stop_times.txt (disk-backed bounded-memory dedup; preserves >= 24:00:00)
    {
      onProgress?.({ stage: 'stage', fileName: 'stop_times.txt', message: 'Staging stop_times.txt...' });
      const stopTimesStartedAt = Date.now();
      const stopTimeTracker = createCompositeKeyTracker(
        'stage-stop-times',
        { cacheLimitMb: dedupCacheLimitMb },
        onDedupTrackerEvent,
      );
      const buffer = new DualBoundBatchBuffer({
        storage,
        table: 'gtfs_stop_times',
        maxRows: batchSize,
        maxBytes: maxBatchBytes,
      });
      try {
        const stream = await zip.openStream('stop_times.txt');
        for await (const { record } of streamCsvRecords(stream)) {
          const tripId = record.trip_id;
          const stopId = record.stop_id;
          const seq = parseStrictInteger(record.stop_sequence);
          if (!tripId || !stopId || seq === null || seq < 0) continue;
          if (!tripIds.has(tripId) || !stopIds.has(stopId)) continue;
          if (!stopTimeTracker.markSeen(tripId, seq)) continue;

          const arr = record.arrival_time ? parseGtfsTime(record.arrival_time) : null;
          const dep = record.departure_time ? parseGtfsTime(record.departure_time) : null;
          if (record.arrival_time && !arr) continue;
          if (record.departure_time && !dep) continue;

          await buffer.push({
            import_id: importId,
            provider,
            trip_id: tripId,
            stop_sequence: seq,
            stop_id: stopId,
            arrival_time: arr?.raw ?? null,
            departure_time: dep?.raw ?? null,
            arrival_seconds: arr?.totalSeconds ?? null,
            departure_seconds: dep?.totalSeconds ?? null,
            arrival_day_offset: arr?.dayOffset ?? null,
            departure_day_offset: dep?.dayOffset ?? null,
            stop_headsign: record.stop_headsign || null,
            pickup_type: parseStrictInteger(record.pickup_type),
            drop_off_type: parseStrictInteger(record.drop_off_type),
            continuous_pickup: parseStrictInteger(record.continuous_pickup),
            continuous_drop_off: parseStrictInteger(record.continuous_drop_off),
            shape_dist_traveled: parseStrictFiniteNumber(record.shape_dist_traveled),
            timepoint: parseStrictInteger(record.timepoint),
          });
          insertedCounts.stopTimes += 1;
          if (insertedCounts.stopTimes % PROGRESS_INTERVAL_LARGE_FILE === 0) {
            const trackerStats = stopTimeTracker.getStats();
            onProgress?.({
              stage: 'stage',
              fileName: 'stop_times.txt',
              processedRows: insertedCounts.stopTimes,
              message: `Staged ${insertedCounts.stopTimes.toLocaleString()} stop times (${formatProgressMetrics(insertedCounts.stopTimes, stopTimesStartedAt, trackerStats.duplicateCount)})...`,
            });
          }
        }
        await buffer.flush(true);
      } finally {
        // Release stop_times tracker immediately after phase ends.
        closeCompositeKeyTracker(stopTimeTracker, onDedupTrackerEvent);
      }
    }
    // tripIds (~67k BMTC trips) is no longer needed after stop_times.txt.
    tripIds.clear();

    // 10. transfers.txt (optional)
    if (zip.has('transfers.txt')) {
      const seenTransfers = new Set<string>();
      const buffer = new DualBoundBatchBuffer({
        storage,
        table: 'gtfs_transfers',
        maxRows: batchSize,
        maxBytes: maxBatchBytes,
      });
      try {
        const stream = await zip.openStream('transfers.txt');
        for await (const { record } of streamCsvRecords(stream)) {
          const fromStop = record.from_stop_id || null;
          const toStop = record.to_stop_id || null;
          if (fromStop && !stopIds.has(fromStop)) continue;
          if (toStop && !stopIds.has(toStop)) continue;
          const transferKey = makeHashKey([
            fromStop,
            toStop,
            record.from_route_id,
            record.to_route_id,
            record.from_trip_id,
            record.to_trip_id,
            record.transfer_type,
          ]);
          if (seenTransfers.has(transferKey)) continue;
          seenTransfers.add(transferKey);
          await buffer.push({
            import_id: importId,
            provider,
            transfer_key: transferKey,
            from_stop_id: fromStop,
            to_stop_id: toStop,
            from_route_id: record.from_route_id || null,
            to_route_id: record.to_route_id || null,
            from_trip_id: record.from_trip_id || null,
            to_trip_id: record.to_trip_id || null,
            transfer_type: parseStrictInteger(record.transfer_type) ?? 0,
            min_transfer_time: parseStrictInteger(record.min_transfer_time),
          });
          insertedCounts.transfers += 1;
        }
        await buffer.flush(true);
      } finally {
        seenTransfers.clear();
      }
    }
    // stopIds (~10k BMTC stops) is no longer needed after transfers.txt.
    stopIds.clear();

    // 11. fare_attributes.txt (optional)
    if (zip.has('fare_attributes.txt')) {
      const buffer = new DualBoundBatchBuffer({
        storage,
        table: 'gtfs_fare_attributes',
        maxRows: batchSize,
        maxBytes: maxBatchBytes,
      });
      const stream = await zip.openStream('fare_attributes.txt');
      for await (const { record } of streamCsvRecords(stream)) {
        const fareId = record.fare_id;
        const price = parseStrictFiniteNumber(record.price);
        const paymentMethod = parseStrictInteger(record.payment_method);
        if (!fareId || fareIds.has(fareId) || price === null || price < 0 || (paymentMethod !== 0 && paymentMethod !== 1)) {
          continue;
        }
        fareIds.add(fareId);
        const transfersRaw = parseStrictInteger(record.transfers);
        await buffer.push({
          import_id: importId,
          provider,
          fare_id: fareId,
          source_fare_key: `${provider}:${fareId}`,
          price,
          currency_type: record.currency_type || 'INR',
          payment_method: paymentMethod,
          transfers: transfersRaw === 0 || transfersRaw === 1 || transfersRaw === 2 ? transfersRaw : null,
          agency_id: record.agency_id && agencyIds.has(record.agency_id) ? record.agency_id : null,
          transfer_duration: parseStrictInteger(record.transfer_duration),
        });
        insertedCounts.fareAttributes += 1;
      }
      await buffer.flush(true);
    }
    agencyIds.clear();

    // 12. fare_rules.txt (optional)
    if (zip.has('fare_rules.txt')) {
      const seenRules = new Set<string>();
      const buffer = new DualBoundBatchBuffer({
        storage,
        table: 'gtfs_fare_rules',
        maxRows: batchSize,
        maxBytes: maxBatchBytes,
      });
      try {
        const stream = await zip.openStream('fare_rules.txt');
        for await (const { record } of streamCsvRecords(stream)) {
          const fareId = record.fare_id;
          if (!fareId || !fareIds.has(fareId)) continue;
          if (record.route_id && !routeIds.has(record.route_id)) continue;
          const ruleKey = makeHashKey([
            fareId,
            record.route_id,
            record.origin_id,
            record.destination_id,
            record.contains_id,
          ]);
          if (seenRules.has(ruleKey)) continue;
          seenRules.add(ruleKey);
          await buffer.push({
            import_id: importId,
            provider,
            rule_key: ruleKey,
            fare_id: fareId,
            route_id: record.route_id || null,
            origin_id: record.origin_id || null,
            destination_id: record.destination_id || null,
            contains_id: record.contains_id || null,
          });
          insertedCounts.fareRules += 1;
        }
        await buffer.flush(true);
      } finally {
        seenRules.clear();
      }
    }
    fareIds.clear();
    routeIds.clear();

    // Post-staging verification: compare actual DB row counts against expected inserted counts
    onProgress?.({
      stage: 'stage',
      message: `Verifying staged database row counts for import ${importId}...`,
    });
    const actualCounts = await storage.getImportRowCounts(importId);
    const verification = compareImportCounts(insertedCounts, actualCounts);
    if (!verification.matches) {
      const detail = formatDiscrepancies(verification.discrepancies);
      throw new Error(`Post-staging row count verification failed (${detail}).`);
    }

    // Mark import as STAGED only after verification passes
    await storage.updateImportStatus(importId, {
      status: 'staged',
      recordCounts: insertedCounts,
      rejectedCounts: validation.rejectedCounts,
    });

    onProgress?.({
      stage: 'complete',
      message: `Staged and verified import ${importId} for provider "${provider}". Run gtfs:activate after reviewing.`,
    });

    return {
      outcome: 'staged',
      importRecord: {
        ...importRecord,
        status: 'staged',
        recordCounts: insertedCounts,
      },
      validation,
      verification,
      shapeGeometriesBuilt,
      message: `Import ${importId} staged and verified successfully. Existing active dataset was not modified.`,
    };
  } catch (err) {
    const safeReason =
      err instanceof Error ? err.message : 'Unexpected failure during GTFS staging.';
    onProgress?.({
      stage: 'rollback',
      message: `Import failed; rolling back staged import ${importId}...`,
    });
    let rollbackNote = 'staged data was rolled back';
    try {
      await storage.rollbackImport(importId, safeReason);
    } catch (rollbackErr) {
      const rbMsg = rollbackErr instanceof Error ? rollbackErr.message : 'unknown rollback error';
      rollbackNote = `automatic rollback failed (${rbMsg}); run gtfs:cleanup --import-id ${importId}`;
    }
    throw new Error(`GTFS import failed and ${rollbackNote}: ${safeReason}`);
  } finally {
    agencyIds.clear();
    stopIds.clear();
    routeIds.clear();
    serviceIds.clear();
    shapeIds.clear();
    tripIds.clear();
    fareIds.clear();
    zip?.close();
  }
}

export async function activateStagedGtfsImport(options: {
  importId: string;
  storage: GtfsStorageAdapter;
  onProgress?: GtfsProgressCallback;
}): Promise<ActivationResult> {
  const { importId, storage, onProgress } = options;

  if (!storage.isAuthorized()) {
    throw new Error(
      'Unauthorized: server-side database credentials are required to activate a GTFS import.',
    );
  }

  const target = await storage.getImportById(importId);
  if (!target) {
    throw new Error(`GTFS import ${importId} not found.`);
  }
  if (target.status !== 'staged') {
    throw new Error(
      `Cannot activate GTFS import ${importId} with status "${target.status}" (expected "staged").`,
    );
  }
  if (
    target.validationStatus !== 'passed' &&
    target.validationStatus !== 'passed_with_warnings'
  ) {
    throw new Error(
      `Cannot activate GTFS import ${importId} with validation status "${target.validationStatus}".`,
    );
  }

  // Re-verify actual DB row counts before flipping active pointer
  const actualCounts = await storage.getImportRowCounts(importId);
  const verification = compareImportCounts(target.recordCounts, actualCounts);
  if (verification.criticalMismatch) {
    throw new Error(
      `Cannot activate GTFS import ${importId}: critical row count mismatch (${formatDiscrepancies(verification.discrepancies)}).`,
    );
  }
  const emptyCritical = CRITICAL_COUNT_KEYS.filter((k) => actualCounts[k] <= 0);
  if (emptyCritical.length > 0) {
    throw new Error(
      `Cannot activate GTFS import ${importId}: empty critical table(s): ${emptyCritical.join(', ')}.`,
    );
  }

  onProgress?.({
    stage: 'activate',
    message: `Activating verified staged GTFS import ${importId}...`,
  });

  return storage.activateImport(importId);
}

/**
 * Lists inactive incomplete staging imports safe to inspect or clean up.
 * Never includes active or superseded datasets.
 */
export async function listIncompleteGtfsImports(options: {
  storage: GtfsStorageAdapter;
}): Promise<GtfsImportRecord[]> {
  const { storage } = options;
  if (!storage.isAuthorized()) {
    throw new Error(
      'Unauthorized: server-side database credentials are required to list incomplete GTFS imports.',
    );
  }
  const rows = await storage.listIncompleteImports();
  return rows.filter(
    (r) =>
      !r.isActive &&
      r.status !== 'active' &&
      r.status !== 'superseded' &&
      r.status !== 'rolled_back',
  );
}

/**
 * Safely rolls back a single inactive incomplete staging import.
 * Strictly refuses to delete or roll back active or superseded datasets.
 */
export async function cleanupIncompleteGtfsImport(options: {
  importId: string;
  reason?: string;
  storage: GtfsStorageAdapter;
  onProgress?: GtfsProgressCallback;
}): Promise<GtfsCleanupResult> {
  const {
    importId,
    reason = 'Manual cleanup of incomplete staging import',
    storage,
    onProgress,
  } = options;

  if (!storage.isAuthorized()) {
    throw new Error(
      'Unauthorized: server-side database credentials are required to clean up a GTFS import.',
    );
  }

  const target = await storage.getImportById(importId);
  if (!target) {
    throw new Error(`GTFS import ${importId} not found.`);
  }
  if (target.isActive || target.status === 'active') {
    throw new Error(
      `Refusing to clean up active GTFS import ${importId}. Stage and activate a replacement first.`,
    );
  }
  if (target.status === 'superseded') {
    throw new Error(
      `Refusing to clean up superseded GTFS import ${importId}. Historical datasets are protected.`,
    );
  }
  if (target.status === 'rolled_back') {
    throw new Error(`GTFS import ${importId} is already rolled back.`);
  }

  const previousStatus = target.status;

  onProgress?.({
    stage: 'rollback',
    message: `Rolling back inactive staging import ${importId} (status: ${previousStatus})...`,
  });

  await storage.rollbackImport(importId, reason);

  return {
    importId: target.id,
    provider: target.provider,
    previousStatus,
    status: 'rolled_back',
    message: `Cleaned up incomplete staging import ${target.id}. Active and superseded datasets were untouched.`,
  };
}
