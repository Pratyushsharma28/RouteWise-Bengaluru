import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { after, describe, it } from 'node:test';
import zlib from 'node:zlib';
import { parseCsvStreamToArray } from '../src/integrations/gtfs/gtfs.csv.js';
import {
  activateStagedGtfsImport,
  buildShapeLineStringEwkt,
  cleanupIncompleteGtfsImport,
  compareImportCounts,
  importGtfsArchive,
  listIncompleteGtfsImports,
} from '../src/integrations/gtfs/gtfs.importer.js';
import {
  DiskBackedCompositeKeyTracker,
  type CompositeKeyTrackerLifecycleEvent,
} from '../src/integrations/gtfs/gtfs.dedup.js';
import {
  DEFAULT_MAX_BATCH_BYTES,
  GtfsPayloadBudgetExceededError,
  estimateRowJsonBytes,
  splitRowsByPayloadBudget,
  type ActivationResult,
  type CreateImportInput,
  type GtfsBatchTable,
  type GtfsStorageAdapter,
  type GtfsTableRowMap,
} from '../src/integrations/gtfs/gtfs.storage.js';
import {
  getBengaluruServiceDate,
  isValidServiceDateRange,
  parseGtfsDate,
  parseGtfsTime,
} from '../src/integrations/gtfs/gtfs.time.js';
import {
  GTFS_PROVIDER_METADATA,
  emptyImportCounts,
  type GtfsImportCounts,
  type GtfsImportRecord,
  type GtfsImportStatus,
  type GtfsProvider,
  type GtfsValidationStatus,
} from '../src/integrations/gtfs/gtfs.types.js';
import { validateGtfsArchive } from '../src/integrations/gtfs/gtfs.validator.js';
import {
  StreamingGtfsZip,
  UnsafeGtfsArchiveError,
  validateLocalArchivePath,
  validateSafeZipEntryName,
} from '../src/integrations/gtfs/gtfs.zip.js';

