import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { describe, it } from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  computeMultimodalJourneys,
  parseDepartureInput,
} from '../src/algorithms/journeyPlanner.js';
import { createApp } from '../src/app.js';
import { MetroTtlCache } from '../src/integrations/metro/metro.cache.js';
import {
  isValidIsoDateString,
  MetroService,
  parseTimeInputToSeconds,
} from '../src/integrations/metro/metro.service.js';
import type { ResolvedSupabaseConfig } from '../src/config/env.js';

const ACTIVE_IMPORT_ID = '2e443428-a97b-4adc-abb5-31bfcb6feb42';
const NEXT_IMPORT_ID = '9a111111-2222-3333-4444-555555555555';

const CONFIGURED_ENV: ResolvedSupabaseConfig = {
  url: 'https://example-project.supabase.co',
  key: 'sb_secret_test_value_should_never_leak',
  keySource: 'secret_key',
  configured: true,
};

const UNCONFIGURED_ENV: ResolvedSupabaseConfig = {
  url: '',
  key: '',
  keySource: 'none',
  configured: false,
};

function makeMetadataRow(importId = ACTIVE_IMPORT_ID) {
  return {
    import_id: importId,
    provider: 'metro',
    feed_version: 'bmtc-metro-test-2026-01',
    feed_start_date: '2026-01-01',
    feed_end_date: '2027-12-31',
    feed_timezone: 'Asia/Kolkata',
    source_url: 'https://example.org/metro-gtfs.zip',
    license_name: 'CC-BY-4.0',
    license_url: 'https://creativecommons.org/licenses/by/4.0/',
    attribution: 'Community-maintained Namma Metro GTFS',
    is_community_maintained: true,
    is_official_live_feed: false,
    record_counts: {
      stops: 505,
      routes: 4,
      trips: 4168,
      stop_times: 94510,
      shapes: 21,
      shape_points: 4641,
    },
    activated_at: '2026-12-20T08:00:00Z',
  };
}

interface RpcCall {
  fn: string;
  params: Record<string, unknown>;
}

function createMockClient(
  handler: (
    fn: string,
    params: Record<string, unknown>,
  ) => Promise<{ data: unknown; error: unknown }>,
): { client: SupabaseClient; calls: RpcCall[] } {
  const calls: RpcCall[] = [];
  const client = {
    rpc: async (fn: string, params: Record<string, unknown> = {}) => {
      calls.push({ fn, params });
      return handler(fn, params);
    },
  } as unknown as SupabaseClient;
  return { client, calls };
}

function createMetroFixture(
  handler: (
    fn: string,
    params: Record<string, unknown>,
  ) => Promise<{ data: unknown; error: unknown }>,
  options: { nowIso?: string; timeoutMs?: number } = {},
) {
  const mock = createMockClient(handler);
  let currentNow = new Date(options.nowIso ?? '2026-12-25T03:30:00Z'); // 09:00:00 IST
  const cache = new MetroTtlCache(100);
  const service = new MetroService({
    getClient: () => mock.client,
    getConfig: () => CONFIGURED_ENV,
    now: () => currentNow,
    cache,
    timeoutMs: options.timeoutMs ?? 2000,
  });
  return {
    service,
    calls: mock.calls,
    setNow: (iso: string) => {
      currentNow = new Date(iso);
    },
    cache,
  };
}

async function withTestServer(
  run: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const prevUrl = process.env.SUPABASE_URL;
  const prevSecret = process.env.SUPABASE_SECRET_KEY;
  const prevLegacy = process.env.SUPABASE_SERVICE_ROLE_KEY;

  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SECRET_KEY;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;

  const app = createApp({ attachNotFound: true });
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });

  try {
    const address = server.address() as AddressInfo;
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
    if (prevUrl !== undefined) process.env.SUPABASE_URL = prevUrl;
    if (prevSecret !== undefined) process.env.SUPABASE_SECRET_KEY = prevSecret;
    if (prevLegacy !== undefined) process.env.SUPABASE_SERVICE_ROLE_KEY = prevLegacy;
  }
}

