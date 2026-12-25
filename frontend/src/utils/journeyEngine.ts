import type {
  BengaluruLocation,
  JourneyFilterState,
  JourneyOption,
  SortOption,
} from '../types/journey';
import { formatTimeFromDate, haversineDistanceMeters } from './format';

const COLOR_BMTC = '#0F766E';
const COLOR_METRO_BLUE = '#1D4ED8';
const COLOR_METRO_PURPLE = '#6D28D9';
const COLOR_WALK = '#64748B';

function midpoint(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number },
  latOffset = 0,
  lngOffset = 0,
): [number, number] {
  return [(a.lng + b.lng) / 2 + lngOffset, (a.lat + b.lat) / 2 + latOffset];
}

function addMinutes(base: Date, minutes: number): Date {
  return new Date(base.getTime() + minutes * 60_000);
}

/**
 * Generates clearly-labelled Milestone 01 demonstration journey options
 * covering all five requested categories:
 * 1. BMTC only
 * 2. Metro only
 * 3. BMTC + Metro
 * 4. BMTC + walking
 * 5. Metro + walking
 *
 * Uses straight-line & curved geometry scaled between the selected coordinates.
 * Real GTFS/RAPTOR routing replaces this in Milestone 02.
 */
export function buildDemoJourneys(
  from: BengaluruLocation,
  to: BengaluruLocation,
  departureIso?: string,
): JourneyOption[] {
  const baseDate = departureIso ? new Date(departureIso) : new Date();
  const validBase = Number.isNaN(baseDate.getTime()) ? new Date() : baseDate;

  const airMeters = Math.max(1800, haversineDistanceMeters(from.coordinates, to.coordinates));
  const roadKm = (airMeters * 1.28) / 1000;
  const freshText = 'Demonstration data · Live feeds pending';

  const startCoord: [number, number] = [from.coordinates.lng, from.coordinates.lat];
  const endCoord: [number, number] = [to.coordinates.lng, to.coordinates.lat];

  // Realistic Bengaluru demonstration interchange points
  const busMid = midpoint(from.coordinates, to.coordinates, -0.008, 0.006);
  const metroMid = midpoint(from.coordinates, to.coordinates, 0.007, -0.005);
  const walkStartHub: [number, number] = [
    from.coordinates.lng + (to.coordinates.lng - from.coordinates.lng) * 0.08,
    from.coordinates.lat + (to.coordinates.lat - from.coordinates.lat) * 0.08,
  ];
  const walkEndHub: [number, number] = [
    to.coordinates.lng - (to.coordinates.lng - from.coordinates.lng) * 0.1,
    to.coordinates.lat - (to.coordinates.lat - from.coordinates.lat) * 0.1,
  ];
  const comboHub = midpoint(from.coordinates, to.coordinates, 0.002, 0.004);

  // Scaled demonstration fares (INR) & durations (min)
  const bmtcFare = Math.min(45, Math.max(10, Math.round((10 + roadKm * 1.8) / 5) * 5));
  const metroFare = Math.min(60, Math.max(15, Math.round((15 + roadKm * 2.4) / 5) * 5));
  const comboFare = Math.min(65, Math.max(20, Math.round((bmtcFare * 0.45 + metroFare * 0.7) / 5) * 5));

  const bmtcMin = Math.round(18 + roadKm * 3.8);
  const metroMin = Math.round(12 + roadKm * 2.0);
  const comboMin = Math.round(14 + roadKm * 2.45);
  const bmtcWalkMin = Math.round(15 + roadKm * 3.4);
  const metroWalkMin = Math.round(16 + roadKm * 2.15);

  const isPurpleHeavy = from.metroLine === 'purple' || to.metroLine === 'purple';
  const metroColor = isPurpleHeavy ? COLOR_METRO_PURPLE : COLOR_METRO_BLUE;

  const options: JourneyOption[] = [
    {
      id: 'demo-bmtc-only',
      category: 'bmtc_only',
      title: 'BMTC Ordinary Direct',
      summary: 'Lowest demonstration fare · Direct bus corridor',
      totalFareInr: bmtcFare,
      durationMinutes: bmtcMin,
      walkingDistanceMeters: 320,
      transfers: 0,
      modes: ['bmtc'],
      freshnessLabel: freshText,
      freshnessKind: 'demonstration',
      departureLabel: formatTimeFromDate(validBase),
      arrivalLabel: formatTimeFromDate(addMinutes(validBase, bmtcMin)),
      legs: [
        {
          id: 'leg-bmtc-direct',
          mode: 'bmtc',
          label: 'BMTC Bus',
          lineOrRoute: 'Route 201R (Demo)',
          fromName: from.name,
          toName: to.name,
          durationMinutes: bmtcMin,
          distanceMeters: Math.round(roadKm * 1000),
          fareInr: bmtcFare,
          stopsCount: Math.max(4, Math.round(roadKm * 1.4)),
          colorHex: COLOR_BMTC,
          path: [startCoord, busMid, endCoord],
        },
      ],
    },
    {
      id: 'demo-bmtc-walk',
      category: 'bmtc_walk',
      title: 'BMTC Express + Short Walk',
      summary: 'Budget feeder stop with final walking link',
      totalFareInr: Math.max(10, bmtcFare - 5),
      durationMinutes: bmtcWalkMin,
      walkingDistanceMeters: 850,
      transfers: 0,
      modes: ['bmtc', 'walk'],
      freshnessLabel: freshText,
      freshnessKind: 'demonstration',
      departureLabel: formatTimeFromDate(validBase),
      arrivalLabel: formatTimeFromDate(addMinutes(validBase, bmtcWalkMin)),
      legs: [
        {
          id: 'leg-bw-bus',
          mode: 'bmtc',
          label: 'BMTC Bus',
          lineOrRoute: 'Route 500D (Demo)',
          fromName: from.name,
          toName: 'Nearest Arterial Stop (Demo)',
          durationMinutes: Math.max(8, bmtcWalkMin - 11),
          distanceMeters: Math.max(1000, Math.round(roadKm * 1000 - 850)),
          fareInr: Math.max(10, bmtcFare - 5),
          stopsCount: Math.max(3, Math.round(roadKm * 1.2)),
          colorHex: COLOR_BMTC,
          path: [startCoord, busMid, walkEndHub],
        },
        {
          id: 'leg-bw-walk',
          mode: 'walk',
          label: 'Walk',
          lineOrRoute: 'Footpath connection',
          fromName: 'Nearest Arterial Stop (Demo)',
          toName: to.name,
          durationMinutes: 11,
          distanceMeters: 850,
          fareInr: 0,
          colorHex: COLOR_WALK,
          path: [walkEndHub, endCoord],
        },
      ],
    },
    {
      id: 'demo-bmtc-metro',
      category: 'bmtc_metro',
      title: 'BMTC Feeder + Namma Metro',
      summary: 'Balanced fare and speed via interchange hub',
      totalFareInr: comboFare,
      durationMinutes: comboMin,
      walkingDistanceMeters: 460,
      transfers: 1,
      modes: ['bmtc', 'metro'],
      freshnessLabel: freshText,
      freshnessKind: 'demonstration',
      departureLabel: formatTimeFromDate(validBase),
      arrivalLabel: formatTimeFromDate(addMinutes(validBase, comboMin)),
      legs: [
        {
          id: 'leg-bm-bus',
          mode: 'bmtc',
          label: 'BMTC Feeder',
          lineOrRoute: 'MF-12 (Demo)',
          fromName: from.name,
          toName: 'Central Interchange (Demo)',
          durationMinutes: Math.max(6, Math.round(comboMin * 0.4)),
          distanceMeters: Math.round(roadKm * 420),
          fareInr: Math.round(comboFare * 0.35),
          stopsCount: 4,
          colorHex: COLOR_BMTC,
          path: [startCoord, comboHub],
        },
        {
          id: 'leg-bm-metro',
          mode: 'metro',
          label: 'Namma Metro',
          lineOrRoute: isPurpleHeavy ? 'Purple Line (Demo)' : 'Green Line (Demo)',
          fromName: 'Central Interchange (Demo)',
          toName: to.name,
          durationMinutes: Math.max(6, Math.round(comboMin * 0.6)),
          distanceMeters: Math.round(roadKm * 580),
          fareInr: comboFare - Math.round(comboFare * 0.35),
          stopsCount: Math.max(3, Math.round(roadKm * 0.7)),
          colorHex: metroColor,
          path: [comboHub, endCoord],
        },
      ],
    },
    {
      id: 'demo-metro-walk',
      category: 'metro_walk',
      title: 'Walk + Namma Metro',
      summary: 'Skips road traffic with station access walk',
      totalFareInr: metroFare,
      durationMinutes: metroWalkMin,
      walkingDistanceMeters: 920,
      transfers: 0,
      modes: ['walk', 'metro'],
      freshnessLabel: freshText,
      freshnessKind: 'demonstration',
      departureLabel: formatTimeFromDate(validBase),
      arrivalLabel: formatTimeFromDate(addMinutes(validBase, metroWalkMin)),
      legs: [
        {
          id: 'leg-mw-walk1',
          mode: 'walk',
          label: 'Walk',
          lineOrRoute: 'Station access',
          fromName: from.name,
          toName: 'Origin Metro Gate (Demo)',
          durationMinutes: 6,
          distanceMeters: 480,
          fareInr: 0,
          colorHex: COLOR_WALK,
          path: [startCoord, walkStartHub],
        },
        {
          id: 'leg-mw-metro',
          mode: 'metro',
          label: 'Namma Metro',
          lineOrRoute: isPurpleHeavy ? 'Purple Line (Demo)' : 'Green Line (Demo)',
          fromName: 'Origin Metro Gate (Demo)',
          toName: 'Destination Metro Gate (Demo)',
          durationMinutes: Math.max(6, metroWalkMin - 12),
          distanceMeters: Math.max(1000, Math.round(roadKm * 1000 - 920)),
          fareInr: metroFare,
          stopsCount: Math.max(3, Math.round(roadKm * 0.9)),
          colorHex: metroColor,
          path: [walkStartHub, metroMid, walkEndHub],
        },
        {
          id: 'leg-mw-walk2',
          mode: 'walk',
          label: 'Walk',
          lineOrRoute: 'Exit walkway',
          fromName: 'Destination Metro Gate (Demo)',
          toName: to.name,
          durationMinutes: 6,
          distanceMeters: 440,
          fareInr: 0,
          colorHex: COLOR_WALK,
          path: [walkEndHub, endCoord],
        },
      ],
    },
    {
      id: 'demo-metro-only',
      category: 'metro_only',
      title: 'Namma Metro Direct',
      summary: 'Fastest estimated transit time · Rail corridor',
      totalFareInr: metroFare + 5,
      durationMinutes: metroMin,
      walkingDistanceMeters: 240,
      transfers: 1,
      modes: ['metro'],
      freshnessLabel: freshText,
      freshnessKind: 'demonstration',
      departureLabel: formatTimeFromDate(validBase),
      arrivalLabel: formatTimeFromDate(addMinutes(validBase, metroMin)),
      legs: [
        {
          id: 'leg-m-only-1',
          mode: 'metro',
          label: 'Namma Metro',
          lineOrRoute: 'Purple Line (Demo)',
          fromName: from.name,
          toName: 'Majestic Interchange (Demo)',
          durationMinutes: Math.max(5, Math.round(metroMin * 0.55)),
          distanceMeters: Math.round(roadKm * 520),
          fareInr: Math.round((metroFare + 5) * 0.55),
          stopsCount: Math.max(2, Math.round(roadKm * 0.5)),
          colorHex: COLOR_METRO_PURPLE,
          path: [startCoord, metroMid],
        },
        {
          id: 'leg-m-only-2',
          mode: 'metro',
          label: 'Namma Metro',
          lineOrRoute: 'Green Line (Demo)',
          fromName: 'Majestic Interchange (Demo)',
          toName: to.name,
          durationMinutes: Math.max(5, Math.round(metroMin * 0.45)),
          distanceMeters: Math.round(roadKm * 480),
          fareInr: metroFare + 5 - Math.round((metroFare + 5) * 0.55),
          stopsCount: Math.max(2, Math.round(roadKm * 0.45)),
          colorHex: COLOR_METRO_BLUE,
          path: [metroMid, endCoord],
        },
      ],
    },
  ];

  return options;
}

