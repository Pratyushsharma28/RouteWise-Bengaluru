import type { Coordinates } from '../../types/index.js';
import type {
  BmtcFareQuote,
  BmtcIntegrationResult,
  BmtcLiveVehiclePosition,
  BmtcRoute,
  BmtcScheduleEntry,
  BmtcStop,
  IBmtcService,
} from './bmtc.types.js';

const NOT_CONFIGURED_MESSAGE =
  'BMTC data adapter is scaffolded for Milestone 01. No verified BMTC API endpoint or GTFS feed is connected yet.';

/**
 * Unconfigured BMTC integration adapter.
 * Intentionally avoids invented API URLs, credentials, or fake live bus positions.
 */
export class BmtcService implements IBmtcService {
  isConfigured(): boolean {
    return false;
  }

  async listRoutes(_query?: string): Promise<BmtcIntegrationResult<BmtcRoute[]>> {
    return {
      configured: false,
      freshness: 'unavailable',
      message: NOT_CONFIGURED_MESSAGE,
      data: [],
    };
  }

  async listStopsNear(
    _coords: Coordinates,
    _radiusMeters: number,
  ): Promise<BmtcIntegrationResult<BmtcStop[]>> {
    return {
      configured: false,
      freshness: 'unavailable',
      message: NOT_CONFIGURED_MESSAGE,
      data: [],
    };
  }

  async getSchedule(_routeId: string): Promise<BmtcIntegrationResult<BmtcScheduleEntry[]>> {
    return {
      configured: false,
      freshness: 'unavailable',
      message: NOT_CONFIGURED_MESSAGE,
      data: [],
    };
  }

  async estimateFare(
    _routeId: string,
    _fromStopId: string,
    _toStopId: string,
  ): Promise<BmtcIntegrationResult<BmtcFareQuote | null>> {
    return {
      configured: false,
      freshness: 'unavailable',
      message: NOT_CONFIGURED_MESSAGE,
      data: null,
    };
  }

  async getLiveVehiclePositions(
    _routeNumber?: string,
  ): Promise<BmtcIntegrationResult<BmtcLiveVehiclePosition[]>> {
    return {
      configured: false,
      freshness: 'unavailable',
      message: 'Live BMTC vehicle telemetry is not connected in Milestone 01.',
      data: [],
    };
  }
}

export const bmtcService = new BmtcService();
