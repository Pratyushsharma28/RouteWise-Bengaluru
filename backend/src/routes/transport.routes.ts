import { Router } from 'express';
import { z } from 'zod';
import {
  getBmtcRoutesController,
  getMetroFareController,
  getMetroJourneysController,
  getMetroLinesController,
  getMetroRouteShapesController,
  getMetroStationConnectionsController,
  getMetroStationDeparturesController,
  getMetroStationsController,
  getMetroStationTimetableController,
  getMetroStatusController,
} from '../controllers/transport.controller.js';
import { validateParams, validateQuery } from '../middleware/validateRequest.js';

const router = Router();

const booleanFlagSchema = z.enum(['true', 'false', '1', '0']).optional();
const isoDateSchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected date in YYYY-MM-DD format.')
  .optional();
const gtfsTimeSchema = z
  .string()
  .trim()
  .regex(/^\d{1,3}:[0-5]\d(:[0-5]\d)?$/, 'Expected time in HH:MM or HH:MM:SS format.')
  .optional();

const bmtcQuerySchema = z.object({
  q: z.string().trim().max(80).optional(),
});

const stationIdParamsSchema = z.object({
  stationId: z
    .string()
    .trim()
    .min(1, 'Station ID is required.')
    .max(120, 'Station ID is too long.'),
});

const metroLinesQuerySchema = z.object({
  includeShapes: booleanFlagSchema,
});

const metroStationsQuerySchema = z.object({
  line: z.string().trim().max(40).optional(),
  q: z.string().trim().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(600).optional(),
  includeNodes: booleanFlagSchema,
});

const metroTimetableQuerySchema = z.object({
  date: isoDateSchema,
});

const metroDeparturesQuerySchema = z.object({
  date: isoDateSchema,
  time: gtfsTimeSchema,
  windowMinutes: z.coerce.number().int().min(5).max(1440).optional(),
  line: z.string().trim().max(40).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

const metroShapesQuerySchema = z.object({
  routeId: z.string().trim().max(120).optional(),
});

const metroJourneysQuerySchema = z.object({
  from: z.string().trim().min(1, 'Origin station ID is required.').max(120),
  to: z.string().trim().min(1, 'Destination station ID is required.').max(120),
  date: isoDateSchema,
  time: gtfsTimeSchema,
  limit: z.coerce.number().int().min(1).max(10).optional(),
});

const metroFareQuerySchema = z.object({
  from: z.string().trim().min(1, 'Origin station ID is required.').max(120),
  to: z.string().trim().min(1, 'Destination station ID is required.').max(120),
});

router.get('/bmtc/routes', validateQuery(bmtcQuerySchema), getBmtcRoutesController);

router.get('/metro/status', getMetroStatusController);
router.get('/metro/lines', validateQuery(metroLinesQuerySchema), getMetroLinesController);
router.get('/metro/stations', validateQuery(metroStationsQuerySchema), getMetroStationsController);
router.get(
  '/metro/stations/:stationId/connections',
  validateParams(stationIdParamsSchema),
  getMetroStationConnectionsController,
);
router.get(
  '/metro/stations/:stationId/timetable',
  validateParams(stationIdParamsSchema),
  validateQuery(metroTimetableQuerySchema),
  getMetroStationTimetableController,
);
router.get(
  '/metro/stations/:stationId/departures',
  validateParams(stationIdParamsSchema),
  validateQuery(metroDeparturesQuerySchema),
  getMetroStationDeparturesController,
);
router.get('/metro/shapes', validateQuery(metroShapesQuerySchema), getMetroRouteShapesController);
router.get('/metro/journeys', validateQuery(metroJourneysQuerySchema), getMetroJourneysController);
router.get('/metro/fare', validateQuery(metroFareQuerySchema), getMetroFareController);

export default router;