describe('MetroService configuration & helpers', () => {
  it('reports configured state accurately', () => {
    const configured = new MetroService({ getConfig: () => CONFIGURED_ENV });
    const unconfigured = new MetroService({ getConfig: () => UNCONFIGURED_ENV });
    const badUrl = new MetroService({
      getConfig: () => ({ ...CONFIGURED_ENV, url: 'not-a-url' }),
    });

    assert.equal(configured.isConfigured(), true);
    assert.equal(unconfigured.isConfigured(), false);
    assert.equal(badUrl.isConfigured(), false);
  });

  it('validates ISO dates and parses GTFS times including >= 24:00:00', () => {
    assert.equal(isValidIsoDateString('2026-12-25'), true);
    assert.equal(isValidIsoDateString('2026-02-29'), false);
    assert.equal(isValidIsoDateString('2026-13-01'), false);
    assert.equal(isValidIsoDateString('25-12-2026'), false);

    assert.equal(parseTimeInputToSeconds('09:30'), 34200);
    assert.equal(parseTimeInputToSeconds('09:30:15'), 34215);
    assert.equal(parseTimeInputToSeconds('24:15:00'), 87300);
    assert.equal(parseTimeInputToSeconds('25:60:00'), null);
    assert.equal(parseTimeInputToSeconds('bad'), null);
  });
});

