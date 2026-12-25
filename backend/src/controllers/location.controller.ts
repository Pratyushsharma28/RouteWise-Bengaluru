import type { NextFunction, Request, Response } from 'express';
import {
  findNearbyLocations,
  searchLocations,
  type NearbyLookupType,
} from '../services/location.service.js';
import type { ApiEnvelope } from '../types/index.js';

export async function searchLocationsController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    const data = await searchLocations(q);
    const payload: ApiEnvelope<typeof data> = {
      status: 'not_configured',
      milestone: '01',
      timestamp: new Date().toISOString(),
      message: data.note,
      data,
    };
    res.status(200).json(payload);
  } catch (err) {
    next(err);
  }
}

export async function findNearbyLocationsController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const { type, lat, lng, radiusMeters, limit } = req.query as unknown as {
      type: NearbyLookupType;
      lat: number;
      lng: number;
      radiusMeters: number;
      limit: number;
    };

    const data = await findNearbyLocations({
      type,
      lat,
      lng,
      radiusMeters,
      limit,
    });

    const statusCode =
      data.ok || data.state === 'not_configured' || data.state === 'schema_pending'
        ? 200
        : 503;

    const envelopeStatus: ApiEnvelope<typeof data>['status'] = data.ok
      ? 'operational'
      : data.state === 'not_configured'
        ? 'not_configured'
        : 'placeholder';

    const payload: ApiEnvelope<typeof data> = {
      status: envelopeStatus,
      milestone: '01',
      timestamp: new Date().toISOString(),
      message: data.note,
      data,
    };

    res.status(statusCode).json(payload);
  } catch (err) {
    next(err);
  }
}
