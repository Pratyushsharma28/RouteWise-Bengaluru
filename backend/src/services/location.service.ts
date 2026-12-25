import {
  databaseService,
  type NearbyBusStopRecord,
  type NearbyMetroStationRecord,
  type NearbyTransitLocationRecord,
} from '../database/database.service.js';
import type { LocationSuggestion } from '../types/index.js';

export interface LocationSearchResult {
  query: string;
  configured: boolean;
  source: 'not_configured';
  results: LocationSuggestion[];
  note: string;
}

export type NearbyLookupType = 'all' | 'bus_stop' | 'metro_station';

export interface NearbyLocationsResult {
  type: NearbyLookupType;
  coordinates: { lat: number; lng: number };
  radiusMeters: number;
  limit: number;
  configured: boolean;
  ok: boolean;
  state: string;
  count: number;
  results:
    | NearbyBusStopRecord[]
    | NearbyMetroStationRecord[]
    | NearbyTransitLocationRecord[];
  note: string;
}

/**
 * Location autocomplete service placeholder (Milestone 01).
 * Ready to query Supabase PostGIS (bus_stops, metro_stations) once verified data is ingested.
 */
export async function searchLocations(query: string): Promise<LocationSearchResult> {
  return {
    query,
    configured: false,
    source: 'not_configured',
    results: [],
    note: 'Server-side location search is not yet connected to a verified PostGIS dataset. The frontend uses clearly labelled Bengaluru demonstration locations for Milestone 01.',
  };
}

/**
 * Executes parameterized PostGIS nearby-location RPC queries via Supabase.
 * Returns empty results cleanly until verified BMTC / Namma Metro datasets are imported.
 */
export async function findNearbyLocations(params: {
  type: NearbyLookupType;
  lat: number;
  lng: number;
  radiusMeters: number;
  limit: number;
}): Promise<NearbyLocationsResult> {
  const input = {
    lat: params.lat,
    lng: params.lng,
    radiusMeters: params.radiusMeters,
    limit: params.limit,
  };

  const dbResult =
    params.type === 'bus_stop'
      ? await databaseService.findNearbyBusStops(input)
      : params.type === 'metro_station'
        ? await databaseService.findNearbyMetroStations(input)
        : await databaseService.findNearbyTransitLocations(input);

  const count = dbResult.data.length;
  const note =
    dbResult.ok && count === 0
      ? 'PostGIS query succeeded. No records found in this radius because verified BMTC and Namma Metro datasets have not been imported yet.'
      : dbResult.message;

  return {
    type: params.type,
    coordinates: { lat: params.lat, lng: params.lng },
    radiusMeters: params.radiusMeters,
    limit: params.limit,
    configured: dbResult.configured,
    ok: dbResult.ok,
    state: dbResult.state,
    count,
    results: dbResult.data,
    note,
  };
}