describe('MetroService GTFS data access & caching', () => {
  it('caches active metadata and auto-flushes cache when active import_id changes', async () => {
    let activeImport = ACTIVE_IMPORT_ID;
    const fx = createMetroFixture(async (fn) => {
      if (fn === 'get_active_metro_gtfs_metadata') {
        return { data: [makeMetadataRow(activeImport)], error: null };
      }
      if (fn === 'get_metro_gtfs_lines') {
        return {
          data: [
            {
              route_id: 'R-PUR',
              code: 'Purple',
              name: 'Purple Line',
              long_name: 'Whitefield - Challaghatta',
              description: null,
              route_type: 1,
              color_hex: '#7C2AE8',
              text_color_hex: '#FFFFFF',
              trip_count: 1800,
              stop_count: 37,
            },
          ],
          error: null,
        };
      }
      return { data: [], error: null };
    });

    const firstLines = await fx.service.listLines();
    assert.equal(firstLines.freshness, 'scheduled');
    assert.equal(firstLines.cached, false);
    assert.equal(firstLines.importId, ACTIVE_IMPORT_ID);
    assert.equal(firstLines.data.length, 1);

    const secondLines = await fx.service.listLines();
    assert.equal(secondLines.cached, true);
    assert.equal(fx.calls.filter((c) => c.fn === 'get_metro_gtfs_lines').length, 1);

    // Advance past metadata TTL (60s) and switch active import ID
    activeImport = NEXT_IMPORT_ID;
    fx.setNow('2026-12-25T03:32:00Z');

    const refreshed = await fx.service.listLines();
    assert.equal(refreshed.cached, false);
    assert.equal(refreshed.importId, NEXT_IMPORT_ID);
    assert.equal(fx.calls.filter((c) => c.fn === 'get_metro_gtfs_lines').length, 2);
  });

  it('loads lines with real GeoJSON shapes and ignores malformed geometry rows', async () => {
    const fx = createMetroFixture(async (fn) => {
      if (fn === 'get_active_metro_gtfs_metadata') {
        return { data: [makeMetadataRow()], error: null };
      }
      if (fn === 'get_metro_gtfs_lines') {
        return {
          data: [
            {
              route_id: 'R-GRN',
              code: 'Green',
              name: 'Green Line',
              long_name: 'Madavara - Silk Institute',
              description: null,
              route_type: 1,
              color_hex: '#16A34A',
              text_color_hex: '#FFFFFF',
              trip_count: 1500,
              stop_count: 32,
            },
          ],
          error: null,
        };
      }
      if (fn === 'get_metro_gtfs_route_shapes') {
        return {
          data: [
            {
              route_id: 'R-GRN',
              line_code: 'Green',
              route_name: 'Green Line',
              color_hex: '#16A34A',
              shape_id: 'SHP-GRN-0',
              direction_id: 0,
              headsign: 'Silk Institute',
              point_count: 250,
              total_distance_meters: 33400,
              geojson: {
                type: 'LineString',
                coordinates: [
                  [77.52, 13.02],
                  [77.57, 12.97],
                  [77.53, 12.86],
                ],
              },
            },
            {
              route_id: 'R-GRN',
              line_code: 'Green',
              route_name: 'Green Line',
              color_hex: '#16A34A',
              shape_id: 'SHP-BAD',
              direction_id: 1,
              headsign: 'Bad',
              point_count: 1,
              total_distance_meters: 0,
              geojson: { type: 'Point', coordinates: [77.57, 12.97] },
            },
          ],
          error: null,
        };
      }
      return { data: [], error: null };
    });

    const res = await fx.service.listLines({ includeShapes: true });
    assert.equal(res.freshness, 'scheduled');
    assert.equal(res.data[0]?.shapes?.length, 1);
    assert.equal(res.data[0]?.shapes?.[0]?.shapeId, 'SHP-GRN-0');
    assert.equal(res.data[0]?.shapes?.[0]?.geometry.coordinates.length, 3);
  });

  it('searches stations with line filter, clamped limits, and caching', async () => {
    const fx = createMetroFixture(async (fn, params) => {
      if (fn === 'get_active_metro_gtfs_metadata') {
        return { data: [makeMetadataRow()], error: null };
      }
      if (fn === 'get_metro_gtfs_stations') {
        assert.equal(params.p_line_code, 'Purple');
        assert.equal(params.p_search, 'Majestic');
        assert.equal(params.p_limit, 600);
        assert.equal(params.p_include_nodes, false);
        return {
          data: [
            {
              stop_id: 'STN-MAJ',
              stop_code: 'MAJ',
              stop_name: 'Nadaprabhu Kempegowda Station, Majestic',
              parent_station: null,
              location_type: 1,
              platform_code: null,
              wheelchair_boarding: 1,
              lat: 12.9756,
              lng: 77.5728,
              line_codes: ['Purple', 'Green'],
              route_ids: ['R-PUR', 'R-GRN'],
              is_interchange: true,
            },
          ],
          error: null,
        };
      }
      return { data: [], error: null };
    });

    const res = await fx.service.searchStations({
      lineCode: 'Purple',
      query: 'Majestic',
      limit: 5000,
    });
    assert.equal(res.freshness, 'scheduled');
    assert.equal(res.data.length, 1);
    assert.equal(res.data[0]?.isInterchange, true);
    assert.deepEqual(res.data[0]?.lineCodes, ['Purple', 'Green']);

    const cached = await fx.service.searchStations({
      lineCode: 'Purple',
      query: 'Majestic',
      limit: 600,
    });
    assert.equal(cached.cached, true);
  });

  it('returns connections and marks null timetable headways unavailable instead of inventing values', async () => {
    const fx = createMetroFixture(async (fn) => {
      if (fn === 'get_active_metro_gtfs_metadata') {
        return { data: [makeMetadataRow()], error: null };
      }
      if (fn === 'get_metro_gtfs_connections') {
        return {
          data: [
            {
              from_station_id: 'STN-MAJ',
              from_station_name: 'Majestic',
              to_station_id: 'STN-CTR',
              to_station_name: 'Sir M. Visvesvaraya',
              route_id: 'R-PUR',
              line_code: 'Purple',
              direction: 'Whitefield',
              duration_minutes: 2.5,
              distance_meters: 940,
              trip_count: 140,
            },
          ],
          error: null,
        };
      }
      if (fn === 'get_metro_gtfs_timetable_summary') {
        return {
          data: [
            {
              station_id: 'STN-MAJ',
              route_id: 'R-PUR',
              line_code: 'Purple',
              direction: 'Whitefield',
              first_train_time: '05:00:00',
              last_train_time: '23:10:00',
              peak_frequency_minutes: 5,
              off_peak_frequency_minutes: null,
              trip_count: 140,
              service_date: '2026-12-25',
            },
          ],
          error: null,
        };
      }
      return { data: [], error: null };
    });

    const conns = await fx.service.getConnections('STN-MAJ');
    assert.equal(conns.freshness, 'scheduled');
    assert.equal(conns.data[0]?.distanceMeters, 940);

    const tt = await fx.service.getTimetable('STN-MAJ', '2026-12-25');
    assert.equal(tt.freshness, 'scheduled');
    assert.equal(tt.data[0]?.peakFrequencyMinutes, 5);
    assert.equal(tt.data[0]?.peakFrequencyAvailable, true);
    assert.equal(tt.data[0]?.offPeakFrequencyMinutes, 0);
    assert.equal(tt.data[0]?.offPeakFrequencyAvailable, false);
  });

  it('returns scheduled departures with IST minutesUntil and handles >= 24:00:00 and invalid inputs', async () => {
    const fx = createMetroFixture(async (fn, params) => {
      if (fn === 'get_active_metro_gtfs_metadata') {
        return { data: [makeMetadataRow()], error: null };
      }
      if (fn === 'get_metro_gtfs_departures') {
        return {
          data: [
            {
              trip_id: 'T1',
              route_id: 'R-PUR',
              line_code: 'Purple',
              route_name: 'Purple Line',
              color_hex: '#7C2AE8',
              direction_id: 0,
              headsign: 'Whitefield',
              stop_id: 'STN-MAJ-P1',
              stop_name: 'Majestic',
              platform_code: '1',
              arrival_time: '09:14:00',
              departure_time: params.p_service_date === '2026-12-26' ? '24:05:00' : '09:15:00',
              departure_seconds: params.p_service_date === '2026-12-26' ? 86700 : 33300,
              day_offset: params.p_service_date === '2026-12-26' ? -1 : 0,
              effective_seconds: params.p_service_date === '2026-12-26' ? 300 : 33300,
              service_date: String(params.p_service_date),
              service_id: 'WD',
              shape_id: 'SHP-1',
            },
          ],
          error: null,
        };
      }
      return { data: [], error: null };
    });

    // now is 2026-12-25 09:00:00 IST -> 09:15:00 is 15 minutes away
    const todayRes = await fx.service.getScheduledDepartures({
      stationId: 'STN-MAJ',
      serviceDate: '2026-12-25',
      departureTime: '09:00',
    });
    assert.equal(todayRes.freshness, 'scheduled');
    assert.equal(todayRes.data?.departures[0]?.minutesUntil, 15);
    assert.equal(todayRes.data?.departures[0]?.dayOffset, 0);

    // Different service date -> minutesUntil must be null; post-midnight carryover preserved
    const nextDay = await fx.service.getScheduledDepartures({
      stationId: 'STN-MAJ',
      serviceDate: '2026-12-26',
      departureTime: '00:00',
    });
    assert.equal(nextDay.data?.departures[0]?.minutesUntil, null);
    assert.equal(nextDay.data?.departures[0]?.dayOffset, -1);
    assert.equal(nextDay.data?.departures[0]?.departureTime, '24:05:00');

    // Validation errors
    const badDate = await fx.service.getScheduledDepartures({
      stationId: 'STN-MAJ',
      serviceDate: '2026-02-30',
    });
    assert.equal(badDate.errorCode, 'INVALID_DATE');

    const badTime = await fx.service.getScheduledDepartures({
      stationId: 'STN-MAJ',
      departureTime: '99:99',
    });
    assert.equal(badTime.errorCode, 'INVALID_TIME');

    const badStation = await fx.service.getScheduledDepartures({
      stationId: '   ',
    });
    assert.equal(badStation.errorCode, 'INVALID_STATION_ID');
  });

  it('maps direct and 1-transfer journeys with actual shape sources and rejects identical stations', async () => {
    const fx = createMetroFixture(async (fn) => {
      if (fn === 'get_active_metro_gtfs_metadata') {
        return { data: [makeMetadataRow()], error: null };
      }
      if (fn === 'find_metro_gtfs_journeys') {
        return {
          data: [
            {
              itinerary_id: 'T1-T2',
              transfers: 1,
              service_date: '2026-12-25',
              departure_time: '09:05:00',
              arrival_time: '09:35:00',
              departure_seconds: 32700,
              arrival_seconds: 34500,
              total_duration_seconds: 1800,
              total_distance_meters: 12400,
              legs: [
                {
                  tripId: 'T1',
                  routeId: 'R-PUR',
                  lineCode: 'Purple',
                  routeName: 'Purple Line',
                  colorHex: '#7C2AE8',
                  directionId: 1,
                  headsign: 'Challaghatta',
                  fromStopId: 'STN-IND',
                  fromStopName: 'Indiranagar',
                  toStopId: 'STN-MAJ',
                  toStopName: 'Majestic',
                  departureTime: '09:05:00',
                  arrivalTime: '09:18:00',
                  departureSeconds: 32700,
                  arrivalSeconds: 33480,
                  durationSeconds: 780,
                  stopsCount: 5,
                  distanceMeters: 6200,
                  shapeId: 'SHP-PUR',
                  geometrySource: 'gtfs_shape',
                  geometry: {
                    type: 'LineString',
                    coordinates: [
                      [77.638, 12.978],
                      [77.572, 12.975],
                    ],
                  },
                },
                {
                  tripId: 'T2',
                  routeId: 'R-GRN',
                  lineCode: 'Green',
                  routeName: 'Green Line',
                  colorHex: '#16A34A',
                  directionId: 0,
                  headsign: 'Silk Institute',
                  fromStopId: 'STN-MAJ',
                  fromStopName: 'Majestic',
                  toStopId: 'STN-JYN',
                  toStopName: 'Jayanagar',
                  departureTime: '09:22:00',
                  arrivalTime: '09:35:00',
                  departureSeconds: 33720,
                  arrivalSeconds: 34500,
                  durationSeconds: 780,
                  stopsCount: 4,
                  distanceMeters: 6200,
                  shapeId: null,
                  geometrySource: 'stop_sequence',
                  geometry: {
                    type: 'LineString',
                    coordinates: [
                      [77.572, 12.975],
                      [77.58, 12.929],
                    ],
                  },
                },
              ],
            },
          ],
          error: null,
        };
      }
      return { data: [], error: null };
    });

    const same = await fx.service.findStationJourneys({
      fromStationId: 'STN-MAJ',
      toStationId: 'STN-MAJ',
    });
    assert.equal(same.errorCode, 'SAME_STATION');

    const res = await fx.service.findStationJourneys({
      fromStationId: 'STN-IND',
      toStationId: 'STN-JYN',
      serviceDate: '2026-12-25',
      departureTime: '09:00',
    });
    assert.equal(res.freshness, 'scheduled');
    assert.equal(res.data.length, 1);
    assert.equal(res.data[0]?.transfers, 1);
    assert.equal(res.data[0]?.totalDurationMinutes, 30);
    assert.equal(res.data[0]?.legs[0]?.geometrySource, 'gtfs_shape');
    assert.equal(res.data[0]?.legs[1]?.geometrySource, 'stop_sequence');
  });

  it('never fabricates fares or live service alerts', async () => {
    let returnFare = false;
    const fx = createMetroFixture(async (fn) => {
      if (fn === 'get_active_metro_gtfs_metadata') {
        return { data: [makeMetadataRow()], error: null };
      }
      if (fn === 'get_metro_gtfs_fare') {
        return {
          data: returnFare
            ? [
                {
                  from_station_id: 'STN-IND',
                  to_station_id: 'STN-MAJ',
                  fare_id: 'F-Z2',
                  price: '25.00',
                  currency: 'INR',
                },
              ]
            : [],
          error: null,
        };
      }
      return { data: [], error: null };
    });

    const missingFare = await fx.service.estimateFare('STN-IND', 'STN-MAJ');
    assert.equal(missingFare.freshness, 'unavailable');
    assert.equal(missingFare.data, null);

    returnFare = true;
    const realFare = await fx.service.estimateFare('STN-IND', 'STN-MAJ');
    assert.equal(realFare.freshness, 'scheduled');
    assert.equal(realFare.data?.tokenFareInr, 25);
    assert.equal(realFare.data?.currency, 'INR');

    const alerts = await fx.service.getServiceAlerts();
    assert.equal(alerts.configured, false);
    assert.equal(alerts.freshness, 'unavailable');
    assert.deepEqual(alerts.data, []);
  });

  it('handles missing RPC migration, no active dataset, timeouts, and redacts secrets', async () => {
    const missingRpc = createMetroFixture(async () => ({
      data: null,
      error: { code: 'PGRST202', message: 'Could not find the function public.get_active_metro_gtfs_metadata' },
    }));
    const r1 = await missingRpc.service.listLines();
    assert.equal(r1.errorCode, 'SCHEMA_PENDING');
    assert.equal(r1.freshness, 'unavailable');

    const emptyActive = createMetroFixture(async () => ({ data: [], error: null }));
    const r2 = await emptyActive.service.listStations();
    assert.equal(r2.errorCode, 'NO_ACTIVE_DATASET');
    assert.deepEqual(r2.data, []);

    const unauthorized = createMetroFixture(async () => ({
      data: null,
      error: {
        status: 401,
        message: 'Invalid API key sb_secret_TOP_SECRET_VALUE eyJhbGciOiJIUzI1NiJ9.payload.sig',
      },
    }));
    const r3 = await unauthorized.service.listLines();
    assert.equal(r3.errorCode, 'UNAUTHORIZED');
    assert.equal(r3.message.includes('sb_secret_TOP_SECRET_VALUE'), false);
    assert.equal(r3.message.includes('eyJhbGci'), false);

    const timedOut = createMetroFixture(
      () => new Promise(() => undefined),
      { timeoutMs: 25 },
    );
    const r4 = await timedOut.service.getDatasetMetadata();
    assert.equal(r4.errorCode, 'TIMEOUT');
  });
});

