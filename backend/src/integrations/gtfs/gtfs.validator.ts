import { streamCsvRecords } from './gtfs.csv.js';
import {
  closeCompositeKeyTracker,
  createCompositeKeyTracker,
  type CompositeKeyTrackerLifecycleCallback,
} from './gtfs.dedup.js';
import {
  BENGALURU_TIMEZONE,
  isValidServiceDateRange,
  parseGtfsDate,
  parseGtfsTime,
} from './gtfs.time.js';
import {
  OPTIONAL_GTFS_FILES,
  REQUIRED_GTFS_FILES,
  emptyImportCounts,
  type GtfsProgressCallback,
  type GtfsProvider,
  type GtfsRejection,
  type GtfsValidationReport,
} from './gtfs.types.js';
import {
  StreamingGtfsZip,
  computeFileSha256,
  validateLocalArchivePath,
} from './gtfs.zip.js';

const MAX_REJECTIONS_CAPTURED = 200;
const PROGRESS_INTERVAL_LARGE_FILE = 100_000;
const PROGRESS_INTERVAL_TRIPS = 25_000;

function formatProgressMetrics(processed: number, startedAtMs: number, duplicates?: number): string {
  const elapsedSec = Math.max(0.001, (Date.now() - startedAtMs) / 1000);
  const rate = Math.round(processed / elapsedSec);
  const mem = process.memoryUsage();
  const heapMb = (mem.heapUsed / (1024 * 1024)).toFixed(1);
  const rssMb = (mem.rss / (1024 * 1024)).toFixed(1);
  const dupPart = duplicates && duplicates > 0 ? `, ${duplicates.toLocaleString()} dup skipped` : '';
  return `${rate.toLocaleString()} rows/s, ${elapsedSec.toFixed(1)}s, heap ${heapMb} MB, rss ${rssMb} MB${dupPart}`;
}

export function parseStrictFiniteNumber(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : null;
}

export function parseStrictInteger(raw: string | undefined): number | null {
  const num = parseStrictFiniteNumber(raw);
  if (num === null || !Number.isInteger(num)) return null;
  return num;
}

export function isValidLatLon(lat: number, lon: number): boolean {
  return lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180;
}

/**
 * Validates a local GTFS ZIP archive in streaming fashion without loading
 * the entire archive into memory or writing extracted files to disk.
 * Uses disk-backed bounded-memory SQLite duplicate trackers for shapes.txt
 * and stop_times.txt, releasing every tracking structure immediately after
 * its corresponding file-processing phase completes.
 */
