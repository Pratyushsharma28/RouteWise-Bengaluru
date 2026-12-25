import * as React from 'react';
import * as maplibregl from 'maplibre-gl';
import { Bus, LocateFixed, MapPin, TrainFront } from 'lucide-react';
import {
  BENGALURU_DEFAULT_CENTER,
  DEMO_TRANSIT_MARKERS,
} from '../data/demoBengaluruData';
import { routeWiseApi } from '../services/routeWiseApi';
import type {
  BengaluruLocation,
  Coordinates,
  JourneyOption,
  MetroRouteShapeApi,
  MetroStationApi,
} from '../types/journey';
import { cn } from '../utils/cn';
import {
  OSM_ATTRIBUTION_TEXT,
  OSM_ATTRIBUTION_URL,
  buildEndpointMarkerDescriptors,
  computeMapViewportAction,
  isValidCoordinates,
} from '../utils/locationSearch';

const SELECTED_ROUTE_SOURCE_ID = 'routewise-selected-journey-source';
const SELECTED_ROUTE_LAYER_ID = 'routewise-selected-journey-layer';
const METRO_NETWORK_SOURCE_ID = 'routewise-metro-network-source';
const METRO_NETWORK_LAYER_ID = 'routewise-metro-network-layer';

interface LineStringFeature {
  type: 'Feature';
  properties: { color: string; lineCode: string };
  geometry: {
    type: 'LineString';
    coordinates: [number, number][];
  };
}

interface LineStringFeatureCollection {
  type: 'FeatureCollection';
  features: LineStringFeature[];
}

/**
 * Modular MapLibre GL JS tile provider configuration.
 * Override via VITE_MAP_STYLE_URL (and optional VITE_MAP_TILE_API_KEY)
 * for production hosting with Stadia, MapTiler, Protomaps, or self-hosted tiles.
 */
function resolveMapStyle(): string | maplibregl.StyleSpecification {
  const customStyleUrl = (import.meta.env.VITE_MAP_STYLE_URL as string | undefined)?.trim();
  const apiKey = (import.meta.env.VITE_MAP_TILE_API_KEY as string | undefined)?.trim();

  if (customStyleUrl) {
    if (apiKey && !customStyleUrl.includes('key=')) {
      const separator = customStyleUrl.includes('?') ? '&' : '?';
      return `${customStyleUrl}${separator}key=${encodeURIComponent(apiKey)}`;
    }
    return customStyleUrl;
  }

  return {
    version: 8,
    sources: {
      osm: {
        type: 'raster',
        tiles: [
          'https://a.basemaps.cartocdn.com/light_all/{z}/{x}/{y}@2x.png',
          'https://b.basemaps.cartocdn.com/light_all/{z}/{x}/{y}@2x.png',
        ],
        tileSize: 256,
        attribution: '© OpenStreetMap contributors · © CARTO',
      },
    },
    layers: [
      {
        id: 'osm-basemap',
        type: 'raster',
        source: 'osm',
        minzoom: 0,
        maxzoom: 19,
      },
    ],
  };
}

interface BengaluruMapProps {
  fromLocation: BengaluruLocation | null;
  toLocation: BengaluruLocation | null;
  selectedJourney: JourneyOption | null;
  userLocation: Coordinates | null;
  className?: string;
}

function createEndpointMarkerElement(
  kind: 'origin' | 'destination',
  badge: 'A' | 'B',
  title: string,
): HTMLDivElement {
  const el = document.createElement('div');
  el.title = title;
  el.setAttribute('aria-label', title);
  el.setAttribute('role', 'img');
  el.textContent = badge;
  el.style.width = '28px';
  el.style.height = '28px';
  el.style.borderRadius = '9999px';
  el.style.display = 'flex';
  el.style.alignItems = 'center';
  el.style.justifyContent = 'center';
  el.style.fontSize = '12px';
  el.style.fontWeight = '700';
  el.style.fontFamily = 'ui-sans-serif, system-ui, sans-serif';
  el.style.cursor = 'pointer';
  el.style.boxShadow = '0 3px 10px rgba(15, 23, 42, 0.28)';

  if (kind === 'origin') {
    el.style.background = '#0F766E';
    el.style.color = '#FFFFFF';
    el.style.border = '3px solid #FFFFFF';
  } else {
    el.style.background = '#1D4ED8';
    el.style.color = '#FFFFFF';
    el.style.border = '3px solid #FFFFFF';
  }

  return el;
}

