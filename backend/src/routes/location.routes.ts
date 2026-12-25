import { Router } from 'express';
import { z } from 'zod';
import {
  findNearbyLocationsController,
  searchLocationsController,
} from '../controllers/location.controller.js';
import { validateQuery } from '../middleware/validateRequest.js';

const router = Router();

const searchQuerySchema = z.object({
  q: z.string().trim().max(120).optional().default(''),
});

const nearbyQuerySchema = z.object({
  type: z.enum(['all', 'bus_stop', 'metro_station']).optional().default('all'),
  lat: z.coerce.number().finite().min(-90).max(90),
  lng: z.coerce.number().finite().min(-180).max(180),
  radiusMeters: z.coerce.number().finite().min(50).max(25000).optional().default(1200),
  limit: z.coerce.number().int().min(1).max(100).optional().default(20),
});

router.get('/search', validateQuery(searchQuerySchema), searchLocationsController);
router.get('/nearby', validateQuery(nearbyQuerySchema), findNearbyLocationsController);

export default router;
