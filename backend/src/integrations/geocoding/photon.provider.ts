import { isValidHttpUrl } from '../../config/env.js';
import {
  BENGALURU_BIAS,
  GeocodingProviderError,
  type GeocodingAddress,
  type GeocodingProvider,
  type GeocodingResult,
  type GeocodingReverseParams,
  type GeocodingSearchParams,
} from './geocoding.types.js';

interface PhotonFeatureProperties {
  osm_id?: number | string;
  osm_type?: string;
  osm_key?: string;
  osm_value?: string;
  type?: string;
  name?: string;
  street?: string;
  housenumber?: string;
  district?: string;
  locality?: string;
  city?: string;
  county?: string;
  state?: string;
  postcode?: string;
  country?: string;
  countrycode?: string;
}

interface PhotonFeature {
  type: 'Feature';
  geometry?: {
    type?: string;
    coordinates?: unknown;
  };
  properties?: PhotonFeatureProperties;
}

interface PhotonGeoJsonResponse {
  type?: string;
  features?: unknown;
}

export interface PhotonProviderOptions {
  baseUrl: string;
  apiKey?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

const REGION_KEYWORDS = /\b(bengaluru|bangalore|karnataka|india)\b/i;

function isValidCoordinatePair(coords: unknown): coords is [number, number] {
  if (!Array.isArray(coords) || coords.length < 2) return false;
  const [lng, lat] = coords;
  return (
    typeof lng === 'number' &&
    typeof lat === 'number' &&
    Number.isFinite(lng) &&
    Number.isFinite(lat) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

function cleanText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function deriveCategory(props: PhotonFeatureProperties): string {
  const key = cleanText(props.osm_key)?.toLowerCase();
  const value = cleanText(props.osm_value)?.toLowerCase();
  const type = cleanText(props.type)?.toLowerCase();

  if (key === 'railway' || value === 'station' || value === 'subway_entrance') {
    return 'station';
  }
  if (key === 'aeroway' || value === 'aerodrome') {
    return 'airport';
  }
  if (value === 'bus_stop' || value === 'bus_station') {
    return 'bus_stop';
  }
  if (key === 'leisure' && value === 'park') {
    return 'park';
  }
  if (
    type === 'locality' ||
    type === 'district' ||
    type === 'city' ||
    value === 'suburb' ||
    value === 'neighbourhood' ||
    value === 'quarter'
  ) {
    return 'locality';
  }
  if (type === 'street' || key === 'highway') {
    return 'road';
  }
  if (value) return value;
  if (type) return type;
  return 'place';
}

function buildDisplayName(name: string, address: GeocodingAddress): string {
  const parts: string[] = [name];
  const candidates = [
    address.street,
    address.neighbourhood,
    address.locality,
    address.city,
    address.state,
    address.country,
  ];

  const seen = new Set<string>([name.toLowerCase()]);
  for (const part of candidates) {
    if (!part) continue;
    const lowered = part.toLowerCase();
    if (seen.has(lowered)) continue;
    seen.add(lowered);
    parts.push(part);
  }

  return parts.join(', ');
}

function buildStableId(
  props: PhotonFeatureProperties,
  lat: number,
  lng: number,
): { id: string; providerId?: string } {
  const osmType = cleanText(props.osm_type);
  const osmId =
    typeof props.osm_id === 'number' || typeof props.osm_id === 'string'
      ? String(props.osm_id).trim()
      : undefined;

  if (osmType && osmId) {
    const providerId = `${osmType}:${osmId}`;
    return {
      id: `photon:${providerId}`,
      providerId,
    };
  }

  return {
    id: `photon:coord:${lat.toFixed(5)}_${lng.toFixed(5)}`,
  };
}

/**
 * Normalizes a single Photon GeoJSON feature into RouteWise's provider-agnostic schema.
 * Drops features missing valid coordinates cleanly instead of fabricating fallback data.
 */
export function normalizePhotonFeature(feature: PhotonFeature): GeocodingResult | null {
  if (!feature || !isValidCoordinatePair(feature.geometry?.coordinates)) {
    return null;
  }

  const [longitude, latitude] = feature.geometry.coordinates;
  const props = feature.properties ?? {};

  const streetRaw = cleanText(props.street);
  const houseNumber = cleanText(props.housenumber);
  const street = streetRaw
    ? houseNumber
      ? `${houseNumber} ${streetRaw}`
      : streetRaw
    : undefined;

  const district = cleanText(props.district);
  const locality = cleanText(props.locality);
  const city = cleanText(props.city) ?? cleanText(props.county);
  const state = cleanText(props.state);
  const postcode = cleanText(props.postcode);
  const country = cleanText(props.country);
  const countryCode = cleanText(props.countrycode)?.toUpperCase();

  const address: GeocodingAddress = {};
  if (street) address.street = street;
  if (district) address.neighbourhood = district;
  if (locality) address.locality = locality;
  if (city) address.city = city;
  if (state) address.state = state;
  if (postcode) address.postcode = postcode;
  if (country) address.country = country;
  if (countryCode) address.countryCode = countryCode;

  const name =
    cleanText(props.name) ??
    street ??
    locality ??
    district ??
    city ??
    `${latitude.toFixed(5)}, ${longitude.toFixed(5)}`;

  const { id, providerId } = buildStableId(props, latitude, longitude);

  return {
    id,
    name,
    displayName: buildDisplayName(name, address),
    latitude,
    longitude,
    category: deriveCategory(props),
    address,
    provider: 'photon',
    ...(providerId ? { providerId } : {}),
  };
}

/**
 * Enriches short/ambiguous queries with Bengaluru context while preserving
 * explicit city, state, or country queries untouched.
 */
export function enrichBengaluruQuery(rawQuery: string): string {
  const trimmed = rawQuery.trim().replace(/\s+/g, ' ');
  if (!trimmed) return trimmed;
  if (REGION_KEYWORDS.test(trimmed)) return trimmed;
  return `${trimmed}, Bengaluru`;
}

function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function isBengaluruAreaResult(result: GeocodingResult): boolean {
  const haystack = [
    result.displayName,
    result.address.city,
    result.address.state,
    result.address.neighbourhood,
    result.address.locality,
  ]
    .filter(Boolean)
    .join(' ');

  if (/\b(bengaluru|bangalore|karnataka)\b/i.test(haystack)) {
    return true;
  }

  // Approximate Bengaluru metropolitan radius so nearby airport/suburbs rank well
  return haversineKm(result.latitude, result.longitude, BENGALURU_BIAS.lat, BENGALURU_BIAS.lng) <= 55;
}

/**
 * Places Bengaluru-area matches ahead of distant matches while preserving
 * the provider's relevance ordering within each group (so exact suburb matches
 * like "HSR Layout" remain ahead of closer edge POIs).
 */
export function rankResultsForBengaluru(
  results: GeocodingResult[],
  biasLat: number = BENGALURU_BIAS.lat,
  biasLng: number = BENGALURU_BIAS.lng,
): GeocodingResult[] {
  const deduped = new Map<string, GeocodingResult>();
  for (const item of results) {
    if (!deduped.has(item.id)) {
      deduped.set(item.id, item);
    }
  }

  const local: GeocodingResult[] = [];
  const distant: GeocodingResult[] = [];

  for (const item of deduped.values()) {
    const withinBias =
      haversineKm(item.latitude, item.longitude, biasLat, biasLng) <= 55;
    if (isBengaluruAreaResult(item) || withinBias) {
      local.push(item);
    } else {
      distant.push(item);
    }
  }

  return [...local, ...distant];
}

/**
 * Photon by Komoot adapter implementing the provider-agnostic GeocodingProvider interface.
 * Uses only the server-configured baseUrl (no user-supplied URLs allowed).
 */
export class PhotonGeocodingProvider implements GeocodingProvider {
  public readonly name = 'photon';
  public readonly configured: boolean;
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: PhotonProviderOptions) {
    this.baseUrl = options.baseUrl.trim().replace(/\/+$/, '');
    this.apiKey = (options.apiKey ?? '').trim();
    this.timeoutMs = options.timeoutMs ?? 5000;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.configured = isValidHttpUrl(this.baseUrl);
  }

  async search(params: GeocodingSearchParams): Promise<GeocodingResult[]> {
    this.assertConfigured();

    const biasLat = params.lat ?? BENGALURU_BIAS.lat;
    const biasLng = params.lng ?? BENGALURU_BIAS.lng;
    // Fetch slightly more candidates than requested so local Bengaluru ranking works reliably
    const upstreamLimit = Math.min(20, Math.max(params.limit * 2, 10));

    const url = new URL(`${this.baseUrl}/api`);
    url.searchParams.set('q', enrichBengaluruQuery(params.query));
    url.searchParams.set('limit', String(upstreamLimit));
    url.searchParams.set('lat', String(biasLat));
    url.searchParams.set('lon', String(biasLng));
    url.searchParams.set('lang', 'en');

    const payload = await this.fetchGeoJson(url, params.signal);
    const rawFeatures = Array.isArray(payload.features)
      ? (payload.features as PhotonFeature[])
      : [];

    const normalized = rawFeatures
      .map((feature) => normalizePhotonFeature(feature))
      .filter((item): item is GeocodingResult => item !== null);

    // Preserve a slight preference for local matches while honoring Photon ordering on ties
    const ranked = rankResultsForBengaluru(normalized, biasLat, biasLng);
    return ranked.slice(0, params.limit);
  }

  async reverse(params: GeocodingReverseParams): Promise<GeocodingResult | null> {
    this.assertConfigured();

    const url = new URL(`${this.baseUrl}/reverse`);
    url.searchParams.set('lat', String(params.lat));
    url.searchParams.set('lon', String(params.lng));
    url.searchParams.set('lang', 'en');

    const payload = await this.fetchGeoJson(url, params.signal);
    const rawFeatures = Array.isArray(payload.features)
      ? (payload.features as PhotonFeature[])
      : [];

    for (const feature of rawFeatures) {
      const normalized = normalizePhotonFeature(feature);
      if (normalized) {
        return normalized;
      }
    }

    return null;
  }

  private assertConfigured(): void {
    if (!this.configured) {
      throw new GeocodingProviderError(
        'Geocoding provider is not configured on the server.',
        'PROVIDER_NOT_CONFIGURED',
        503,
      );
    }
  }

  private sanitizeMessage(message: string): string {
    let cleaned = message;
    if (this.apiKey) {
      cleaned = cleaned.split(this.apiKey).join('[redacted]');
    }
    return cleaned;
  }

  private async fetchGeoJson(
    url: URL,
    externalSignal?: AbortSignal,
  ): Promise<PhotonGeoJsonResponse> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeoutMs);

    const onExternalAbort = () => controller.abort();
    if (externalSignal) {
      if (externalSignal.aborted) {
        clearTimeout(timeoutId);
        throw new GeocodingProviderError(
          'Location lookup was canceled.',
          'PROVIDER_TIMEOUT',
          504,
        );
      }
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }

    const headers: Record<string, string> = {
      Accept: 'application/json',
      'User-Agent': 'RouteWise-Bengaluru/0.2 (Bengaluru transit journey planner)',
    };
    if (this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }

    try {
      const response = await this.fetchImpl(url.toString(), {
        method: 'GET',
        headers,
        signal: controller.signal,
      });

      if (response.status === 429) {
        throw new GeocodingProviderError(
          'The location search service is temporarily busy. Please try again shortly.',
          'PROVIDER_UNAVAILABLE',
          503,
        );
      }

      if (!response.ok) {
        throw new GeocodingProviderError(
          'The location search provider returned an unexpected status.',
          'PROVIDER_UNAVAILABLE',
          502,
        );
      }

      const contentType = response.headers.get('content-type') || '';
      if (!contentType.toLowerCase().includes('json')) {
        throw new GeocodingProviderError(
          'The location search provider returned an invalid response format.',
          'PROVIDER_BAD_RESPONSE',
          502,
        );
      }

      const data = (await response.json()) as PhotonGeoJsonResponse;
      if (!data || typeof data !== 'object' || !Array.isArray(data.features)) {
        throw new GeocodingProviderError(
          'The location search provider returned malformed location data.',
          'PROVIDER_BAD_RESPONSE',
          502,
        );
      }

      return data;
    } catch (error) {
      if (error instanceof GeocodingProviderError) {
        throw error;
      }

      if (error instanceof Error && error.name === 'AbortError') {
        throw new GeocodingProviderError(
          'Location search timed out. Please try again.',
          'PROVIDER_TIMEOUT',
          504,
        );
      }

      const safeMessage =
        error instanceof Error ? this.sanitizeMessage(error.message) : 'Unknown network error';
      if (process.env.NODE_ENV !== 'test') {
        console.warn('[RouteWise Geocoding] Provider request failed:', safeMessage);
      }

      throw new GeocodingProviderError(
        'Location search service is temporarily unavailable. Please try again shortly.',
        'PROVIDER_UNAVAILABLE',
        503,
      );
    } finally {
      clearTimeout(timeoutId);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    }
  }
}
