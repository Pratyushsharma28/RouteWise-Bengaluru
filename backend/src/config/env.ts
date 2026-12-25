import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

const optionalUrlSchema = z
  .string()
  .trim()
  .optional()
  .default('')
  .refine(
    (value) => {
      if (!value) return true;
      try {
        const parsed = new URL(value);
        return parsed.protocol === 'https:' || parsed.protocol === 'http:';
      } catch {
        return false;
      }
    },
    { message: 'SUPABASE_URL must be a valid http:// or https:// URL when provided.' },
  );

const optionalPhotonUrlSchema = z
  .string()
  .trim()
  .optional()
  .default('https://photon.komoot.io')
  .refine(
    (value) => {
      if (!value) return true;
      try {
        const parsed = new URL(value);
        return parsed.protocol === 'https:' || parsed.protocol === 'http:';
      } catch {
        return false;
      }
    },
    { message: 'PHOTON_BASE_URL must be a valid http:// or https:// URL.' },
  );

const envSchema = z.object({
  PORT: z.coerce.number().int().positive().max(65535).default(5000),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  SUPABASE_URL: optionalUrlSchema,
  SUPABASE_SECRET_KEY: z.string().trim().optional().default(''),
  SUPABASE_SERVICE_ROLE_KEY: z.string().trim().optional().default(''),
  FRONTEND_URL: z.string().trim().optional().default(''),
  MAP_TILE_URL: z.string().trim().optional().default(''),
  MAP_TILE_API_KEY: z.string().trim().optional().default(''),
  GEOCODING_PROVIDER: z.enum(['photon', 'disabled']).optional().default('photon'),
  PHOTON_BASE_URL: optionalPhotonUrlSchema,
  GEOCODING_API_KEY: z.string().trim().optional().default(''),
  GEOCODING_TIMEOUT_MS: z.coerce.number().int().min(500).max(15000).optional().default(5000),
  GEOCODING_CACHE_TTL_MS: z.coerce.number().int().min(1000).max(86_400_000).optional().default(300_000),
  GEOCODING_MIN_INTERVAL_MS: z.coerce.number().int().min(0).max(5000).optional().default(150),
  GEOCODING_MAX_CONCURRENCY: z.coerce.number().int().min(1).max(10).optional().default(2),
  GEOCODING_RATE_LIMIT_PER_MIN: z.coerce.number().int().min(1).max(300).optional().default(30),
});

export type SupabaseKeySource = 'secret_key' | 'service_role_key' | 'none';
export type GeocodingProviderName = 'photon' | 'disabled';

export interface ResolvedSupabaseConfig {
  url: string;
  key: string;
  keySource: SupabaseKeySource;
  configured: boolean;
}

export interface ResolvedGeocodingConfig {
  provider: GeocodingProviderName;
  baseUrl: string;
  apiKey: string;
  timeoutMs: number;
  cacheTtlMs: number;
  minIntervalMs: number;
  maxConcurrency: number;
  rateLimitPerMin: number;
  configured: boolean;
}

/**
 * Resolves Supabase server credentials cleanly from any env map.
 * Prefers SUPABASE_SECRET_KEY and preserves backward compatibility with
 * SUPABASE_SERVICE_ROLE_KEY. Never exposes key values in logs or API responses.
 */
export function resolveSupabaseConfig(
  sourceEnv: {
    SUPABASE_URL?: string;
    SUPABASE_SECRET_KEY?: string;
    SUPABASE_SERVICE_ROLE_KEY?: string;
  } = process.env,
): ResolvedSupabaseConfig {
  const url = (sourceEnv.SUPABASE_URL ?? '').trim();
  const secretKey = (sourceEnv.SUPABASE_SECRET_KEY ?? '').trim();
  const serviceRoleKey = (sourceEnv.SUPABASE_SERVICE_ROLE_KEY ?? '').trim();

  let key = '';
  let keySource: SupabaseKeySource = 'none';

  if (secretKey) {
    key = secretKey;
    keySource = 'secret_key';
  } else if (serviceRoleKey) {
    key = serviceRoleKey;
    keySource = 'service_role_key';
  }

  return {
    url,
    key,
    keySource,
    configured: Boolean(url && key),
  };
}

export function isValidSupabaseUrl(url: string): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function isValidHttpUrl(url: string): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

