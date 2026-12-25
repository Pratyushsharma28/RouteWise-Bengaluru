export interface GeocodingAddress {
  street?: string;
  neighbourhood?: string;
  locality?: string;
  city?: string;
  state?: string;
  postcode?: string;
  country?: string;
  countryCode?: string;
}

export interface GeocodingResult {
  id: string;
  name: string;
  displayName: string;
  latitude: number;
  longitude: number;
  category: string;
  address: GeocodingAddress;
  provider: string;
  providerId?: string;
}

export interface GeocodingSearchParams {
  query: string;
  limit: number;
  lat?: number;
  lng?: number;
  signal?: AbortSignal;
}

export interface GeocodingReverseParams {
  lat: number;
  lng: number;
  signal?: AbortSignal;
}

export interface GeocodingSearchData {
  query: string;
  results: GeocodingResult[];
  provider: string;
  cached: boolean;
  attribution: {
    text: string;
    url: string;
  };
}

export interface GeocodingReverseData {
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
}

export type GeocodingHealthState =
  | 'operational'
  | 'configured_unverified'
  | 'unavailable'
  | 'not_configured';

export interface GeocodingHealthData {
  provider: string;
  configured: boolean;
  operational: boolean;
  status: GeocodingHealthState;
  lastSuccessfulRequestAt: string | null;
  lastCheckedAt: string | null;
  latencyMs: number | null;
  cacheEntries: number;
  note: string;
}

export interface GeocodingProvider {
  readonly name: string;
  readonly configured: boolean;
  search(params: GeocodingSearchParams): Promise<GeocodingResult[]>;
  reverse(params: GeocodingReverseParams): Promise<GeocodingResult | null>;
}

export class GeocodingProviderError extends Error {
  public readonly code:
    | 'PROVIDER_TIMEOUT'
    | 'PROVIDER_UNAVAILABLE'
    | 'PROVIDER_BAD_RESPONSE'
    | 'PROVIDER_NOT_CONFIGURED';
  public readonly statusCode: number;

  constructor(
    message: string,
    code:
      | 'PROVIDER_TIMEOUT'
      | 'PROVIDER_UNAVAILABLE'
      | 'PROVIDER_BAD_RESPONSE'
      | 'PROVIDER_NOT_CONFIGURED',
    statusCode: number,
  ) {
    super(message);
    this.name = 'GeocodingProviderError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export const OSM_ATTRIBUTION = {
  text: 'Location data © OpenStreetMap contributors',
  url: 'https://www.openstreetmap.org/copyright',
} as const;

export const BENGALURU_BIAS = {
  lat: 12.9716,
  lng: 77.5946,
} as const;
