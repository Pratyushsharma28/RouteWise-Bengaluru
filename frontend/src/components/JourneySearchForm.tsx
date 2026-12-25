import {
  ArrowUpDown,
  CalendarClock,
  Check,
  Loader2,
  LocateFixed,
  MapPin,
  Search,
  X,
} from 'lucide-react';
import type { BengaluruLocation, DetectedCurrentLocation } from '../types/journey';
import { LocationAutocomplete } from './LocationAutocomplete';
import { Button } from './ui/button';

interface JourneySearchFormProps {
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
  onSubmit: () => void;
  searching: boolean;
  searchError: string | null;
  compact?: boolean;
}

export function JourneySearchForm({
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
  onSubmit,
  searching,
  searchError,
  compact = false,
}: JourneySearchFormProps) {
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
      className={compact ? 'space-y-3.5' : 'space-y-4'}
    >
      <div
        className={
          compact
            ? 'grid grid-cols-1 gap-3'
            : 'grid grid-cols-1 gap-3 md:grid-cols-[1fr_auto_1fr] md:items-start'
        }
      >
        <LocationAutocomplete
          id={compact ? 'plan-from-input' : 'home-from-input'}
          label="From"
          placeholder="Search origin in Bengaluru (e.g., HSR Layout)"
          value={fromLocation}
          onSelect={onSelectFrom}
          accent="origin"
        />

        <div
          className={
            compact
              ? 'flex items-center justify-between gap-2'
              : 'flex md:pt-6'
          }
        >
          <button
            type="button"
            onClick={onSwap}
            title="Swap starting point and destination"
            aria-label="Swap starting point and destination"
            className="inline-flex h-10 items-center justify-center gap-1.5 rounded-lg border border-[#E2E8EE] bg-white px-3 text-xs font-medium text-slate-700 transition-colors hover:bg-[#F1F5F7] hover:text-slate-900 cursor-pointer whitespace-nowrap shrink-0"
          >
            <ArrowUpDown className="h-3.5 w-3.5" />
            <span className={compact ? 'inline' : 'md:hidden'}>Swap</span>
          </button>

          {compact && (
            <button
              type="button"
              onClick={onUseCurrentLocation}
              disabled={locating}
              className="inline-flex h-10 items-center justify-center gap-1.5 rounded-lg border border-[#E2E8EE] bg-white px-3 text-xs font-medium text-slate-700 transition-colors hover:bg-[#F1F5F7] hover:text-slate-900 disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
            >
              {locating ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <LocateFixed className="h-3.5 w-3.5 text-[#0F766E]" />
              )}
              Use my current location
            </button>
          )}
        </div>

        <LocationAutocomplete
          id={compact ? 'plan-to-input' : 'home-to-input'}
          label="To"
          placeholder="Search destination (e.g., MG Road, Airport)"
          value={toLocation}
          onSelect={onSelectTo}
          accent="destination"
        />
      </div>

      {detectedLocation && (
        <div className="rounded-xl border border-[#CBD5E1] bg-[#F8FAFB] p-3.5">
          <div className="flex items-start justify-between gap-3">
            <div className="flex min-w-0 items-start gap-2.5">
              <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-[#0F766E]" />
              <div className="min-w-0">
                <p className="text-xs font-semibold text-slate-900">
                  Current device location detected
                </p>
                <p className="mt-0.5 text-xs text-slate-600 tabular-nums">
                  {detectedLocation.displayName
                    ? detectedLocation.displayName
                    : `${detectedLocation.coordinates.lat.toFixed(5)}, ${detectedLocation.coordinates.lng.toFixed(5)}`}
                </p>
                {detectedLocation.accuracyMeters !== undefined && (
                  <p className="mt-0.5 text-[11px] text-slate-500">
                    Approx. accuracy ±{Math.round(detectedLocation.accuracyMeters)} m · Not stored permanently
                  </p>
                )}
                {detectedLocation.reverseStatus === 'error' &&
                  detectedLocation.reverseError && (
                    <p className="mt-1 text-[11px] text-red-700" role="alert">
                      {detectedLocation.reverseError}
                    </p>
                  )}
                {detectedLocation.reverseStatus === 'not_found' && (
                  <p className="mt-1 text-[11px] text-slate-500">
                    No street address matched these coordinates. You can still use the coordinates directly.
                  </p>
                )}
              </div>
            </div>
            <button
              type="button"
              onClick={onDismissDetectedLocation}
              aria-label="Dismiss detected location"
              className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-slate-400 hover:bg-[#E2E8EE]/60 hover:text-slate-700 cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onUseDetectedAsOrigin}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#0F766E] px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[#0D665F] cursor-pointer"
            >
              <Check className="h-3.5 w-3.5" />
              Use as origin
            </button>
            {detectedLocation.reverseStatus !== 'resolved' && (
              <button
                type="button"
                onClick={onLookupDetectedAddress}
                disabled={detectedLocation.reverseStatus === 'loading'}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#E2E8EE] bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-[#F1F5F7] disabled:opacity-50 cursor-pointer"
              >
                {detectedLocation.reverseStatus === 'loading' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Search className="h-3.5 w-3.5" />
                )}
                Look up address
              </button>
            )}
          </div>
        </div>
      )}

      <div
        className={
          compact
            ? 'grid grid-cols-1 gap-3 sm:grid-cols-[1fr_auto] sm:items-end'
            : 'grid grid-cols-1 gap-3 md:grid-cols-[1fr_auto_auto] md:items-end'
        }
      >
        <div>
          <label
            htmlFor={compact ? 'plan-departure-time' : 'home-departure-time'}
            className="mb-1.5 block text-xs font-medium text-slate-600"
          >
            Departure date and time
          </label>
          <div className="relative">
            <CalendarClock
              aria-hidden="true"
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
            />
            <input
              id={compact ? 'plan-departure-time' : 'home-departure-time'}
              type="datetime-local"
              value={departureDateTime}
              onChange={(e) => onDepartureChange(e.target.value)}
              className="flex h-11 w-full rounded-lg border border-[#E2E8EE] bg-white pl-9 pr-3 text-sm text-slate-900 tabular-nums transition-colors focus-visible:border-[#1D4ED8] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8]/15"
            />
          </div>
        </div>

        {!compact && (
          <Button
            type="button"
            variant="outline"
            size="lg"
            onClick={onUseCurrentLocation}
            disabled={locating}
            className="w-full md:w-auto"
          >
            {locating ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <LocateFixed className="h-4 w-4 text-[#0F766E]" />
            )}
            Use my current location
          </Button>
        )}

        <Button
          type="submit"
          variant="primary"
          size="lg"
          disabled={searching}
          className="w-full sm:w-auto"
        >
          {searching ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Search className="h-4 w-4" />
          )}
          Find Routes
        </Button>
      </div>

      {searchError && (
        <p role="alert" className="text-xs font-medium text-red-700">
          {searchError}
        </p>
      )}
      {locationNotice && !searchError && (
        <p className="text-xs text-slate-600">{locationNotice}</p>
      )}
    </form>
  );
}
