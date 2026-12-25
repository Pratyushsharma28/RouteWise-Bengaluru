import * as React from 'react';
import { List, Map as MapIcon, MapPin, SlidersHorizontal } from 'lucide-react';
import type {
  BengaluruLocation,
  Coordinates,
  DetectedCurrentLocation,
  JourneyFilterState,
  JourneyOption,
} from '../types/journey';
import { JourneySearchForm } from '../components/JourneySearchForm';
import { JourneyFiltersBar } from '../components/JourneyFiltersBar';
import { JourneyCard } from '../components/JourneyCard';
import { BengaluruMap } from '../components/BengaluruMap';
import { Button } from '../components/ui/button';
import { cn } from '../utils/cn';

interface PlanJourneyPageProps {
  fromLocation: BengaluruLocation | null;
  toLocation: BengaluruLocation | null;
  onSelectFrom: (loc: BengaluruLocation | null) => void;
  onSelectTo: (loc: BengaluruLocation | null) => void;
  onSwap: () => void;
  departureDateTime: string;
  onDepartureChange: (value: string) => void;
  onUseCurrentLocation: () => void;
  locating: boolean;
  locationNotice: string | null;
  detectedLocation: DetectedCurrentLocation | null;
  onLookupDetectedAddress: () => void;
  onUseDetectedAsOrigin: () => void;
  onDismissDetectedLocation: () => void;
  searching: boolean;
  searchError: string | null;
  plannerNotice?: string | null;
  dataMode?: 'idle' | 'metro_gtfs' | 'unavailable';
  hasSearched: boolean;
  onFindRoutes: () => void;
  filters: JourneyFilterState;
  onFiltersChange: (next: JourneyFilterState) => void;
  onResetFilters: () => void;
  allJourneys: JourneyOption[];
  visibleJourneys: JourneyOption[];
  selectedJourney: JourneyOption | null;
  onSelectJourney: (id: string) => void;
  userLocation: Coordinates | null;
}

