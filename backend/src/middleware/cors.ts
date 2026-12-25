import cors, { type CorsOptions, type CorsOptionsDelegate } from 'cors';
import type { Request } from 'express';
import { env } from '../config/env.js';

function getAllowedOrigins(): string[] {
  const defaults = [
    'http://localhost:3000',
    'http://localhost:5173',
    'http://127.0.0.1:3000',
    'http://127.0.0.1:5173',
  ];

  const envOrigins: string[] = [];
  if (env.FRONTEND_URL) {
    envOrigins.push(
      ...env.FRONTEND_URL.split(',')
        .map((origin) => origin.trim())
        .filter(Boolean),
    );
  }

  // Allow the hosted runtime URL when injected (e.g. Cloud Run / AI Studio preview)
  if (process.env.APP_URL) {
    envOrigins.push(process.env.APP_URL.trim());
  }

  return Array.from(new Set([...defaults, ...envOrigins]));
}

function isSameHostOrigin(origin: string, req: Request): boolean {
  try {
    const originHost = new URL(origin).host.toLowerCase();
    const forwardedHost = req.headers['x-forwarded-host'];
    const rawHost = Array.isArray(forwardedHost)
      ? forwardedHost[0]
      : forwardedHost || req.headers.host || '';
    const candidateHosts = rawHost
      .split(',')
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean);

    return candidateHosts.includes(originHost);
  } catch {
    return false;
  }
}

export function createCorsMiddleware() {
  const allowedOrigins = getAllowedOrigins();

  const delegate: CorsOptionsDelegate<Request> = (req, callback) => {
    const origin = req.headers.origin;
    const baseOptions: CorsOptions = {
      methods: ['GET', 'POST', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization'],
      credentials: false,
      maxAge: 600,
    };

    // Allow same-origin requests, direct server probes, and curl without Origin
    if (!origin) {
      callback(null, { ...baseOptions, origin: true });
      return;
    }

    if (allowedOrigins.includes(origin) || isSameHostOrigin(origin, req)) {
      callback(null, { ...baseOptions, origin: true });
      return;
    }

    callback(new Error(`Origin not allowed by CORS policy: ${origin}`));
  };

  return cors(delegate);
}