export async function validateGtfsArchive(options: {
  provider: GtfsProvider;
  filePath: string;
  onProgress?: GtfsProgressCallback;
  dedupCacheLimitMb?: number;
  onDedupTrackerEvent?: CompositeKeyTrackerLifecycleCallback;
}): Promise<GtfsValidationReport> {
  const { provider, filePath, onProgress, dedupCacheLimitMb, onDedupTrackerEvent } = options;
  const fileInfo = validateLocalArchivePath(filePath);

  onProgress?.({
    stage: 'checksum',
    message: `Computing SHA-256 checksum for ${fileInfo.filename}...`,
  });
  const archiveSha256 = await computeFileSha256(fileInfo.resolvedPath);

  onProgress?.({
    stage: 'zip',
    message: `Inspecting ZIP archive structure safely...`,
  });
  const zip = await StreamingGtfsZip.open(fileInfo.resolvedPath);

  const counts = emptyImportCounts();
  const rejectedCounts: Record<string, number> = {};
  const rejections: GtfsRejection[] = [];
  const warnings: string[] = [];
  const errors: string[] = [];

  const recordRejection = (rej: GtfsRejection) => {
    rejectedCounts[rej.fileName] = (rejectedCounts[rej.fileName] ?? 0) + 1;
    if (rejections.length < MAX_REJECTIONS_CAPTURED) {
      rejections.push(rej);
    }
  };

  let feedVersion: string | null = null;
  let feedStartDate: string | null = null;
  let feedEndDate: string | null = null;
  let feedTimezone = BENGALURU_TIMEZONE;

  const agencyIds = new Set<string>();
  const stopIds = new Set<string>();
  const routeIds = new Set<string>();
  const serviceIds = new Set<string>();
  const shapeIds = new Set<string>();
  const tripIds = new Set<string>();
  const fareIds = new Set<string>();

  try {
    const presentFiles = zip.listFileNames();
    const missingRequiredFiles: string[] = REQUIRED_GTFS_FILES.filter((f) => !zip.has(f));
    const missingOptionalFiles = OPTIONAL_GTFS_FILES.filter((f) => !zip.has(f));

    if (!zip.has('calendar.txt') && !zip.has('calendar_dates.txt')) {
      missingRequiredFiles.push('calendar.txt or calendar_dates.txt');
    }

    if (missingRequiredFiles.length > 0) {
      errors.push(
        `Missing required GTFS file(s): ${missingRequiredFiles.join(', ')}.`,
      );
      return {
        provider,
        archiveFilename: fileInfo.filename,
        archiveSha256,
        archiveSizeBytes: fileInfo.sizeBytes,
        validationStatus: 'failed',
        presentFiles,
        missingRequiredFiles,
        missingOptionalFiles,
        recordCounts: counts,
        rejectedCounts,
        rejections,
        warnings,
        errors,
        feedVersion,
        feedStartDate,
        feedEndDate,
        feedTimezone,
        validatedAt: new Date().toISOString(),
      };
    }

    // 1. feed_info.txt (optional)
    if (zip.has('feed_info.txt')) {
      const stream = await zip.openStream('feed_info.txt');
      for await (const { rowNumber, record } of streamCsvRecords(stream)) {
        counts.feedInfo += 1;
        if (counts.feedInfo === 1) {
          feedVersion = record.feed_version || null;
          if (record.feed_start_date) {
            const parsedStart = parseGtfsDate(record.feed_start_date);
            if (!parsedStart) {
              recordRejection({
                fileName: 'feed_info.txt',
                rowNumber,
                reasonCode: 'INVALID_DATE',
                reason: `Invalid feed_start_date: ${record.feed_start_date}`,
              });
            } else {
              feedStartDate = parsedStart;
            }
          }
          if (record.feed_end_date) {
            const parsedEnd = parseGtfsDate(record.feed_end_date);
            if (!parsedEnd) {
              recordRejection({
                fileName: 'feed_info.txt',
                rowNumber,
                reasonCode: 'INVALID_DATE',
                reason: `Invalid feed_end_date: ${record.feed_end_date}`,
              });
            } else {
              feedEndDate = parsedEnd;
            }
          }
          if (feedStartDate && feedEndDate && !isValidServiceDateRange(feedStartDate, feedEndDate)) {
            recordRejection({
              fileName: 'feed_info.txt',
              rowNumber,
              reasonCode: 'INVALID_DATE_RANGE',
              reason: 'feed_end_date precedes feed_start_date.',
            });
          }
        }
      }
    }

    // 2. agency.txt
    onProgress?.({ stage: 'validate', fileName: 'agency.txt', message: 'Validating agency.txt...' });
    {
      const stream = await zip.openStream('agency.txt');
      for await (const { rowNumber, record } of streamCsvRecords(stream)) {
        const agencyId = record.agency_id || 'default';
        const agencyName = record.agency_name;
        if (!agencyName) {
          recordRejection({
            fileName: 'agency.txt',
            rowNumber,
            recordKey: agencyId,
            reasonCode: 'MISSING_REQUIRED_FIELD',
            reason: 'Missing agency_name.',
          });
          continue;
        }
        if (agencyIds.has(agencyId)) {
          recordRejection({
            fileName: 'agency.txt',
            rowNumber,
            recordKey: agencyId,
            reasonCode: 'DUPLICATE_ID',
            reason: `Duplicate agency_id: ${agencyId}`,
          });
          continue;
        }
        agencyIds.add(agencyId);
        if (record.agency_timezone && counts.agencies === 0) {
          feedTimezone = record.agency_timezone;
        }
        counts.agencies += 1;
      }
    }

    // 3. stops.txt
    onProgress?.({ stage: 'validate', fileName: 'stops.txt', message: 'Validating stops.txt...' });
    {
      const stream = await zip.openStream('stops.txt');
      for await (const { rowNumber, record } of streamCsvRecords(stream)) {
        const stopId = record.stop_id;
        const stopName = record.stop_name;
        const lat = parseStrictFiniteNumber(record.stop_lat);
        const lon = parseStrictFiniteNumber(record.stop_lon);

        if (!stopId || !stopName) {
          recordRejection({
            fileName: 'stops.txt',
            rowNumber,
            recordKey: stopId || undefined,
            reasonCode: 'MISSING_REQUIRED_FIELD',
            reason: 'Missing stop_id or stop_name.',
          });
          continue;
        }
        if (stopIds.has(stopId)) {
          recordRejection({
            fileName: 'stops.txt',
            rowNumber,
            recordKey: stopId,
            reasonCode: 'DUPLICATE_ID',
            reason: `Duplicate stop_id: ${stopId}`,
          });
          continue;
        }
        if (lat === null || lon === null || !isValidLatLon(lat, lon)) {
          recordRejection({
            fileName: 'stops.txt',
            rowNumber,
            recordKey: stopId,
            reasonCode: 'INVALID_COORDINATES',
            reason: `Invalid coordinates (${record.stop_lat}, ${record.stop_lon}).`,
          });
          continue;
        }
        stopIds.add(stopId);
        counts.stops += 1;
      }
    }

    // 4. routes.txt
    onProgress?.({ stage: 'validate', fileName: 'routes.txt', message: 'Validating routes.txt...' });
    {
      const defaultAgencyId = agencyIds.size === 1 ? [...agencyIds][0] : '';
      const stream = await zip.openStream('routes.txt');
      for await (const { rowNumber, record } of streamCsvRecords(stream)) {
        const routeId = record.route_id;
        const routeType = parseStrictInteger(record.route_type);
        const agencyId = record.agency_id || defaultAgencyId;

        if (!routeId || routeType === null) {
          recordRejection({
            fileName: 'routes.txt',
            rowNumber,
            recordKey: routeId || undefined,
            reasonCode: 'MISSING_REQUIRED_FIELD',
            reason: 'Missing route_id or valid numeric route_type.',
          });
          continue;
        }
        if (routeIds.has(routeId)) {
          recordRejection({
            fileName: 'routes.txt',
            rowNumber,
            recordKey: routeId,
            reasonCode: 'DUPLICATE_ID',
            reason: `Duplicate route_id: ${routeId}`,
          });
          continue;
        }
        if (agencyId && !agencyIds.has(agencyId)) {
          recordRejection({
            fileName: 'routes.txt',
            rowNumber,
            recordKey: routeId,
            reasonCode: 'MISSING_FOREIGN_KEY',
            reason: `Referenced agency_id not found: ${agencyId}`,
          });
          continue;
        }
        routeIds.add(routeId);
        counts.routes += 1;
      }
    }
    // agencyIds is no longer referenced in subsequent validation steps.
    agencyIds.clear();

    // 5. calendar.txt (optional if calendar_dates.txt present)
    if (zip.has('calendar.txt')) {
      onProgress?.({ stage: 'validate', fileName: 'calendar.txt', message: 'Validating calendar.txt...' });
      const stream = await zip.openStream('calendar.txt');
      for await (const { rowNumber, record } of streamCsvRecords(stream)) {
        const serviceId = record.service_id;
        const startDate = parseGtfsDate(record.start_date);
        const endDate = parseGtfsDate(record.end_date);

        if (!serviceId) {
          recordRejection({
            fileName: 'calendar.txt',
            rowNumber,
            reasonCode: 'MISSING_REQUIRED_FIELD',
            reason: 'Missing service_id.',
          });
          continue;
        }
        if (serviceIds.has(serviceId)) {
          recordRejection({
            fileName: 'calendar.txt',
            rowNumber,
            recordKey: serviceId,
            reasonCode: 'DUPLICATE_ID',
            reason: `Duplicate service_id: ${serviceId}`,
          });
          continue;
        }
        if (!startDate || !endDate || !isValidServiceDateRange(startDate, endDate)) {
          recordRejection({
            fileName: 'calendar.txt',
            rowNumber,
            recordKey: serviceId,
            reasonCode: 'INVALID_SERVICE_DATE',
            reason: `Invalid service date range (${record.start_date} to ${record.end_date}).`,
          });
          continue;
        }
        serviceIds.add(serviceId);
        if (!feedStartDate || startDate < feedStartDate) feedStartDate = startDate;
        if (!feedEndDate || endDate > feedEndDate) feedEndDate = endDate;
        counts.calendar += 1;
      }
    }

    // 6. calendar_dates.txt (optional)
    if (zip.has('calendar_dates.txt')) {
      onProgress?.({
        stage: 'validate',
        fileName: 'calendar_dates.txt',
        message: 'Validating calendar_dates.txt...',
      });
      const seenExceptions = new Set<string>();
      try {
        const stream = await zip.openStream('calendar_dates.txt');
        for await (const { rowNumber, record } of streamCsvRecords(stream)) {
          const serviceId = record.service_id;
          const serviceDate = parseGtfsDate(record.date);
          const exceptionType = parseStrictInteger(record.exception_type);

          if (!serviceId || !serviceDate || (exceptionType !== 1 && exceptionType !== 2)) {
            recordRejection({
              fileName: 'calendar_dates.txt',
              rowNumber,
              recordKey: serviceId || undefined,
              reasonCode: 'INVALID_SERVICE_DATE',
              reason: `Invalid calendar_dates row (${record.date}, exception_type=${record.exception_type}).`,
            });
            continue;
          }
          const compositeKey = `${serviceId}::${serviceDate}`;
          if (seenExceptions.has(compositeKey)) {
            recordRejection({
              fileName: 'calendar_dates.txt',
              rowNumber,
              recordKey: compositeKey,
              reasonCode: 'DUPLICATE_ID',
              reason: `Duplicate calendar exception for ${serviceId} on ${serviceDate}.`,
            });
            continue;
          }
          seenExceptions.add(compositeKey);
          serviceIds.add(serviceId);
          if (!feedStartDate || serviceDate < feedStartDate) feedStartDate = serviceDate;
          if (!feedEndDate || serviceDate > feedEndDate) feedEndDate = serviceDate;
          counts.calendarDates += 1;
        }
      } finally {
        seenExceptions.clear();
      }
    }

    // 7. shapes.txt (optional — disk-backed bounded-memory dedup for 4.2M+ rows)
    if (zip.has('shapes.txt')) {
      onProgress?.({ stage: 'validate', fileName: 'shapes.txt', message: 'Validating shapes.txt...' });
      const shapeStartedAt = Date.now();
      const shapeTracker = createCompositeKeyTracker(
        'validate-shapes',
        { cacheLimitMb: dedupCacheLimitMb },
        onDedupTrackerEvent,
      );
      try {
        const stream = await zip.openStream('shapes.txt');
        for await (const { rowNumber, record } of streamCsvRecords(stream)) {
          const shapeId = record.shape_id;
          const lat = parseStrictFiniteNumber(record.shape_pt_lat);
          const lon = parseStrictFiniteNumber(record.shape_pt_lon);
          const seq = parseStrictInteger(record.shape_pt_sequence);

          if (!shapeId || seq === null || seq < 0) {
            recordRejection({
              fileName: 'shapes.txt',
              rowNumber,
              recordKey: shapeId || undefined,
              reasonCode: 'MISSING_REQUIRED_FIELD',
              reason: 'Missing shape_id or valid non-negative shape_pt_sequence.',
            });
            continue;
          }
          if (lat === null || lon === null || !isValidLatLon(lat, lon)) {
            recordRejection({
              fileName: 'shapes.txt',
              rowNumber,
              recordKey: `${shapeId}:${seq}`,
              reasonCode: 'INVALID_COORDINATES',
              reason: `Invalid shape coordinates (${record.shape_pt_lat}, ${record.shape_pt_lon}).`,
            });
            continue;
          }
          if (!shapeTracker.markSeen(shapeId, seq)) {
            recordRejection({
              fileName: 'shapes.txt',
              rowNumber,
              recordKey: `${shapeId}:${seq}`,
              reasonCode: 'DUPLICATE_ID',
              reason: `Duplicate shape point key for shape_id=${shapeId}, shape_pt_sequence=${seq}.`,
            });
            continue;
          }
          shapeIds.add(shapeId);
          counts.shapePoints += 1;
          if (counts.shapePoints % PROGRESS_INTERVAL_LARGE_FILE === 0) {
            const stats = shapeTracker.getStats();
            onProgress?.({
              stage: 'validate',
              fileName: 'shapes.txt',
              processedRows: counts.shapePoints,
              message: `Validated ${counts.shapePoints.toLocaleString()} shape points (${formatProgressMetrics(counts.shapePoints, shapeStartedAt, stats.duplicateCount)})...`,
            });
          }
        }
        counts.shapes = shapeIds.size;
      } finally {
        // Release disk-backed shape tracker immediately before trips/stop_times.
        closeCompositeKeyTracker(shapeTracker, onDedupTrackerEvent);
      }
    }

    // 8. trips.txt
    onProgress?.({ stage: 'validate', fileName: 'trips.txt', message: 'Validating trips.txt...' });
    {
      const tripsStartedAt = Date.now();
      const stream = await zip.openStream('trips.txt');
      for await (const { rowNumber, record } of streamCsvRecords(stream)) {
        const tripId = record.trip_id;
        const routeId = record.route_id;
        const serviceId = record.service_id;
        const shapeId = record.shape_id;

        if (!tripId || !routeId || !serviceId) {
          recordRejection({
            fileName: 'trips.txt',
            rowNumber,
            recordKey: tripId || undefined,
            reasonCode: 'MISSING_REQUIRED_FIELD',
            reason: 'Missing trip_id, route_id, or service_id.',
          });
          continue;
        }
        if (tripIds.has(tripId)) {
          recordRejection({
            fileName: 'trips.txt',
            rowNumber,
            recordKey: tripId,
            reasonCode: 'DUPLICATE_ID',
            reason: `Duplicate trip_id: ${tripId}`,
          });
          continue;
        }
        if (!routeIds.has(routeId)) {
          recordRejection({
            fileName: 'trips.txt',
            rowNumber,
            recordKey: tripId,
            reasonCode: 'MISSING_ROUTE_REF',
            reason: `Referenced route_id not found: ${routeId}`,
          });
          continue;
        }
        if (!serviceIds.has(serviceId)) {
          recordRejection({
            fileName: 'trips.txt',
            rowNumber,
            recordKey: tripId,
            reasonCode: 'MISSING_SERVICE_REF',
            reason: `Referenced service_id not found in calendar/calendar_dates: ${serviceId}`,
          });
          continue;
        }
        if (shapeId && shapeIds.size > 0 && !shapeIds.has(shapeId)) {
          recordRejection({
            fileName: 'trips.txt',
            rowNumber,
            recordKey: tripId,
            reasonCode: 'MISSING_SHAPE_REF',
            reason: `Referenced shape_id not found in shapes.txt: ${shapeId}`,
          });
          continue;
        }
        tripIds.add(tripId);
        counts.trips += 1;
        if (counts.trips % PROGRESS_INTERVAL_TRIPS === 0) {
          onProgress?.({
            stage: 'validate',
            fileName: 'trips.txt',
            processedRows: counts.trips,
            message: `Validated ${counts.trips.toLocaleString()} trips (${formatProgressMetrics(counts.trips, tripsStartedAt)})...`,
          });
        }
      }
    }
    // serviceIds and shapeIds are no longer needed after trips.txt.
    serviceIds.clear();
    shapeIds.clear();

    // 9. stop_times.txt (disk-backed bounded-memory dedup for 2.1M+ rows)
    onProgress?.({
      stage: 'validate',
      fileName: 'stop_times.txt',
      message: 'Validating stop_times.txt...',
    });
    {
      const stopTimesStartedAt = Date.now();
      const stopTimeTracker = createCompositeKeyTracker(
        'validate-stop-times',
        { cacheLimitMb: dedupCacheLimitMb },
        onDedupTrackerEvent,
      );
      let seenAnyOver24h = false;

      try {
        const stream = await zip.openStream('stop_times.txt');
        for await (const { rowNumber, record } of streamCsvRecords(stream)) {
          const tripId = record.trip_id;
          const stopId = record.stop_id;
          const seq = parseStrictInteger(record.stop_sequence);

          if (!tripId || !stopId || seq === null || seq < 0) {
            recordRejection({
              fileName: 'stop_times.txt',
              rowNumber,
              recordKey: tripId || undefined,
              reasonCode: 'MISSING_REQUIRED_FIELD',
              reason: 'Missing trip_id, stop_id, or valid stop_sequence.',
            });
            continue;
          }
          if (!tripIds.has(tripId)) {
            recordRejection({
              fileName: 'stop_times.txt',
              rowNumber,
              recordKey: `${tripId}:${seq}`,
              reasonCode: 'MISSING_TRIP_REF',
              reason: `Referenced trip_id not found: ${tripId}`,
            });
            continue;
          }
          if (!stopIds.has(stopId)) {
            recordRejection({
              fileName: 'stop_times.txt',
              rowNumber,
              recordKey: `${tripId}:${seq}`,
              reasonCode: 'MISSING_STOP_REF',
              reason: `Referenced stop_id not found: ${stopId}`,
            });
            continue;
          }
          if (!stopTimeTracker.markSeen(tripId, seq)) {
            recordRejection({
              fileName: 'stop_times.txt',
              rowNumber,
              recordKey: `${tripId}:${seq}`,
              reasonCode: 'DUPLICATE_ID',
              reason: `Duplicate stop_time key for trip_id=${tripId}, stop_sequence=${seq}.`,
            });
            continue;
          }

          if (record.arrival_time) {
            const parsedArr = parseGtfsTime(record.arrival_time);
            if (!parsedArr) {
              recordRejection({
                fileName: 'stop_times.txt',
                rowNumber,
                recordKey: `${tripId}:${seq}`,
                reasonCode: 'INVALID_TIME',
                reason: `Invalid arrival_time: ${record.arrival_time}`,
              });
              continue;
            }
            if (parsedArr.dayOffset > 0) seenAnyOver24h = true;
          }

          if (record.departure_time) {
            const parsedDep = parseGtfsTime(record.departure_time);
            if (!parsedDep) {
              recordRejection({
                fileName: 'stop_times.txt',
                rowNumber,
                recordKey: `${tripId}:${seq}`,
                reasonCode: 'INVALID_TIME',
                reason: `Invalid departure_time: ${record.departure_time}`,
              });
              continue;
            }
            if (parsedDep.dayOffset > 0) seenAnyOver24h = true;
          }

          counts.stopTimes += 1;
          if (counts.stopTimes % PROGRESS_INTERVAL_LARGE_FILE === 0) {
            const stats = stopTimeTracker.getStats();
            onProgress?.({
              stage: 'validate',
              fileName: 'stop_times.txt',
              processedRows: counts.stopTimes,
              message: `Validated ${counts.stopTimes.toLocaleString()} stop times (${formatProgressMetrics(counts.stopTimes, stopTimesStartedAt, stats.duplicateCount)})...`,
            });
          }
        }
      } finally {
        // Release disk-backed stop_times tracker immediately after phase ends.
        closeCompositeKeyTracker(stopTimeTracker, onDedupTrackerEvent);
      }

      if (seenAnyOver24h) {
        warnings.push(
          'Feed contains GTFS stop times >= 24:00:00 (after midnight service day). Preserved verbatim with day offsets.',
        );
      }
    }
    // tripIds (~67k BMTC trips) is no longer needed after stop_times.txt.
    tripIds.clear();

    // 10. transfers.txt (optional)
    if (zip.has('transfers.txt')) {
      const stream = await zip.openStream('transfers.txt');
      for await (const { rowNumber, record } of streamCsvRecords(stream)) {
        const fromStop = record.from_stop_id;
        const toStop = record.to_stop_id;
        if (fromStop && !stopIds.has(fromStop)) {
          recordRejection({
            fileName: 'transfers.txt',
            rowNumber,
            recordKey: fromStop,
            reasonCode: 'MISSING_STOP_REF',
            reason: `Transfer from_stop_id not found: ${fromStop}`,
          });
          continue;
        }
        if (toStop && !stopIds.has(toStop)) {
          recordRejection({
            fileName: 'transfers.txt',
            rowNumber,
            recordKey: toStop,
            reasonCode: 'MISSING_STOP_REF',
            reason: `Transfer to_stop_id not found: ${toStop}`,
          });
          continue;
        }
        counts.transfers += 1;
      }
    }
    // stopIds (~10k BMTC stops) is no longer needed after transfers.txt.
    stopIds.clear();

    // 11. fare_attributes.txt (optional)
    if (zip.has('fare_attributes.txt')) {
      const stream = await zip.openStream('fare_attributes.txt');
      for await (const { rowNumber, record } of streamCsvRecords(stream)) {
        const fareId = record.fare_id;
        const price = parseStrictFiniteNumber(record.price);
        const paymentMethod = parseStrictInteger(record.payment_method);
        if (!fareId || price === null || price < 0 || (paymentMethod !== 0 && paymentMethod !== 1)) {
          recordRejection({
            fileName: 'fare_attributes.txt',
            rowNumber,
            recordKey: fareId || undefined,
            reasonCode: 'INVALID_FARE',
            reason: `Invalid fare_attributes row for fare_id=${fareId}.`,
          });
          continue;
        }
        if (fareIds.has(fareId)) {
          recordRejection({
            fileName: 'fare_attributes.txt',
            rowNumber,
            recordKey: fareId,
            reasonCode: 'DUPLICATE_ID',
            reason: `Duplicate fare_id: ${fareId}`,
          });
          continue;
        }
        fareIds.add(fareId);
        counts.fareAttributes += 1;
      }
    }

    // 12. fare_rules.txt (optional)
    if (zip.has('fare_rules.txt')) {
      const stream = await zip.openStream('fare_rules.txt');
      for await (const { rowNumber, record } of streamCsvRecords(stream)) {
        const fareId = record.fare_id;
        if (!fareId || !fareIds.has(fareId)) {
          recordRejection({
            fileName: 'fare_rules.txt',
            rowNumber,
            recordKey: fareId || undefined,
            reasonCode: 'MISSING_FARE_REF',
            reason: `Fare rule references missing fare_id: ${fareId}`,
          });
          continue;
        }
        if (record.route_id && !routeIds.has(record.route_id)) {
          recordRejection({
            fileName: 'fare_rules.txt',
            rowNumber,
            recordKey: fareId,
            reasonCode: 'MISSING_ROUTE_REF',
            reason: `Fare rule references missing route_id: ${record.route_id}`,
          });
          continue;
        }
        counts.fareRules += 1;
      }
    }
    fareIds.clear();
    routeIds.clear();

    // Evaluate overall status honestly
    const coreTablesEmpty =
      counts.agencies === 0 ||
      counts.stops === 0 ||
      counts.routes === 0 ||
      counts.trips === 0 ||
      counts.stopTimes === 0;

    if (coreTablesEmpty) {
      errors.push('One or more core GTFS tables have zero valid records.');
    }

    const totalRejected = Object.values(rejectedCounts).reduce((sum, n) => sum + n, 0);
    if (totalRejected > 0) {
      warnings.push(`${totalRejected} record(s) rejected during validation.`);
    }

    const validationStatus =
      errors.length > 0
        ? 'failed'
        : totalRejected > 0 || warnings.length > 0
          ? 'passed_with_warnings'
          : 'passed';

    return {
      provider,
      archiveFilename: fileInfo.filename,
      archiveSha256,
      archiveSizeBytes: fileInfo.sizeBytes,
      validationStatus,
      presentFiles,
      missingRequiredFiles,
      missingOptionalFiles,
      recordCounts: counts,
      rejectedCounts,
      rejections,
      warnings,
      errors,
      feedVersion,
      feedStartDate,
      feedEndDate,
      feedTimezone,
      validatedAt: new Date().toISOString(),
    };
  } finally {
    agencyIds.clear();
    stopIds.clear();
    routeIds.clear();
    serviceIds.clear();
    shapeIds.clear();
    tripIds.clear();
    fareIds.clear();
    zip.close();
  }
}
