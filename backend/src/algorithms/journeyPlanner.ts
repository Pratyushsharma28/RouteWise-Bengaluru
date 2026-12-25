import {
  isValidIsoDateString,
  metroService,
  parseTimeInputToSeconds,
} from '../integrations/metro/metro.service.js';
import type {
  IMetroService,
  MetroJourneyOption,
  MetroStation,
} from '../integrations/metro/metro.types.js';
import type { JourneyPlanRequest } from '../types/index.js';

export interface JourneyPlannerResult {
  engineReady: boolean;
  algorithm: 'multi_criteria_pending' | 'metro_gtfs_schedule';
  note: string;
  requestSummary: JourneyPlanRequest;
  itineraries: MetroJourneyOption[];
}

export interface ParsedDepartureInput {
  serviceDate?: string;
  departureTime?: string;
}

const ISO_DATETIME_LOCAL_PATTERN =
  /^(\d{4}-\d{2}-\d{2})[T ](\d{1,2}:[0-5]\d(?::[0-5]\d)?)$/;
const DATE_ONLY_PATTERN = /^(\d{4}-\d{2}-\d{2})$/;

export function parseDepartureInput(raw?: string): ParsedDepartureInput {
  if (!raw) return {};
  const trimmed = raw.trim();
  if (!trimmed) return {};

  const dtMatch = ISO_DATETIME_LOCAL_PATTERN.exec(trimmed);
  if (dtMatch) {
    const [, datePart, timePart] = dtMatch;
    return {
      serviceDate: isValidIsoDateString(datePart) ? datePart : undefined,
      departureTime: parseTimeInputToSeconds(timePart) !== null ? timePart : undefined,
    };
  }

  const dateMatch = DATE_ONLY_PATTERN.exec(trimmed);
  if (dateMatch && isValidIsoDateString(dateMatch[1])) {
    return { serviceDate: dateMatch[1] };
  }

  if (parseTimeInputToSeconds(trimmed) !== null) {
    return { departureTime: trimmed };
  }

  const parsedDate = new Date(trimmed);
  if (!Number.isNaN(parsedDate.getTime())) {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).formatToParts(parsedDate);
    const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
    const hour = get('hour') === '24' ? '00' : get('hour');
    const serviceDate = `${get('year')}-${get('month')}-${get('day')}`;
    const departureTime = `${hour}:${get('minute')}:${get('second')}`;
    if (isValidIsoDateString(serviceDate)) {
      return { serviceDate, departureTime };
    }
  }

  return {};
}

function pickBestStationMatch(
  query: string,
  candidates: MetroStation[],
): MetroStation | null {
  if (candidates.length === 0) return null;
  const lower = query.trim().toLowerCase();

  const exactId = candidates.find((s) => s.stationId.toLowerCase() === lower);
  if (exactId) return exactId;

  const exactName = candidates.find((s) => s.name.toLowerCase() === lower);
  if (exactName) return exactName;

  const parentExactPrefix = candidates.find(
    (s) => s.locationType === 1 && s.name.toLowerCase().startsWith(lower),
  );
  if (parentExactPrefix) return parentExactPrefix;

  const parentMatch = candidates.find((s) => s.locationType === 1);
  return parentMatch ?? candidates[0];
}

function sortMetroItineraries(
  itineraries: MetroJourneyOption[],
  sortBy: JourneyPlanRequest['sortBy'],
): MetroJourneyOption[] {
  const copy = [...itineraries];
  if (sortBy === 'fewest_transfers') {
    copy.sort(
      (a, b) =>
        a.transfers - b.transfers ||
        a.totalDurationSeconds - b.totalDurationSeconds ||
        a.arrivalSeconds - b.arrivalSeconds,
    );
  } else {
    copy.sort(
      (a, b) =>
        a.arrivalSeconds - b.arrivalSeconds ||
        a.totalDurationSeconds - b.totalDurationSeconds ||
        a.transfers - b.transfers,
    );
  }
  return copy;
}

