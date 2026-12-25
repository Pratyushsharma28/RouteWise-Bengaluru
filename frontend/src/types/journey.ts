export type AppRoute = 'home' | 'plan' | 'about';

export interface Coordinates {
  lat: number;
  lng: number;
}

export type LocationKind =
  | 'area'
  | 'metro_station'
  | 'bus_hub'
  | 'landmark'
  | 'locality'
  | 'station'
  | 'airport'
  | 'bus_stop'
  | 'road'
  | 'park'
  | 'place';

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

export interface BengaluruLocation {
  id: string;
  name: string;
  locality: string;
  displayName?: string;
  category?: string;
  address?: GeocodingAddress;
  provider?: string;
  providerId?: string;
  kind: LocationKind;
  coordinates: Coordinates;
  metroLine?: 'purple' | 'green' | 'interchange';
  nearestMetroId?: string;
  nearestBusStopId?: string;
  isDemo?: boolean;
}

export interface DetectedCurrentLocation {
  coordinates: Coordinates;
  accuracyMeters?: number;
  displayName: string | null;
  name: string | null;
  address: GeocodingAddress | null;
  provider?: string;
  providerId?: string;
  reverseStatus: 'idle' | 'loading' | 'resolved' | 'not_found' | 'error';
  reverseError?: string | null;
}

export type TransportMode = 'bmtc' | 'metro' | 'walk';

export type JourneyCategory =
  | 'bmtc_only'
  | 'metro_only'
  | 'bmtc_metro'
  | 'bmtc_walk'
  | 'metro_walk';

export type ModeFilterOption =
  | 'all'
  | 'bmtc_only'
  | 'metro_only'
  | 'bus_metro';

export type SortOption =
  | 'cheapest'
  | 'fastest'
  | 'least_walking'
  | 'fewest_transfers';

export interface JourneyLegStop {
  stopId: string;
  stopName: string;
  arrivalTime: string | null;
  departureTime: string | null;
  stopSequence: number;
}

export interface JourneyLeg {
  id: string;
  mode: TransportMode;
  label: string;
  lineOrRoute: string;
  fromName: string;
  toName: string;
  departureTime?: string;
  arrivalTime?: string;
  durationMinutes: number;
  distanceMeters: number;
  fareInr: number | null;
  stopsCount?: number;
  stops?: JourneyLegStop[];
  colorHex: string;
  geometrySource?: 'gtfs_shape' | 'stop_sequence';
  path: [number, number][]; // [lng, lat] for MapLibre GL JS
}

export interface JourneyOption {
  id: string;
  category: JourneyCategory;
  title: string;
  summary: string;
  totalFareInr: number | null;
  fareSource?: 'gtfs_verified' | 'unavailable' | 'demonstration';
  durationMinutes: number;
  walkingDistanceMeters: number;
  transfers: number;
  transferStationName?: string;
  modes: TransportMode[];
  freshnessLabel: string;
  freshnessKind: 'demonstration' | 'scheduled_gtfs';
  legs: JourneyLeg[];
  departureLabel: string;
  arrivalLabel: string;
}

export interface JourneyFilterState {
  modeFilter: ModeFilterOption;
  maxFareInr: number;
  maxWalkMeters: number;
  sortBy: SortOption;
}

export interface TransitStopMarker {
  id: string;
  name: string;
  type: 'bus_stop' | 'metro_station';
  lineLabel?: string;
  coordinates: Coordinates;
  isDemo: true;
}

export interface MetroGeoJsonLineString {
  type: 'LineString';
  coordinates: [number, number][];
}

export interface MetroDatasetMetadataApi {
  importId: string;
  provider: 'metro';
  feedVersion: string | null;
  feedStartDate: string | null;
  feedEndDate: string | null;
  feedTimezone: string;
  sourceUrl: string | null;
  licenseName: string | null;
  licenseUrl: string | null;
  attribution: string | null;
  isCommunityMaintained: boolean;
  isOfficialLiveFeed: boolean;
  recordCounts: Record<string, number>;
  activatedAt: string | null;
}

export interface MetroRouteShapeApi {
  routeId: string;
  lineCode: string;
  routeName: string;
  colorHex: string | null;
  shapeId: string;
  directionId: number | null;
  headsign: string | null;
  pointCount: number;
  totalDistanceMeters: number;
  geometry: MetroGeoJsonLineString;
}

export interface MetroLineApi {
  lineId: string;
  code: string;
  name: string;
  colorHex: string;
  isOperational: boolean;
  routeId?: string;
  tripCount?: number;
  stopCount?: number;
  shapes?: MetroRouteShapeApi[];
}

export interface MetroStationApi {
  stationId: string;
  stationCode?: string;
  name: string;
  lineCodes: string[];
  isInterchange: boolean;
  coordinates: Coordinates;
  parentStationId?: string | null;
  locationType?: number;
  platformCode?: string | null;
  wheelchairBoarding?: number;
  routeIds?: string[];
}

export interface MetroJourneyLegApi {
  tripId: string;
  routeId: string;
  lineCode: string;
  routeName: string;
  colorHex: string | null;
  directionId: number | null;
  headsign: string | null;
  fromStopId: string;
  fromStopName: string;
  toStopId: string;
  toStopName: string;
  departureTime: string;
  arrivalTime: string;
  departureSeconds: number;
  arrivalSeconds: number;
  durationSeconds: number;
  stopsCount: number;
  stops?: JourneyLegStop[];
  distanceMeters: number;
  shapeId: string | null;
  geometrySource: 'gtfs_shape' | 'stop_sequence';
  geometry: MetroGeoJsonLineString | null;
}

export interface MetroJourneyOptionApi {
  itineraryId: string;
  transfers: number;
  serviceDate: string;
  departureTime: string;
  arrivalTime: string;
  departureSeconds: number;
  arrivalSeconds: number;
  totalDurationSeconds: number;
  totalDurationMinutes: number;
  totalDistanceMeters: number;
  legs: MetroJourneyLegApi[];
}

export interface MetroFareQuoteApi {
  fromStationId: string;
  toStationId: string;
  tokenFareInr: number;
  smartCardFareInr?: number;
  currency: 'INR';
  fareId?: string;
}

export interface MetroIntegrationResultApi<T> {
  configured: boolean;
  freshness: 'live' | 'scheduled' | 'unavailable';
  message: string;
  data: T;
  source?: 'supabase_gtfs' | 'none';
  importId?: string | null;
  feedVersion?: string | null;
  serviceDate?: string;
  cached?: boolean;
  errorCode?: string;
}

export interface JourneyPlanApiData {
  engineReady: boolean;
  algorithm: 'multi_criteria_pending' | 'metro_gtfs_schedule';
  note: string;
  itineraries: MetroJourneyOptionApi[];
}