function createTransferMarkerElement(title: string): HTMLDivElement {
  const el = document.createElement('div');
  el.title = title;
  el.setAttribute('aria-label', title);
  el.setAttribute('role', 'img');
  el.textContent = 'T';
  el.style.width = '22px';
  el.style.height = '22px';
  el.style.borderRadius = '9999px';
  el.style.display = 'flex';
  el.style.alignItems = 'center';
  el.style.justifyContent = 'center';
  el.style.fontSize = '10px';
  el.style.fontWeight = '700';
  el.style.background = '#F59E0B';
  el.style.color = '#FFFFFF';
  el.style.border = '2px solid #FFFFFF';
  el.style.boxShadow = '0 2px 8px rgba(15, 23, 42, 0.28)';
  el.style.cursor = 'pointer';
  return el;
}

function createSmallMarkerElement(
  kind: 'user' | 'bus_stop' | 'metro_station',
  title: string,
): HTMLDivElement {
  const el = document.createElement('div');
  el.title = title;
  el.setAttribute('aria-label', title);

  if (kind === 'user') {
    el.style.width = '16px';
    el.style.height = '16px';
    el.style.borderRadius = '9999px';
    el.style.background = '#0284C7';
    el.style.border = '3px solid #FFFFFF';
    el.style.boxShadow = '0 0 0 4px rgba(2, 132, 199, 0.22)';
  } else if (kind === 'metro_station') {
    el.style.width = '11px';
    el.style.height = '11px';
    el.style.borderRadius = '3px';
    el.style.background = '#1D4ED8';
    el.style.border = '2px solid #FFFFFF';
    el.style.boxShadow = '0 1px 4px rgba(15, 23, 42, 0.25)';
    el.style.cursor = 'pointer';
  } else {
    el.style.width = '11px';
    el.style.height = '11px';
    el.style.borderRadius = '9999px';
    el.style.background = '#0F766E';
    el.style.border = '2px solid #FFFFFF';
    el.style.boxShadow = '0 1px 4px rgba(15, 23, 42, 0.22)';
    el.style.cursor = 'pointer';
  }

  return el;
}

function buildEndpointPopupNode(
  label: string,
  name: string,
  secondary: string,
  coords: Coordinates,
): HTMLDivElement {
  const wrapper = document.createElement('div');
  wrapper.style.fontFamily = 'ui-sans-serif, system-ui, sans-serif';
  wrapper.style.maxWidth = '220px';

  const kicker = document.createElement('div');
  kicker.textContent = label;
  kicker.style.fontSize = '10px';
  kicker.style.fontWeight = '700';
  kicker.style.textTransform = 'uppercase';
  kicker.style.letterSpacing = '0.04em';
  kicker.style.color = label === 'Origin' ? '#0F766E' : '#1D4ED8';

  const title = document.createElement('div');
  title.textContent = name;
  title.style.fontSize = '13px';
  title.style.fontWeight = '600';
  title.style.color = '#0F172A';
  title.style.marginTop = '2px';

  const desc = document.createElement('div');
  desc.textContent = secondary;
  desc.style.fontSize = '11px';
  desc.style.color = '#475569';
  desc.style.marginTop = '2px';

  const coordLine = document.createElement('div');
  coordLine.textContent = `${coords.lat.toFixed(5)}, ${coords.lng.toFixed(5)}`;
  coordLine.style.fontSize = '10px';
  coordLine.style.color = '#64748B';
  coordLine.style.marginTop = '4px';

  wrapper.appendChild(kicker);
  wrapper.appendChild(title);
  if (secondary && secondary !== name) {
    wrapper.appendChild(desc);
  }
  wrapper.appendChild(coordLine);
  return wrapper;
}

function removeLayerAndSource(map: maplibregl.Map, layerId: string, sourceId: string): void {
  if (map.getLayer(layerId)) {
    map.removeLayer(layerId);
  }
  if (map.getSource(sourceId)) {
    map.removeSource(sourceId);
  }
}

