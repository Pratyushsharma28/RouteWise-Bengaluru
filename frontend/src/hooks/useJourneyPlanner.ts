import { useCallback, useMemo, useRef, useState } from 'react';
import { DEMO_LOCATIONS } from '../data/demoBengaluruData';
import { routeWiseApi } from '../services/routeWiseApi';
import type {
  BengaluruLocation,
  Coordinates,
  DetectedCurrentLocation,
  JourneyFilterState,
  JourneyOption,
  MetroFareQuoteApi,
  MetroJourneyOptionApi,
} from '../types/journey';
import { filterAndSortJourneys } from '../utils/journeyEngine';
import { toLocalDateTimeInputValue } from '../utils/format';
import {
  detectedLocationToOrigin,
  isValidCoordinates,
  mapGeolocationError,
} from '../utils/locationSearch';
import {
  mapMetroJourneyToOption,
  splitLocalDateTime,
} from '../utils/metroPlanner';

const DEFAULT_FILTERS: JourneyFilterState = {
  modeFilter: 'all',
  maxFareInr: 80,
  maxWalkMeters: 1500,
  sortBy: 'fastest',
};

export type PlannerDataMode = 'idle' | 'metro_gtfs' | 'unavailable';

export function useJourneyPlanner() {
  const [fromLocation, setFromLocation] = useState<BengaluruLocation | null>(null);
  const [toLocation, setToLocation] = useState<BengaluruLocation | null>(null);
  const [departureDateTime, setDepartureDateTime] = useState<string>(() =>
    toLocalDateTimeInputValue(new Date()),
  );
  const [filters, setFilters] = useState<JourneyFilterState>(DEFAULT_FILTERS);
  const [allJourneys, setAllJourneys] = useState<JourneyOption[]>([]);
  const [selectedJourneyId, setSelectedJourneyId] = useState<string>('');
  const [userLocation, setUserLocation] = useState<Coordinates | null>(null);
  const [detectedLocation, setDetectedLocation] =
    useState<DetectedCurrentLocation | null>(null);
  const [locating, setLocating] = useState(false);
  const [locationNotice, setLocationNotice] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [plannerNotice, setPlannerNotice] = useState<string | null>(null);
  const [dataMode, setDataMode] = useState<PlannerDataMode>('idle');
  const [hasSearched, setHasSearched] = useState(false);
  const reverseAbortRef = useRef<AbortController | null>(null);
  const searchCounterRef = useRef(0);

  const visibleJourneys = useMemo(
    () => filterAndSortJourneys(allJourneys, filters),
    [allJourneys, filters],
  );

  const selectedJourney = useMemo(() => {
    const match = visibleJourneys.find((j) => j.id === selectedJourneyId);
    return match ?? visibleJourneys[0] ?? null;
  }, [visibleJourneys, selectedJourneyId]);

  const handleSetFrom = useCallback((loc: BengaluruLocation | null) => {
    setFromLocation(loc);
    setSearchError(null);
  }, []);

  const handleSetTo = useCallback((loc: BengaluruLocation | null) => {
    setToLocation(loc);
    setSearchError(null);
  }, []);

  const swapLocations = useCallback(() => {
    const prevFrom = fromLocation;
    const prevTo = toLocation;
    setFromLocation(prevTo);
    setToLocation(prevFrom);
    setSearchError(null);
  }, [fromLocation, toLocation]);

  const executeLiveRouteSearch = useCallback(
    async (origin: BengaluruLocation, dest: BengaluruLocation, activeFilters: JourneyFilterState) => {
      const requestId = ++searchCounterRef.current;
      setSearchError(null);
      setPlannerNotice(null);
      setSearching(true);

      try {
        const { date, time } = splitLocalDateTime(departureDateTime);
        const bothAreMetroStations =
          origin.provider === 'metro_gtfs' &&
          Boolean(origin.providerId) &&
          dest.provider === 'metro_gtfs' &&
          Boolean(dest.providerId);

        let rawItineraries: MetroJourneyOptionApi[] = [];
        let verifiedFare: MetroFareQuoteApi | null = null;
        let noticeMessage = '';
        let mode: PlannerDataMode = 'unavailable';

        if (activeFilters.modeFilter === 'bmtc_only') {
          const planRes = await routeWiseApi.planJourney({
            from: origin.name,
            to: dest.name,
            departureTime: departureDateTime || undefined,
            sortBy: activeFilters.sortBy,
            modeFilter: activeFilters.modeFilter,
            maxFareInr: activeFilters.maxFareInr,
            maxWalkMeters: activeFilters.maxWalkMeters,
          });
          noticeMessage =
            planRes.message ||
            'BMTC bus routing is not available yet because the BMTC GTFS dataset has not been imported.';
          mode = 'unavailable';
        } else if (bothAreMetroStations && origin.providerId && dest.providerId) {
          const [journeysRes, fareRes] = await Promise.allSettled([
            routeWiseApi.getMetroJourneys({
              from: origin.providerId,
              to: dest.providerId,
              date,
              time,
              limit: 5,
            }),
            routeWiseApi.getMetroFare(origin.providerId, dest.providerId),
          ]);

          if (journeysRes.status !== 'fulfilled') {
            throw journeysRes.reason;
          }

          const payload = journeysRes.value.data;
          if (payload.freshness === 'scheduled') {
            mode = 'metro_gtfs';
            rawItineraries = Array.isArray(payload.data) ? payload.data : [];
            noticeMessage =
              activeFilters.modeFilter === 'metro_only'
                ? 'Showing scheduled Namma Metro GTFS results (not an official live feed).'
                : 'Showing scheduled Namma Metro GTFS results. Multimodal BMTC bus + Metro routing is not yet enabled pending BMTC dataset import.';
          } else {
            mode = 'unavailable';
            noticeMessage = payload.message || journeysRes.value.message || 'Metro GTFS routing is currently unavailable.';
          }

          if (
            fareRes.status === 'fulfilled' &&
            fareRes.value.data?.freshness === 'scheduled' &&
            fareRes.value.data.data
          ) {
            verifiedFare = fareRes.value.data.data;
          }
        } else {
          const planRes = await routeWiseApi.planJourney({
            from: origin.name,
            to: dest.name,
            departureTime: departureDateTime || undefined,
            sortBy: activeFilters.sortBy,
            modeFilter: activeFilters.modeFilter,
            maxFareInr: activeFilters.maxFareInr,
            maxWalkMeters: activeFilters.maxWalkMeters,
          });

          const planData = planRes.data;
          noticeMessage = planData.note || planRes.message || '';

          if (planData.engineReady && planData.algorithm === 'metro_gtfs_schedule') {
            mode = 'metro_gtfs';
            rawItineraries = Array.isArray(planData.itineraries) ? planData.itineraries : [];

            const firstItin = rawItineraries[0];
            const firstLeg = firstItin?.legs[0];
            const lastLeg = firstItin?.legs[firstItin.legs.length - 1];
            if (firstLeg?.fromStopId && lastLeg?.toStopId) {
              try {
                const fareRes = await routeWiseApi.getMetroFare(
                  firstLeg.fromStopId,
                  lastLeg.toStopId,
                );
                if (fareRes.data?.freshness === 'scheduled' && fareRes.data.data) {
                  verifiedFare = fareRes.data.data;
                }
              } catch {
                // Keep fare null when lookup is unavailable — never fabricate a fare
              }
            }
          } else {
            mode = 'unavailable';
            rawItineraries = [];
          }
        }

        if (requestId !== searchCounterRef.current) return;

        const mapped = rawItineraries.map((item) =>
          mapMetroJourneyToOption(item, verifiedFare),
        );

        setAllJourneys(mapped);
        setDataMode(mode);
        setPlannerNotice(noticeMessage || null);
        setHasSearched(true);

        const sorted = filterAndSortJourneys(mapped, activeFilters);
        setSelectedJourneyId(sorted[0]?.id ?? mapped[0]?.id ?? '');
      } catch (err) {
        if (requestId !== searchCounterRef.current) return;
        setAllJourneys([]);
        setSelectedJourneyId('');
        setDataMode('unavailable');
        setHasSearched(true);
        setSearchError(
          err instanceof Error && err.message
            ? err.message
            : 'Unable to fetch Namma Metro journeys right now. Please check that the backend is running.',
        );
      } finally {
        if (requestId === searchCounterRef.current) {
          setSearching(false);
        }
      }
    },
    [departureDateTime],
  );

  const findRoutes = useCallback(
    (overrideFrom?: BengaluruLocation, overrideTo?: BengaluruLocation) => {
      const origin = overrideFrom ?? fromLocation;
      const dest = overrideTo ?? toLocation;

      if (!origin || !isValidCoordinates(origin.coordinates)) {
        setSearchError('Select a valid origin from the search results.');
        return;
      }

      if (!dest || !isValidCoordinates(dest.coordinates)) {
        setSearchError('Select a valid destination from the search results.');
        return;
      }

      if (origin.id === dest.id) {
        setSearchError('Starting point and destination must be different locations.');
        return;
      }

      void executeLiveRouteSearch(origin, dest, filters);
    },
    [fromLocation, toLocation, filters, executeLiveRouteSearch],
  );

  const selectCorridor = useCallback(
    (fromId: string, toId: string) => {
      const origin = DEMO_LOCATIONS.find((l) => l.id === fromId);
      const dest = DEMO_LOCATIONS.find((l) => l.id === toId);
      if (!origin || !dest) return;
      setFromLocation(origin);
      setToLocation(dest);
      setFilters(DEFAULT_FILTERS);
      void executeLiveRouteSearch(origin, dest, DEFAULT_FILTERS);
    },
    [executeLiveRouteSearch],
  );

  /**
   * Requests browser geolocation strictly on deliberate user button click.
   * Does not send coordinates to any third-party geocoding service automatically
   * and does not persist location data to localStorage or a database.
   */
  const useCurrentLocation = useCallback(() => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setLocationNotice('Geolocation is not supported in this browser.');
      return;
    }

    reverseAbortRef.current?.abort();
    setLocating(true);
    setLocationNotice(null);

    navigator.geolocation.getCurrentPosition(
      (position) => {
        const coords: Coordinates = {
          lat: position.coords.latitude,
          lng: position.coords.longitude,
        };
        if (!isValidCoordinates(coords)) {
          setLocating(false);
          setLocationNotice('Browser returned invalid coordinates. Please search manually.');
          return;
        }

        setUserLocation(coords);
        setDetectedLocation({
          coordinates: coords,
          accuracyMeters: Number.isFinite(position.coords.accuracy)
            ? position.coords.accuracy
            : undefined,
          displayName: null,
          name: null,
          address: null,
          reverseStatus: 'idle',
          reverseError: null,
        });
        setLocating(false);
        setLocationNotice(
          'Location detected locally. Click "Use as origin" or "Look up address" to proceed.',
        );
      },
      (error) => {
        setLocating(false);
        setLocationNotice(mapGeolocationError(error?.code));
      },
      { timeout: 10000, maximumAge: 60000, enableHighAccuracy: false },
    );
  }, []);

  /**
   * Deliberately sends the detected device coordinates to our backend
   * reverse-geocoding endpoint only after the user clicks "Look up address".
   */
  const lookupDetectedLocationAddress = useCallback(async () => {
    if (!detectedLocation) return;

    reverseAbortRef.current?.abort();
    const controller = new AbortController();
    reverseAbortRef.current = controller;

    setDetectedLocation((prev) =>
      prev ? { ...prev, reverseStatus: 'loading', reverseError: null } : null,
    );

    try {
      const response = await routeWiseApi.reverseGeocode(
        detectedLocation.coordinates.lat,
        detectedLocation.coordinates.lng,
        controller.signal,
      );

      if (controller.signal.aborted) return;

      const data = response.data;
      if (data.found && data.displayName) {
        setDetectedLocation((prev) =>
          prev
            ? {
                ...prev,
                name: data.name ?? 'Current location',
                displayName: data.displayName,
                address: data.address,
                provider: data.provider,
                providerId: data.providerId,
                reverseStatus: 'resolved',
                reverseError: null,
              }
            : null,
        );
      } else {
        setDetectedLocation((prev) =>
          prev
            ? {
                ...prev,
                reverseStatus: 'not_found',
                reverseError: null,
              }
            : null,
        );
      }
    } catch (err) {
      if (
        controller.signal.aborted ||
        (err instanceof Error && err.name === 'AbortError')
      ) {
        return;
      }

      setDetectedLocation((prev) =>
        prev
          ? {
              ...prev,
              reverseStatus: 'error',
              reverseError:
                err instanceof Error && err.message
                  ? err.message
                  : 'Could not look up the street address right now.',
            }
          : null,
      );
    }
  }, [detectedLocation]);

  const useDetectedAsOrigin = useCallback(() => {
    if (!detectedLocation) return;
    const origin = detectedLocationToOrigin(detectedLocation);
    setFromLocation(origin);
    setUserLocation(detectedLocation.coordinates);
    setSearchError(null);
    setLocationNotice('Selected your detected location as the origin.');
    setDetectedLocation(null);
  }, [detectedLocation]);

  const dismissDetectedLocation = useCallback(() => {
    reverseAbortRef.current?.abort();
    setDetectedLocation(null);
    setLocationNotice(null);
  }, []);

  const resetFilters = useCallback(() => {
    setFilters(DEFAULT_FILTERS);
  }, []);

  return {
    fromLocation,
    toLocation,
    setFromLocation: handleSetFrom,
    setToLocation: handleSetTo,
    departureDateTime,
    setDepartureDateTime,
    filters,
    setFilters,
    resetFilters,
    allJourneys,
    visibleJourneys,
    selectedJourney,
    setSelectedJourneyId,
    userLocation,
    detectedLocation,
    locating,
    locationNotice,
    searching,
    searchError,
    plannerNotice,
    dataMode,
    hasSearched,
    swapLocations,
    findRoutes,
    selectCorridor,
    useCurrentLocation,
    lookupDetectedLocationAddress,
    useDetectedAsOrigin,
    dismissDetectedLocation,
  };
}
