import { apiRequest } from './apiClient';
import type {
  GeocodingAddress,
  GeocodingResult,
  JourneyPlanApiData,
  MetroDatasetMetadataApi,
  MetroFareQuoteApi,
  MetroIntegrationResultApi,
  MetroJourneyOptionApi,
  MetroLineApi,
  MetroRouteShapeApi,
  MetroStationApi,
  ModeFilterOption,
  SortOption,
} from '../types/journey';

export interface BackendEnvelope<T> {
  status: 'operational' | 'not_configured' | 'placeholder';
  milestone: '01';
  timestamp: string;
  message?: string;
  data: T;
}

export interface GeocodingSearchResponse {
  status: 'success';
  data: {
    query: string;
    results: GeocodingResult[];
    provider: string;
    cached: boolean;
    attribution: {
      text: string;
      url: string;
    };
  };
}

export interface GeocodingReverseResponse {
  status: 'success';
  data: {
    found: boolean;
    latitude: number;
    longitude: number;
    name: string | null;
    displayName: string | null;
    category: string | null;
    address: GeocodingAddress;
    provider: string;
    providerId?: string;
    cached: boolean;
    attribution: {
      text: string;
      url: string;
    };
  };
}

export interface GeocodingHealthResponse {
  status: 'operational' | 'configured_unverified' | 'unavailable' | 'not_configured';
  data: {
    provider: string;
    configured: boolean;
    operational: boolean;
    status: 'operational' | 'configured_unverified' | 'unavailable' | 'not_configured';
    lastSuccessfulRequestAt: string | null;
    lastCheckedAt: string | null;
    latencyMs: number | null;
    cacheEntries: number;
    note: string;
  };
}

export interface HealthData {
  service: string;
  milestone: '01';
  environment: string;
  uptimeSeconds: number;
  database: {
    provider: string;
    configured: boolean;
    connected: boolean;
    note: string;
  };
  integrations: {
    bmtc: { configured: boolean; liveVehicles: boolean };
    metro: { configured: boolean; serviceAlerts: boolean };
    mapTiles: { configured: boolean };
  };
}

