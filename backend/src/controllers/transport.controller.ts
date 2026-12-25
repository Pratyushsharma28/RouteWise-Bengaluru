import type { NextFunction, Request, Response } from 'express';
import type { MetroIntegrationResult } from '../integrations/metro/metro.types.js';
import {
  findMetroJourneys,
  getBmtcRoutes,
  getMetroDatasetStatus,
  getMetroFare,
  getMetroLines,
  getMetroRouteShapes,
  getMetroStationConnections,
  getMetroStationDepartures,
  getMetroStations,
  getMetroStationTimetable,
} from '../services/transport.service.js';
import type { ApiEnvelope, ApiErrorResponse, ApiStatus } from '../types/index.js';

const VALIDATION_ERROR_CODES = new Set([
  'INVALID_STATION_ID',
  'INVALID_DATE',
  'INVALID_TIME',
  'SAME_STATION',
]);

const TRANSIENT_ERROR_CODES = new Set(['TIMEOUT', 'UNAVAILABLE', 'UNAUTHORIZED']);

function resolveEnvelopeStatus<T>(result: MetroIntegrationResult<T>): ApiStatus {
  if (result.freshness === 'scheduled' || result.freshness === 'live') {
    return 'operational';
  }
  if (!result.configured) {
    return 'not_configured';
  }
  return 'placeholder';
}

function sendMetroResult<T>(res: Response, result: MetroIntegrationResult<T>): void {
  if (result.errorCode && VALIDATION_ERROR_CODES.has(result.errorCode)) {
    const errorPayload: ApiErrorResponse = {
      status: 'error',
      code: result.errorCode,
      message: result.message,
      timestamp: new Date().toISOString(),
    };
    res.status(400).json(errorPayload);
    return;
  }

  if (result.errorCode && TRANSIENT_ERROR_CODES.has(result.errorCode)) {
    const errorPayload: ApiErrorResponse = {
      status: 'error',
      code: result.errorCode,
      message: result.message,
      timestamp: new Date().toISOString(),
    };
    res.status(503).json(errorPayload);
    return;
  }

  const payload: ApiEnvelope<MetroIntegrationResult<T>> = {
    status: resolveEnvelopeStatus(result),
    milestone: '01',
    timestamp: new Date().toISOString(),
    message: result.message,
    data: result,
  };
  res.status(200).json(payload);
}

function readOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function readOptionalNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function readOptionalBoolean(value: unknown): boolean {
  return value === true || value === 'true' || value === '1';
}

export async function getBmtcRoutesController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const q = readOptionalString(req.query.q);
    const data = await getBmtcRoutes(q);
    const payload: ApiEnvelope<typeof data> = {
      status: 'not_configured',
      milestone: '01',
      timestamp: new Date().toISOString(),
      message: data.message,
      data,
    };
    res.status(200).json(payload);
  } catch (err) {
    next(err);
  }
}

export async function getMetroStatusController(
  _req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const result = await getMetroDatasetStatus();
    sendMetroResult(res, result);
  } catch (err) {
    next(err);
  }
}

export async function getMetroLinesController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const includeShapes = readOptionalBoolean(req.query.includeShapes);
    const result = await getMetroLines(includeShapes);
    sendMetroResult(res, result);
  } catch (err) {
    next(err);
  }
}

export async function getMetroStationsController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const lineCode = readOptionalString(req.query.line);
    const query = readOptionalString(req.query.q);
    const limit = readOptionalNumber(req.query.limit);
    const includeNodes = readOptionalBoolean(req.query.includeNodes);

    const hasSearchOptions =
      query !== undefined || limit !== undefined || includeNodes;

    const result = hasSearchOptions
      ? await getMetroStations({ lineCode, query, limit, includeNodes })
      : await getMetroStations(lineCode);

    sendMetroResult(res, result);
  } catch (err) {
    next(err);
  }
}

export async function getMetroStationConnectionsController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const stationId = String(req.params.stationId ?? '');
    const result = await getMetroStationConnections(stationId);
    sendMetroResult(res, result);
  } catch (err) {
    next(err);
  }
}

export async function getMetroStationTimetableController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const stationId = String(req.params.stationId ?? '');
    const serviceDate = readOptionalString(req.query.date);
    const result = await getMetroStationTimetable(stationId, serviceDate);
    sendMetroResult(res, result);
  } catch (err) {
    next(err);
  }
}

export async function getMetroStationDeparturesController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const stationId = String(req.params.stationId ?? '');
    const result = await getMetroStationDepartures({
      stationId,
      serviceDate: readOptionalString(req.query.date),
      departureTime: readOptionalString(req.query.time),
      windowMinutes: readOptionalNumber(req.query.windowMinutes),
      lineCode: readOptionalString(req.query.line),
      limit: readOptionalNumber(req.query.limit),
    });
    sendMetroResult(res, result);
  } catch (err) {
    next(err);
  }
}

export async function getMetroRouteShapesController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const routeId = readOptionalString(req.query.routeId);
    const result = await getMetroRouteShapes(routeId);
    sendMetroResult(res, result);
  } catch (err) {
    next(err);
  }
}

export async function getMetroJourneysController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const result = await findMetroJourneys({
      fromStationId: String(req.query.from ?? ''),
      toStationId: String(req.query.to ?? ''),
      serviceDate: readOptionalString(req.query.date),
      departureTime: readOptionalString(req.query.time),
      limit: readOptionalNumber(req.query.limit),
    });
    sendMetroResult(res, result);
  } catch (err) {
    next(err);
  }
}

export async function getMetroFareController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const fromStationId = String(req.query.from ?? '');
    const toStationId = String(req.query.to ?? '');
    const result = await getMetroFare(fromStationId, toStationId);
    sendMetroResult(res, result);
  } catch (err) {
    next(err);
  }
}
