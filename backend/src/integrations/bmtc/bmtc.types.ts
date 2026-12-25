import type { Coordinates } from '../../types/index.js';

export type BmtcServiceClass =
  | 'ordinary'
  | 'vajra_ac'
  | 'vayu_vajra'
  | 'feeder'
  | 'express'
  | 'other';

export interface BmtcStop {
  stopId: string;
  name: string;
  locality?: string;
  coordinates: Coordinates;
  accessible?: boolean;
}

export interface BmtcRoute {
  routeId: string;
  routeNumber: string;
  routeName: string;
  serviceClass: BmtcServiceClass;
  originStopId: string;
  destinationStopId: string;
  stopCount?: number;
}

export interface BmtcScheduleEntry {
  routeId: string;
  departureTime: string;
  direction: 'outbound' | 'inbound' | 'circular';
  headwayMinutes?: number;
  serviceDay: 'weekday' | 'saturday' | 'sunday' | 'holiday';
}

export interface BmtcFareQuote {
  routeId: string;
  serviceClass: BmtcServiceClass;
  fromStopId: string;
  toStopId: string;
  fareInr: number;
  currency: 'INR';
  source: 'official_tariff' | 'unconfigured';
}

export interface BmtcLiveVehiclePosition {
  vehicleId: string;
  routeNumber: string;
  coordinates: Coordinates;
  headingDegrees?: number;
  speedKmh?: number;
  observedAt: string;
}

export interface BmtcIntegrationResult<T> {
  configured: boolean;
  freshness: 'live' | 'scheduled' | 'unavailable';
  message: string;
  data: T;
}

export interface IBmtcService {
  isConfigured(): boolean;
  listRoutes(query?: string): Promise<BmtcIntegrationResult<BmtcRoute[]>>;
  listStopsNear(coords: Coordinates, radiusMeters: number): Promise<BmtcIntegrationResult<BmtcStop[]>>;
  getSchedule(routeId: string): Promise<BmtcIntegrationResult<BmtcScheduleEntry[]>>;
  estimateFare(routeId: string, fromStopId: string, toStopId: string): Promise<BmtcIntegrationResult<BmtcFareQuote | null>>;
  getLiveVehiclePositions(routeNumber?: string): Promise<BmtcIntegrationResult<BmtcLiveVehiclePosition[]>>;
}