/**
 * Journey planner entry point.
 * - Uses verified active Namma Metro GTFS schedules (direct and 1-transfer) when available.
 * - Honestly reports pending BMTC bus and combined bus+metro routing until BMTC GTFS is imported.
 * - Never generates fabricated itineraries, schedules, or fares.
 */
export async function computeMultimodalJourneys(
  request: JourneyPlanRequest,
  metro: IMetroService = metroService,
): Promise<JourneyPlannerResult> {
  if (request.modeFilter === 'bmtc_only') {
    return {
      engineReady: false,
      algorithm: 'multi_criteria_pending',
      note: 'BMTC bus-only routing is not available yet because the BMTC GTFS dataset has not been imported into Supabase.',
      requestSummary: request,
      itineraries: [],
    };
  }

  if (!metro.isConfigured()) {
    return {
      engineReady: false,
      algorithm: 'multi_criteria_pending',
      note: 'Server-side routing engine requires Supabase credentials for the active Namma Metro GTFS dataset. BMTC bus routing is also pending dataset import.',
      requestSummary: request,
      itineraries: [],
    };
  }

  const [fromSearch, toSearch] = await Promise.all([
    metro.searchStations({ query: request.from, limit: 5 }),
    metro.searchStations({ query: request.to, limit: 5 }),
  ]);

  if (fromSearch.freshness !== 'scheduled' || toSearch.freshness !== 'scheduled') {
    return {
      engineReady: false,
      algorithm: 'multi_criteria_pending',
      note:
        fromSearch.freshness !== 'scheduled'
          ? fromSearch.message
          : toSearch.message,
      requestSummary: request,
      itineraries: [],
    };
  }

  const fromStation = pickBestStationMatch(request.from, fromSearch.data);
  const toStation = pickBestStationMatch(request.to, toSearch.data);

  if (!fromStation || !toStation) {
    const missingLabel = !fromStation
      ? `origin "${request.from}"`
      : `destination "${request.to}"`;
    return {
      engineReady: true,
      algorithm: 'metro_gtfs_schedule',
      note: `No matching Namma Metro station found for ${missingLabel} in the active GTFS dataset. BMTC bus routing is pending dataset import.`,
      requestSummary: request,
      itineraries: [],
    };
  }

  if (fromStation.stationId === toStation.stationId) {
    return {
      engineReady: true,
      algorithm: 'metro_gtfs_schedule',
      note: 'Origin and destination resolved to the same Namma Metro station. Please choose two different stations.',
      requestSummary: request,
      itineraries: [],
    };
  }

  const { serviceDate, departureTime } = parseDepartureInput(request.departureTime);
  const journeyRes = await metro.findStationJourneys({
    fromStationId: fromStation.stationId,
    toStationId: toStation.stationId,
    serviceDate,
    departureTime,
    limit: 5,
  });

  if (journeyRes.freshness !== 'scheduled') {
    return {
      engineReady: false,
      algorithm: 'multi_criteria_pending',
      note: journeyRes.message,
      requestSummary: request,
      itineraries: [],
    };
  }

  const itineraries = sortMetroItineraries(journeyRes.data, request.sortBy);
  const modeCaveat =
    request.modeFilter === 'metro_only'
      ? ''
      : ' BMTC bus and combined bus+metro itineraries are not yet available pending BMTC GTFS import.';

  return {
    engineReady: true,
    algorithm: 'metro_gtfs_schedule',
    note:
      itineraries.length > 0
        ? `Showing scheduled Namma Metro itineraries from ${fromStation.name} to ${toStation.name} (active community-maintained GTFS dataset; not an official live feed).${modeCaveat}`
        : `No scheduled Namma Metro connection found from ${fromStation.name} to ${toStation.name} for the requested date/time.${modeCaveat}`,
    requestSummary: request,
    itineraries,
  };
}