describe('Journey planner Metro GTFS integration', () => {
  it('parses datetime-local, date-only, and HH:MM departure inputs', () => {
    assert.deepEqual(parseDepartureInput('2026-12-25T09:30'), {
      serviceDate: '2026-12-25',
      departureTime: '09:30',
    });
    assert.deepEqual(parseDepartureInput('2026-12-25'), {
      serviceDate: '2026-12-25',
    });
    assert.deepEqual(parseDepartureInput('18:45:10'), {
      departureTime: '18:45:10',
    });
    assert.deepEqual(parseDepartureInput(''), {});
  });

  it('uses real Metro GTFS schedules and stays honest about BMTC-only requests', async () => {
    const fx = createMetroFixture(async (fn) => {
      if (fn === 'get_active_metro_gtfs_metadata') {
        return { data: [makeMetadataRow()], error: null };
      }
      if (fn === 'get_metro_gtfs_stations') {
        return {
          data: [
            {
              stop_id: 'STN-IND',
              stop_name: 'Indiranagar',
              location_type: 1,
              lat: 12.978,
              lng: 77.638,
              line_codes: ['Purple'],
              is_interchange: false,
            },
            {
              stop_id: 'STN-MAJ',
              stop_name: 'Majestic',
              location_type: 1,
              lat: 12.975,
              lng: 77.572,
              line_codes: ['Purple', 'Green'],
              is_interchange: true,
            },
          ],
          error: null,
        };
      }
      if (fn === 'find_metro_gtfs_journeys') {
        return {
          data: [
            {
              itinerary_id: 'T1',
              transfers: 0,
              service_date: '2026-12-25',
              departure_time: '09:35:00',
              arrival_time: '09:48:00',
              departure_seconds: 34500,
              arrival_seconds: 35280,
              total_duration_seconds: 780,
              total_distance_meters: 6200,
              legs: [],
            },
          ],
          error: null,
        };
      }
      return { data: [], error: null };
    });

    const bmtcOnly = await computeMultimodalJourneys(
      { from: 'Indiranagar', to: 'Majestic', modeFilter: 'bmtc_only' },
      fx.service,
    );
    assert.equal(bmtcOnly.engineReady, false);
    assert.deepEqual(bmtcOnly.itineraries, []);

    const metroRes = await computeMultimodalJourneys(
      {
        from: 'Indiranagar',
        to: 'Majestic',
        departureTime: '2026-12-25T09:30',
        modeFilter: 'all',
      },
      fx.service,
    );
    assert.equal(metroRes.engineReady, true);
    assert.equal(metroRes.algorithm, 'metro_gtfs_schedule');
    assert.equal(metroRes.itineraries.length, 1);
    assert.match(metroRes.note, /BMTC/);
  });
});