/**
 * Resolves geocoding provider settings server-side.
 * Defaults to Photon by Komoot public endpoint; ready for commercial or self-hosted URLs.
 */
export function resolveGeocodingConfig(
  sourceEnv: {
    GEOCODING_PROVIDER?: string;
    PHOTON_BASE_URL?: string;
    GEOCODING_API_KEY?: string;
    GEOCODING_TIMEOUT_MS?: number | string;
    GEOCODING_CACHE_TTL_MS?: number | string;
    GEOCODING_MIN_INTERVAL_MS?: number | string;
    GEOCODING_MAX_CONCURRENCY?: number | string;
    GEOCODING_RATE_LIMIT_PER_MIN?: number | string;
  } = process.env,
): ResolvedGeocodingConfig {
  const rawProvider = (sourceEnv.GEOCODING_PROVIDER ?? 'photon').trim().toLowerCase();
  const provider: GeocodingProviderName = rawProvider === 'disabled' ? 'disabled' : 'photon';
  const baseUrl = (sourceEnv.PHOTON_BASE_URL ?? 'https://photon.komoot.io')
    .trim()
    .replace(/\/+$/, '');
  const apiKey = (sourceEnv.GEOCODING_API_KEY ?? '').trim();

  const parseIntOrDefault = (raw: number | string | undefined, fallback: number, min: number, max: number) => {
    const num = Number(raw);
    if (!Number.isFinite(num)) return fallback;
    return Math.min(max, Math.max(min, Math.trunc(num)));
  };

  return {
    provider,
    baseUrl,
    apiKey,
    timeoutMs: parseIntOrDefault(sourceEnv.GEOCODING_TIMEOUT_MS, 5000, 500, 15000),
    cacheTtlMs: parseIntOrDefault(sourceEnv.GEOCODING_CACHE_TTL_MS, 300_000, 1000, 86_400_000),
    minIntervalMs: parseIntOrDefault(sourceEnv.GEOCODING_MIN_INTERVAL_MS, 150, 0, 5000),
    maxConcurrency: parseIntOrDefault(sourceEnv.GEOCODING_MAX_CONCURRENCY, 2, 1, 10),
    rateLimitPerMin: parseIntOrDefault(sourceEnv.GEOCODING_RATE_LIMIT_PER_MIN, 30, 1, 300),
    configured: provider === 'photon' && isValidHttpUrl(baseUrl),
  };
}

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error('Invalid environment configuration:', parsed.error.flatten().fieldErrors);
  throw new Error('Backend environment validation failed.');
}

const supabaseConfig = resolveSupabaseConfig(parsed.data);
const geocodingConfig = resolveGeocodingConfig(parsed.data);

export const env = {
  PORT: parsed.data.PORT,
  NODE_ENV: parsed.data.NODE_ENV,
  SUPABASE_URL: supabaseConfig.url,
  SUPABASE_SECRET_KEY: parsed.data.SUPABASE_SECRET_KEY,
  SUPABASE_SERVICE_ROLE_KEY: parsed.data.SUPABASE_SERVICE_ROLE_KEY,
  SUPABASE_KEY_SOURCE: supabaseConfig.keySource,
  isSupabaseConfigured: supabaseConfig.configured,
  FRONTEND_URL: parsed.data.FRONTEND_URL,
  MAP_TILE_URL: parsed.data.MAP_TILE_URL,
  MAP_TILE_API_KEY: parsed.data.MAP_TILE_API_KEY,
  isMapTileConfigured: Boolean(parsed.data.MAP_TILE_URL),
  GEOCODING_PROVIDER: geocodingConfig.provider,
  PHOTON_BASE_URL: geocodingConfig.baseUrl,
  GEOCODING_API_KEY: geocodingConfig.apiKey,
  GEOCODING_TIMEOUT_MS: geocodingConfig.timeoutMs,
  GEOCODING_CACHE_TTL_MS: geocodingConfig.cacheTtlMs,
  GEOCODING_MIN_INTERVAL_MS: geocodingConfig.minIntervalMs,
  GEOCODING_MAX_CONCURRENCY: geocodingConfig.maxConcurrency,
  GEOCODING_RATE_LIMIT_PER_MIN: geocodingConfig.rateLimitPerMin,
  isGeocodingConfigured: geocodingConfig.configured,
};

export type AppEnv = typeof env;