export function BengaluruMap({
  fromLocation,
  toLocation,
  selectedJourney,
  userLocation,
  className,
}: BengaluruMapProps) {
  const containerRef = React.useRef<HTMLDivElement>(null);
  const mapRef = React.useRef<maplibregl.Map | null>(null);
  const endpointMarkersRef = React.useRef<maplibregl.Marker[]>([]);
  const transferMarkersRef = React.useRef<maplibregl.Marker[]>([]);
  const transitMarkersRef = React.useRef<maplibregl.Marker[]>([]);
  const userMarkerRef = React.useRef<maplibregl.Marker | null>(null);

  const [mapReady, setMapReady] = React.useState(false);
  const [mapError, setMapError] = React.useState<string | null>(null);
  const [showMetroLayer, setShowMetroLayer] = React.useState(false);
  const [showBusStops, setShowBusStops] = React.useState(false);
  const [liveMetroStations, setLiveMetroStations] = React.useState<MetroStationApi[] | null>(null);
  const [liveMetroShapes, setLiveMetroShapes] = React.useState<MetroRouteShapeApi[] | null>(null);
  const [metroLayerSource, setMetroLayerSource] = React.useState<'none' | 'gtfs' | 'demo'>('none');

  const hasScheduledRouteGeometry = React.useMemo(
    () =>
      Boolean(
        selectedJourney &&
          selectedJourney.freshnessKind === 'scheduled_gtfs' &&
          selectedJourney.legs.some((leg) => leg.path.length >= 2),
      ),
    [selectedJourney],
  );

  // Initialize MapLibre GL JS instance once
  React.useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    try {
      const map = new maplibregl.Map({
        container: containerRef.current,
        style: resolveMapStyle(),
        center: BENGALURU_DEFAULT_CENTER,
        zoom: 12,
        minZoom: 9,
        maxZoom: 18,
      });

      map.addControl(
        new maplibregl.NavigationControl({ showCompass: false }),
        'top-right',
      );
      map.addControl(
        new maplibregl.ScaleControl({ maxWidth: 100, unit: 'metric' }),
        'bottom-left',
      );

      const handleLoad = () => setMapReady(true);
      const handleError = () => {
        // Non-fatal tile load notices should not replace working controls
      };

      map.on('load', handleLoad);
      map.on('error', handleError);

      mapRef.current = map;

      return () => {
        map.off('load', handleLoad);
        map.off('error', handleError);
        endpointMarkersRef.current.forEach((m) => m.remove());
        endpointMarkersRef.current = [];
        transferMarkersRef.current.forEach((m) => m.remove());
        transferMarkersRef.current = [];
        transitMarkersRef.current.forEach((m) => m.remove());
        transitMarkersRef.current = [];
        if (userMarkerRef.current) {
          userMarkerRef.current.remove();
          userMarkerRef.current = null;
        }
        map.remove();
        mapRef.current = null;
        setMapReady(false);
      };
    } catch {
      setMapError(
        'Interactive map tiles could not initialize in this browser context. Location search remains available.',
      );
    }
  }, []);

  // Load real Metro GTFS network shapes & stations on toggle
  React.useEffect(() => {
    if (!showMetroLayer || liveMetroStations !== null) return;
    let cancelled = false;

    Promise.allSettled([
      routeWiseApi.getMetroStations({ limit: 250 }),
      routeWiseApi.getMetroRouteShapes(),
    ]).then(([stRes, shpRes]) => {
      if (cancelled) return;
      const gotStations =
        stRes.status === 'fulfilled' &&
        stRes.value.data?.freshness === 'scheduled' &&
        stRes.value.data.data.length > 0;
      const gotShapes =
        shpRes.status === 'fulfilled' &&
        shpRes.value.data?.freshness === 'scheduled' &&
        shpRes.value.data.data.length > 0;

      if (gotStations || gotShapes) {
        setLiveMetroStations(gotStations ? stRes.value.data.data : []);
        setLiveMetroShapes(gotShapes ? shpRes.value.data.data : []);
        setMetroLayerSource('gtfs');
      } else {
        setLiveMetroStations([]);
        setLiveMetroShapes([]);
        setMetroLayerSource('demo');
      }
    });

    return () => {
      cancelled = true;
    };
  }, [showMetroLayer, liveMetroStations]);

  // Render optional Metro GTFS network shapes & transit stop markers
  React.useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;

    transitMarkersRef.current.forEach((m) => m.remove());
    transitMarkersRef.current = [];
    removeLayerAndSource(map, METRO_NETWORK_LAYER_ID, METRO_NETWORK_SOURCE_ID);

    if (showMetroLayer && metroLayerSource === 'gtfs') {
      if (liveMetroShapes && liveMetroShapes.length > 0) {
        const fc: LineStringFeatureCollection = {
          type: 'FeatureCollection',
          features: liveMetroShapes.map((shape) => ({
            type: 'Feature',
            properties: {
              color: shape.colorHex || '#1D4ED8',
              lineCode: shape.lineCode,
            },
            geometry: shape.geometry,
          })),
        };
        map.addSource(METRO_NETWORK_SOURCE_ID, {
          type: 'geojson',
          data: fc,
        });
        map.addLayer({
          id: METRO_NETWORK_LAYER_ID,
          type: 'line',
          source: METRO_NETWORK_SOURCE_ID,
          layout: {
            'line-join': 'round',
            'line-cap': 'round',
          },
          paint: {
            'line-color': ['get', 'color'],
            'line-width': 3,
            'line-opacity': hasScheduledRouteGeometry ? 0.35 : 0.8,
          },
        });
      }

      if (liveMetroStations) {
        for (const st of liveMetroStations) {
          if (!isValidCoordinates(st.coordinates)) continue;
          const linesLabel = st.lineCodes.length > 0 ? ` · ${st.lineCodes.join(', ')}` : '';
          const popup = new maplibregl.Popup({ offset: 12 }).setText(
            `${st.name}${linesLabel} (GTFS)`,
          );
          const mlMarker = new maplibregl.Marker({
            element: createSmallMarkerElement('metro_station', st.name),
          })
            .setLngLat([st.coordinates.lng, st.coordinates.lat])
            .setPopup(popup)
            .addTo(map);
          transitMarkersRef.current.push(mlMarker);
        }
      }
    } else if (showMetroLayer && metroLayerSource === 'demo') {
      for (const marker of DEMO_TRANSIT_MARKERS) {
        if (marker.type !== 'metro_station' || !isValidCoordinates(marker.coordinates)) continue;
        const popup = new maplibregl.Popup({ offset: 12 }).setText(
          `${marker.name}${marker.lineLabel ? ` · ${marker.lineLabel}` : ''} (Demo reference)`,
        );
        const mlMarker = new maplibregl.Marker({
          element: createSmallMarkerElement(marker.type, marker.name),
        })
          .setLngLat([marker.coordinates.lng, marker.coordinates.lat])
          .setPopup(popup)
          .addTo(map);
        transitMarkersRef.current.push(mlMarker);
      }
    }

    if (showBusStops) {
      for (const marker of DEMO_TRANSIT_MARKERS) {
        if (marker.type !== 'bus_stop' || !isValidCoordinates(marker.coordinates)) continue;
        const popup = new maplibregl.Popup({ offset: 12 }).setText(
          `${marker.name} (Demo reference — BMTC GTFS not yet imported)`,
        );
        const mlMarker = new maplibregl.Marker({
          element: createSmallMarkerElement(marker.type, marker.name),
        })
          .setLngLat([marker.coordinates.lng, marker.coordinates.lat])
          .setPopup(popup)
          .addTo(map);
        transitMarkersRef.current.push(mlMarker);
      }
    }
  }, [
    showMetroLayer,
    showBusStops,
    metroLayerSource,
    liveMetroStations,
    liveMetroShapes,
    hasScheduledRouteGeometry,
    mapReady,
  ]);

  // Draw real GTFS route geometry for selectedJourney (never draws fake straight lines)
  React.useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;

    transferMarkersRef.current.forEach((m) => m.remove());
    transferMarkersRef.current = [];
    removeLayerAndSource(map, SELECTED_ROUTE_LAYER_ID, SELECTED_ROUTE_SOURCE_ID);

    if (!selectedJourney || selectedJourney.freshnessKind !== 'scheduled_gtfs') {
      return;
    }

    const lineFeatures: LineStringFeature[] = [];
    const bounds = new maplibregl.LngLatBounds();
    let hasBounds = false;

    for (const leg of selectedJourney.legs) {
      if (leg.path.length < 2) continue;
      lineFeatures.push({
        type: 'Feature',
        properties: {
          color: leg.colorHex || '#1D4ED8',
          lineCode: leg.lineOrRoute,
        },
        geometry: {
          type: 'LineString',
          coordinates: leg.path,
        },
      });
      for (const pt of leg.path) {
        bounds.extend(pt);
        hasBounds = true;
      }
    }

    if (lineFeatures.length > 0) {
      map.addSource(SELECTED_ROUTE_SOURCE_ID, {
        type: 'geojson',
        data: {
          type: 'FeatureCollection',
          features: lineFeatures,
        },
      });
      map.addLayer({
        id: SELECTED_ROUTE_LAYER_ID,
        type: 'line',
        source: SELECTED_ROUTE_SOURCE_ID,
        layout: {
          'line-join': 'round',
          'line-cap': 'round',
        },
        paint: {
          'line-color': ['get', 'color'],
          'line-width': 5,
          'line-opacity': 0.92,
        },
      });
    }

    // Add transfer station markers between consecutive Metro legs
    if (selectedJourney.legs.length >= 2) {
      for (let i = 0; i < selectedJourney.legs.length - 1; i += 1) {
        const leg = selectedJourney.legs[i];
        const endPt = leg.path[leg.path.length - 1];
        if (!endPt) continue;
        const label = `Transfer: ${leg.toName}`;
        const popup = new maplibregl.Popup({ offset: 14 }).setText(label);
        const marker = new maplibregl.Marker({
          element: createTransferMarkerElement(label),
        })
          .setLngLat(endPt)
          .setPopup(popup)
          .addTo(map);
        transferMarkersRef.current.push(marker);
      }
    }

    if (hasBounds) {
      map.fitBounds(bounds, {
        padding: { top: 76, bottom: 96, left: 60, right: 60 },
        maxZoom: 14.5,
        duration: 500,
      });
    }
  }, [selectedJourney, mapReady]);

  // Update distinct origin / destination markers and adjust viewport
  React.useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;

    endpointMarkersRef.current.forEach((m) => m.remove());
    endpointMarkersRef.current = [];

    const descriptors = buildEndpointMarkerDescriptors(fromLocation, toLocation);

    for (const desc of descriptors) {
      const popup = new maplibregl.Popup({ offset: 16 }).setDOMContent(
        buildEndpointPopupNode(
          desc.label,
          desc.name,
          desc.secondaryText,
          desc.coordinates,
        ),
      );

      const marker = new maplibregl.Marker({
        element: createEndpointMarkerElement(
          desc.id,
          desc.badge,
          `${desc.label}: ${desc.name}`,
        ),
      })
        .setLngLat([desc.coordinates.lng, desc.coordinates.lat])
        .setPopup(popup)
        .addTo(map);

      endpointMarkersRef.current.push(marker);
    }

    if (!hasScheduledRouteGeometry) {
      const action = computeMapViewportAction(fromLocation, toLocation);
      if (action.type === 'bounds') {
        const bounds = new maplibregl.LngLatBounds(action.sw, action.ne);
        map.fitBounds(bounds, {
          padding: { top: 76, bottom: 88, left: 56, right: 56 },
          maxZoom: 14.5,
          duration: 500,
        });
      } else if (action.type === 'single') {
        map.flyTo({
          center: action.center,
          zoom: action.zoom,
          duration: 500,
        });
      }
    }
  }, [fromLocation, toLocation, hasScheduledRouteGeometry, mapReady]);

  // Optional user geolocation marker
  React.useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (userMarkerRef.current) {
      userMarkerRef.current.remove();
      userMarkerRef.current = null;
    }

    if (userLocation && isValidCoordinates(userLocation)) {
      const popup = new maplibregl.Popup({ offset: 12 }).setText(
        `Your current device location (${userLocation.lat.toFixed(5)}, ${userLocation.lng.toFixed(5)})`,
      );
      userMarkerRef.current = new maplibregl.Marker({
        element: createSmallMarkerElement('user', 'Your current location'),
      })
        .setLngLat([userLocation.lng, userLocation.lat])
        .setPopup(popup)
        .addTo(map);
    }
  }, [userLocation, mapReady]);

  const handleRecenter = () => {
    const map = mapRef.current;
    if (!map) return;

    if (selectedJourney && selectedJourney.freshnessKind === 'scheduled_gtfs') {
      const bounds = new maplibregl.LngLatBounds();
      let found = false;
      for (const leg of selectedJourney.legs) {
        for (const pt of leg.path) {
          bounds.extend(pt);
          found = true;
        }
      }
      if (found) {
        map.fitBounds(bounds, {
          padding: { top: 76, bottom: 96, left: 60, right: 60 },
          maxZoom: 14.5,
          duration: 400,
        });
        return;
      }
    }

    const action = computeMapViewportAction(fromLocation, toLocation);
    if (action.type === 'bounds') {
      const bounds = new maplibregl.LngLatBounds(action.sw, action.ne);
      map.fitBounds(bounds, {
        padding: { top: 76, bottom: 88, left: 56, right: 56 },
        maxZoom: 14.5,
        duration: 400,
      });
    } else if (action.type === 'single') {
      map.flyTo({ center: action.center, zoom: action.zoom, duration: 400 });
    } else if (userLocation && isValidCoordinates(userLocation)) {
      map.flyTo({ center: [userLocation.lng, userLocation.lat], zoom: 14, duration: 400 });
    } else {
      map.flyTo({ center: BENGALURU_DEFAULT_CENTER, zoom: 12, duration: 400 });
    }
  };

  if (mapError) {
    return (
      <div
        className={cn(
          'flex min-h-[380px] flex-col items-center justify-center rounded-xl border border-[#E2E8EE] bg-[#F1F5F7] p-8 text-center',
          className,
        )}
      >
        <MapPin className="h-8 w-8 text-slate-400" />
        <p className="mt-3 font-display text-base font-semibold text-slate-900">
          Map unavailable
        </p>
        <p className="mt-1 max-w-sm text-sm text-slate-600">{mapError}</p>
      </div>
    );
  }

  return (
    <div
      className={cn(
        'relative overflow-hidden rounded-xl border border-[#E2E8EE] bg-[#EEF2F5]',
        className,
      )}
    >
      <div
        ref={containerRef}
        className="h-full min-h-[380px] w-full"
        aria-label="Interactive Bengaluru map powered by MapLibre GL JS"
      />

      {/* Clean layer toggle bar */}
      <div className="pointer-events-auto absolute left-3 top-3 z-10 flex flex-wrap items-center gap-1.5 rounded-lg border border-[#E2E8EE] bg-white/95 p-1 shadow-sm backdrop-blur-sm">
        <button
          type="button"
          onClick={() => setShowMetroLayer((v) => !v)}
          aria-pressed={showMetroLayer}
          title="Toggle Namma Metro GTFS network lines and stations"
          className={cn(
            'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap',
            showMetroLayer
              ? 'bg-[#EFF6FF] text-[#1D4ED8]'
              : 'text-slate-600 hover:bg-[#F1F5F7]',
          )}
        >
          <TrainFront className="h-3.5 w-3.5" />
          {metroLayerSource === 'demo' ? 'Metro (Demo)' : 'Metro'}
        </button>
        <button
          type="button"
          onClick={() => setShowBusStops((v) => !v)}
          aria-pressed={showBusStops}
          title="Toggle demonstration BMTC stop references"
          className={cn(
            'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap',
            showBusStops
              ? 'bg-[#ECFDF5] text-[#0F766E]'
              : 'text-slate-600 hover:bg-[#F1F5F7]',
          )}
        >
          <Bus className="h-3.5 w-3.5" />
          Bus Stops (Demo)
        </button>
        <button
          type="button"
          onClick={handleRecenter}
          title="Fit selected route or locations to view"
          aria-label="Fit selected route or locations to view"
          className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-600 transition-colors hover:bg-[#F1F5F7] hover:text-slate-900 cursor-pointer"
        >
          <LocateFixed className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Honest marker legend & separate OpenStreetMap location data attribution */}
      <div className="pointer-events-auto absolute bottom-8 right-3 z-10 max-w-[270px] rounded-lg border border-[#E2E8EE] bg-white/95 px-3 py-2 text-[11px] text-slate-600 shadow-sm backdrop-blur-sm">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-[#0F766E] text-[9px] font-bold text-white">
              A
            </span>
            Origin
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-[#1D4ED8] text-[9px] font-bold text-white">
              B
            </span>
            Destination
          </span>
          {selectedJourney && selectedJourney.transfers > 0 && (
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-[#F59E0B] text-[9px] font-bold text-white">
                T
              </span>
              Transfer
            </span>
          )}
        </div>
        <p className="mt-1 text-[10px] text-slate-500">
          {hasScheduledRouteGeometry
            ? 'Showing scheduled Namma Metro GTFS route geometry'
            : 'No straight-line routes shown · BMTC import pending'}
        </p>
        <p className="mt-0.5 text-[10px] text-slate-500">
          <a
            href={OSM_ATTRIBUTION_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="underline decoration-slate-300 underline-offset-2 hover:text-slate-800"
          >
            {OSM_ATTRIBUTION_TEXT}
          </a>
        </p>
      </div>
    </div>
  );
}
