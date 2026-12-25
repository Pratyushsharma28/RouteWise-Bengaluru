import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import express from 'express';
import {
  enrichBengaluruQuery,
  normalizePhotonFeature,
  PhotonGeocodingProvider,
  rankResultsForBengaluru,
} from '../src/integrations/geocoding/photon.provider.js';
import {
  GeocodingTtlCache,
  normalizeReverseKey,
  normalizeSearchQueryKey,
} from '../src/integrations/geocoding/geocoding.cache.js';
import { OutboundRequestThrottler } from '../src/integrations/geocoding/geocoding.throttle.js';
import {
  GeocodingProviderError,
  type GeocodingProvider,
  type GeocodingResult,
} from '../src/integrations/geocoding/geocoding.types.js';
import { GeocodingService } from '../src/services/geocoding.service.js';
import { createGeocodingRouter } from '../src/routes/geocoding.routes.js';
import { errorHandler } from '../src/middleware/errorHandler.js';

function createTestServer(options: {
  service: GeocodingService;
  rateLimitPerMin?: number;
  now?: () => number;
}) {
  const app = express();
  app.use(express.json());
  app.use(
    '/api/geocoding',
    createGeocodingRouter({
      service: options.service,
      rateLimitPerMin: options.rateLimitPerMin ?? 30,
      now: options.now,
    }),
  );
  app.use(errorHandler);
  return app;
}

