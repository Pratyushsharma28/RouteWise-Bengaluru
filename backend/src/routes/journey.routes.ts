import { Router } from 'express';
import { z } from 'zod';
import { planJourneyController } from '../controllers/journey.controller.js';
import { validateBody } from '../middleware/validateRequest.js';

const router = Router();

const planJourneyBodySchema = z.object({
  from: z.string().trim().min(1, 'Origin is required.').max(140),
  to: z.string().trim().min(1, 'Destination is required.').max(140),
  departureTime: z.string().trim().max(64).optional(),
  sortBy: z
    .enum(['cheapest', 'fastest', 'least_walking', 'fewest_transfers'])
    .optional()
    .default('cheapest'),
  modeFilter: z
    .enum(['all', 'bmtc_only', 'metro_only', 'bus_metro'])
    .optional()
    .default('all'),
  maxFareInr: z.number().finite().positive().max(1000).optional(),
  maxWalkMeters: z.number().finite().positive().max(10000).optional(),
});

router.post('/plan', validateBody(planJourneyBodySchema), planJourneyController);

export default router;
