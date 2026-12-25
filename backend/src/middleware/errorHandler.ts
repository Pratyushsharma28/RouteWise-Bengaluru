import type { NextFunction, Request, Response } from 'express';
import { env } from '../config/env.js';
import type { ApiErrorResponse } from '../types/index.js';

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly details?: Record<string, string[] | undefined>;

  constructor(
    message: string,
    statusCode = 500,
    code = 'INTERNAL_ERROR',
    details?: Record<string, string[] | undefined>,
  ) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export function notFoundHandler(req: Request, res: Response): void {
  const payload: ApiErrorResponse = {
    status: 'error',
    code: 'NOT_FOUND',
    message: `API endpoint not found: ${req.method} ${req.originalUrl}`,
    timestamp: new Date().toISOString(),
  };
  res.status(404).json(payload);
}

export function errorHandler(
  err: Error,
  _req: Request,
  res: Response,
  _next: NextFunction,
): void {
  if (err instanceof AppError) {
    const payload: ApiErrorResponse = {
      status: 'error',
      code: err.code,
      message: err.message,
      details: err.details,
      timestamp: new Date().toISOString(),
    };
    res.status(err.statusCode).json(payload);
    return;
  }

  if (err.message.startsWith('Origin not allowed by CORS policy')) {
    const payload: ApiErrorResponse = {
      status: 'error',
      code: 'CORS_FORBIDDEN',
      message: 'Cross-origin request blocked by server policy.',
      timestamp: new Date().toISOString(),
    };
    res.status(403).json(payload);
    return;
  }

  if (env.NODE_ENV !== 'test') {
    console.error('[RouteWise API Error]', err.message);
  }

  const payload: ApiErrorResponse = {
    status: 'error',
    code: 'INTERNAL_SERVER_ERROR',
    message:
      env.NODE_ENV === 'production'
        ? 'An unexpected server error occurred.'
        : err.message || 'An unexpected server error occurred.',
    timestamp: new Date().toISOString(),
  };

  res.status(500).json(payload);
}
