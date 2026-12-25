import type { NextFunction, Request, Response } from 'express';
import { planJourney } from '../services/journey.service.js';
import type { ApiEnvelope, JourneyPlanRequest } from '../types/index.js';

export async function planJourneyController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const body = req.body as JourneyPlanRequest;
    const data = await planJourney(body);
    const payload: ApiEnvelope<typeof data> = {
      status: data.engineReady ? 'operational' : 'placeholder',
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
