import type { NextFunction, Request, Response } from 'express';
import { GeocodingProviderError } from '../integrations/geocoding/geocoding.types.js';
import { AppError } from '../middleware/errorHandler.js';
import {
  geocodingService,
  type GeocodingService,
} from '../services/geocoding.service.js';

function mapGeocodingError(err: unknown): Error {
  if (err instanceof GeocodingProviderError) {
    return new AppError(err.message, err.statusCode, err.code);
  }
  return err instanceof Error
    ? err
    : new AppError('Unexpected geocoding error.', 500, 'GEOCODING_ERROR');
}

export function createGeocodingControllers(service: GeocodingService) {
  return {
    async searchGeocodingController(
      req: Request,
      res: Response,
      next: NextFunction,
    ): Promise<void> {
      try {
        const { q, limit, lat, lng } = req.query as unknown as {
          q: string;
          limit: number;
          lat?: number;
          lng?: number;
        };

        const data = await service.search({
          query: q,
          limit,
          lat,
          lng,
        });

        res.status(200).json({
          status: 'success',
          data,
        });
      } catch (err) {
        next(mapGeocodingError(err));
      }
    },

    async reverseGeocodingController(
      req: Request,
      res: Response,
      next: NextFunction,
    ): Promise<void> {
      try {
        const { lat, lng } = req.query as unknown as {
          lat: number;
          lng: number;
        };

        const data = await service.reverse({ lat, lng });

        res.status(200).json({
          status: 'success',
          data,
        });
      } catch (err) {
        next(mapGeocodingError(err));
      }
    },

    async geocodingHealthController(
      req: Request,
      res: Response,
      next: NextFunction,
    ): Promise<void> {
      try {
        const { probe } = req.query as unknown as { probe?: boolean };
        const data = await service.getHealth({ probe: Boolean(probe) });

        res.status(data.status === 'unavailable' ? 503 : 200).json({
          status: data.status === 'operational' ? 'operational' : data.status,
          data,
        });
      } catch (err) {
        next(mapGeocodingError(err));
      }
    },
  };
}

const defaultControllers = createGeocodingControllers(geocodingService);

export const searchGeocodingController = defaultControllers.searchGeocodingController;
export const reverseGeocodingController = defaultControllers.reverseGeocodingController;
export const geocodingHealthController = defaultControllers.geocodingHealthController;