// ---------------------------------------------------------------------------
// Minimal deterministic ZIP builder using Node built-in zlib (no external deps)
// ---------------------------------------------------------------------------
const CRC_TABLE = new Uint32Array(256).map((_, i) => {
  let c = i;
  for (let k = 0; k < 8; k += 1) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  return c >>> 0;
});

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildZipBuffer(entries: Array<{ name: string; content: string | Buffer }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const uncompressed = Buffer.isBuffer(entry.content)
      ? entry.content
      : Buffer.from(entry.content, 'utf8');
    const compressed = zlib.deflateRawSync(uncompressed);
    const crc = crc32(uncompressed);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(8, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(uncompressed.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(uncompressed.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'routewise-gtfs-test-'));
after(() => {
  fs.rmSync(tempDir, { recursive: true, force: true });
});

function writeFixtureZip(filename: string, files: Array<{ name: string; content: string | Buffer }>): string {
  const target = path.join(tempDir, filename);
  fs.writeFileSync(target, buildZipBuffer(files));
  return target;
}

function makeValidGtfsFiles(): Array<{ name: string; content: string }> {
  return [
    {
      name: 'feed_info.txt',
      content: [
        'feed_publisher_name,feed_publisher_url,feed_lang,feed_start_date,feed_end_date,feed_version',
        'Community Test Feed,https://github.com/Vonter/bmrcl-gtfs,en,20261201,20270331,2026.12',
      ].join('\n'),
    },
    {
      name: 'agency.txt',
      content: [
        'agency_id,agency_name,agency_url,agency_timezone',
        'BMRCL,Bangalore Metro Rail Corporation,https://english.bmrc.co.in,Asia/Kolkata',
      ].join('\n'),
    },
    {
      name: 'stops.txt',
      content: [
        'stop_id,stop_name,stop_lat,stop_lon,location_type',
        'S1,"Majestic, Nadaprabhu Kempegowda",12.9756,77.5713,0',
        'S2,"MG Road ""Interchange""",12.9756,77.6066,0',
        'S3,Indiranagar,12.9784,77.6408,0',
      ].join('\n'),
    },
    {
      name: 'routes.txt',
      content: [
        'route_id,agency_id,route_short_name,route_long_name,route_type,route_color',
        'R1,BMRCL,Purple,Purple Line,1,800080',
      ].join('\n'),
    },
    {
      name: 'calendar.txt',
      content: [
        'service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date',
        'WD,1,1,1,1,1,0,0,20261201,20270331',
      ].join('\n'),
    },
    {
      name: 'calendar_dates.txt',
      content: [
        'service_id,date,exception_type',
        'WD,20261225,2',
      ].join('\n'),
    },
    {
      name: 'shapes.txt',
      content: [
        'shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence,shape_dist_traveled',
        'SH1,12.9756,77.5713,1,0.0',
        'SH1,12.9756,77.6066,2,3.8',
        'SH1,12.9784,77.6408,3,7.5',
      ].join('\n'),
    },
    {
      name: 'trips.txt',
      content: [
        'route_id,service_id,trip_id,trip_headsign,direction_id,shape_id',
        'R1,WD,T1,Whitefield,0,SH1',
        'R1,WD,T2,Challaghatta,1,SH1',
      ].join('\n'),
    },
    {
      name: 'stop_times.txt',
      content: [
        'trip_id,arrival_time,departure_time,stop_id,stop_sequence',
        'T1,08:00:00,08:00:30,S1,1',
        'T1,08:09:00,08:09:30,S2,2',
        'T1,08:17:00,08:17:30,S3,3',
        'T2,24:30:00,24:30:30,S3,1',
        'T2,25:15:45,25:16:00,S1,2',
      ].join('\n'),
    },
    {
      name: 'transfers.txt',
      content: [
        'from_stop_id,to_stop_id,transfer_type,min_transfer_time',
        'S1,S2,2,300',
      ].join('\n'),
    },
    {
      name: 'fare_attributes.txt',
      content: [
        'fare_id,price,currency_type,payment_method,transfers,agency_id',
        'F1,30,INR,1,0,BMRCL',
      ].join('\n'),
    },
    {
      name: 'fare_rules.txt',
      content: [
        'fare_id,route_id',
        'F1,R1',
      ].join('\n'),
    },
  ];
}

// ---------------------------------------------------------------------------
// In-memory GtfsStorageAdapter mirroring SQL constraints & RPC semantics
// ---------------------------------------------------------------------------
class InMemoryGtfsStorage implements GtfsStorageAdapter {
  public authorized = true;
  public imports = new Map<string, GtfsImportRecord>();
  public rows = new Map<GtfsBatchTable, Array<Record<string, unknown>>>();
  public shapeGeometries = new Map<string, string | null>();
  public batchSizes = new Map<GtfsBatchTable, number[]>();
  public rollbackCalls: Array<{ importId: string; reason: string }> = [];
  public failOnTable: GtfsBatchTable | null = null;
  public onAfterCreateImport?: (record: GtfsImportRecord) => void;
  public overrideCounts?: (importId: string, actual: GtfsImportCounts) => GtfsImportCounts;
  private nextId = 1;

  isAuthorized(): boolean {
    return this.authorized;
  }

  async findExistingImport(
    provider: GtfsProvider,
    archiveSha256: string,
  ): Promise<GtfsImportRecord | null> {
    for (const rec of this.imports.values()) {
      if (
        rec.provider === provider &&
        rec.archiveSha256 === archiveSha256 &&
        (rec.status === 'staged' || rec.status === 'active')
      ) {
        return rec;
      }
    }
    return null;
  }

  async createImportRecord(input: CreateImportInput): Promise<GtfsImportRecord> {
    const id = `00000000-0000-4000-8000-${String(this.nextId++).padStart(12, '0')}`;
    const record: GtfsImportRecord = {
      id,
      provider: input.provider,
      sourceUrl: input.sourceUrl,
      licenseName: input.licenseName,
      licenseUrl: input.licenseUrl,
      attribution: input.attribution,
      isCommunityMaintained: input.isCommunityMaintained,
      isOfficialLiveFeed: input.isOfficialLiveFeed,
      archiveFilename: input.archiveFilename,
      archiveSha256: input.archiveSha256,
      archiveSizeBytes: input.archiveSizeBytes,
      feedVersion: input.feedVersion,
      feedStartDate: input.feedStartDate,
      feedEndDate: input.feedEndDate,
      feedTimezone: input.feedTimezone,
      status: 'staging',
      validationStatus: input.validationStatus,
      isActive: false,
      recordCounts: { ...input.recordCounts },
      rejectedCounts: { ...input.rejectedCounts },
      errorSummary: null,
      importedAt: new Date().toISOString(),
      validatedAt: input.validatedAt,
      activatedAt: null,
      supersededAt: null,
    };
    this.imports.set(id, record);
    this.onAfterCreateImport?.(record);
    return record;
  }

  async insertBatch<T extends GtfsBatchTable>(
    table: T,
    batch: GtfsTableRowMap[T][],
  ): Promise<void> {
    if (this.failOnTable === table) {
      throw new Error(`Simulated write failure on ${table}`);
    }
    const existingSizes = this.batchSizes.get(table) ?? [];
    existingSizes.push(batch.length);
    this.batchSizes.set(table, existingSizes);

    const existingRows = this.rows.get(table) ?? [];

    if (table === 'gtfs_shape_points') {
      // Enforce FK invariant matching PostgreSQL: parent gtfs_shapes row must exist first.
      const parentShapes = new Set(
        (this.rows.get('gtfs_shapes') ?? []).map((s) => `${s.import_id}::${s.shape_id}`),
      );
      for (const rawRow of batch as unknown as Array<Record<string, unknown>>) {
        assert.ok(
          parentShapes.has(`${rawRow.import_id}::${rawRow.shape_id}`),
          `FK violation: gtfs_shape_points row inserted before parent gtfs_shapes header (${rawRow.shape_id})`,
        );
      }
    }

    if (table === 'gtfs_shapes') {
      // Mirror PostgreSQL upsert on (import_id, shape_id).
      const byKey = new Map<string, Record<string, unknown>>();
      for (const r of existingRows) {
        byKey.set(`${r.import_id}::${r.shape_id}`, r);
      }
      for (const r of batch as unknown as Array<Record<string, unknown>>) {
        byKey.set(`${r.import_id}::${r.shape_id}`, r);
      }
      this.rows.set(table, [...byKey.values()]);
      return;
    }

    existingRows.push(...(batch as unknown as Array<Record<string, unknown>>));
    this.rows.set(table, existingRows);
  }

  async updateImportStatus(
    importId: string,
    patch: {
      status: GtfsImportStatus;
      validationStatus?: GtfsValidationStatus;
      recordCounts?: GtfsImportRecord['recordCounts'];
      rejectedCounts?: Record<string, number>;
      errorSummary?: string | null;
    },
  ): Promise<void> {
    const rec = this.imports.get(importId);
    assert.ok(rec, `Import ${importId} not found`);
    rec.status = patch.status;
    if (patch.validationStatus !== undefined) rec.validationStatus = patch.validationStatus;
    if (patch.recordCounts !== undefined) rec.recordCounts = { ...patch.recordCounts };
    if (patch.rejectedCounts !== undefined) rec.rejectedCounts = { ...patch.rejectedCounts };
    if (patch.errorSummary !== undefined) rec.errorSummary = patch.errorSummary;
  }

  async getImportById(importId: string): Promise<GtfsImportRecord | null> {
    return this.imports.get(importId) ?? null;
  }

  async listIncompleteImports(): Promise<GtfsImportRecord[]> {
    return [...this.imports.values()].filter(
      (rec) =>
        !rec.isActive &&
        ['pending', 'validating', 'staging', 'staged', 'failed'].includes(rec.status),
    );
  }

  async buildShapeGeometries(importId: string): Promise<number> {
    const pts = (this.rows.get('gtfs_shape_points') ?? []).filter(
      (r) => r.import_id === importId,
    );
    const byShape = new Map<string, Array<{ seq: number; lat: number; lon: number }>>();
    for (const p of pts) {
      const shapeId = String(p.shape_id);
      const list = byShape.get(shapeId) ?? [];
      list.push({
        seq: Number(p.shape_pt_sequence),
        lat: Number(p.shape_pt_lat),
        lon: Number(p.shape_pt_lon),
      });
      byShape.set(shapeId, list);
    }

    let built = 0;
    for (const [shapeId, list] of byShape.entries()) {
      const ewkt = buildShapeLineStringEwkt(list);
      this.shapeGeometries.set(`${importId}:${shapeId}`, ewkt);
      if (ewkt) built += 1;
    }
    return built;
  }

  async getImportRowCounts(importId: string): Promise<GtfsImportCounts> {
    const countFor = (table: GtfsBatchTable) =>
      (this.rows.get(table) ?? []).filter((r) => r.import_id === importId).length;
    const actual: GtfsImportCounts = {
      agencies: countFor('gtfs_agencies'),
      stops: countFor('gtfs_stops'),
      routes: countFor('gtfs_routes'),
      calendar: countFor('gtfs_calendar'),
      calendarDates: countFor('gtfs_calendar_dates'),
      shapes: countFor('gtfs_shapes'),
      shapePoints: countFor('gtfs_shape_points'),
      trips: countFor('gtfs_trips'),
      stopTimes: countFor('gtfs_stop_times'),
      transfers: countFor('gtfs_transfers'),
      fareAttributes: countFor('gtfs_fare_attributes'),
      fareRules: countFor('gtfs_fare_rules'),
      feedInfo: countFor('gtfs_feed_info'),
    };
    return this.overrideCounts ? this.overrideCounts(importId, actual) : actual;
  }

  async rollbackImport(importId: string, reason: string): Promise<void> {
    this.rollbackCalls.push({ importId, reason });
    const rec = this.imports.get(importId);
    if (!rec) throw new Error(`Import ${importId} not found`);
    if (rec.isActive || rec.status === 'active') {
      throw new Error('Cannot rollback an active import.');
    }
    if (rec.status === 'superseded') {
      throw new Error('Cannot rollback a superseded import.');
    }
    for (const [table, tableRows] of this.rows.entries()) {
      this.rows.set(
        table,
        tableRows.filter((r) => r.import_id !== importId),
      );
    }
    rec.status = 'rolled_back';
    rec.errorSummary = reason;
  }

  async activateImport(importId: string): Promise<ActivationResult> {
    const rec = this.imports.get(importId);
    if (!rec) throw new Error(`Import ${importId} not found`);
    if (rec.status !== 'staged') {
      throw new Error(`Only staged imports can be activated (current: ${rec.status})`);
    }
    if (rec.validationStatus !== 'passed' && rec.validationStatus !== 'passed_with_warnings') {
      throw new Error(`Import failed validation and cannot be activated (${rec.validationStatus})`);
    }

    let previousActiveImportId: string | null = null;
    for (const other of this.imports.values()) {
      if (other.provider === rec.provider && other.isActive && other.id !== rec.id) {
        previousActiveImportId = other.id;
        other.isActive = false;
        other.status = 'superseded';
        other.supersededAt = new Date().toISOString();
      }
    }

    rec.isActive = true;
    rec.status = 'active';
    rec.activatedAt = new Date().toISOString();

    return {
      importId: rec.id,
      provider: rec.provider,
      status: 'active',
      activatedAt: rec.activatedAt,
      previousActiveImportId,
    };
  }
}

describe('GTFS provider metadata & licensing', () => {
  it('marks BMTC and Namma Metro feeds as community-maintained ODbL-1.0, never official live feeds', () => {
    for (const provider of ['bmtc', 'metro'] as const) {
      const meta = GTFS_PROVIDER_METADATA[provider];
      assert.equal(meta.isCommunityMaintained, true);
      assert.equal(meta.isOfficialLiveFeed, false);
      assert.equal(meta.licenseName, 'ODbL-1.0');
      assert.match(meta.sourceUrl, /^https:\/\/github\.com\/Vonter\//);
    }
  });
});

describe('GTFS time & date handling', () => {
  it('parses times exceeding 24 hours accurately with totalSeconds and dayOffset', () => {
    assert.deepEqual(parseGtfsTime('24:30:00'), { raw: '24:30:00', totalSeconds: 88200, dayOffset: 1 });
    assert.deepEqual(parseGtfsTime('25:15:45'), { raw: '25:15:45', totalSeconds: 90945, dayOffset: 1 });
    assert.equal(parseGtfsTime('08:05:00')?.dayOffset, 0);
    assert.equal(parseGtfsTime('100:00:00'), null);
    assert.equal(parseGtfsTime('12:60:00'), null);
    assert.equal(parseGtfsTime('bad'), null);
  });

  it('rejects impossible calendar dates and reversed date ranges', () => {
    assert.equal(parseGtfsDate('20261205'), '2026-12-05');
    assert.equal(parseGtfsDate('20260230'), null);
    assert.equal(parseGtfsDate('20261301'), null);
    assert.equal(parseGtfsDate('2026-12-05'), null);
    assert.equal(isValidServiceDateRange('2026-12-01', '2026-12-31'), true);
    assert.equal(isValidServiceDateRange('2026-12-31', '2026-12-01'), false);
  });

  it('computes Bengaluru service date in Asia/Kolkata timezone', () => {
    const utcEvening = new Date('2026-12-24T20:00:00.000Z');
    assert.equal(getBengaluruServiceDate(utcEvening), '2026-12-25');
  });
});

describe('GTFS streaming CSV parser', () => {
  it('handles UTF-8 BOM, CRLF, quoted commas, escaped quotes, and quoted newlines', async () => {
    const csv = [
      '\uFEFFstop_id,stop_name,stop_desc',
      'S1,"Majestic, Platform 1","Contains ""quotes"" inside"',
      'S2,"Indiranagar',
      'Metro Station","Line 2"',
    ].join('\r\n');

    const rows = await parseCsvStreamToArray(Readable.from([csv]));
    assert.equal(rows.length, 2);
    assert.equal(rows[0].record.stop_id, 'S1');
    assert.equal(rows[0].record.stop_name, 'Majestic, Platform 1');
    assert.equal(rows[0].record.stop_desc, 'Contains "quotes" inside');
    assert.equal(rows[1].record.stop_id, 'S2');
    assert.equal(rows[1].record.stop_name, 'Indiranagar\r\nMetro Station');
  });
});

describe('GTFS ZIP security safeguards', () => {
  it('rejects remote URLs and non-.zip extensions', () => {
    assert.throws(
      () => validateLocalArchivePath('https://example.com/feed.zip'),
      (err: unknown) => err instanceof UnsafeGtfsArchiveError && err.code === 'REMOTE_URL_FORBIDDEN',
    );
    const txtPath = path.join(tempDir, 'not-a-zip.txt');
    fs.writeFileSync(txtPath, 'hello');
    assert.throws(
      () => validateLocalArchivePath(txtPath),
      (err: unknown) => err instanceof UnsafeGtfsArchiveError && err.code === 'INVALID_EXTENSION',
    );
  });

  it('rejects corrupt ZIP archives', async () => {
    const corrupt = path.join(tempDir, 'corrupt.zip');
    fs.writeFileSync(corrupt, Buffer.from('definitely not a zip file'));
    await assert.rejects(
      () => StreamingGtfsZip.open(corrupt),
      (err: unknown) => err instanceof UnsafeGtfsArchiveError && err.code === 'INVALID_ZIP',
    );
  });

  it('rejects path traversal, absolute paths, backslashes, and non-.txt entries', async () => {
    assert.throws(
      () => validateSafeZipEntryName('../evil.txt'),
      (err: unknown) => err instanceof UnsafeGtfsArchiveError && err.code === 'PATH_TRAVERSAL',
    );
    assert.throws(
      () => validateSafeZipEntryName('/etc/passwd'),
      (err: unknown) => err instanceof UnsafeGtfsArchiveError && err.code === 'PATH_TRAVERSAL',
    );
    assert.throws(
      () => validateSafeZipEntryName('feed\\stops.txt'),
      (err: unknown) => err instanceof UnsafeGtfsArchiveError && err.code === 'PATH_TRAVERSAL',
    );
    assert.throws(
      () => validateSafeZipEntryName('payload.exe'),
      (err: unknown) => err instanceof UnsafeGtfsArchiveError && err.code === 'UNEXPECTED_ENTRY',
    );

    const traversalZip = writeFixtureZip('traversal.zip', [
      { name: '../stops.txt', content: 'stop_id\n1\n' },
    ]);
    await assert.rejects(
      () => StreamingGtfsZip.open(traversalZip),
      (err: unknown) => err instanceof UnsafeGtfsArchiveError && err.code === 'PATH_TRAVERSAL',
    );
  });

  it('rejects duplicate GTFS file entries inside the archive', async () => {
    const dupZip = writeFixtureZip('duplicate-entry.zip', [
      { name: 'stops.txt', content: 'stop_id\n1\n' },
      { name: 'stops.txt', content: 'stop_id\n2\n' },
    ]);
    await assert.rejects(
      () => StreamingGtfsZip.open(dupZip),
      (err: unknown) => err instanceof UnsafeGtfsArchiveError && err.code === 'DUPLICATE_ENTRY',
    );
  });
});

describe('GTFS shape geometry builder', () => {
  it('constructs valid ordered LINESTRING EWKT only for >= 2 distinct valid coordinates', () => {
    assert.equal(buildShapeLineStringEwkt([]), null);
    assert.equal(buildShapeLineStringEwkt([{ seq: 1, lat: 12.97, lon: 77.57 }]), null);
    assert.equal(
      buildShapeLineStringEwkt([
        { seq: 1, lat: 12.97, lon: 77.57 },
        { seq: 2, lat: 12.97, lon: 77.57 },
      ]),
      null,
    );
    assert.equal(
      buildShapeLineStringEwkt([
        { seq: 3, lat: 12.9784, lon: 77.6408 },
        { seq: 1, lat: 12.9756, lon: 77.5713 },
        { seq: 2, lat: 12.9756, lon: 77.6066 },
        { seq: 2, lat: 12.9999, lon: 77.9999 }, // duplicate seq ignored (first wins)
      ]),
      'SRID=4326;LINESTRING(77.5713 12.9756, 77.6066 12.9756, 77.6408 12.9784)',
    );
  });

  it('leaves degenerate single-point shapes NULL during import while building valid multi-point shapes', async () => {
    const files = makeValidGtfsFiles().map((f) =>
      f.name === 'shapes.txt'
        ? {
            ...f,
            content: [
              'shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence,shape_dist_traveled',
              'SH1,12.9756,77.5713,1,0.0',
              'SH1,12.9784,77.6408,2,7.5',
              'SH_SINGLE,12.9756,77.5713,1,0.0',
              'SH_IDENTICAL,12.9756,77.5713,1,0.0',
              'SH_IDENTICAL,12.9756,77.5713,2,0.0',
            ].join('\n'),
          }
        : f,
    );
    const zipPath = writeFixtureZip('shapes-mixed.zip', files);
    const storage = new InMemoryGtfsStorage();

    const result = await importGtfsArchive({ provider: 'metro', filePath: zipPath, storage });
    assert.equal(result.outcome, 'staged');
    assert.equal(result.shapeGeometriesBuilt, 1);
    const id = result.importRecord!.id;
    assert.equal(
      storage.shapeGeometries.get(`${id}:SH1`),
      'SRID=4326;LINESTRING(77.5713 12.9756, 77.6408 12.9784)',
    );
    assert.equal(storage.shapeGeometries.get(`${id}:SH_SINGLE`), null);
    assert.equal(storage.shapeGeometries.get(`${id}:SH_IDENTICAL`), null);
  });
});

describe('GTFS validation & composite duplicate key checks', () => {
  it('validates a complete valid archive with optional files and >= 24h times', async () => {
    const zipPath = writeFixtureZip('valid-full.zip', makeValidGtfsFiles());
    const report = await validateGtfsArchive({ provider: 'metro', filePath: zipPath });

    assert.equal(report.validationStatus, 'passed_with_warnings');
    assert.equal(report.missingRequiredFiles.length, 0);
    assert.equal(report.missingOptionalFiles.length, 0);
    assert.equal(report.recordCounts.stopTimes, 5);
    assert.ok(report.warnings.some((w) => w.includes('>= 24:00:00')));
  });

  it('rejects duplicate (trip_id, stop_sequence) and (shape_id, shape_pt_sequence) explicitly and prevents overwriting', async () => {
    const files = makeValidGtfsFiles().map((f) => {
      if (f.name === 'shapes.txt') {
        return {
          ...f,
          content: [
            'shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence,shape_dist_traveled',
            'SH1,12.9756,77.5713,1,0.0',
            'SH1,12.9999,77.9999,1,9.9', // duplicate (SH1, 1)
            'SH1,12.9784,77.6408,2,7.5',
          ].join('\n'),
        };
      }
      if (f.name === 'stop_times.txt') {
        return {
          ...f,
          content: [
            'trip_id,arrival_time,departure_time,stop_id,stop_sequence',
            'T1,08:00:00,08:00:30,S1,1',
            'T1,08:55:00,08:55:30,S3,1', // duplicate (T1, 1)
            'T1,08:17:00,08:17:30,S3,2',
          ].join('\n'),
        };
      }
      return f;
    });
    const zipPath = writeFixtureZip('composite-dups.zip', files);

    const report = await validateGtfsArchive({ provider: 'metro', filePath: zipPath });
    assert.equal(report.rejectedCounts['shapes.txt'], 1);
    assert.equal(report.rejectedCounts['stop_times.txt'], 1);
    assert.ok(
      report.rejections.some(
        (r) =>
          r.fileName === 'shapes.txt' &&
          r.reasonCode === 'DUPLICATE_ID' &&
          r.recordKey === 'SH1:1',
      ),
    );
    assert.ok(
      report.rejections.some(
        (r) =>
          r.fileName === 'stop_times.txt' &&
          r.reasonCode === 'DUPLICATE_ID' &&
          r.recordKey === 'T1:1',
      ),
    );

    const storage = new InMemoryGtfsStorage();
    const outcome = await importGtfsArchive({ provider: 'metro', filePath: zipPath, storage });
    assert.equal(outcome.outcome, 'staged');

    // First valid row preserved (duplicate never overwrote it)
    const stopTimes = storage.rows.get('gtfs_stop_times') ?? [];
    assert.equal(stopTimes.length, 2);
    const t1s1 = stopTimes.find((r) => r.trip_id === 'T1' && r.stop_sequence === 1);
    assert.equal(t1s1?.stop_id, 'S1');
    assert.equal(t1s1?.arrival_time, '08:00:00');

    const shapePts = storage.rows.get('gtfs_shape_points') ?? [];
    assert.equal(shapePts.length, 2);
    const sh1p1 = shapePts.find((r) => r.shape_id === 'SH1' && r.shape_pt_sequence === 1);
    assert.equal(sh1p1?.shape_pt_lat, 12.9756);

    const shapes = storage.rows.get('gtfs_shapes') ?? [];
    assert.equal(shapes[0]?.point_count, 2);
  });

  it('fails when required files or both calendar files are missing and passes cleanly without optional files', async () => {
    const missingStopTimes = makeValidGtfsFiles().filter((f) => f.name !== 'stop_times.txt');
    const zip1 = writeFixtureZip('missing-stop-times.zip', missingStopTimes);
    assert.equal((await validateGtfsArchive({ provider: 'bmtc', filePath: zip1 })).validationStatus, 'failed');

    const missingCalendars = makeValidGtfsFiles().filter(
      (f) => f.name !== 'calendar.txt' && f.name !== 'calendar_dates.txt',
    );
    const zip2 = writeFixtureZip('missing-calendars.zip', missingCalendars);
    assert.equal((await validateGtfsArchive({ provider: 'bmtc', filePath: zip2 })).validationStatus, 'failed');

    const requiredOnly = makeValidGtfsFiles().filter((f) =>
      ['agency.txt', 'stops.txt', 'routes.txt', 'calendar.txt', 'trips.txt', 'stop_times.txt'].includes(
        f.name,
      ),
    );
    const zip3 = writeFixtureZip('required-only.zip', requiredOnly);
    const report3 = await validateGtfsArchive({ provider: 'bmtc', filePath: zip3 });
    assert.equal(report3.validationStatus, 'passed_with_warnings');
    assert.ok(report3.missingOptionalFiles.includes('shapes.txt'));
  });

  it('rejects duplicate IDs, invalid coordinates, missing stop/route refs, and invalid service dates', async () => {
    const zipPath = writeFixtureZip('dirty-data.zip', [
      {
        name: 'agency.txt',
        content: 'agency_id,agency_name,agency_timezone\nBMTC,BMTC Bus,Asia/Kolkata\n',
      },
      {
        name: 'stops.txt',
        content: [
          'stop_id,stop_name,stop_lat,stop_lon',
          'S1,Valid Stop,12.97,77.59',
          'S1,Duplicate Stop,12.98,77.60',
          'S2,Bad Lat,99.0,77.60',
          'S3,Bad Lon,12.98,200.0',
          'S4,Non Numeric,abc,77.60',
        ].join('\n'),
      },
      {
        name: 'routes.txt',
        content: 'route_id,agency_id,route_type\nR1,BMTC,3\nR1,BMTC,3\n',
      },
      {
        name: 'calendar.txt',
        content: [
          'service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date',
          'WD,1,1,1,1,1,0,0,20261201,20261231',
          'BAD1,1,1,1,1,1,0,0,20260230,20261231',
          'BAD2,1,1,1,1,1,0,0,20261231,20261201',
          'WD,1,1,1,1,1,0,0,20261201,20261231',
        ].join('\n'),
      },
      {
        name: 'trips.txt',
        content: 'route_id,service_id,trip_id\nR1,WD,T1\nR1,WD,T1\nMISSING_ROUTE,WD,T2\n',
      },
      {
        name: 'stop_times.txt',
        content: 'trip_id,arrival_time,departure_time,stop_id,stop_sequence\nT1,08:00:00,08:00:00,S1,1\nT1,08:05:00,08:05:00,MISSING_STOP,2\n',
      },
      {
        name: 'transfers.txt',
        content: 'from_stop_id,to_stop_id,transfer_type\nMISSING_STOP,S1,2\n',
      },
    ]);

    const report = await validateGtfsArchive({ provider: 'bmtc', filePath: zipPath });
    assert.equal(report.rejectedCounts['stops.txt'], 4);
    assert.equal(report.rejectedCounts['routes.txt'], 1);
    assert.equal(report.rejectedCounts['calendar.txt'], 3);
    assert.equal(report.rejectedCounts['trips.txt'], 2);
    assert.equal(report.rejectedCounts['stop_times.txt'], 1);
    assert.equal(report.rejectedCounts['transfers.txt'], 1);
  });
});

describe('GTFS staged importer, failure rollback, verification & recovery', () => {
  it('blocks unauthorized non-dry-run imports', async () => {
    const zipPath = writeFixtureZip('unauth.zip', makeValidGtfsFiles());
    const storage = new InMemoryGtfsStorage();
    storage.authorized = false;

    await assert.rejects(
      () => importGtfsArchive({ provider: 'metro', filePath: zipPath, storage }),
      /Unauthorized/,
    );
  });

  it('rolls back the staging record when opening the ZIP fails after createImportRecord', async () => {
    const zipPath = writeFixtureZip('vanish-before-stage.zip', makeValidGtfsFiles());
    const storage = new InMemoryGtfsStorage();
    storage.onAfterCreateImport = () => {
      // Simulate archive disappearing or failing to open right after staging row creation
      fs.unlinkSync(zipPath);
    };

    await assert.rejects(
      () => importGtfsArchive({ provider: 'metro', filePath: zipPath, storage }),
      /rolled back/,
    );

    assert.equal(storage.rollbackCalls.length, 1);
    const created = [...storage.imports.values()][0];
    assert.equal(created.status, 'rolled_back');
    assert.equal(created.isActive, false);
  });

  it('batches inserts, verifies row counts, stages without activating, and skips duplicate SHA-256 imports', async () => {
    const zipPath = writeFixtureZip('batch-idempotent.zip', makeValidGtfsFiles());
    const storage = new InMemoryGtfsStorage();

    const first = await importGtfsArchive({
      provider: 'metro',
      filePath: zipPath,
      storage,
      batchSize: 2,
    });
    assert.equal(first.outcome, 'staged');
    assert.equal(first.verification?.matches, true);
    assert.equal(first.verification?.criticalMismatch, false);
    assert.deepEqual(storage.batchSizes.get('gtfs_stop_times'), [2, 2, 1]);

    const second = await importGtfsArchive({
      provider: 'metro',
      filePath: zipPath,
      storage,
      batchSize: 2,
    });
    assert.equal(second.outcome, 'skipped_duplicate');
    assert.equal(second.importRecord?.id, first.importRecord?.id);
  });

  it('rolls back when post-staging row count verification detects a discrepancy', async () => {
    const v1Zip = writeFixtureZip('verify-v1.zip', makeValidGtfsFiles());
    const v2Files = makeValidGtfsFiles().map((f) =>
      f.name === 'feed_info.txt'
        ? { ...f, content: f.content.replace('2026.12', '2027.03') }
        : f,
    );
    const v2Zip = writeFixtureZip('verify-v2.zip', v2Files);
    const storage = new InMemoryGtfsStorage();

    const v1 = await importGtfsArchive({ provider: 'metro', filePath: v1Zip, storage });
    await activateStagedGtfsImport({ importId: v1.importRecord!.id, storage });

    // Simulate missing row in DB during post-staging count check for v2
    storage.overrideCounts = (importId, actual) =>
      importId === v1.importRecord!.id ? actual : { ...actual, stopTimes: actual.stopTimes - 1 };

    await assert.rejects(
      () => importGtfsArchive({ provider: 'metro', filePath: v2Zip, storage }),
      /row count verification failed/i,
    );

    const v2Rec = [...storage.imports.values()].find((r) => r.id !== v1.importRecord!.id);
    assert.equal(v2Rec?.status, 'rolled_back');
    assert.equal(storage.imports.get(v1.importRecord!.id)?.isActive, true);
  });

  it('blocks activation if actual DB counts diverge from recorded counts or critical tables are empty', async () => {
    const zipPath = writeFixtureZip('act-verify.zip', makeValidGtfsFiles());
    const storage = new InMemoryGtfsStorage();

    const v1 = await importGtfsArchive({ provider: 'metro', filePath: zipPath, storage });
    const id = v1.importRecord!.id;

    // Simulate database drift before activation
    storage.overrideCounts = (_id, actual) => ({ ...actual, stopTimes: 0 });

    await assert.rejects(
      () => activateStagedGtfsImport({ importId: id, storage }),
      /critical row count mismatch/i,
    );
    assert.equal(storage.imports.get(id)?.status, 'staged');
    assert.equal(storage.imports.get(id)?.isActive, false);

    // Pure compare helper sanity check
    const cmp = compareImportCounts(
      { ...emptyImportCounts(), stops: 3, stopTimes: 5 },
      { ...emptyImportCounts(), stops: 3, stopTimes: 4 },
    );
    assert.equal(cmp.matches, false);
    assert.equal(cmp.criticalMismatch, true);
  });

  it('lists only incomplete staging imports and strictly refuses cleanup on active or superseded datasets', async () => {
    const v1Zip = writeFixtureZip('rec-v1.zip', makeValidGtfsFiles());
    const v2Files = makeValidGtfsFiles().map((f) =>
      f.name === 'feed_info.txt'
        ? { ...f, content: f.content.replace('2026.12', '2027.04') }
        : f,
    );
    const v2Zip = writeFixtureZip('rec-v2.zip', v2Files);
    const storage = new InMemoryGtfsStorage();

    const v1 = await importGtfsArchive({ provider: 'metro', filePath: v1Zip, storage });
    await activateStagedGtfsImport({ importId: v1.importRecord!.id, storage });

    const v2 = await importGtfsArchive({ provider: 'metro', filePath: v2Zip, storage });
    await activateStagedGtfsImport({ importId: v2.importRecord!.id, storage });

    // Create an inactive incomplete staging record
    const stuck = await storage.createImportRecord({
      provider: 'bmtc',
      sourceUrl: GTFS_PROVIDER_METADATA.bmtc.sourceUrl,
      licenseName: 'ODbL-1.0',
      licenseUrl: GTFS_PROVIDER_METADATA.bmtc.licenseUrl,
      attribution: GTFS_PROVIDER_METADATA.bmtc.attribution,
      isCommunityMaintained: true,
      isOfficialLiveFeed: false,
      archiveFilename: 'stuck.zip',
      archiveSha256: 'a'.repeat(64),
      archiveSizeBytes: 100,
      feedVersion: null,
      feedStartDate: null,
      feedEndDate: null,
      feedTimezone: 'Asia/Kolkata',
      validationStatus: 'passed',
      recordCounts: emptyImportCounts(),
      rejectedCounts: {},
      validatedAt: new Date().toISOString(),
    });

    const incomplete = await listIncompleteGtfsImports({ storage });
    assert.deepEqual(
      incomplete.map((r) => r.id),
      [stuck.id],
    );

    // Refuse active and superseded
    await assert.rejects(
      () => cleanupIncompleteGtfsImport({ importId: v2.importRecord!.id, storage }),
      /active/i,
    );
    await assert.rejects(
      () => cleanupIncompleteGtfsImport({ importId: v1.importRecord!.id, storage }),
      /superseded/i,
    );

    // Allow cleaning up the inactive incomplete record
    const cleaned = await cleanupIncompleteGtfsImport({
      importId: stuck.id,
      reason: 'Operator recovery',
      storage,
    });
    assert.equal(cleaned.status, 'rolled_back');
    assert.equal(cleaned.previousStatus, 'staging');
    assert.equal(storage.imports.get(v2.importRecord!.id)?.isActive, true);
    assert.equal(storage.imports.get(v1.importRecord!.id)?.status, 'superseded');
  });

  it('rolls back staged records on mid-import failure without touching an existing active dataset', async () => {
    const v1Zip = writeFixtureZip('mid-v1.zip', makeValidGtfsFiles());
    const v2Files = makeValidGtfsFiles().map((f) =>
      f.name === 'feed_info.txt'
        ? { ...f, content: f.content.replace('2026.12', '2027.01') }
        : f,
    );
    const v2Zip = writeFixtureZip('mid-v2.zip', v2Files);
    const storage = new InMemoryGtfsStorage();

    const v1 = await importGtfsArchive({ provider: 'metro', filePath: v1Zip, storage });
    await activateStagedGtfsImport({ importId: v1.importRecord!.id, storage });

    storage.failOnTable = 'gtfs_stop_times';
    await assert.rejects(
      () => importGtfsArchive({ provider: 'metro', filePath: v2Zip, storage, batchSize: 2 }),
      /rolled back/,
    );

    const remainingStopTimes = storage.rows.get('gtfs_stop_times') ?? [];
    assert.equal(remainingStopTimes.length, 5);
    assert.ok(remainingStopTimes.every((r) => r.import_id === v1.importRecord!.id));
  });
});

describe('Migration 003 SQL static safety assertions', () => {
  it('contains no CREATE EXTENSION, checks gen_random_uuid() and PostGIS via pg_catalog, and guards superseded rollbacks', () => {
    const sqlPath = path.resolve(process.cwd(), 'database/migrations/003_gtfs_transit_data.sql');
    const sql = fs.readFileSync(sqlPath, 'utf8');
    // Strip SQL comments before checking DDL keywords
    const uncommented = sql.replace(/--.*$/gm, '');
    assert.doesNotMatch(uncommented, /\bCREATE\s+EXTENSION\b/i);
    assert.doesNotMatch(uncommented, /\bDROP\s+TABLE\b/i);
    assert.doesNotMatch(uncommented, /\bTRUNCATE\b/i);
    assert.match(sql, /proname\s*=\s*'gen_random_uuid'/);
    assert.doesNotMatch(uncommented, /to_regtype\s*\(\s*'geography'\s*\)/i);
    assert.match(uncommented, /FROM\s+pg_catalog\.pg_extension\s+AS\s+e/i);
    assert.match(uncommented, /WHERE\s+e\.extname\s*=\s*'postgis'/i);
    assert.match(uncommented, /v_postgis_schema\s+NOT\s+IN\s*\(\s*'public'\s*,\s*'extensions'\s*\)/i);
    assert.match(uncommented, /FROM\s+pg_catalog\.pg_type\s+AS\s+t/i);
    assert.match(uncommented, /t\.typname\s*=\s*'geography'/i);
    assert.match(uncommented, /n\.nspname\s*=\s*v_postgis_schema/i);
    assert.match(uncommented, /pg_catalog\.set_config\(\s*'search_path'/i);
    assert.match(sql, /build_gtfs_shape_geometries/);
    assert.match(sql, /get_gtfs_import_counts/);
    assert.match(sql, /Refusing to roll back superseded GTFS import/);
  });

  it('matches Migration 002 PostGIS search_path, avoids guessed geography prefixes, and serializes activate_gtfs_import per provider', () => {
    const sqlPath = path.resolve(process.cwd(), 'database/migrations/003_gtfs_transit_data.sql');
    const sql = fs.readFileSync(sqlPath, 'utf8');
    const uncommented = sql.replace(/--.*$/gm, '');

    // Must not hardcode either public.geography or extensions.geography since Migration 001 omits WITH SCHEMA
    assert.doesNotMatch(uncommented, /\b(?:public|extensions)\.geography\b/i);
    // All 3 PostGIS GEOGRAPHY columns must remain declared
    assert.match(uncommented, /location\s+GEOGRAPHY\(POINT,\s*4326\)\s+NOT\s+NULL/i);
    assert.match(uncommented, /shape_geometry\s+GEOGRAPHY\(LINESTRING,\s*4326\)/i);
    const pointCols = uncommented.match(/\blocation\s+GEOGRAPHY\(POINT,\s*4326\)\s+NOT\s+NULL/gi) ?? [];
    assert.equal(pointCols.length, 2, 'Expected gtfs_stops.location and gtfs_shape_points.location GEOGRAPHY columns');

    const shapeFnMatch = sql.match(
      /CREATE OR REPLACE FUNCTION public\.build_gtfs_shape_geometries[\s\S]*?END;\s*\$\$;/i,
    );
    assert.ok(shapeFnMatch, 'build_gtfs_shape_geometries body not found');
    assert.match(shapeFnMatch[0], /SET search_path = public, extensions\b/i);
    assert.match(shapeFnMatch[0], /\bST_MakeLine\s*\(/i);
    assert.match(shapeFnMatch[0], /\bST_NPoints\s*\(/i);
    assert.match(shapeFnMatch[0], /\bST_IsValid\s*\(/i);
    assert.match(shapeFnMatch[0], /\bST_Length\s*\(/i);

    const activateFnMatch = sql.match(
      /CREATE OR REPLACE FUNCTION public\.activate_gtfs_import[\s\S]*?END;\s*\$\$;/i,
    );
    assert.ok(activateFnMatch, 'activate_gtfs_import body not found');
    const activateBody = activateFnMatch[0];
    const lockIdx = activateBody.indexOf(
      "pg_advisory_xact_lock(hashtext('routewise_gtfs_activate'), hashtext(v_provider))",
    );
    const forUpdateIdx = activateBody.indexOf('FOR UPDATE');
    assert.ok(lockIdx > 0, 'Expected provider-scoped pg_advisory_xact_lock in activate_gtfs_import');
    assert.ok(forUpdateIdx > lockIdx, 'Advisory lock must be acquired before FOR UPDATE row lock');
    assert.match(activateBody, /IF v_target\.provider <> v_provider THEN/);
    assert.match(sql, /CREATE UNIQUE INDEX IF NOT EXISTS uq_gtfs_imports_one_active_per_provider/);
  });

  it('qualifies all column references in activate_gtfs_import to avoid ambiguous import_id against RETURNS TABLE variables', () => {
    const sqlPath = path.resolve(process.cwd(), 'database/migrations/003_gtfs_transit_data.sql');
    const sql = fs.readFileSync(sqlPath, 'utf8');

    const activateFnMatch = sql.match(
      /CREATE OR REPLACE FUNCTION public\.activate_gtfs_import[\s\S]*?END;\s*\$\$;/i,
    );
    assert.ok(activateFnMatch, 'activate_gtfs_import body not found');

    const fullFn = activateFnMatch[0];
    // Split at BEGIN so we inspect only the executable PL/pgSQL body (not RETURNS TABLE header)
    const beginIdx = fullFn.indexOf('\nBEGIN\n');
    assert.ok(beginIdx > 0, 'Expected BEGIN block in activate_gtfs_import');
    const body = fullFn.slice(beginIdx).replace(/--.*$/gm, '');

    // Must explicitly alias every core-table EXISTS check
    assert.match(body, /FROM\s+public\.gtfs_agencies\s+AS\s+ga\s+WHERE\s+ga\.import_id\s*=\s*p_import_id/i);
    assert.match(body, /FROM\s+public\.gtfs_stops\s+AS\s+gs\s+WHERE\s+gs\.import_id\s*=\s*p_import_id/i);
    assert.match(body, /FROM\s+public\.gtfs_routes\s+AS\s+gr\s+WHERE\s+gr\.import_id\s*=\s*p_import_id/i);
    assert.match(body, /FROM\s+public\.gtfs_trips\s+AS\s+gt\s+WHERE\s+gt\.import_id\s*=\s*p_import_id/i);
    assert.match(body, /FROM\s+public\.gtfs_stop_times\s+AS\s+gst\s+WHERE\s+gst\.import_id\s*=\s*p_import_id/i);

    // Must also alias gtfs_imports in SELECT ... FOR UPDATE and UPDATE ... WHERE clauses
    assert.match(body, /SELECT\s+gi\.\*\s+INTO\s+v_target\s+FROM\s+public\.gtfs_imports\s+AS\s+gi\s+WHERE\s+gi\.id\s*=\s*p_import_id\s+FOR\s+UPDATE/i);
    assert.match(body, /UPDATE\s+public\.gtfs_imports\s+AS\s+gi[\s\S]*?WHERE\s+gi\.id\s*=\s*v_prev_id/i);
    assert.match(body, /UPDATE\s+public\.gtfs_imports\s+AS\s+gi[\s\S]*?WHERE\s+gi\.id\s*=\s*v_target\.id/i);

    // No unqualified `import_id` (not preceded by `.` or `p_`) may appear anywhere in the body
    const unqualifiedImportIds = body.match(/(?<![.\w])import_id\b/gi) ?? [];
    assert.deepEqual(
      unqualifiedImportIds,
      [],
      `Found unqualified import_id reference(s) in activate_gtfs_import body: ${unqualifiedImportIds.join(', ')}`,
    );

    // No unqualified `id`, `provider`, `status`, or `activated_at` in WHERE clauses
    const whereClauses = body.match(/\bWHERE\b[\s\S]*?(?=\bFOR\s+UPDATE\b|\bAND\b|;|\))/gi) ?? [];
    for (const clause of whereClauses) {
      assert.doesNotMatch(
        clause,
        /(?<![.\w])(?:import_id|provider|status|activated_at|previous_active_import_id|id)\b/i,
        `Found unqualified column reference in WHERE clause: ${clause}`,
      );
    }

    // Preserve signature, SECURITY INVOKER, and service_role-only permissions
    assert.match(fullFn, /CREATE OR REPLACE FUNCTION public\.activate_gtfs_import\(p_import_id UUID\)/i);
    assert.match(fullFn, /SECURITY INVOKER/i);
    assert.match(sql, /REVOKE ALL ON FUNCTION public\.activate_gtfs_import\(UUID\) FROM PUBLIC, anon, authenticated;/i);
    assert.match(sql, /GRANT EXECUTE ON FUNCTION public\.activate_gtfs_import\(UUID\) TO service_role;/i);
  });

  it('enables RLS, grants least-privilege service_role access on all 15 tables and 4 RPCs, and rolls back in FK order', () => {
    const sqlPath = path.resolve(process.cwd(), 'database/migrations/003_gtfs_transit_data.sql');
    const sql = fs.readFileSync(sqlPath, 'utf8');

    const expectedTables = [
      'gtfs_imports',
      'gtfs_import_rejections',
      'gtfs_feed_info',
      'gtfs_agencies',
      'gtfs_stops',
      'gtfs_routes',
      'gtfs_calendar',
      'gtfs_calendar_dates',
      'gtfs_shapes',
      'gtfs_shape_points',
      'gtfs_trips',
      'gtfs_stop_times',
      'gtfs_transfers',
      'gtfs_fare_attributes',
      'gtfs_fare_rules',
    ];

    const grantMatch = sql.match(
      /GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE([\s\S]*?)TO service_role;/i,
    );
    const revokeMatch = sql.match(
      /REVOKE ALL ON TABLE([\s\S]*?)FROM PUBLIC, anon, authenticated;/i,
    );
    assert.ok(grantMatch, 'service_role table GRANT block missing');
    assert.ok(revokeMatch, 'PUBLIC/anon/authenticated table REVOKE block missing');

    for (const tbl of expectedTables) {
      assert.match(sql, new RegExp(`ALTER TABLE public\\.${tbl} ENABLE ROW LEVEL SECURITY;`, 'i'));
      assert.ok(revokeMatch[1].includes(`public.${tbl}`), `Missing REVOKE for ${tbl}`);
      assert.ok(grantMatch[1].includes(`public.${tbl}`), `Missing GRANT for ${tbl}`);
    }

    const expectedRpcs = [
      'public\\.build_gtfs_shape_geometries\\(UUID\\)',
      'public\\.get_gtfs_import_counts\\(UUID\\)',
      'public\\.activate_gtfs_import\\(UUID\\)',
      'public\\.rollback_gtfs_import\\(UUID, TEXT\\)',
    ];
    for (const rpc of expectedRpcs) {
      assert.match(sql, new RegExp(`REVOKE ALL ON FUNCTION ${rpc} FROM PUBLIC, anon, authenticated;`, 'i'));
      assert.match(sql, new RegExp(`GRANT EXECUTE ON FUNCTION ${rpc} TO service_role;`, 'i'));
    }

    const rollbackMatch = sql.match(
      /CREATE OR REPLACE FUNCTION public\.rollback_gtfs_import[\s\S]*?END;\s*\$\$;/i,
    );
    assert.ok(rollbackMatch, 'rollback_gtfs_import body not found');
    const delOrder = (table: string) =>
      rollbackMatch[0].indexOf(`DELETE FROM public.${table} WHERE import_id = p_import_id;`);

    const orderedPairs: Array<[string, string]> = [
      ['gtfs_stop_times', 'gtfs_trips'],
      ['gtfs_stop_times', 'gtfs_stops'],
      ['gtfs_transfers', 'gtfs_stops'],
      ['gtfs_fare_rules', 'gtfs_fare_attributes'],
      ['gtfs_fare_rules', 'gtfs_routes'],
      ['gtfs_fare_attributes', 'gtfs_agencies'],
      ['gtfs_trips', 'gtfs_routes'],
      ['gtfs_trips', 'gtfs_shapes'],
      ['gtfs_shape_points', 'gtfs_shapes'],
      ['gtfs_routes', 'gtfs_agencies'],
    ];
    for (const [child, parent] of orderedPairs) {
      assert.ok(delOrder(child) > 0, `Missing DELETE for ${child}`);
      assert.ok(delOrder(parent) > 0, `Missing DELETE for ${parent}`);
      assert.ok(
        delOrder(child) < delOrder(parent),
        `Rollback FK order violation: ${child} must be deleted before ${parent}`,
      );
    }
  });
});

describe('Bounded-memory disk-backed duplicate detection & performance safeguards', () => {
  it('tracks composite (entity_id, seq) duplicates across transaction boundaries and deletes temp SQLite files on close', () => {
    const tracker = new DiskBackedCompositeKeyTracker('unit-tx-test', {
      cacheLimitMb: 2,
      commitInterval: 100,
    });
    const dbPath = tracker.dbPath;
    assert.equal(fs.existsSync(dbPath), true);

    for (let i = 0; i < 250; i += 1) {
      assert.equal(tracker.markSeen('SH1', i), true);
    }
    // Duplicates across committed and uncommitted transactions must be rejected
    assert.equal(tracker.markSeen('SH1', 0), false);
    assert.equal(tracker.markSeen('SH1', 99), false);
    assert.equal(tracker.markSeen('SH1', 100), false);
    assert.equal(tracker.markSeen('SH1', 249), false);
    // Same sequence on a different shape_id is allowed
    assert.equal(tracker.markSeen('SH2', 0), true);

    const openStats = tracker.getStats();
    assert.equal(openStats.uniqueCount, 251);
    assert.equal(openStats.duplicateCount, 4);
    assert.ok(openStats.diskBytes > 0);
    assert.equal(openStats.cacheLimitMb, 2);

    const closedStats = tracker.close();
    assert.equal(closedStats.closed, true);
    assert.equal(fs.existsSync(dbPath), false);
    assert.equal(fs.existsSync(path.dirname(dbPath)), false);

    // close() is idempotent; markSeen() fails loudly after close()
    assert.equal(tracker.close().closed, true);
    assert.throws(() => tracker.markSeen('SH3', 1), /already closed/);
  });

  it('handles 50,000 composite shape keys cleanly via disk-backed SQLite and removes scratch file', () => {
    const tracker = new DiskBackedCompositeKeyTracker('scale-50k', {
      cacheLimitMb: 4,
      commitInterval: 10_000,
    });
    const dbPath = tracker.dbPath;
    try {
      for (let s = 0; s < 50; s += 1) {
        const shapeId = `BMTC_SH_${s}`;
        for (let seq = 0; seq < 1000; seq += 1) {
          assert.equal(tracker.markSeen(shapeId, seq), true);
        }
      }
      assert.equal(tracker.markSeen('BMTC_SH_0', 0), false);
      assert.equal(tracker.markSeen('BMTC_SH_49', 999), false);
      assert.equal(tracker.getStats().uniqueCount, 50_000);
      assert.equal(tracker.getStats().duplicateCount, 2);
    } finally {
      tracker.close();
    }
    assert.equal(fs.existsSync(dbPath), false);
  });

  it('releases shape dedup tracker strictly before stop_times opens and cleans up temp files on failure', async () => {
    const zipPath = writeFixtureZip('tracker-lifecycle.zip', makeValidGtfsFiles());
    const events: CompositeKeyTrackerLifecycleEvent[] = [];
    const storage = new InMemoryGtfsStorage();

    const outcome = await importGtfsArchive({
      provider: 'metro',
      filePath: zipPath,
      storage,
      onDedupTrackerEvent: (e) => events.push(e),
    });
    assert.equal(outcome.outcome, 'staged');

    const labels = events.map((e) => `${e.label}:${e.action}`);
    assert.deepEqual(labels, [
      'validate-shapes:open',
      'validate-shapes:close',
      'validate-stop-times:open',
      'validate-stop-times:close',
      'stage-shapes:open',
      'stage-shapes:close',
      'stage-stop-times:open',
      'stage-stop-times:close',
    ]);
    for (const ev of events) {
      assert.equal(fs.existsSync(ev.dbPath), false, `Expected temp file deleted: ${ev.dbPath}`);
    }

    // Verify cleanup also happens on mid-import failure
    const failZip = writeFixtureZip(
      'tracker-fail-cleanup.zip',
      makeValidGtfsFiles().map((f) =>
        f.name === 'feed_info.txt' ? { ...f, content: f.content.replace('2026.12', '2027.09') } : f,
      ),
    );
    const failEvents: CompositeKeyTrackerLifecycleEvent[] = [];
    storage.failOnTable = 'gtfs_stop_times';
    await assert.rejects(
      () =>
        importGtfsArchive({
          provider: 'metro',
          filePath: failZip,
          storage,
          onDedupTrackerEvent: (e) => failEvents.push(e),
        }),
      /rolled back/,
    );
    const opened = failEvents.filter((e) => e.action === 'open').length;
    const closed = failEvents.filter((e) => e.action === 'close').length;
    assert.equal(opened, closed);
    for (const ev of failEvents) {
      assert.equal(fs.existsSync(ev.dbPath), false);
    }
  });

  it('stages interleaved shapes.txt in a single pass with FK-safe header ordering and finalized point_count', async () => {
    const files = makeValidGtfsFiles().map((f) =>
      f.name === 'shapes.txt'
        ? {
            ...f,
            content: [
              'shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence,shape_dist_traveled',
              'SH1,12.9756,77.5713,1,0.0',
              'SH2,12.9700,77.5800,1,0.0',
              'SH1,12.9756,77.6066,2,3.8',
              'SH1,12.9999,77.9999,2,99.9', // duplicate ignored
              'SH2,12.9800,77.5900,2,2.1',
              'SH1,12.9784,77.6408,3,7.5',
            ].join('\n'),
          }
        : f,
    );
    const zipPath = writeFixtureZip('interleaved-shapes.zip', files);
    const storage = new InMemoryGtfsStorage();

    // batchSize: 1 forces immediate flushes to stress parent-before-child FK ordering
    const outcome = await importGtfsArchive({
      provider: 'metro',
      filePath: zipPath,
      storage,
      batchSize: 1,
    });
    assert.equal(outcome.outcome, 'staged');
    assert.equal(outcome.verification?.matches, true);

    const shapes = storage.rows.get('gtfs_shapes') ?? [];
    assert.equal(shapes.length, 2);
    const sh1 = shapes.find((s) => s.shape_id === 'SH1');
    const sh2 = shapes.find((s) => s.shape_id === 'SH2');
    assert.equal(sh1?.point_count, 3);
    assert.equal(sh1?.total_distance_traveled, 7.5);
    assert.equal(sh2?.point_count, 2);
    assert.equal(sh2?.total_distance_traveled, 2.1);

    const pts = storage.rows.get('gtfs_shape_points') ?? [];
    assert.equal(pts.length, 5);
  });

  it('measures exact UTF-8 JSON bytes for quotes, backslashes, control chars, Unicode, and nested values', () => {
    const complexRow = {
      'quote"key\\slash': 'He said "hello" \\ world',
      multiline: 'line1\nline2\r\nline3\tend',
      control: '\u0000\u0008\u000c\u001b\u001f',
      kannada: 'ಬೆಂಗಳೂರು ಮೆಟ್ರೋ 🚇🚌',
      emptyVal: null,
      omittedVal: undefined,
      nested: {
        tags: ['purple', 'metro', { note: '"quoted"\n\\path' }],
        active: true,
        count: 42,
      },
    };
    const expectedExact = Buffer.byteLength(JSON.stringify(complexRow), 'utf8');
    assert.equal(estimateRowJsonBytes(complexRow), expectedExact);

    // Every emitted chunk's actual JSON array byte length must stay <= budget
    const trickyRows = Array.from({ length: 8 }, (_, idx) => ({
      id: idx,
      text: '"\\\n\u0000ಬೆ'.repeat(12),
    }));
    const budget = 300;
    const chunks = splitRowsByPayloadBudget(trickyRows, budget, { table: 'gtfs_stops' });
    assert.ok(chunks.length >= 2);
    assert.equal(chunks.reduce((sum, c) => sum + c.length, 0), trickyRows.length);
    for (const chunk of chunks) {
      const actualBytes = Buffer.byteLength(JSON.stringify(chunk), 'utf8');
      assert.ok(actualBytes <= budget, `Chunk exceeded budget: ${actualBytes} > ${budget}`);
    }
  });

  it('rejects oversized single rows (including rows.length === 1) with table/row context and enforces invalid-limit errors', async () => {
    const sampleRows = Array.from({ length: 10 }, (_, idx) => ({
      stop_id: `S${idx}`,
      stop_name: 'Majestic '.repeat(30),
    }));
    const singleBytes = estimateRowJsonBytes(sampleRows[0]);
    assert.ok(singleBytes > 250);

    const chunks = splitRowsByPayloadBudget(sampleRows, 1024);
    assert.ok(chunks.length >= 3);
    assert.equal(chunks.reduce((sum, c) => sum + c.length, 0), 10);

    // Single row exceeding budget MUST throw (both standalone and in multi-row input)
    const hugeRow = { stop_id: 'HUGE', stop_name: 'X'.repeat(5000) };
    assert.throws(
      () => splitRowsByPayloadBudget([hugeRow], 1024, { table: 'gtfs_stops' }),
      (err: unknown) =>
        err instanceof GtfsPayloadBudgetExceededError &&
        err.table === 'gtfs_stops' &&
        err.rowIndex === 0 &&
        err.maxBytes === 1024 &&
        err.rowBytes === Buffer.byteLength(JSON.stringify([hugeRow]), 'utf8'),
    );
    assert.throws(
      () => splitRowsByPayloadBudget([sampleRows[0], hugeRow], 1024, { table: 'gtfs_stops' }),
      (err: unknown) =>
        err instanceof GtfsPayloadBudgetExceededError &&
        err.table === 'gtfs_stops' &&
        err.rowIndex === 1,
    );

    // Invalid limits must throw RangeError
    assert.throws(() => splitRowsByPayloadBudget([], 0), RangeError);
    assert.throws(() => splitRowsByPayloadBudget([], -10), RangeError);
    assert.throws(() => splitRowsByPayloadBudget([], Number.NaN), RangeError);

    // Verify importer DualBoundBatchBuffer splits gtfs_stop_times by maxBatchBytes
    const zipPath = writeFixtureZip('byte-budget.zip', makeValidGtfsFiles());
    const storage = new InMemoryGtfsStorage();
    const outcome = await importGtfsArchive({
      provider: 'metro',
      filePath: zipPath,
      storage,
      batchSize: 2000,
      maxBatchBytes: 1024,
    });
    assert.equal(outcome.outcome, 'staged');
    const stopTimeBatches = storage.batchSizes.get('gtfs_stop_times') ?? [];
    assert.ok(stopTimeBatches.length > 1, `Expected byte-cap split, got batches: ${JSON.stringify(stopTimeBatches)}`);
    assert.equal(stopTimeBatches.reduce((sum, n) => sum + n, 0), 5);

    // Verify importer DualBoundBatchBuffer rejects an oversized single row and rolls back cleanly
    const rollbackZip = writeFixtureZip(
      'byte-budget-rollback.zip',
      makeValidGtfsFiles().map((f) =>
        f.name === 'feed_info.txt' ? { ...f, content: f.content.replace('2026.12', '2028.01') } : f,
      ),
    );
    const rollbackStorage = new InMemoryGtfsStorage();
    await assert.rejects(
      () =>
        importGtfsArchive({
          provider: 'metro',
          filePath: rollbackZip,
          storage: rollbackStorage,
          batchSize: 500,
          maxBatchBytes: 120,
        }),
      /payload budget exceeded.*rolled back|rolled back.*payload budget exceeded/i,
    );
    assert.equal(rollbackStorage.rollbackCalls.length, 1);
  });

  it('enforces exact byte boundaries around the 512 KB DEFAULT_MAX_BATCH_BYTES limit', () => {
    const LIMIT = DEFAULT_MAX_BATCH_BYTES; // 524,288 bytes
    assert.equal(LIMIT, 512 * 1024);

    // Construct a single row whose serialized JSON array `[row]` equals exactly 512 KB
    const baseRow = { p: '' };
    const overhead = Buffer.byteLength(JSON.stringify([baseRow]), 'utf8');
    const exactSingle = { p: 'a'.repeat(LIMIT - overhead) };
    assert.equal(Buffer.byteLength(JSON.stringify([exactSingle]), 'utf8'), LIMIT);
    assert.equal(splitRowsByPayloadBudget([exactSingle], LIMIT).length, 1);

    // One byte over 512 KB MUST throw
    const overSingle = { p: 'a'.repeat(LIMIT - overhead + 1) };
    assert.equal(Buffer.byteLength(JSON.stringify([overSingle]), 'utf8'), LIMIT + 1);
    assert.throws(
      () => splitRowsByPayloadBudget([overSingle], LIMIT, { table: 'gtfs_stop_times' }),
      (err: unknown) =>
        err instanceof GtfsPayloadBudgetExceededError &&
        err.rowBytes === LIMIT + 1 &&
        err.maxBytes === LIMIT &&
        err.table === 'gtfs_stop_times',
    );

    // Two rows totaling EXACTLY 512 KB including `[`, `,`, and `]` stay in 1 chunk
    const halfOverhead = Buffer.byteLength(JSON.stringify([{ p: '' }, { p: '' }]), 'utf8');
    const availableForBoth = LIMIT - halfOverhead;
    const lenA = Math.floor(availableForBoth / 2);
    const lenB = availableForBoth - lenA;
    const rA = { p: 'x'.repeat(lenA) };
    const rB = { p: 'y'.repeat(lenB) };
    assert.equal(Buffer.byteLength(JSON.stringify([rA, rB]), 'utf8'), LIMIT);
    const fitChunks = splitRowsByPayloadBudget([rA, rB], LIMIT);
    assert.equal(fitChunks.length, 1);
    assert.equal(fitChunks[0].length, 2);

    // Adding exactly 1 byte (so comma separator pushes total to 512 KB + 1) splits into 2 chunks
    const rBPlus1 = { p: 'y'.repeat(lenB + 1) };
    assert.equal(Buffer.byteLength(JSON.stringify([rA, rBPlus1]), 'utf8'), LIMIT + 1);
    const splitChunks = splitRowsByPayloadBudget([rA, rBPlus1], LIMIT);
    assert.equal(splitChunks.length, 2);
    assert.equal(splitChunks[0].length, 1);
    assert.equal(splitChunks[1].length, 1);
  });
});
