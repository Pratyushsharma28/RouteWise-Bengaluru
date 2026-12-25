import type {
  GeocodingResult,
  JourneyLeg,
  JourneyOption,
  MetroFareQuoteApi,
  MetroJourneyOptionApi,
  MetroStationApi,
} from '../types/journey';

export function splitLocalDateTime(value: string): { date?: string; time?: string } {
  const trimmed = value.trim();
  if (!trimmed) return {};
  const match = /^(\d{4}-\d{2}-\d{2})[T ](\d{1,2}:[0-5]\d(?::[0-5]\d)?)$/.exec(trimmed);
  if (match) {
    return { date: match[1], time: match[2] };
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return { date: trimmed };
  }
  if (/^\d{1,3}:[0-5]\d(:[0-5]\d)?$/.test(trimmed)) {
    return { time: trimmed };
  }
  return {};
}

export function formatGtfsClockLabel(timeStr: string | null | undefined): string {
  if (!timeStr) return '—';
  const parts = timeStr.trim().split(':');
  if (parts.length < 2) return timeStr;
  const rawHour = Number(parts[0]);
  const minute = parts[1].padStart(2, '0');
  if (!Number.isFinite(rawHour)) return timeStr;
  const nextDaySuffix = rawHour >= 24 ? ' (+1d)' : '';
  const hour24 = rawHour % 24;
  return `${String(hour24).padStart(2, '0')}:${minute}${nextDaySuffix}`;
}

export function metroStationToGeocodingResult(station: MetroStationApi): GeocodingResult {
  const linesText =
    station.lineCodes.length > 0 ? station.lineCodes.join(' · ') : 'Namma Metro';
  const interchangeText = station.isInterchange ? ' · Interchange' : '';

  return {
    id: `metro:${station.stationId}`,
    name: station.name,
    displayName: `${station.name} (${linesText}${interchangeText})`,
    latitude: station.coordinates.lat,
    longitude: station.coordinates.lng,
    category: 'metro_station',
    address: {
      neighbourhood: `${linesText}${interchangeText}`,
      city: 'Bengaluru',
      state: 'Karnataka',
      country: 'India',
    },
    provider: 'metro_gtfs',
    providerId: station.stationId,
  };
}

export function mapMetroJourneyToOption(
  item: MetroJourneyOptionApi,
  verifiedFare: MetroFareQuoteApi | null = null,
): JourneyOption {
  const legs: JourneyLeg[] = item.legs.map((leg, idx) => {
    const durationMinutes = Math.max(
      1,
      Math.round(leg.durationSeconds / 60),
    );
    const path: [number, number][] =
      leg.geometry && leg.geometry.type === 'LineString'
        ? leg.geometry.coordinates
        : [];
    return {
      id: `${item.itineraryId}-leg-${idx}`,
      mode: 'metro',
      label: 'Namma Metro',
      lineOrRoute: leg.lineCode || leg.routeName,
      fromName: leg.fromStopName,
      toName: leg.toStopName,
      departureTime: formatGtfsClockLabel(leg.departureTime),
      arrivalTime: formatGtfsClockLabel(leg.arrivalTime),
      durationMinutes,
      distanceMeters: Math.round(leg.distanceMeters),
      fareInr: null,
      stopsCount: leg.stopsCount,
      stops: leg.stops,
      colorHex: leg.colorHex || '#1D4ED8',
      geometrySource: leg.geometrySource,
      path,
    };
  });

  const lineNames = Array.from(new Set(item.legs.map((l) => l.lineCode || l.routeName)));
  const transferStationName =
    item.transfers > 0 && item.legs.length >= 2
      ? item.legs[0].toStopName
      : undefined;

  const title =
    item.transfers === 0
      ? `Namma Metro · ${lineNames[0] ?? 'Direct'}`
      : `Namma Metro · ${lineNames.join(' → ')}`;

  const summary =
    item.transfers === 0
      ? `Direct scheduled train · ${item.serviceDate}`
      : `1 transfer at ${transferStationName ?? 'interchange'} · ${item.serviceDate}`;

  const fareAmount =
    verifiedFare && Number.isFinite(verifiedFare.tokenFareInr)
      ? verifiedFare.tokenFareInr
      : null;

  return {
    id: item.itineraryId,
    category: 'metro_only',
    title,
    summary,
    totalFareInr: fareAmount,
    fareSource: fareAmount !== null ? 'gtfs_verified' : 'unavailable',
    durationMinutes: Math.max(0, item.totalDurationMinutes),
    walkingDistanceMeters: 0,
    transfers: item.transfers,
    transferStationName,
    modes: ['metro'],
    freshnessLabel: 'Scheduled Namma Metro GTFS · Not an official live feed',
    freshnessKind: 'scheduled_gtfs',
    legs,
    departureLabel: formatGtfsClockLabel(item.departureTime),
    arrivalLabel: formatGtfsClockLabel(item.arrivalTime),
  };
}