export function filterAndSortJourneys(
  journeys: JourneyOption[],
  filters: JourneyFilterState,
): JourneyOption[] {
  const filtered = journeys.filter((journey) => {
    if (journey.totalFareInr !== null && journey.totalFareInr > filters.maxFareInr) {
      return false;
    }
    if (journey.walkingDistanceMeters > filters.maxWalkMeters) {
      return false;
    }

    switch (filters.modeFilter) {
      case 'bmtc_only':
        return journey.category === 'bmtc_only' || journey.category === 'bmtc_walk';
      case 'metro_only':
        return journey.category === 'metro_only' || journey.category === 'metro_walk';
      case 'bus_metro':
        return journey.category === 'bmtc_metro';
      case 'all':
      default:
        return true;
    }
  });

  const sorted = [...filtered];
  const fareVal = (j: JourneyOption) => j.totalFareInr ?? Number.POSITIVE_INFINITY;
  const comparators: Record<SortOption, (a: JourneyOption, b: JourneyOption) => number> = {
    cheapest: (a, b) =>
      fareVal(a) - fareVal(b) || a.durationMinutes - b.durationMinutes,
    fastest: (a, b) =>
      a.durationMinutes - b.durationMinutes || fareVal(a) - fareVal(b),
    least_walking: (a, b) =>
      a.walkingDistanceMeters - b.walkingDistanceMeters || a.durationMinutes - b.durationMinutes,
    fewest_transfers: (a, b) =>
      a.transfers - b.transfers || a.durationMinutes - b.durationMinutes,
  };

  sorted.sort(comparators[filters.sortBy]);
  return sorted;
}