async function withServer<T>(
  app: express.Express,
  fn: (baseUrl: string) => Promise<T>,
): Promise<T> {
  const server = app.listen(0);
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  try {
    return await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

const sampleHsrGeoJson = {
  type: 'FeatureCollection' as const,
  features: [
    {
      type: 'Feature' as const,
      geometry: {
        type: 'Point' as const,
        coordinates: [77.6446, 12.9121],
      },
      properties: {
        osm_id: 123456,
        osm_type: 'R',
        osm_key: 'place',
        osm_value: 'suburb',
        type: 'locality',
        name: 'HSR Layout',
        district: 'Bommanahalli',
        city: 'Bengaluru',
        state: 'Karnataka',
        postcode: '560102',
        country: 'India',
        countrycode: 'IN',
      },
    },
  ],
};

describe('Photon provider normalization and Bengaluru relevance', () => {
  it('normalizes real Photon GeoJSON features and builds stable provider IDs', () => {
    const normalized = normalizePhotonFeature(sampleHsrGeoJson.features[0]);
    assert.ok(normalized);
    assert.equal(normalized.id, 'photon:R:123456');
    assert.equal(normalized.providerId, 'R:123456');
    assert.equal(normalized.name, 'HSR Layout');
    assert.equal(normalized.latitude, 12.9121);
    assert.equal(normalized.longitude, 77.6446);
    assert.equal(normalized.category, 'locality');
    assert.equal(normalized.address.city, 'Bengaluru');
    assert.equal(normalized.address.state, 'Karnataka');
    assert.equal(normalized.address.country, 'India');
    assert.equal(normalized.address.postcode, '560102');
    assert.equal(normalized.provider, 'photon');
    assert.match(normalized.displayName, /HSR Layout/);
    assert.match(normalized.displayName, /Bengaluru/);
  });

  it('drops Photon features with missing or invalid coordinates instead of fabricating data', () => {
    assert.equal(
      normalizePhotonFeature({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [200, 12.9] },
        properties: { name: 'Bad Lon' },
      }),
      null,
    );
    assert.equal(
      normalizePhotonFeature({
        type: 'Feature',
        geometry: { type: 'Point' },
        properties: { name: 'Missing Coords' },
      }),
      null,
    );
  });

  it('enriches ambiguous queries with Bengaluru while leaving explicit regional queries intact', () => {
    assert.equal(enrichBengaluruQuery('MG Road'), 'MG Road, Bengaluru');
    assert.equal(enrichBengaluruQuery('  Indiranagar  '), 'Indiranagar, Bengaluru');
    assert.equal(
      enrichBengaluruQuery('Whitefield Bengaluru'),
      'Whitefield Bengaluru',
    );
    assert.equal(
      enrichBengaluruQuery('Mysuru, Karnataka'),
      'Mysuru, Karnataka',
    );
  });

  it('ranks Bengaluru-area results ahead of distant matches without discarding valid results', () => {
    const distant: GeocodingResult = {
      id: 'distant-1',
      name: 'MG Road',
      displayName: 'MG Road, Pune, Maharashtra, India',
      latitude: 18.5167,
      longitude: 73.8782,
      category: 'road',
      address: { city: 'Pune', state: 'Maharashtra', country: 'India' },
      provider: 'photon',
    };
    const local: GeocodingResult = {
      id: 'local-1',
      name: 'MG Road',
      displayName: 'MG Road, Bengaluru, Karnataka, India',
      latitude: 12.9756,
      longitude: 77.6066,
      category: 'road',
      address: { city: 'Bengaluru', state: 'Karnataka', country: 'India' },
      provider: 'photon',
    };

    const ranked = rankResultsForBengaluru([distant, local]);
    assert.equal(ranked.length, 2);
    assert.equal(ranked[0].id, 'local-1');
    assert.equal(ranked[1].id, 'distant-1');
  });

  it('sends documented Photon params (lon, lat, q, limit, lang) and keeps API key in server header', async () => {
    let capturedUrl = '';
    let capturedAuth: string | null = null;

    const provider = new PhotonGeocodingProvider({
      baseUrl: 'https://photon.example.test',
      apiKey: 'secret_photon_key_xyz',
      timeoutMs: 2000,
      fetchImpl: (async (input, init) => {
        capturedUrl = String(input);
        const headers = init?.headers as Record<string, string> | undefined;
        capturedAuth = headers?.Authorization ?? null;
        return new Response(JSON.stringify(sampleHsrGeoJson), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }) as typeof fetch,
    });

    const results = await provider.search({ query: 'HSR Layout', limit: 5 });
    assert.equal(results.length, 1);
    const parsed = new URL(capturedUrl);
    assert.equal(parsed.pathname, '/api');
    assert.equal(parsed.searchParams.get('q'), 'HSR Layout, Bengaluru');
    assert.equal(parsed.searchParams.get('lon'), '77.5946');
    assert.equal(parsed.searchParams.get('lat'), '12.9716');
    assert.equal(parsed.searchParams.get('lang'), 'en');
    assert.equal(capturedAuth, 'Bearer secret_photon_key_xyz');
    assert.equal(JSON.stringify(results).includes('secret_photon_key_xyz'), false);
  });

  it('handles provider timeout via AbortController safely', async () => {
    const provider = new PhotonGeocodingProvider({
      baseUrl: 'https://photon.example.test',
      timeoutMs: 30,
      fetchImpl: ((_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const err = new Error('The operation was aborted.');
            err.name = 'AbortError';
            reject(err);
          });
        })) as typeof fetch,
    });

    await assert.rejects(
      () => provider.search({ query: 'Indiranagar', limit: 5 }),
      (err: unknown) =>
        err instanceof GeocodingProviderError &&
        err.code === 'PROVIDER_TIMEOUT' &&
        err.statusCode === 504,
    );
  });

  it('handles provider unavailable (HTTP 500 & network error) without leaking secrets', async () => {
    const secret = 'do_not_expose_this_key';
    const provider500 = new PhotonGeocodingProvider({
      baseUrl: 'https://photon.example.test',
      apiKey: secret,
      fetchImpl: (async () =>
        new Response('upstream failure', { status: 500 })) as typeof fetch,
    });

    await assert.rejects(
      () => provider500.search({ query: 'Whitefield', limit: 5 }),
      (err: unknown) =>
        err instanceof GeocodingProviderError &&
        err.code === 'PROVIDER_UNAVAILABLE' &&
        !err.message.includes(secret),
    );

    const providerNet = new PhotonGeocodingProvider({
      baseUrl: 'https://photon.example.test',
      apiKey: secret,
      fetchImpl: (async () => {
        throw new Error(`network fail with ${secret}`);
      }) as typeof fetch,
    });

    await assert.rejects(
      () => providerNet.reverse({ lat: 12.97, lng: 77.59 }),
      (err: unknown) =>
        err instanceof GeocodingProviderError &&
        err.code === 'PROVIDER_UNAVAILABLE' &&
        !err.message.includes(secret),
    );
  });
});

