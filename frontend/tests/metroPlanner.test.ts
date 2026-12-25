import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { filterAndSortJourneys } from '../src/utils/journeyEngine';
import {
  formatGtfsClockLabel,
  mapMetroJourneyToOption,
  metroStationToGeocodingResult,
  splitLocalDateTime,
} from '../src/utils/metroPlanner';
import type { MetroJourneyOptionApi } from '../src/types/journey';

const SAMPLE_TRANSFER_ITINERARY: MetroJourneyOptionApi = {
  itineraryId: 'xfer:T1:T2',
  transfers: 1,
  serviceDate: '2026-12-25',
  departureTime: '09:05:00',
  arrivalTime: '09:35:00',
  departureSeconds: 32700,
  arrivalSeconds: 34500,
  totalDurationSeconds: 1800,
  totalDurationMinutes: 30,
  totalDistanceMeters: 12400,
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
      stopsCount: 4,
      stops: [
        { stopId: 'STN-IND', stopName: 'Indiranagar', arrivalTime: '09:05:00', departureTime: '09:05:00', stopSequence: 1 },
        { stopId: 'STN-MAJ', stopName: 'Majestic', arrivalTime: '09:18:00', departureTime: '09:18:00', stopSequence: 5 },
      ],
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
      stopsCount: 3,
      stops: [
        { stopId: 'STN-MAJ', stopName: 'Majestic', arrivalTime: '09:22:00', departureTime: '09:22:00', stopSequence: 1 },
        { stopId: 'STN-JYN', stopName: 'Jayanagar', arrivalTime: '09:35:00', departureTime: '09:35:00', stopSequence: 4 },
      ],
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
};

describe('Frontend Metro GTFS planner helpers', () => {
  it('splits datetime-local inputs cleanly into date and time', () => {
    assert.deepEqual(splitLocalDateTime('2026-12-25T09:30'), {
      date: '2026-12-25',
      time: '09:30',
    });
    assert.deepEqual(splitLocalDateTime('2026-12-25'), { date: '2026-12-25' });
    assert.deepEqual(splitLocalDateTime('24:15:00'), { time: '24:15:00' });
    assert.deepEqual(splitLocalDateTime(''), {});
  });

  it('formats GTFS times including after-midnight carryover', () => {
    assert.equal(formatGtfsClockLabel('09:05:00'), '09:05');
    assert.equal(formatGtfsClockLabel('24:15:00'), '00:15 (+1d)');
    assert.equal(formatGtfsClockLabel('25:05:30'), '01:05 (+1d)');
    assert.equal(formatGtfsClockLabel(null), '—');
  });

  it('converts Metro GTFS stations into autocomplete results preserving stop_id', () => {
    const result = metroStationToGeocodingResult({
      stationId: 'STN-MAJ',
      name: 'Majestic',
      lineCodes: ['Purple', 'Green'],
      isInterchange: true,
      coordinates: { lat: 12.9756, lng: 77.5728 },
    });

    assert.equal(result.id, 'metro:STN-MAJ');
    assert.equal(result.provider, 'metro_gtfs');
    assert.equal(result.providerId, 'STN-MAJ');
    assert.equal(result.category, 'metro_station');
    assert.match(result.displayName, /Purple · Green · Interchange/);
  });

  it('maps 1-transfer Metro journeys with stop sequences, geometry paths, and honest fare nullability', () => {
    const noFare = mapMetroJourneyToOption(SAMPLE_TRANSFER_ITINERARY, null);
    assert.equal(noFare.freshnessKind, 'scheduled_gtfs');
    assert.equal(noFare.totalFareInr, null);
    assert.equal(noFare.fareSource, 'unavailable');
    assert.equal(noFare.transferStationName, 'Majestic');
    assert.equal(noFare.legs.length, 2);
    assert.equal(noFare.legs[0]?.stops?.length, 2);
    assert.equal(noFare.legs[0]?.path.length, 2);
    assert.equal(noFare.legs[0]?.colorHex, '#7C2AE8');

    const withFare = mapMetroJourneyToOption(SAMPLE_TRANSFER_ITINERARY, {
      fromStationId: 'STN-IND',
      toStationId: 'STN-JYN',
      tokenFareInr: 35,
      currency: 'INR',
      fareId: 'F-Z3',
    });
    assert.equal(withFare.totalFareInr, 35);
    assert.equal(withFare.fareSource, 'gtfs_verified');
  });

  it('retains null-fare scheduled Metro options under fare slider filtering', () => {
    const noFare = mapMetroJourneyToOption(SAMPLE_TRANSFER_ITINERARY, null);
    const filtered = filterAndSortJourneys([noFare], {
      modeFilter: 'all',
      maxFareInr: 15,
      maxWalkMeters: 500,
      sortBy: 'fastest',
    });
    assert.equal(filtered.length, 1);
    assert.equal(filtered[0]?.id, 'xfer:T1:T2');
  });
});
