import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  isValidSupabaseUrl,
  resolveSupabaseConfig,
} from '../src/config/env.js';
import {
  createSupabaseServerClient,
  getDatabaseStatus,
  resetSupabaseClientCache,
} from '../src/database/supabase.js';
import { SupabaseDatabaseService } from '../src/database/database.service.js';
import { createApp } from '../src/app.js';

function createMockSupabaseClient(overrides: {
  rpc?: (fn: string, params?: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
  from?: (table: string) => {
    select: (cols: string, opts?: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
  };
}): SupabaseClient {
  return {
    rpc: overrides.rpc ?? (async () => ({ data: null, error: null })),
    from:
      overrides.from ??
      (() => ({
        select: async () => ({ data: null, error: null }),
      })),
  } as unknown as SupabaseClient;
}

describe('Supabase environment configuration', () => {
  it('prefers SUPABASE_SECRET_KEY over legacy SUPABASE_SERVICE_ROLE_KEY', () => {
    const resolved = resolveSupabaseConfig({
      SUPABASE_URL: 'https://example-project.supabase.co',
      SUPABASE_SECRET_KEY: 'sb_secret_test_placeholder',
      SUPABASE_SERVICE_ROLE_KEY: 'legacy_service_role_placeholder',
    });

    assert.equal(resolved.configured, true);
    assert.equal(resolved.keySource, 'secret_key');
    assert.equal(resolved.key, 'sb_secret_test_placeholder');
  });

  it('supports backward compatibility with SUPABASE_SERVICE_ROLE_KEY when secret key is empty', () => {
    const resolved = resolveSupabaseConfig({
      SUPABASE_URL: 'https://example-project.supabase.co',
      SUPABASE_SECRET_KEY: '   ',
      SUPABASE_SERVICE_ROLE_KEY: 'legacy_service_role_placeholder',
    });

    assert.equal(resolved.configured, true);
    assert.equal(resolved.keySource, 'service_role_key');
    assert.equal(resolved.key, 'legacy_service_role_placeholder');
  });

  it('reports not configured when URL or keys are missing', () => {
    const missingKey = resolveSupabaseConfig({
      SUPABASE_URL: 'https://example-project.supabase.co',
    });
    const missingUrl = resolveSupabaseConfig({
      SUPABASE_SECRET_KEY: 'sb_secret_test_placeholder',
    });

    assert.equal(missingKey.configured, false);
    assert.equal(missingKey.keySource, 'none');
    assert.equal(missingUrl.configured, false);
    assert.equal(missingUrl.keySource, 'secret_key');
  });

  it('validates Supabase URL scheme strictly', () => {
    assert.equal(isValidSupabaseUrl('https://example.supabase.co'), true);
    assert.equal(isValidSupabaseUrl('http://127.0.0.1:54321'), true);
    assert.equal(isValidSupabaseUrl('ftp://example.supabase.co'), false);
    assert.equal(isValidSupabaseUrl('not-a-url'), false);
    assert.equal(isValidSupabaseUrl(''), false);
  });

  it('throws cleanly when createSupabaseServerClient receives an invalid URL', () => {
    assert.throws(
      () =>
        createSupabaseServerClient({
          url: 'invalid-url',
          key: 'sb_secret_test_placeholder',
          keySource: 'secret_key',
          configured: true,
        }),
      /SUPABASE_URL must be a valid/,
    );
  });

  it('returns null client when unconfigured and never leaks keys in status', () => {
    resetSupabaseClientCache();
    const prevUrl = process.env.SUPABASE_URL;
    const prevSecret = process.env.SUPABASE_SECRET_KEY;
    const prevLegacy = process.env.SUPABASE_SERVICE_ROLE_KEY;

    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_SECRET_KEY;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;

    try {
      const client = createSupabaseServerClient(resolveSupabaseConfig({}));
      assert.equal(client, null);

      const status = getDatabaseStatus();
      assert.equal(status.configured, false);
      assert.equal(status.connected, false);
      assert.equal(status.state, 'not_configured');
    } finally {
      if (prevUrl !== undefined) process.env.SUPABASE_URL = prevUrl;
      if (prevSecret !== undefined) process.env.SUPABASE_SECRET_KEY = prevSecret;
      if (prevLegacy !== undefined) process.env.SUPABASE_SERVICE_ROLE_KEY = prevLegacy;
      resetSupabaseClientCache();
    }
  });
});

describe('SupabaseDatabaseService health checks and error handling', () => {
  const configuredEnv = {
    url: 'https://example-project.supabase.co',
    key: 'sb_secret_do_not_leak_value',
    keySource: 'secret_key' as const,
    configured: true,
  };

  it('returns not_configured when credentials are absent', async () => {
    const service = new SupabaseDatabaseService({
      getConfig: () => ({ url: '', key: '', keySource: 'none', configured: false }),
      getClient: () => null,
    });

    const status = await service.checkHealth();
    assert.equal(status.configured, false);
    assert.equal(status.connected, false);
    assert.equal(status.state, 'not_configured');
  });

  it('returns connected with PostGIS version when get_postgis_health RPC succeeds', async () => {
    const mockClient = createMockSupabaseClient({
      rpc: async (fn) => {
        assert.equal(fn, 'get_postgis_health');
        return {
          data: [
            {
              postgis_version: '3.3.7',
              bus_stops_exists: true,
              metro_stations_exists: true,
              schema_ready: true,
            },
          ],
          error: null,
        };
      },
    });

    const service = new SupabaseDatabaseService({
      getConfig: () => configuredEnv,
      getClient: () => mockClient,
    });

    const status = await service.checkHealth();
    assert.equal(status.connected, true);
    assert.equal(status.state, 'connected');
    assert.equal(status.postgisVersion, '3.3.7');
    assert.equal(status.schemaReady, true);
    assert.equal(status.keySource, 'secret_key');
    assert.equal(JSON.stringify(status).includes('sb_secret_do_not_leak_value'), false);
  });

  it('falls back to table probe and reports schema_pending if RPC migration has not run yet', async () => {
    const mockClient = createMockSupabaseClient({
      rpc: async () => ({
        data: null,
        error: { code: 'PGRST202', message: 'Could not find the function public.get_postgis_health' },
      }),
      from: (table) => ({
        select: async () => {
          assert.equal(table, 'bus_stops');
          return { data: null, error: null };
        },
      }),
    });

    const service = new SupabaseDatabaseService({
      getConfig: () => configuredEnv,
      getClient: () => mockClient,
    });

    const status = await service.checkHealth();
    assert.equal(status.connected, true);
    assert.equal(status.state, 'schema_pending');
    assert.equal(status.schemaReady, false);
    assert.match(status.note, /002_spatial_functions\.sql/);
  });

  it('reports unauthorized when Supabase rejects server credentials', async () => {
    const mockClient = createMockSupabaseClient({
      rpc: async () => ({
        data: null,
        error: { status: 401, message: 'Invalid API key sb_secret_do_not_leak_value' },
      }),
    });

    const service = new SupabaseDatabaseService({
      getConfig: () => configuredEnv,
      getClient: () => mockClient,
    });

    const status = await service.checkHealth();
    assert.equal(status.connected, false);
    assert.equal(status.state, 'unauthorized');
    assert.equal(status.note.includes('sb_secret_do_not_leak_value'), false);
  });

  it('reports unavailable on network failure and sanitizes unexpected errors', async () => {
    const mockClient = createMockSupabaseClient({
      rpc: async () => {
        throw new Error('TypeError: fetch failed for sb_secret_do_not_leak_value');
      },
    });

    const service = new SupabaseDatabaseService({
      getConfig: () => configuredEnv,
      getClient: () => mockClient,
    });

    const status = await service.checkHealth();
    assert.equal(status.connected, false);
    assert.equal(status.state, 'unavailable');
    assert.equal(status.note.includes('sb_secret_do_not_leak_value'), false);
  });

  it('reports unavailable when the database probe exceeds timeout', async () => {
    const mockClient = createMockSupabaseClient({
      rpc: () => new Promise(() => {}),
    });

    const service = new SupabaseDatabaseService({
      getConfig: () => configuredEnv,
      getClient: () => mockClient,
    });

    const status = await service.checkHealth({ timeoutMs: 40 });
    assert.equal(status.connected, false);
    assert.equal(status.state, 'unavailable');
    assert.match(status.note, /timed out/i);
  });
});

describe('Parameterized nearby PostGIS queries', () => {
  const configuredEnv = {
    url: 'https://example-project.supabase.co',
    key: 'sb_secret_test_placeholder',
    keySource: 'secret_key' as const,
    configured: true,
  };

  it('passes validated named parameters to find_nearby_bus_stops RPC', async () => {
    let capturedFn = '';
    let capturedParams: Record<string, unknown> | undefined;

    const mockClient = createMockSupabaseClient({
      rpc: async (fn, params) => {
        capturedFn = fn;
        capturedParams = params;
        return { data: [], error: null };
      },
    });

    const service = new SupabaseDatabaseService({
      getConfig: () => configuredEnv,
      getClient: () => mockClient,
    });

    const result = await service.findNearbyBusStops({
      lat: 12.9784,
      lng: 77.6408,
      radiusMeters: 800,
      limit: 10,
    });

    assert.equal(result.ok, true);
    assert.equal(capturedFn, 'find_nearby_bus_stops');
    assert.deepEqual(capturedParams, {
      target_lat: 12.9784,
      target_lng: 77.6408,
      radius_meters: 800,
      result_limit: 10,
    });
  });

  it('rejects out-of-range coordinates before touching Supabase', async () => {
    const service = new SupabaseDatabaseService({
      getConfig: () => configuredEnv,
      getClient: () => createMockSupabaseClient({}),
    });

    await assert.rejects(() =>
      service.findNearbyMetroStations({
        lat: 99,
        lng: 77.59,
        radiusMeters: 1000,
        limit: 5,
      }),
    );
  });
});

describe('Health REST API routes', () => {
  it('serves GET /api/health and GET /api/health/database cleanly when unconfigured', async () => {
    const prevUrl = process.env.SUPABASE_URL;
    const prevSecret = process.env.SUPABASE_SECRET_KEY;
    const prevLegacy = process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_SECRET_KEY;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;

    const app = createApp({ attachNotFound: true });
    const server = app.listen(0);
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;

    try {
      const apiRes = await fetch(`http://127.0.0.1:${port}/api/health`);
      assert.equal(apiRes.status, 200);
      const apiBody = (await apiRes.json()) as { status: string; data: { database: { state: string } } };
      assert.equal(apiBody.status, 'operational');
      assert.equal(apiBody.data.database.state, 'not_configured');

      const dbRes = await fetch(`http://127.0.0.1:${port}/api/health/database`);
      assert.equal(dbRes.status, 200);
      const dbBody = (await dbRes.json()) as { status: string; data: { configured: boolean; connected: boolean } };
      assert.equal(dbBody.status, 'not_configured');
      assert.equal(dbBody.data.configured, false);
      assert.equal(dbBody.data.connected, false);
    } finally {
      server.close();
      if (prevUrl !== undefined) process.env.SUPABASE_URL = prevUrl;
      if (prevSecret !== undefined) process.env.SUPABASE_SECRET_KEY = prevSecret;
      if (prevLegacy !== undefined) process.env.SUPABASE_SERVICE_ROLE_KEY = prevLegacy;
      resetSupabaseClientCache();
    }
  });
});