describe('Geocoding cache and outbound request throttling', () => {
  it('normalizes search query case/whitespace and reverse coordinates', () => {
    assert.equal(
      normalizeSearchQueryKey('  HSR   Layout ', 6),
      normalizeSearchQueryKey('hsr layout', 6),
    );
    assert.equal(
      normalizeReverseKey(12.97561, 77.60661),
      normalizeReverseKey(12.97562, 77.60664),
    );
  });

  it('serves cache hits and evicts entries once TTL expires', () => {
    let clock = 1000;
    const cache = new GeocodingTtlCache<string>({
      ttlMs: 5000,
      maxEntries: 10,
      now: () => clock,
    });

    cache.set('search:mg road', 'cached-value');
    assert.equal(cache.get('search:mg road'), 'cached-value');

    clock += 4999;
    assert.equal(cache.get('search:mg road'), 'cached-value');

    clock += 2;
    assert.equal(cache.get('search:mg road'), undefined);
  });

  it('enforces max concurrency and minimum dispatch interval', async () => {
    let clock = 0;
    let active = 0;
    let peakActive = 0;
    const sleeps: number[] = [];

    const throttler = new OutboundRequestThrottler({
      minIntervalMs: 100,
      maxConcurrency: 1,
      now: () => clock,
      sleep: async (ms) => {
        sleeps.push(ms);
        clock += ms;
      },
    });

    const runTask = () =>
      throttler.schedule(async () => {
        active += 1;
        peakActive = Math.max(peakActive, active);
        await new Promise((r) => setTimeout(r, 5));
        active -= 1;
        return clock;
      });

    await Promise.all([runTask(), runTask(), runTask()]);
    assert.equal(peakActive, 1);
    assert.ok(sleeps.length >= 2);
  });
});

