import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { LocationAutocomplete } from '../src/components/LocationAutocomplete.js';
import type { BengaluruLocation, GeocodingResult } from '../src/types/journey.js';
import {
  LocationSearchController,
  buildEndpointMarkerDescriptors,
  computeMapViewportAction,
  detectedLocationToOrigin,
  geocodingResultToLocation,
  mapGeolocationError,
  nextAutocompleteIndex,
  resolveEditSelection,
  type SearchControllerState,
} from '../src/utils/locationSearch.js';

const indiranagarResult: GeocodingResult = {
  id: 'photon:R:101',
  name: 'Indiranagar',
  displayName: 'Indiranagar, Bengaluru, Karnataka, India',
  latitude: 12.9784,
  longitude: 77.6408,
  category: 'locality',
  address: {
    city: 'Bengaluru',
    state: 'Karnataka',
    country: 'India',
  },
  provider: 'photon',
  providerId: 'R:101',
};

const mgRoadResult: GeocodingResult = {
  id: 'photon:W:202',
  name: 'MG Road',
  displayName: 'MG Road, Shanthala Nagar, Bengaluru, Karnataka, India',
  latitude: 12.9756,
  longitude: 77.6066,
  category: 'road',
  address: {
    neighbourhood: 'Shanthala Nagar',
    city: 'Bengaluru',
    state: 'Karnataka',
    country: 'India',
  },
  provider: 'photon',
  providerId: 'W:202',
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('Frontend location search controller (origin & destination)', () => {
  it('emits loading then success results for a valid Bengaluru origin search', async () => {
    const states: SearchControllerState[] = [];
    const controller = new LocationSearchController({
      debounceMs: 0,
      fetcher: async (q) => {
        assert.equal(q, 'Indiranagar');
        return [indiranagarResult];
      },
      onStateChange: (s) => states.push(s),
    });

    controller.search('Indiranagar', true);
    await sleep(10);

    assert.equal(states[0].status, 'loading');
    assert.equal(states[1].status, 'success');
    assert.equal(states[1].results[0].name, 'Indiranagar');
    controller.dispose();
  });

  it('emits empty state when backend returns zero results', async () => {
    const states: SearchControllerState[] = [];
    const controller = new LocationSearchController({
      debounceMs: 0,
      fetcher: async () => [],
      onStateChange: (s) => states.push(s),
    });

    controller.search('NoSuchBengaluruPlace', true);
    await sleep(10);

    assert.equal(states[0].status, 'loading');
    assert.equal(states[1].status, 'empty');
    assert.deepEqual(states[1].results, []);
    controller.dispose();
  });

  it('emits understandable error state when search fails', async () => {
    const states: SearchControllerState[] = [];
    const controller = new LocationSearchController({
      debounceMs: 0,
      fetcher: async () => {
        throw new Error('Location search service is temporarily unavailable.');
      },
      onStateChange: (s) => states.push(s),
    });

    controller.search('Whitefield', true);
    await sleep(10);

    assert.equal(states[0].status, 'loading');
    assert.equal(states[1].status, 'error');
    assert.match(states[1].error ?? '', /temporarily unavailable/i);
    controller.dispose();
  });

  it('cancels and ignores stale out-of-order responses', async () => {
    const states: SearchControllerState[] = [];
    const resolvers = new Map<string, (results: GeocodingResult[]) => void>();
    let firstAborted = false;

    const controller = new LocationSearchController({
      debounceMs: 0,
      fetcher: (q, signal) =>
        new Promise((resolve) => {
          signal.addEventListener('abort', () => {
            if (q === 'HSR') firstAborted = true;
          });
          resolvers.set(q, resolve);
        }),
      onStateChange: (s) => states.push(s),
    });

    controller.search('HSR', true);
    controller.search('Indiranagar', true);

    assert.equal(firstAborted, true);

    // Resolve newer request first, then stale request
    resolvers.get('Indiranagar')?.([indiranagarResult]);
    await sleep(10);
    resolvers.get('HSR')?.([mgRoadResult]);
    await sleep(10);

    const last = states[states.length - 1];
    assert.equal(last.status, 'success');
    assert.equal(last.query, 'Indiranagar');
    assert.equal(last.results[0].id, 'photon:R:101');
    controller.dispose();
  });

  it('supports minimum query length without calling the backend', async () => {
    let fetchCount = 0;
    const states: SearchControllerState[] = [];
    const controller = new LocationSearchController({
      debounceMs: 0,
      minQueryLength: 2,
      fetcher: async () => {
        fetchCount += 1;
        return [indiranagarResult];
      },
      onStateChange: (s) => states.push(s),
    });

    controller.search('M', true);
    await sleep(10);

    assert.equal(fetchCount, 0);
    assert.equal(states[states.length - 1].status, 'idle');
    controller.dispose();
  });
});

describe('Selection, editing invalidation, and keyboard navigation', () => {
  it('stores name, displayName, coordinates, providerId, and provider on selection', () => {
    const selected = geocodingResultToLocation(mgRoadResult);
    assert.equal(selected.name, 'MG Road');
    assert.equal(selected.displayName, mgRoadResult.displayName);
    assert.deepEqual(selected.coordinates, { lat: 12.9756, lng: 77.6066 });
    assert.equal(selected.providerId, 'W:202');
    assert.equal(selected.provider, 'photon');
    assert.equal(selected.isDemo, false);
  });

  it('invalidates a previously selected location when the user edits the input text', () => {
    const selected = geocodingResultToLocation(indiranagarResult);
    assert.equal(resolveEditSelection(selected, 'Indiranagar'), selected);
    assert.equal(resolveEditSelection(selected, 'Indiranaga'), null);
    assert.equal(resolveEditSelection(selected, 'MG Road'), null);
  });

  it('cycles keyboard selection cleanly with ArrowDown and ArrowUp', () => {
    assert.equal(nextAutocompleteIndex(-1, 'ArrowDown', 3), 0);
    assert.equal(nextAutocompleteIndex(0, 'ArrowDown', 3), 1);
    assert.equal(nextAutocompleteIndex(2, 'ArrowDown', 3), 0);
    assert.equal(nextAutocompleteIndex(0, 'ArrowUp', 3), 2);
    assert.equal(nextAutocompleteIndex(1, 'ArrowUp', 3), 0);
    assert.equal(nextAutocompleteIndex(-1, 'ArrowDown', 0), -1);
  });
});

describe('Map marker descriptors and viewport updates', () => {
  const origin = geocodingResultToLocation(indiranagarResult);
  const dest = geocodingResultToLocation(mgRoadResult);

  it('centers on a single selected origin or destination', () => {
    const originOnly = computeMapViewportAction(origin, null);
    assert.deepEqual(originOnly, {
      type: 'single',
      center: [77.6408, 12.9784],
      zoom: 14,
    });

    const destOnly = computeMapViewportAction(null, dest);
    assert.deepEqual(destOnly, {
      type: 'single',
      center: [77.6066, 12.9756],
      zoom: 14,
    });
  });

  it('fits bounds when both origin and destination are selected', () => {
    const both = computeMapViewportAction(origin, dest);
    assert.deepEqual(both, {
      type: 'bounds',
      sw: [77.6066, 12.9756],
      ne: [77.6408, 12.9784],
    });

    const markers = buildEndpointMarkerDescriptors(origin, dest);
    assert.equal(markers.length, 2);
    assert.equal(markers[0].badge, 'A');
    assert.equal(markers[1].badge, 'B');
  });

  it('handles missing or invalid coordinates safely without crashing', () => {
    const invalidLoc: BengaluruLocation = {
      id: 'bad',
      name: 'Invalid',
      locality: 'Nowhere',
      kind: 'place',
      coordinates: { lat: Number.NaN, lng: 77.6 },
    };

    assert.deepEqual(computeMapViewportAction(invalidLoc, null), { type: 'none' });
    assert.deepEqual(buildEndpointMarkerDescriptors(invalidLoc, null), []);
  });
});

describe('Geolocation handling and component accessibility', () => {
  it('maps permission denied, unavailable, and timeout errors clearly', () => {
    assert.match(mapGeolocationError(1), /permission was denied/i);
    assert.match(mapGeolocationError(2), /unavailable/i);
    assert.match(mapGeolocationError(3), /timed out/i);
  });

  it('converts a detected current location (with or without reverse geocoding) into an origin location', () => {
    const coordsOnly = detectedLocationToOrigin({
      coordinates: { lat: 12.9716, lng: 77.5946 },
      displayName: null,
      name: null,
      address: null,
      reverseStatus: 'idle',
    });
    assert.equal(coordsOnly.name, 'Current location');
    assert.deepEqual(coordsOnly.coordinates, { lat: 12.9716, lng: 77.5946 });

    const resolved = detectedLocationToOrigin({
      coordinates: { lat: 12.9756, lng: 77.6066 },
      name: 'MG Road',
      displayName: 'MG Road, Bengaluru, Karnataka, India',
      address: { city: 'Bengaluru', state: 'Karnataka', country: 'India' },
      provider: 'photon',
      providerId: 'W:202',
      reverseStatus: 'resolved',
    });
    assert.equal(resolved.name, 'MG Road');
    assert.equal(resolved.displayName, 'MG Road, Bengaluru, Karnataka, India');
    assert.equal(resolved.provider, 'photon');
  });

  it('renders accessible combobox markup with selected indicator and coordinates', () => {
    const selected = geocodingResultToLocation(indiranagarResult);
    const html = renderToStaticMarkup(
      React.createElement(LocationAutocomplete, {
        id: 'test-origin',
        label: 'From',
        placeholder: 'Search origin',
        value: selected,
        onSelect: () => {},
        accent: 'origin',
      }),
    );

    assert.match(html, /role="combobox"/);
    assert.match(html, /aria-autocomplete="list"/);
    assert.match(html, /Selected/);
    assert.match(html, /Indiranagar/);
    assert.match(html, /12\.9784, 77\.6408/);
    assert.match(html, /Clear from location/);
  });
});
