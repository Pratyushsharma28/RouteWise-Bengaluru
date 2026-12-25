import { Router } from 'express';
import { z } from 'zod';
import { env } from '../config/env.js';
import { createGeocodingControllers } from '../controllers/geocoding.controller.js';
import { createClientRateLimiter } from '../integrations/geocoding/geocoding.throttle.js';
import { validateQuery } from '../middleware/validateRequest.js';
import {
  geocodingService,
  type GeocodingService,
} from '../services/geocoding.service.js';

const strictNumber = (min: number, max: number, label: string) =>
  z.preprocess(
    (value) => {
      if (value === undefined || value === null) return undefined;
      if (typeof value === 'string') {
        const trimmed = value.trim();
        if (trimmed === '') return Number.NaN;
        return Number(trimmed);
      }
      return value;
    },
    z
      .number()
      .finite(`${label} must be a valid number.`)
      .min(min, `${label} must be at least ${min}.`)
      .max(max, `${label} must be at most ${max}.`),
  );

const optionalStrictNumber = (min: number, max: number, label: string) =>
  z.preprocess(
    (value) => {
      if (value === undefined || value === null) return undefined;
      if (typeof value === 'string') {
        const trimmed = value.trim();
        if (trimmed === '') return Number.NaN;
        return Number(trimmed);
      }
      return value;
    },
    z
      .number()
      .finite(`${label} must be a valid number.`)
      .min(min, `${label} must be at least ${min}.`)
      .max(max, `${label} must be at most ${max}.`)
      .optional(),
  );

export const geocodingSearchQuerySchema = z
  .object({
    q: z
      .string({ message: 'Search query q is required.' })
      .trim()
      .min(2, 'Search query must be at least 2 characters.')
      .max(120, 'Search query must be 120 characters or fewer.'),
    limit: z.preprocess(
      (value) => {
        if (value === undefined || value === null) return undefined;
        if (typeof value === 'string' && value.trim() === '') return Number.NaN;
        return Number(value);
      },
      z
        .number()
        .int('limit must be a whole number.')
        .min(1, 'limit must be at least 1.')
        .max(10, 'limit must be at most 10.')
        .optional()
        .default(6),
    ),
    lat: optionalStrictNumber(-90, 90, 'lat'),
    lng: optionalStrictNumber(-180, 180, 'lng'),
  })
  .superRefine((data, ctx) => {
    const hasLat = data.lat !== undefined;
    const hasLng = data.lng !== undefined;
    if (hasLat !== hasLng) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: hasLat ? ['lng'] : ['lat'],
        message: 'Both lat and lng must be provided together when biasing search.',
      });
    }
  });

export const geocodingReverseQuerySchema = z.object({
  lat: strictNumber(-90, 90, 'lat'),
  lng: strictNumber(-180, 180, 'lng'),
});

export const geocodingHealthQuerySchema = z.object({
  probe: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
});

export function createGeocodingRouter(options: {
  service?: GeocodingService;
  rateLimitPerMin?: number;
  now?: () => number;
} = {}): Router {
  const router = Router();
  const controllers = createGeocodingControllers(
    options.service ?? geocodingService,
  );
  const limiter = createClientRateLimiter({
    maxRequests: options.rateLimitPerMin ?? env.GEOCODING_RATE_LIMIT_PER_MIN,
    windowMs: 60_000,
    now: options.now,
  });

  router.get(
    '/search',
    limiter,
    validateQuery(geocodingSearchQuerySchema),
    controllers.searchGeocodingController,
  );
  router.get(
    '/reverse',
    limiter,
    validateQuery(geocodingReverseQuerySchema),
    controllers.reverseGeocodingController,
  );
  router.get(
    '/health',
    validateQuery(geocodingHealthQuerySchema),
    controllers.geocodingHealthController,
  );

  return router;
}

export default createGeocodingRouter();