export const routeWiseApi = {
  getHealth(): Promise<BackendEnvelope<HealthData>> {
    return apiRequest<BackendEnvelope<HealthData>>('/health');
  },

  searchLocations(query: string): Promise<BackendEnvelope<unknown>> {
    const params = new URLSearchParams({ q: query });
    return apiRequest<BackendEnvelope<unknown>>(`/locations/search?${params.toString()}`);
  },

  searchGeocoding(
    query: string,
    options: {
      limit?: number;
      lat?: number;
      lng?: number;
      signal?: AbortSignal;
    } = {},
  ): Promise<GeocodingSearchResponse> {
    const params = new URLSearchParams({ q: query });
    if (options.limit !== undefined) params.set('limit', String(options.limit));
    if (options.lat !== undefined && options.lng !== undefined) {
      params.set('lat', String(options.lat));
      params.set('lng', String(options.lng));
    }
    return apiRequest<GeocodingSearchResponse>(
      `/geocoding/search?${params.toString()}`,
      { signal: options.signal },
    );
  },

  reverseGeocode(
    lat: number,
    lng: number,
    signal?: AbortSignal,
  ): Promise<GeocodingReverseResponse> {
    const params = new URLSearchParams({
      lat: String(lat),
      lng: String(lng),
    });
    return apiRequest<GeocodingReverseResponse>(
      `/geocoding/reverse?${params.toString()}`,
      { signal },
    );
  },

  getGeocodingHealth(probe = false): Promise<GeocodingHealthResponse> {
    const qs = probe ? '?probe=true' : '';
    return apiRequest<GeocodingHealthResponse>(`/geocoding/health${qs}`);
  },

  planJourney(payload: {
    from: string;
    to: string;
    departureTime?: string;
    sortBy: SortOption;
    modeFilter: ModeFilterOption;
    maxFareInr: number;
    maxWalkMeters: number;
  }): Promise<BackendEnvelope<JourneyPlanApiData>> {
    return apiRequest<BackendEnvelope<JourneyPlanApiData>>('/journeys/plan', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  getBmtcRoutes(query?: string): Promise<BackendEnvelope<unknown>> {
    const qs = query ? `?${new URLSearchParams({ q: query }).toString()}` : '';
    return apiRequest<BackendEnvelope<unknown>>(`/transport/bmtc/routes${qs}`);
  },

  getMetroStatus(): Promise<BackendEnvelope<MetroIntegrationResultApi<MetroDatasetMetadataApi | null>>> {
    return apiRequest<BackendEnvelope<MetroIntegrationResultApi<MetroDatasetMetadataApi | null>>>(
      '/transport/metro/status',
    );
  },

  getMetroLines(
    includeShapes = false,
  ): Promise<BackendEnvelope<MetroIntegrationResultApi<MetroLineApi[]>>> {
    const qs = includeShapes ? '?includeShapes=true' : '';
    return apiRequest<BackendEnvelope<MetroIntegrationResultApi<MetroLineApi[]>>>(
      `/transport/metro/lines${qs}`,
    );
  },

  getMetroStations(
    options?: string | { line?: string; q?: string; limit?: number; signal?: AbortSignal },
  ): Promise<BackendEnvelope<MetroIntegrationResultApi<MetroStationApi[]>>> {
    const params = new URLSearchParams();
    let signal: AbortSignal | undefined;
    if (typeof options === 'string') {
      params.set('line', options);
    } else if (options) {
      if (options.line) params.set('line', options.line);
      if (options.q) params.set('q', options.q);
      if (options.limit !== undefined) params.set('limit', String(options.limit));
      signal = options.signal;
    }
    const qs = params.toString() ? `?${params.toString()}` : '';
    return apiRequest<BackendEnvelope<MetroIntegrationResultApi<MetroStationApi[]>>>(
      `/transport/metro/stations${qs}`,
      { signal },
    );
  },

  getMetroStationConnections(stationId: string): Promise<BackendEnvelope<unknown>> {
    return apiRequest<BackendEnvelope<unknown>>(
      `/transport/metro/stations/${encodeURIComponent(stationId)}/connections`,
    );
  },

  getMetroStationTimetable(
    stationId: string,
    date?: string,
  ): Promise<BackendEnvelope<unknown>> {
    const qs = date ? `?${new URLSearchParams({ date }).toString()}` : '';
    return apiRequest<BackendEnvelope<unknown>>(
      `/transport/metro/stations/${encodeURIComponent(stationId)}/timetable${qs}`,
    );
  },

  getMetroStationDepartures(
    stationId: string,
    options: { date?: string; time?: string; windowMinutes?: number; line?: string; limit?: number } = {},
  ): Promise<BackendEnvelope<unknown>> {
    const params = new URLSearchParams();
    if (options.date) params.set('date', options.date);
    if (options.time) params.set('time', options.time);
    if (options.windowMinutes !== undefined) params.set('windowMinutes', String(options.windowMinutes));
    if (options.line) params.set('line', options.line);
    if (options.limit !== undefined) params.set('limit', String(options.limit));
    const qs = params.toString() ? `?${params.toString()}` : '';
    return apiRequest<BackendEnvelope<unknown>>(
      `/transport/metro/stations/${encodeURIComponent(stationId)}/departures${qs}`,
    );
  },

  getMetroRouteShapes(
    routeId?: string,
  ): Promise<BackendEnvelope<MetroIntegrationResultApi<MetroRouteShapeApi[]>>> {
    const qs = routeId ? `?${new URLSearchParams({ routeId }).toString()}` : '';
    return apiRequest<BackendEnvelope<MetroIntegrationResultApi<MetroRouteShapeApi[]>>>(
      `/transport/metro/shapes${qs}`,
    );
  },

  getMetroJourneys(options: {
    from: string;
    to: string;
    date?: string;
    time?: string;
    limit?: number;
  }): Promise<BackendEnvelope<MetroIntegrationResultApi<MetroJourneyOptionApi[]>>> {
    const params = new URLSearchParams({ from: options.from, to: options.to });
    if (options.date) params.set('date', options.date);
    if (options.time) params.set('time', options.time);
    if (options.limit !== undefined) params.set('limit', String(options.limit));
    return apiRequest<BackendEnvelope<MetroIntegrationResultApi<MetroJourneyOptionApi[]>>>(
      `/transport/metro/journeys?${params.toString()}`,
    );
  },

  getMetroFare(
    from: string,
    to: string,
  ): Promise<BackendEnvelope<MetroIntegrationResultApi<MetroFareQuoteApi | null>>> {
    const params = new URLSearchParams({ from, to });
    return apiRequest<BackendEnvelope<MetroIntegrationResultApi<MetroFareQuoteApi | null>>>(
      `/transport/metro/fare?${params.toString()}`,
    );
  },
};
