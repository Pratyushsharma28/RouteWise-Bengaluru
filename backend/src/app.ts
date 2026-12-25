import express, { type Express } from 'express';
import { createCorsMiddleware } from './middleware/cors.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import apiRouter from './routes/index.js';

export interface CreateAppOptions {
  /**
   * When mounted alongside Vite middleware (e.g. root preview server),
   * leave false so non-/api requests continue to the frontend handler.
   */
  attachNotFound?: boolean;
}

export function createApp(options: CreateAppOptions = {}): Express {
  const { attachNotFound = true } = options;
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '256kb' }));
  app.use(express.urlencoded({ extended: false, limit: '64kb' }));

  app.use('/api', createCorsMiddleware(), apiRouter);

  if (attachNotFound) {
    app.use('/api/*', notFoundHandler);
    app.use(notFoundHandler);
    app.use(errorHandler);
  } else {
    app.use('/api/*', notFoundHandler);
    app.use('/api', errorHandler);
  }

  return app;
}
