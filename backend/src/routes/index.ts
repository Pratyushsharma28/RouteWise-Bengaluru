import { Router } from 'express';
import healthRoutes from './health.routes.js';
import locationRoutes from './location.routes.js';
import journeyRoutes from './journey.routes.js';
import transportRoutes from './transport.routes.js';
import geocodingRoutes from './geocoding.routes.js';

const apiRouter = Router();

apiRouter.use('/health', healthRoutes);
apiRouter.use('/locations', locationRoutes);
apiRouter.use('/journeys', journeyRoutes);
apiRouter.use('/transport', transportRoutes);
apiRouter.use('/geocoding', geocodingRoutes);

export default apiRouter;
