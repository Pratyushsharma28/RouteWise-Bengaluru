export type ApiStatus = 'operational' | 'not_configured' | 'placeholder';

export interface ApiEnvelope<T> {
  status: ApiStatus;
  milestone: '01';
  timestamp: string;
  message?: string;
  data: T;
}

export interface ApiErrorResponse {
  status: 'error';
  code: string;
  message: string;
  details?: Record<string, string[] | undefined>;
  timestamp: string;
}

export interface Coordinates {
  lat: number;
  lng: number;
}

export interface LocationSuggestion {
  id: string;
  name: string;
  locality: string;
  type: 'area' | 'metro_station' | 'bus_hub' | 'landmark';
  coordinates: Coordinates;
  dataSource: 'demonstration' | 'verified';
}

export type JourneySortOption =
  | 'cheapest'
  | 'fastest'
  | 'least_walking'
  | 'fewest_transfers';

export type JourneyModeFilter =
  | 'all'
  | 'bmtc_only'
  | 'metro_only'
  | 'bus_metro';

export interface JourneyPlanRequest {
  from: string;
  to: string;
  departureTime?: string;
  sortBy?: JourneySortOption;
  modeFilter?: JourneyModeFilter;
  maxFareInr?: number;
  maxWalkMeters?: number;
}