export function PlanJourneyPage({
  fromLocation,
  toLocation,
  onSelectFrom,
  onSelectTo,
  onSwap,
  departureDateTime,
  onDepartureChange,
  onUseCurrentLocation,
  locating,
  locationNotice,
  detectedLocation,
  onLookupDetectedAddress,
  onUseDetectedAsOrigin,
  onDismissDetectedLocation,
  searching,
  searchError,
  plannerNotice = null,
  dataMode = 'idle',
  hasSearched,
  onFindRoutes,
  filters,
  onFiltersChange,
  onResetFilters,
  allJourneys,
  visibleJourneys,
  selectedJourney,
  onSelectJourney,
  userLocation,
}: PlanJourneyPageProps) {
  const [expandedCardId, setExpandedCardId] = React.useState<string | null>(null);
  const [mobileView, setMobileView] = React.useState<'list' | 'map'>('list');

  const cheapestFare = React.useMemo(() => {
    const priced = visibleJourneys
      .map((j) => j.totalFareInr)
      .filter((f): f is number => f !== null);
    if (priced.length === 0) return Infinity;
    return Math.min(...priced);
  }, [visibleJourneys]);

  return (
    <div className="mx-auto max-w-[1440px] px-4 py-6 sm:px-6 lg:px-8">
      {/* Page header */}
      <div className="mb-5 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900">
            Plan your Bengaluru journey
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Search Namma Metro stations or Bengaluru places to find scheduled Metro journeys (direct and 1-transfer). BMTC bus routing is pending dataset import.
          </p>
        </div>

        {/* Mobile view switch */}
        <div
          role="group"
          aria-label="Switch between route list and map"
          className="inline-flex w-fit items-center gap-1 rounded-lg bg-[#F1F5F7] p-1 lg:hidden"
        >
          <button
            type="button"
            onClick={() => setMobileView('list')}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-md px-3.5 py-2 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap',
              mobileView === 'list'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600',
            )}
          >
            <List className="h-3.5 w-3.5" />
            Routes ({visibleJourneys.length})
          </button>
          <button
            type="button"
            onClick={() => setMobileView('map')}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-md px-3.5 py-2 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap',
              mobileView === 'map'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600',
            )}
          >
            <MapIcon className="h-3.5 w-3.5" />
            Map
          </button>
        </div>
      </div>

      {/* Main split workspace */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left column: search, filters, journey results */}
        <div
          className={cn(
            'space-y-4 lg:col-span-5 xl:col-span-5',
            mobileView === 'map' ? 'hidden lg:block' : 'block',
          )}
        >
          <div className="rounded-xl border border-[#E2E8EE] bg-white p-4 sm:p-5">
            <JourneySearchForm
              fromLocation={fromLocation}
              toLocation={toLocation}
              onSelectFrom={onSelectFrom}
              onSelectTo={onSelectTo}
              onSwap={onSwap}
              departureDateTime={departureDateTime}
              onDepartureChange={onDepartureChange}
              onUseCurrentLocation={onUseCurrentLocation}
              locating={locating}
              locationNotice={locationNotice}
              detectedLocation={detectedLocation}
              onLookupDetectedAddress={onLookupDetectedAddress}
              onUseDetectedAsOrigin={onUseDetectedAsOrigin}
              onDismissDetectedLocation={onDismissDetectedLocation}
              onSubmit={onFindRoutes}
              searching={searching}
              searchError={searchError}
              compact
            />
          </div>

          <JourneyFiltersBar
            filters={filters}
            onChange={onFiltersChange}
            onReset={onResetFilters}
            resultCount={visibleJourneys.length}
            totalCount={allJourneys.length}
            dataMode={dataMode}
          />

          {plannerNotice && !searching && (
            <div
              role="status"
              className="rounded-xl border border-[#CBD5E1] bg-[#F8FAFB] px-4 py-3 text-xs text-slate-700"
            >
              {plannerNotice}
            </div>
          )}

          {/* Results list */}
          <div className="space-y-3" aria-live="polite">
            {searching ? (
              <div className="space-y-3">
                {[0, 1, 2].map((key) => (
                  <div
                    key={key}
                    className="h-32 animate-pulse rounded-xl border border-[#E2E8EE] bg-white p-5"
                  >
                    <div className="h-3 w-28 rounded bg-slate-200" />
                    <div className="mt-3 h-5 w-48 rounded bg-slate-200" />
                    <div className="mt-3 h-3 w-64 rounded bg-slate-100" />
                  </div>
                ))}
              </div>
            ) : !hasSearched ? (
              <div className="rounded-xl border border-[#E2E8EE] bg-white p-8 text-center">
                <MapPin className="mx-auto h-7 w-7 text-[#0F766E]" />
                <h2 className="mt-3 font-display text-base font-semibold text-slate-900">
                  Select an origin and destination
                </h2>
                <p className="mt-1 text-sm text-slate-600">
                  Search for real Bengaluru places like HSR Layout, Indiranagar, MG Road, or Kempegowda International Airport. Selected points appear immediately on the map.
                </p>
              </div>
            ) : visibleJourneys.length === 0 ? (
              <div className="rounded-xl border border-[#E2E8EE] bg-white p-8 text-center">
                <SlidersHorizontal className="mx-auto h-7 w-7 text-slate-400" />
                <h2 className="mt-3 font-display text-base font-semibold text-slate-900">
                  {allJourneys.length > 0
                    ? 'No routes match your current filters'
                    : 'No scheduled Metro route found'}
                </h2>
                <p className="mt-1 text-sm text-slate-600">
                  {allJourneys.length > 0
                    ? 'Try increasing the maximum fare or walking distance, or switch back to all modes.'
                    : plannerNotice || 'Try selecting two Namma Metro stations or a different departure date and time.'}
                </p>
                {allJourneys.length > 0 && (
                  <div className="mt-4">
                    <Button variant="outline" size="sm" onClick={onResetFilters}>
                      Reset all filters
                    </Button>
                  </div>
                )}
              </div>
            ) : (
              visibleJourneys.map((journey) => (
                <JourneyCard
                  key={journey.id}
                  journey={journey}
                  selected={selectedJourney?.id === journey.id}
                  expanded={expandedCardId === journey.id}
                  isCheapest={journey.totalFareInr === cheapestFare}
                  onSelect={() => onSelectJourney(journey.id)}
                  onToggleExpand={() =>
                    setExpandedCardId((prev) =>
                      prev === journey.id ? null : journey.id,
                    )
                  }
                />
              ))
            )}
          </div>
        </div>

        {/* Right column: sticky MapLibre GL JS Bengaluru map */}
        <div
          className={cn(
            'lg:col-span-7 xl:col-span-7',
            mobileView === 'list' ? 'hidden lg:block' : 'block',
          )}
        >
          <div className="lg:sticky lg:top-20">
            <BengaluruMap
              fromLocation={fromLocation}
              toLocation={toLocation}
              selectedJourney={selectedJourney}
              userLocation={userLocation}
              className="h-[520px] lg:h-[calc(100vh-112px)] lg:min-h-[560px]"
            />
          </div>
        </div>
      </div>
    </div>
  );
}
