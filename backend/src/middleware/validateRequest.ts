import type { NextFunction, Request, Response } from 'express';
import type { ZodTypeAny } from 'zod';
import { AppError } from './errorHandler.js';

export function validateQuery<T extends ZodTypeAny>(schema: T) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const parsed = schema.safeParse(req.query);
    if (!parsed.success) {
      next(
        new AppError(
          'Invalid query parameters.',
          400,
          'VALIDATION_ERROR',
          parsed.error.flatten().fieldErrors,
        ),
      );
      return;
    }
    req.query = parsed.data as Request['query'];
    next();
  };
}

export function validateBody<T extends ZodTypeAny>(schema: T) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      next(
        new AppError(
          'Invalid request body.',
          400,
          'VALIDATION_ERROR',
          parsed.error.flatten().fieldErrors,
        ),
      );
      return;
    }
    req.body = parsed.data;
    next();
  };
}

export function validateParams<T extends ZodTypeAny>(schema: T) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const parsed = schema.safeParse(req.params);
    if (!parsed.success) {
      next(
        new AppError(
          'Invalid route parameters.',
          400,
          'VALIDATION_ERROR',
          parsed.error.flatten().fieldErrors,
        ),
      );
      return;
    }
    req.params = parsed.data as Request['params'];
    next();
  };
}