describe('Transport REST API validation & compatibility', () => {
  it('validates query parameters strictly and keeps BMTC separate and unconfigured', async () => {
    await withTestServer(async (baseUrl) => {
      const bmtcRes = await fetch(`${baseUrl}/api/transport/bmtc/routes?q=500`);
      assert.equal(bmtcRes.status, 200);
      const bmtcJson = (await bmtcRes.json()) as { status: string };
      assert.equal(bmtcJson.status, 'not_configured');

      const metroStations = await fetch(`${baseUrl}/api/transport/metro/stations?line=Purple`);
      assert.equal(metroStations.status, 200);
      const metroStationsJson = (await metroStations.json()) as {
        status: string;
        data: { configured: boolean; data: unknown[] };
      };
      assert.equal(metroStationsJson.status, 'not_configured');
      assert.deepEqual(metroStationsJson.data.data, []);

      const badLimit = await fetch(`${baseUrl}/api/transport/metro/stations?limit=9999`);
      assert.equal(badLimit.status, 400);

      const badIncludeShapes = await fetch(`${baseUrl}/api/transport/metro/lines?includeShapes=maybe`);
      assert.equal(badIncludeShapes.status, 400);

      const badDate = await fetch(`${baseUrl}/api/transport/metro/stations/STN-MAJ/departures?date=not-a-date`);
      assert.equal(badDate.status, 400);

      const badTime = await fetch(`${baseUrl}/api/transport/metro/stations/STN-MAJ/departures?time=invalid`);
      assert.equal(badTime.status, 400);

      const missingJourneyParams = await fetch(`${baseUrl}/api/transport/metro/journeys?from=STN-MAJ`);
      assert.equal(missingJourneyParams.status, 400);

      const sameStationJourney = await fetch(
        `${baseUrl}/api/transport/metro/journeys?from=STN-MAJ&to=STN-MAJ`,
      );
      assert.equal(sameStationJourney.status, 400);
      const sameJson = (await sameStationJourney.json()) as { code: string };
      assert.equal(sameJson.code, 'SAME_STATION');

      const missingFareParams = await fetch(`${baseUrl}/api/transport/metro/fare`);
      assert.equal(missingFareParams.status, 400);

      const planRes = await fetch(`${baseUrl}/api/journeys/plan`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: 'Indiranagar', to: 'Majestic', modeFilter: 'all' }),
      });
      assert.equal(planRes.status, 200);
      const planJson = (await planRes.json()) as {
        status: string;
        data: { engineReady: boolean; itineraries: unknown[] };
      };
      assert.equal(planJson.status, 'placeholder');
      assert.equal(planJson.data.engineReady, false);
      assert.deepEqual(planJson.data.itineraries, []);
    });
  });
});

