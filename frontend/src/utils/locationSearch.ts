import type {
  BengaluruLocation,
  Coordinates,
  DetectedCurrentLocation,
  GeocodingResult,
  LocationKind,
} from '../types/journey';

export const MIN_LOCATION_QUERY_LENGTH = 2;
export const DEFAULT_SEARCH_DEBOUNCE_MS = 350;
export const OSM_ATTRIBUTION_TEXT = 'Location data © OpenStreetMap contributors';
export const OSM_ATTRIBUTION_URL = 'https://www.openstreetmap.org/copyright';

export function isValidCoordinates(
  coords: Coordinates | null | undefined,
): coords is Coordinates {
  if (!coords) return false;
  return (
    typeof coords.lat === 'number' &&
    typeof coords.lng === 'number' &&
    Number.isFinite(coords.lat) &&
    Number.isFinite(coords.lng) &&
    coords.lat >= -90 &&
    coords.lat <= 90 &&
    coords.lng >= -180 &&
    coords.lng <= 180
  );
}

function mapCategoryToKind(category: string): LocationKind {
  switch (category.toLowerCase()) {
    case 'station':
    case 'metro_station':
      return 'metro_station';
    case 'bus_stop':
    case 'bus_hub':
      return 'bus_hub';
    case 'airport':
      return 'airport';
    case 'park':
      return 'park';
    case 'road':
      return 'road';
    case 'locality':
      return 'locality';
    default:
      return 'place';
  }
}

