import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import {
  isValidSupabaseUrl,
  resolveSupabaseConfig,
  type ResolvedSupabaseConfig,
  type SupabaseKeySource,
} from '../config/env.js';

let cachedClient: SupabaseClient | null = null;
let cachedSignature = '';

export type DatabaseHealthState =
  | 'not_configured'
  | 'connected'
  | 'schema_pending'
  | 'unauthorized'
  | 'unavailable';

export interface DatabaseStatus {
  provider: 'supabase-postgresql-postgis';
  configured: boolean;
  connected: boolean;
  state: DatabaseHealthState;
  keySource: SupabaseKeySource;
  postgisVersion?: string | null;
  schemaReady?: boolean;
  latencyMs?: number;
  note: string;
}

function assertServerSideRuntime(): void {
  if (typeof (globalThis as { window?: unknown }).window !== 'undefined') {
    throw new Error(
      'Privileged Supabase server client must never be instantiated in a browser context.',
    );
  }
}

/**
 * Creates a server-side Supabase client with session persistence disabled.
 * Uses SUPABASE_SECRET_KEY when available, falling back to SUPABASE_SERVICE_ROLE_KEY.
 */
export function createSupabaseServerClient(
  config: ResolvedSupabaseConfig = resolveSupabaseConfig(),
): SupabaseClient | null {
  assertServerSideRuntime();

  if (!config.configured) {
    return null;
  }

  if (!isValidSupabaseUrl(config.url)) {
    throw new Error('SUPABASE_URL must be a valid http:// or https:// URL.');
  }

  return createClient(config.url, config.key, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
    global: {
      headers: {
        'X-Client-Info': 'routewise-bengaluru-backend/0.1.0',
      },
    },
  });
}

/**
 * Lazily returns a cached server-side Supabase client when credentials are configured.
 * Re-creates the client automatically if environment credentials change (e.g. in tests).
 */
export function getSupabaseClient(): SupabaseClient | null {
  assertServerSideRuntime();

  const config = resolveSupabaseConfig();
  if (!config.configured) {
    return null;
  }

  const signature = `${config.url}::${config.keySource}::${config.key.length}`;
  if (!cachedClient || cachedSignature !== signature) {
    cachedClient = createSupabaseServerClient(config);
    cachedSignature = signature;
  }

  return cachedClient;
}

export function resetSupabaseClientCache(): void {
  cachedClient = null;
  cachedSignature = '';
}

export function getDatabaseStatus(): DatabaseStatus {
  const config = resolveSupabaseConfig();

  if (!config.configured) {
    return {
      provider: 'supabase-postgresql-postgis',
      configured: false,
      connected: false,
      state: 'not_configured',
      keySource: config.keySource,
      note: 'Supabase credentials are not configured. Set SUPABASE_URL and SUPABASE_SECRET_KEY (or legacy SUPABASE_SERVICE_ROLE_KEY) in the backend environment.',
    };
  }

  if (!isValidSupabaseUrl(config.url)) {
    return {
      provider: 'supabase-postgresql-postgis',
      configured: false,
      connected: false,
      state: 'unavailable',
      keySource: config.keySource,
      note: 'SUPABASE_URL format is invalid. Expected an http:// or https:// URL.',
    };
  }

  return {
    provider: 'supabase-postgresql-postgis',
    configured: true,
    connected: false,
    state: 'schema_pending',
    keySource: config.keySource,
    note: 'Supabase credentials detected. Run GET /api/health/database to execute a live connectivity probe.',
  };
}
