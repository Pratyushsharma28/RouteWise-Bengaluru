import type { NextFunction, Request, Response } from 'express';
import {
  getDatabaseHealthSnapshot,
  getHealthSnapshot,
} from '../services/health.service.js';
import type { ApiEnvelope } from '../types/index.js';

export function getHealth(_req: Request, res: Response): void {
  const data = getHealthSnapshot();
  const payload: ApiEnvelope<typeof data> = {
    status: 'operational',
    milestone: '01',
    timestamp: new Date().toISOString(),
    message: 'RouteWise Bengaluru API is operational.',
    data,
  };
  res.status(200).json(payload);
}

export async function getDatabaseHealth(
  _req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const dbStatus = await getDatabaseHealthSnapshot();
    const statusCode =
      dbStatus.state === 'connected' ||
      dbStatus.state === 'schema_pending' ||
      dbStatus.state === 'not_configured'
        ? 200
        : 503;

    const envelopeStatus: ApiEnvelope<typeof dbStatus>['status'] =
      dbStatus.state === 'connected'
        ? 'operational'
        : dbStatus.state === 'not_configured'
          ? 'not_configured'
          : 'placeholder';

    const payload: ApiEnvelope<typeof dbStatus> = {
      status: envelopeStatus,
      milestone: '01',
      timestamp: new Date().toISOString(),
      message: dbStatus.note,
      data: dbStatus,
    };

    res.status(statusCode).json(payload);
  } catch (err) {
    next(err);
  }
}