describe('Migration 004 SQL safety audit', () => {
  it('defines all 9 read-only Metro GTFS RPCs with strict search_path and permissions', () => {
    const sqlPath = path.resolve(process.cwd(), 'database/migrations/004_metro_gtfs_functions.sql');
    const sql = readFileSync(sqlPath, 'utf8');

    const expectedFunctions = [
      'public.get_active_metro_gtfs_metadata',
      'public.get_metro_gtfs_lines',
      'public.get_metro_gtfs_stations',
      'public.get_metro_gtfs_connections',
      'public.get_metro_gtfs_departures',
      'public.get_metro_gtfs_timetable_summary',
      'public.get_metro_gtfs_route_shapes',
      'public.find_metro_gtfs_journeys',
      'public.get_metro_gtfs_fare',
    ];

    for (const fn of expectedFunctions) {
      assert.ok(sql.includes(`CREATE OR REPLACE FUNCTION ${fn}(`), `Missing function ${fn}`);
      assert.ok(sql.includes(`REVOKE ALL ON FUNCTION ${fn}(`), `Missing REVOKE for ${fn}`);
      assert.ok(sql.includes(`GRANT EXECUTE ON FUNCTION ${fn}(`), `Missing GRANT for ${fn}`);
    }

    // Strip SQL comments before asserting no write/DDL statements exist
    const sqlCode = sql
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/--.*$/gm, '');

    // Must be strictly read-only (no DML/DDL modifying data or extensions)
    assert.equal(/\bINSERT\s+INTO\b/i.test(sqlCode), false, 'SQL must not INSERT');
    assert.equal(/\bUPDATE\s+public\./i.test(sqlCode), false, 'SQL must not UPDATE');
    assert.equal(/\bDELETE\s+FROM\b/i.test(sqlCode), false, 'SQL must not DELETE');
    assert.equal(/\bDROP\s+(TABLE|FUNCTION|INDEX|EXTENSION)\b/i.test(sqlCode), false, 'SQL must not DROP');
    assert.equal(/\bTRUNCATE\b/i.test(sqlCode), false, 'SQL must not TRUNCATE');
    assert.equal(/\bCREATE\s+EXTENSION\b/i.test(sqlCode), false, 'SQL must not CREATE EXTENSION');

    // Verify PostGIS functions resolve extensions schema
    assert.equal(/SET\s+search_path\s*=\s*public,\s*extensions/i.test(sql), true);
    assert.equal(/STABLE/i.test(sql), true);
    assert.equal(/SECURITY\s+INVOKER/i.test(sql), true);
    assert.equal(/TO\s+service_role;/i.test(sql), true);

    // Verify routing quality & schema safety features
    assert.equal(sqlCode.includes('interchange_stops'), true, 'Missing interchange_stops CTE');
    assert.equal(sqlCode.includes("'stops', leg_stops.stops_json"), true, 'Missing ordered stops JSON for direct leg');
    assert.equal(sqlCode.includes("'stops', s1.stops_json"), true, 'Missing ordered stops JSON for transfer leg 1');
    assert.equal(sqlCode.includes("'stops', s2.stops_json"), true, 'Missing ordered stops JSON for transfer leg 2');
    assert.equal(sqlCode.includes('transfer_dedup'), true, 'Missing transfer deduplication CTE');
    assert.equal(sqlCode.includes('gtr_m.min_transfer_time'), true, 'Missing gtfs_transfers min_transfer_time lookup');
    assert.equal(sqlCode.includes('gs_f.parent_station = BTRIM(p_from_stop_id)'), true, 'Missing child zone_id fallback in get_metro_gtfs_fare');
  });
});
