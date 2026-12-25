import type { Coordinates } from '../../types/index.js';

export interface MetroGeoJsonLineString {
  type: 'LineString';
  coordinates: [number, number][];
}

export interface MetroDatasetMetadata {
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

export interface MetroLine {
  lineId: string;
  code: string;
  name: string;
  colorHex: string;
  isOperational: boolean;
  routeId?: string;
  longName?: string | null;
  description?: string | null;
  routeType?: number | null;
  textColorHex?: string | null;
  tripCount?: number;
  stopCount?: number;
  shapes?: MetroRouteShape[];
}

export interface MetroStation {
  stationId: string;
  stationCode?: string;
  name: string;
  lineCodes: string[];
  isInterchange: boolean;
  hasParking?: boolean;
  hasFeederBus?: boolean;
  coordinates: Coordinates;
  parentStationId?: string | null;
  locationType?: number;
  platformCode?: string | null;
  wheelchairBoarding?: number;
  routeIds?: string[];
}

export interface MetroConnection {
  fromStationId: string;
  toStationId: string;
  lineCode: string;
  durationMinutes: number;
  distanceMeters: number;
  fromStationName?: string;
  toStationName?: string;
  routeId?: string;
  direction?: string;
  tripCount?: number;
}

export interface MetroTimetableEntry {
  stationId: string;
  lineCode: string;
  direction: string;
  firstTrainTime: string;
  lastTrainTime: string;
  peakFrequencyMinutes: number;
  offPeakFrequencyMinutes: number;
  routeId?: string;
  serviceDate?: string;
  tripCount?: number;
  peakFrequencyAvailable?: boolean;
  offPeakFrequencyAvailable?: boolean;
}

export interface MetroFareQuote {
  fromStationId: string;
  toStationId: string;
  tokenFareInr: number;
  smartCardFareInr?: number;
  currency: 'INR';
  fareId?: string;
}

export interface MetroServiceAlert {
  alertId: string;
  lineCode?: string;
  severity: 'info' | 'warning' | 'disruption';
  headline: string;
  description: string;
  publishedAt: string;
}

export interface MetroRouteShape {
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

export interface MetroDeparture {
  tripId: string;
  routeId: string;
  lineCode: string;
  routeName: string;
  colorHex: string | null;
  directionId: number | null;
  headsign: string | null;
  stopId: string;
  stopName: string;
  platformCode: string | null;
  arrivalTime: string | null;
  departureTime: string;
  departureSeconds: number;
  dayOffset: number;
  effectiveSeconds: number;
  serviceDate: string;
  serviceId: string;
  shapeId: string | null;
  minutesUntil: number | null;
}

export interface MetroDeparturesQuery {
  stationId: string;
  serviceDate?: string;
  departureTime?: string;
  windowMinutes?: number;
  lineCode?: string;
  limit?: number;
}

export interface MetroDeparturesPayload {
  stationId: string;
  serviceDate: string;
  afterTime: string;
  windowMinutes: number;
  timezone: 'Asia/Kolkata';
  departures: MetroDeparture[];
}

export interface MetroJourneyStop {
  stopId: string;
  stopName: string;
  arrivalTime: string | null;
  departureTime: string | null;
  stopSequence: number;
}

export interface MetroJourneyLeg {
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
  stops?: MetroJourneyStop[];
  distanceMeters: number;
  shapeId: string | null;
  geometrySource: 'gtfs_shape' | 'stop_sequence';
  geometry: MetroGeoJsonLineString | null;
}

export interface MetroJourneyOption {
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
  legs: MetroJourneyLeg[];
}

export interface MetroJourneySearchQuery {
  fromStationId: string;
  toStationId: string;
  serviceDate?: string;
  departureTime?: string;
  limit?: number;
}

export interface MetroStationSearchOptions {
  lineCode?: string;
  query?: string;
  limit?: number;
  includeNodes?: boolean;
}

export interface MetroIntegrationResult<T> {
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

export interface IMetroService {
  isConfigured(): boolean;
  getDatasetMetadata(): Promise<MetroIntegrationResult<MetroDatasetMetadata | null>>;
  listLines(options?: { includeShapes?: boolean }): Promise<MetroIntegrationResult<MetroLine[]>>;
  listStations(lineCode?: string): Promise<MetroIntegrationResult<MetroStation[]>>;
  searchStations(options?: MetroStationSearchOptions): Promise<MetroIntegrationResult<MetroStation[]>>;
  getConnections(stationId: string): Promise<MetroIntegrationResult<MetroConnection[]>>;
  getTimetable(stationId: string, serviceDate?: string): Promise<MetroIntegrationResult<MetroTimetableEntry[]>>;
  getScheduledDepartures(query: MetroDeparturesQuery): Promise<MetroIntegrationResult<MetroDeparturesPayload | null>>;
  getRouteShapes(routeId?: string): Promise<MetroIntegrationResult<MetroRouteShape[]>>;
  findStationJourneys(query: MetroJourneySearchQuery): Promise<MetroIntegrationResult<MetroJourneyOption[]>>;
  estimateFare(fromStationId: string, toStationId: string): Promise<MetroIntegrationResult<MetroFareQuote | null>>;
  getServiceAlerts(): Promise<MetroIntegrationResult<MetroServiceAlert[]>>;
}