export function formatCategoryLabel(category?: string): string {
  if (!category) return '';
  const cleaned = category.replace(/_/g, ' ').trim();
  if (!cleaned) return '';
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

export function formatSecondaryAddress(result: GeocodingResult): string {
  const parts: string[] = [];
  const nameLower = result.name.trim().toLowerCase();
  const candidates = [
    result.address.neighbourhood,
    result.address.locality,
    result.address.street,
    result.address.city,
    result.address.state,
    result.address.country,
  ];
  const seen = new Set<string>([nameLower]);

  for (const part of candidates) {
    if (!part) continue;
    const lowered = part.trim().toLowerCase();
    if (!lowered || seen.has(lowered)) continue;
    seen.add(lowered);
    parts.push(part.trim());
  }

  return parts.length > 0 ? parts.join(', ') : result.displayName;
}

/**
 * Converts a normalized backend geocoding result into a selected BengaluruLocation
 * preserving coordinates, display name, provider ID, and provider name.
 */
export function geocodingResultToLocation(
  result: GeocodingResult,
): BengaluruLocation {
  const coords: Coordinates = {
    lat: result.latitude,
    lng: result.longitude,
  };
  if (!isValidCoordinates(coords)) {
    throw new Error('Geocoding result is missing valid coordinates.');
  }

  return {
    id: result.id,
    name: result.name,
    displayName: result.displayName,
    locality: formatSecondaryAddress(result),
    category: result.category,
    address: result.address,
    provider: result.provider,
    providerId: result.providerId,
    kind: mapCategoryToKind(result.category),
    coordinates: coords,
    isDemo: false,
  };
}

/**
 * Ensures editing text on an already-selected location invalidates the stored
 * selection so stale coordinates can never be paired with newly typed text.
 */
export function resolveEditSelection(
  currentSelection: BengaluruLocation | null,
  nextInputText: string,
): BengaluruLocation | null {
  if (!currentSelection) return null;
  if (nextInputText === currentSelection.name) return currentSelection;
  return null;
}

export function nextAutocompleteIndex(
  currentIndex: number,
  key: 'ArrowDown' | 'ArrowUp',
  totalItems: number,
): number {
  if (totalItems <= 0) return -1;
  if (key === 'ArrowDown') {
    return currentIndex < 0 ? 0 : (currentIndex + 1) % totalItems;
  }
  return currentIndex <= 0 ? totalItems - 1 : currentIndex - 1;
}

export interface SearchControllerState {
  status: 'idle' | 'loading' | 'success' | 'empty' | 'error';
  results: GeocodingResult[];
  error: string | null;
  query: string;
}

export type GeocodingFetcher = (
  query: string,
  signal: AbortSignal,
) => Promise<GeocodingResult[]>;

export interface LocationSearchControllerOptions {
  fetcher: GeocodingFetcher;
  onStateChange: (state: SearchControllerState) => void;
  minQueryLength?: number;
  debounceMs?: number;
}

/**
 * Framework-agnostic search controller handling debouncing, AbortController
 * cancellation, minimum query length, and stale out-of-order response ignoring.
 */
export class LocationSearchController {
  private readonly fetcher: GeocodingFetcher;
  private readonly onStateChange: (state: SearchControllerState) => void;
  private readonly minQueryLength: number;
  private readonly debounceMs: number;

  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private activeAbort: AbortController | null = null;
  private requestCounter = 0;

  constructor(options: LocationSearchControllerOptions) {
    this.fetcher = options.fetcher;
    this.onStateChange = options.onStateChange;
    this.minQueryLength = options.minQueryLength ?? MIN_LOCATION_QUERY_LENGTH;
    this.debounceMs = options.debounceMs ?? DEFAULT_SEARCH_DEBOUNCE_MS;
  }

  search(rawQuery: string, immediate = false): void {
    const query = rawQuery.trim();
    this.clearPendingTimer();

    if (query.length < this.minQueryLength) {
      this.abortInFlight();
      // Bump requestCounter so any late response already settling is discarded
      this.requestCounter += 1;
      this.onStateChange({
        status: 'idle',
        results: [],
        error: null,
        query,
      });
      return;
    }

    const run = () => {
      void this.executeSearch(query);
    };

    if (immediate || this.debounceMs <= 0) {
      run();
      return;
    }

    this.debounceTimer = setTimeout(run, this.debounceMs);
  }

  cancel(): void {
    this.clearPendingTimer();
    this.abortInFlight();
    this.requestCounter += 1;
  }

  dispose(): void {
    this.cancel();
  }

  private async executeSearch(query: string): Promise<void> {
    this.abortInFlight();
    const requestId = ++this.requestCounter;
    const controller = new AbortController();
    this.activeAbort = controller;

    this.onStateChange({
      status: 'loading',
      results: [],
      error: null,
      query,
    });

    try {
      const results = await this.fetcher(query, controller.signal);

      // Ignore stale responses if a newer search started or was canceled
      if (requestId !== this.requestCounter || controller.signal.aborted) {
        return;
      }

      this.onStateChange({
        status: results.length > 0 ? 'success' : 'empty',
        results,
        error: null,
        query,
      });
    } catch (error) {
      if (
        requestId !== this.requestCounter ||
        controller.signal.aborted ||
        (error instanceof Error && error.name === 'AbortError')
      ) {
        return;
      }

      this.onStateChange({
        status: 'error',
        results: [],
        error:
          error instanceof Error && error.message
            ? error.message
            : 'Unable to search locations right now. Please try again.',
        query,
      });
    } finally {
      if (this.activeAbort === controller) {
        this.activeAbort = null;
      }
    }
  }

  private clearPendingTimer(): void {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
  }

  private abortInFlight(): void {
    if (this.activeAbort) {
      this.activeAbort.abort();
      this.activeAbort = null;
    }
  }
}

export function mapGeolocationError(code: number | undefined): string {
  switch (code) {
    case 1:
      return 'Location permission was denied. Allow location access in your browser or search for a Bengaluru place manually.';
    case 2:
      return 'Your current position is temporarily unavailable. Check device location services or search manually.';
    case 3:
      return 'Location detection timed out. Please try again or search for a Bengaluru place manually.';
    default:
      return 'Could not detect your current location. Search for a Bengaluru place manually.';
  }
}

export function detectedLocationToOrigin(
  detected: DetectedCurrentLocation,
): BengaluruLocation {
  const coordLabel = `${detected.coordinates.lat.toFixed(5)}, ${detected.coordinates.lng.toFixed(5)}`;
  return {
    id: detected.providerId ? `current:${detected.providerId}` : `current:${coordLabel}`,
    name: detected.name || 'Current location',
    displayName: detected.displayName || `Current location (${coordLabel})`,
    locality: detected.displayName || coordLabel,
    address: detected.address ?? undefined,
    provider: detected.provider ?? 'browser-geolocation',
    providerId: detected.providerId,
    kind: 'area',
    coordinates: detected.coordinates,
    isDemo: false,
  };
}

export interface EndpointMarkerDescriptor {
  id: 'origin' | 'destination';
  label: 'Origin' | 'Destination';
  badge: 'A' | 'B';
  name: string;
  secondaryText: string;
  coordinates: Coordinates;
}

export function buildEndpointMarkerDescriptors(
  fromLocation: BengaluruLocation | null,
  toLocation: BengaluruLocation | null,
): EndpointMarkerDescriptor[] {
  const markers: EndpointMarkerDescriptor[] = [];

  if (fromLocation && isValidCoordinates(fromLocation.coordinates)) {
    markers.push({
      id: 'origin',
      label: 'Origin',
      badge: 'A',
      name: fromLocation.name,
      secondaryText: fromLocation.displayName || fromLocation.locality,
      coordinates: fromLocation.coordinates,
    });
  }

  if (toLocation && isValidCoordinates(toLocation.coordinates)) {
    markers.push({
      id: 'destination',
      label: 'Destination',
      badge: 'B',
      name: toLocation.name,
      secondaryText: toLocation.displayName || toLocation.locality,
      coordinates: toLocation.coordinates,
    });
  }

  return markers;
}

export type MapViewportAction =
  | { type: 'none' }
  | { type: 'single'; center: [number, number]; zoom: number }
  | { type: 'bounds'; sw: [number, number]; ne: [number, number] };

export function computeMapViewportAction(
  fromLocation: BengaluruLocation | null,
  toLocation: BengaluruLocation | null,
): MapViewportAction {
  const validFrom =
    fromLocation && isValidCoordinates(fromLocation.coordinates)
      ? fromLocation.coordinates
      : null;
  const validTo =
    toLocation && isValidCoordinates(toLocation.coordinates)
      ? toLocation.coordinates
      : null;

  if (validFrom && validTo) {
    const minLng = Math.min(validFrom.lng, validTo.lng);
    const maxLng = Math.max(validFrom.lng, validTo.lng);
    const minLat = Math.min(validFrom.lat, validTo.lat);
    const maxLat = Math.max(validFrom.lat, validTo.lat);

    // If both markers share nearly identical coordinates, center smoothly instead of zero-area bounds
    if (Math.abs(maxLng - minLng) < 0.0002 && Math.abs(maxLat - minLat) < 0.0002) {
      return {
        type: 'single',
        center: [validFrom.lng, validFrom.lat],
        zoom: 14.5,
      };
    }

    return {
      type: 'bounds',
      sw: [minLng, minLat],
      ne: [maxLng, maxLat],
    };
  }

  if (validFrom) {
    return {
      type: 'single',
      center: [validFrom.lng, validFrom.lat],
      zoom: 14,
    };
  }

  if (validTo) {
    return {
      type: 'single',
      center: [validTo.lng, validTo.lat],
      zoom: 14,
    };
  }

  return { type: 'none' };
}