describe('GeocodingService & REST API routes', () => {
  it('supports search, empty results, cache hit/expiration, reverse geocoding, and honest health status', async () => {
    let clock = Date.parse('2026-12-25T08:00:00.000Z');
    let searchCalls = 0;
    let reverseCalls = 0;

    const mockProvider: GeocodingProvider = {
      name: 'photon',
      configured: true,
      async search({ query }) {
        searchCalls += 1;
        if (query.toLowerCase().includes('emptyplace')) {
          return [];
        }
        return [normalizePhotonFeature(sampleHsrGeoJson.features[0])!];
      },
      async reverse({ lat, lng }) {
        reverseCalls += 1;
        if (lat === 0 && lng === 0) return null;
        return normalizePhotonFeature(sampleHsrGeoJson.features[0])!;
      },
    };

    const service = new GeocodingService({
      provider: mockProvider,
      cacheTtlMs: 5000,
      minIntervalMs: 0,
      now: () => clock,
    });

    await withServer(createTestServer({ service, now: () => clock }), async (baseUrl) => {
      // Health before any verified request must NOT report operational
      const initialHealthRes = await fetch(`${baseUrl}/api/geocoding/health`);
      assert.equal(initialHealthRes.status, 200);
      const initialHealth = (await initialHealthRes.json()) as {
        status: string;
        data: { configured: boolean; operational: boolean; status: string; lastSuccessfulRequestAt: string | null };
      };
      assert.equal(initialHealth.data.configured, true);
      assert.equal(initialHealth.data.operational, false);
      assert.equal(initialHealth.data.status, 'configured_unverified');
      assert.equal(initialHealth.data.lastSuccessfulRequestAt, null);

      // Valid search
      const searchRes1 = await fetch(`${baseUrl}/api/geocoding/search?q=HSR%20Layout`);
      assert.equal(searchRes1.status, 200);
      const searchBody1 = (await searchRes1.json()) as {
        status: string;
        data: { query: string; cached: boolean; results: GeocodingResult[] };
      };
      assert.equal(searchBody1.status, 'success');
      assert.equal(searchBody1.data.cached, false);
      assert.equal(searchBody1.data.results.length, 1);
      assert.equal(searchBody1.data.results[0].name, 'HSR Layout');
      assert.equal(searchCalls, 1);

      // Normalized cache hit (different casing and whitespace)
      const searchRes2 = await fetch(`${baseUrl}/api/geocoding/search?q=%20hsr%20%20layout%20`);
      assert.equal(searchRes2.status, 200);
      const searchBody2 = (await searchRes2.json()) as { data: { cached: boolean } };
      assert.equal(searchBody2.data.cached, true);
      assert.equal(searchCalls, 1);

      // Cache expiration triggers a fresh upstream call
      clock += 6000;
      const searchRes3 = await fetch(`${baseUrl}/api/geocoding/search?q=HSR%20Layout`);
      assert.equal(searchRes3.status, 200);
      const searchBody3 = (await searchRes3.json()) as { data: { cached: boolean } };
      assert.equal(searchBody3.data.cached, false);
      assert.equal(searchCalls, 2);

      // Empty provider results return HTTP 200 with empty array
      const emptyRes = await fetch(`${baseUrl}/api/geocoding/search?q=emptyplace`);
      assert.equal(emptyRes.status, 200);
      const emptyBody = (await emptyRes.json()) as { data: { results: unknown[] } };
      assert.deepEqual(emptyBody.data.results, []);

      // Reverse geocoding success
      const revRes = await fetch(`${baseUrl}/api/geocoding/reverse?lat=12.9121&lng=77.6446`);
      assert.equal(revRes.status, 200);
      const revBody = (await revRes.json()) as {
        status: string;
        data: { found: boolean; displayName: string; provider: string };
      };
      assert.equal(revBody.status, 'success');
      assert.equal(revBody.data.found, true);
      assert.equal(revBody.data.provider, 'photon');
      assert.match(revBody.data.displayName, /HSR Layout/);
      assert.equal(reverseCalls, 1);

      // Reverse geocoding empty result
      const revEmpty = await fetch(`${baseUrl}/api/geocoding/reverse?lat=0&lng=0`);
      assert.equal(revEmpty.status, 200);
      const revEmptyBody = (await revEmpty.json()) as { data: { found: boolean; displayName: string | null } };
      assert.equal(revEmptyBody.data.found, false);
      assert.equal(revEmptyBody.data.displayName, null);

      // Health after verified success now reports operational + lastSuccessfulRequestAt
      const afterHealthRes = await fetch(`${baseUrl}/api/geocoding/health`);
      assert.equal(afterHealthRes.status, 200);
      const afterHealth = (await afterHealthRes.json()) as {
        data: { operational: boolean; status: string; lastSuccessfulRequestAt: string | null };
      };
      assert.equal(afterHealth.data.operational, true);
      assert.equal(afterHealth.data.status, 'operational');
      assert.ok(afterHealth.data.lastSuccessfulRequestAt);
    });
  });

  it('validates empty query, query length, coordinates, partial bias, and result limit', async () => {
    const mockProvider: GeocodingProvider = {
      name: 'photon',
      configured: true,
      async search() {
        return [];
      },
      async reverse() {
        return null;
      },
    };
    const service = new GeocodingService({ provider: mockProvider, minIntervalMs: 0 });

    await withServer(createTestServer({ service }), async (baseUrl) => {
      const cases = [
        '/api/geocoding/search',
        '/api/geocoding/search?q=',
        '/api/geocoding/search?q=a',
        `/api/geocoding/search?q=${'x'.repeat(121)}`,
        '/api/geocoding/search?q=MG%20Road&limit=0',
        '/api/geocoding/search?q=MG%20Road&limit=11',
        '/api/geocoding/search?q=MG%20Road&limit=abc',
        '/api/geocoding/search?q=MG%20Road&lat=12.97',
        '/api/geocoding/search?q=MG%20Road&lat=95&lng=77.59',
        '/api/geocoding/search?q=MG%20Road&lat=12.97&lng=181',
        '/api/geocoding/reverse',
        '/api/geocoding/reverse?lat=&lng=',
        '/api/geocoding/reverse?lat=-91&lng=77.59',
        '/api/geocoding/reverse?lat=12.97&lng=185',
        '/api/geocoding/reverse?lat=abc&lng=77.59',
      ];

      for (const path of cases) {
        const res = await fetch(`${baseUrl}${path}`);
        assert.equal(res.status, 400, `Expected 400 for ${path}, got ${res.status}`);
        const body = (await res.json()) as { status: string; code: string };
        assert.equal(body.status, 'error');
        assert.equal(body.code, 'VALIDATION_ERROR');
      }
    });
  });

  it('enforces per-client rate limiting with HTTP 429 and Retry-After header', async () => {
    const mockProvider: GeocodingProvider = {
      name: 'photon',
      configured: true,
      async search() {
        return [];
      },
      async reverse() {
        return null;
      },
    };
    const service = new GeocodingService({ provider: mockProvider, minIntervalMs: 0 });

    await withServer(createTestServer({ service, rateLimitPerMin: 2 }), async (baseUrl) => {
      const r1 = await fetch(`${baseUrl}/api/geocoding/search?q=MG%20Road`);
      const r2 = await fetch(`${baseUrl}/api/geocoding/search?q=Indiranagar`);
      const r3 = await fetch(`${baseUrl}/api/geocoding/search?q=Whitefield`);

      assert.equal(r1.status, 200);
      assert.equal(r2.status, 200);
      assert.equal(r3.status, 429);
      assert.ok(r3.headers.get('retry-after'));
      const body = (await r3.json()) as { code: string };
      assert.equal(body.code, 'RATE_LIMITED');
    });
  });

  it('returns safe HTTP 504 on timeout and HTTP 503 on unavailable provider', async () => {
    let mode: 'timeout' | 'unavailable' = 'timeout';
    const failingProvider: GeocodingProvider = {
      name: 'photon',
      configured: true,
      async search() {
        if (mode === 'timeout') {
          throw new GeocodingProviderError(
            'Location search timed out. Please try again.',
            'PROVIDER_TIMEOUT',
            504,
          );
        }
        throw new GeocodingProviderError(
          'Location search service is temporarily unavailable. Please try again shortly.',
          'PROVIDER_UNAVAILABLE',
          503,
        );
      },
      async reverse() {
        return null;
      },
    };
    const service = new GeocodingService({ provider: failingProvider, minIntervalMs: 0 });

    await withServer(createTestServer({ service }), async (baseUrl) => {
      const timeoutRes = await fetch(`${baseUrl}/api/geocoding/search?q=Cubbon%20Park`);
      assert.equal(timeoutRes.status, 504);
      const timeoutBody = (await timeoutRes.json()) as { code: string };
      assert.equal(timeoutBody.code, 'PROVIDER_TIMEOUT');

      mode = 'unavailable';
      const unavailRes = await fetch(`${baseUrl}/api/geocoding/search?q=Lalbagh`);
      assert.equal(unavailRes.status, 503);
      const unavailBody = (await unavailRes.json()) as { code: string };
      assert.equal(unavailBody.code, 'PROVIDER_UNAVAILABLE');

      const healthRes = await fetch(`${baseUrl}/api/geocoding/health`);
      assert.equal(healthRes.status, 503);
      const healthBody = (await healthRes.json()) as { data: { status: string; operational: boolean } };
      assert.equal(healthBody.data.status, 'unavailable');
      assert.equal(healthBody.data.operational, false);
    });
  });
});
