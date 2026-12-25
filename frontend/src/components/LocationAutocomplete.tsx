import * as React from 'react';
import {
  AlertCircle,
  Bus,
  Check,
  Loader2,
  MapPin,
  Plane,
  RotateCcw,
  Search,
  TrainFront,
  Trees,
  X,
} from 'lucide-react';
import { routeWiseApi } from '../services/routeWiseApi';
import type { BengaluruLocation, GeocodingResult } from '../types/journey';
import { cn } from '../utils/cn';
import { metroStationToGeocodingResult } from '../utils/metroPlanner';
import {
  DEFAULT_SEARCH_DEBOUNCE_MS,
  LocationSearchController,
  MIN_LOCATION_QUERY_LENGTH,
  OSM_ATTRIBUTION_TEXT,
  OSM_ATTRIBUTION_URL,
  formatCategoryLabel,
  formatSecondaryAddress,
  geocodingResultToLocation,
  nextAutocompleteIndex,
  resolveEditSelection,
  type SearchControllerState,
} from '../utils/locationSearch';

interface LocationAutocompleteProps {
  id: string;
  label: string;
  placeholder: string;
  value: BengaluruLocation | null;
  onSelect: (location: BengaluruLocation | null) => void;
  accent?: 'origin' | 'destination';
  searchFn?: (query: string, signal: AbortSignal) => Promise<GeocodingResult[]>;
}

function CategoryIcon({ category }: { category?: string }) {
  const normalized = (category ?? '').toLowerCase();
  if (normalized === 'station' || normalized === 'metro_station') {
    return <TrainFront className="h-4 w-4 text-[#1D4ED8]" />;
  }
  if (normalized === 'bus_stop' || normalized === 'bus_hub') {
    return <Bus className="h-4 w-4 text-[#0F766E]" />;
  }
  if (normalized === 'airport') {
    return <Plane className="h-4 w-4 text-[#1D4ED8]" />;
  }
  if (normalized === 'park') {
    return <Trees className="h-4 w-4 text-[#0F766E]" />;
  }
  return <MapPin className="h-4 w-4 text-slate-500" />;
}

const defaultSearchFn = async (
  query: string,
  signal: AbortSignal,
): Promise<GeocodingResult[]> => {
  const [metroRes, geoRes] = await Promise.allSettled([
    routeWiseApi.getMetroStations({ q: query, limit: 5, signal }),
    routeWiseApi.searchGeocoding(query, { limit: 5, signal }),
  ]);

  if (signal.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  const combined: GeocodingResult[] = [];
  const seenNames = new Set<string>();

  if (
    metroRes.status === 'fulfilled' &&
    metroRes.value.data?.freshness === 'scheduled' &&
    Array.isArray(metroRes.value.data.data)
  ) {
    for (const station of metroRes.value.data.data) {
      const mapped = metroStationToGeocodingResult(station);
      combined.push(mapped);
      seenNames.add(station.name.trim().toLowerCase());
    }
  }

  if (geoRes.status === 'fulfilled' && Array.isArray(geoRes.value.data?.results)) {
    for (const place of geoRes.value.data.results) {
      const key = place.name.trim().toLowerCase();
      if (seenNames.has(key) && place.category.toLowerCase().includes('station')) {
        continue;
      }
      combined.push(place);
    }
  }

  if (combined.length === 0 && metroRes.status === 'rejected' && geoRes.status === 'rejected') {
    throw geoRes.reason;
  }

  return combined.slice(0, 8);
};

export function LocationAutocomplete({
  id,
  label,
  placeholder,
  value,
  onSelect,
  accent = 'origin',
  searchFn = defaultSearchFn,
}: LocationAutocompleteProps) {
  const [query, setQuery] = React.useState(value?.name ?? '');
  const [open, setOpen] = React.useState(false);
  const [activeIndex, setActiveIndex] = React.useState(-1);
  const [searchState, setSearchState] = React.useState<SearchControllerState>({
    status: 'idle',
    results: [],
    error: null,
    query: '',
  });

  const wrapperRef = React.useRef<HTMLDivElement>(null);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const editingInvalidationRef = React.useRef(false);
  const searchFnRef = React.useRef(searchFn);
  searchFnRef.current = searchFn;

  const controllerRef = React.useRef<LocationSearchController | null>(null);
  if (!controllerRef.current) {
    controllerRef.current = new LocationSearchController({
      fetcher: (q, signal) => searchFnRef.current(q, signal),
      debounceMs: DEFAULT_SEARCH_DEBOUNCE_MS,
      minQueryLength: MIN_LOCATION_QUERY_LENGTH,
      onStateChange: (next) => {
        setSearchState(next);
        setActiveIndex(next.results.length > 0 ? 0 : -1);
      },
    });
  }

  React.useEffect(() => {
    const controller = controllerRef.current;
    return () => {
      controller?.dispose();
    };
  }, []);

  // Sync query when parent changes selection (e.g., swap, sample corridor, current location)
  // without wiping text the user is actively typing after invalidating a selection.
  React.useEffect(() => {
    if (value) {
      editingInvalidationRef.current = false;
      setQuery(value.name);
      return;
    }

    if (editingInvalidationRef.current) {
      editingInvalidationRef.current = false;
      return;
    }

    setQuery('');
    setSearchState({ status: 'idle', results: [], error: null, query: '' });
  }, [value]);

  React.useEffect(() => {
    function handleOutside(event: MouseEvent | TouchEvent) {
      if (wrapperRef.current && !wrapperRef.current.contains(event.target as Node)) {
        setOpen(false);
        setActiveIndex(-1);
      }
    }
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('touchstart', handleOutside);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('touchstart', handleOutside);
    };
  }, []);

  const handleSelectResult = (result: GeocodingResult) => {
    const converted = geocodingResultToLocation(result);
    controllerRef.current?.cancel();
    editingInvalidationRef.current = false;
    onSelect(converted);
    setQuery(converted.name);
    setOpen(false);
    setActiveIndex(-1);
    setSearchState({ status: 'idle', results: [], error: null, query: converted.name });
  };

  const handleClear = () => {
    controllerRef.current?.cancel();
    editingInvalidationRef.current = false;
    setQuery('');
    onSelect(null);
    setSearchState({ status: 'idle', results: [], error: null, query: '' });
    setActiveIndex(-1);
    setOpen(false);
    inputRef.current?.focus();
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const nextText = e.target.value;
    setQuery(nextText);
    setOpen(true);

    const validated = resolveEditSelection(value, nextText);
    if (value && validated === null) {
      // Mark so the parent setting value=null doesn't clear the text user is typing
      editingInvalidationRef.current = true;
      onSelect(null);
    }

    controllerRef.current?.search(nextText);
  };

  const handleRetry = () => {
    controllerRef.current?.search(query, true);
    inputRef.current?.focus();
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    const count = searchState.results.length;

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (!open) {
        setOpen(true);
        if (query.trim().length >= MIN_LOCATION_QUERY_LENGTH && searchState.status === 'idle' && !value) {
          controllerRef.current?.search(query, true);
        }
      }
      setActiveIndex((prev) => nextAutocompleteIndex(prev, 'ArrowDown', count));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (!open) setOpen(true);
      setActiveIndex((prev) => nextAutocompleteIndex(prev, 'ArrowUp', count));
    } else if (event.key === 'Enter') {
      if (open && searchState.status === 'success' && activeIndex >= 0 && searchState.results[activeIndex]) {
        event.preventDefault();
        handleSelectResult(searchState.results[activeIndex]);
      }
    } else if (event.key === 'Escape') {
      if (open) {
        event.preventDefault();
        setOpen(false);
        setActiveIndex(-1);
      }
    }
  };

  const activeOptionId =
    open && activeIndex >= 0 && searchState.results[activeIndex]
      ? `${id}-option-${activeIndex}`
      : undefined;

  const trimmedLength = query.trim().length;
  const showMinCharsHint = trimmedLength < MIN_LOCATION_QUERY_LENGTH;
  const isSelected = Boolean(value);

  return (
    <div ref={wrapperRef} className="relative">
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <label htmlFor={id} className="block text-xs font-medium text-slate-600">
          {label}
        </label>
        {isSelected && (
          <span
            className="inline-flex items-center gap-1 text-[11px] font-medium text-[#0F766E]"
            title={value?.displayName ?? value?.locality}
          >
            <Check className="h-3 w-3" aria-hidden="true" />
            Selected
          </span>
        )}
      </div>

      <div className="relative">
        <span
          aria-hidden="true"
          className={cn(
            'pointer-events-none absolute left-3.5 top-1/2 h-2.5 w-2.5 -translate-y-1/2 rounded-full',
            accent === 'origin'
              ? 'border-2 border-[#0F766E] bg-white'
              : 'bg-[#1D4ED8]',
          )}
        />
        <input
          ref={inputRef}
          id={id}
          type="text"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={`${id}-listbox`}
          aria-activedescendant={activeOptionId}
          aria-busy={searchState.status === 'loading'}
          autoComplete="off"
          value={query}
          placeholder={placeholder}
          onFocus={() => {
            setOpen(true);
            if (trimmedLength >= MIN_LOCATION_QUERY_LENGTH && !value && searchState.status === 'idle') {
              controllerRef.current?.search(query, true);
            }
          }}
          onChange={handleInputChange}
          onKeyDown={handleKeyDown}
          className={cn(
            'flex h-11 w-full rounded-lg border bg-white pl-9 pr-16 text-sm text-slate-900 placeholder:text-slate-400 transition-colors focus-visible:border-[#1D4ED8] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8]/15',
            isSelected ? 'border-[#0F766E]/45' : 'border-[#E2E8EE]',
          )}
        />

        <div className="absolute right-2.5 top-1/2 flex -translate-y-1/2 items-center gap-1">
          {searchState.status === 'loading' && (
            <Loader2
              aria-hidden="true"
              className="h-4 w-4 animate-spin text-[#1D4ED8]"
            />
          )}
          {query.length > 0 ? (
            <button
              type="button"
              onClick={handleClear}
              aria-label={`Clear ${label.toLowerCase()} location`}
              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-[#F1F5F7] hover:text-slate-700 cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          ) : (
            <Search aria-hidden="true" className="h-4 w-4 text-slate-400" />
          )}
        </div>
      </div>

      {value && (
        <p className="mt-1 truncate text-[11px] text-slate-500 tabular-nums">
          {value.displayName || value.locality} · {value.coordinates.lat.toFixed(4)},{' '}
          {value.coordinates.lng.toFixed(4)}
        </p>
      )}

      {open && (
        <div
          id={`${id}-listbox`}
          role="listbox"
          aria-label={`${label} location suggestions`}
          className="absolute left-0 right-0 top-[calc(100%+6px)] z-30 max-h-80 overflow-y-auto rounded-xl border border-[#E2E8EE] bg-white shadow-lg"
        >
          {searchState.status === 'loading' ? (
            <div className="flex items-center gap-2.5 px-3.5 py-4 text-sm text-slate-600">
              <Loader2 className="h-4 w-4 animate-spin text-[#1D4ED8]" />
              <span>Searching Bengaluru locations…</span>
            </div>
          ) : searchState.status === 'error' ? (
            <div className="px-3.5 py-3.5" role="alert">
              <div className="flex items-start gap-2 text-sm text-red-700">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <div className="min-w-0 flex-1">
                  <p className="font-medium">Search unavailable</p>
                  <p className="mt-0.5 text-xs text-red-600">
                    {searchState.error || 'Could not reach the location search service.'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={handleRetry}
                className="mt-2.5 inline-flex items-center gap-1.5 rounded-md border border-[#E2E8EE] bg-white px-2.5 py-1 text-xs font-medium text-slate-700 transition-colors hover:bg-[#F1F5F7] cursor-pointer"
              >
                <RotateCcw className="h-3 w-3" />
                Retry search
              </button>
            </div>
          ) : searchState.status === 'empty' ? (
            <div className="px-3.5 py-4 text-sm text-slate-600">
              <p className="font-medium text-slate-800">
                No matching places found
              </p>
              <p className="mt-0.5 text-xs text-slate-500">
                No results for &ldquo;{searchState.query}&rdquo;. Try a Bengaluru area, road, or landmark like HSR Layout, Indiranagar, or Cubbon Park.
              </p>
            </div>
          ) : searchState.status === 'success' && searchState.results.length > 0 ? (
            <div className="py-1">
              {searchState.results.map((result, idx) => {
                const secondary = formatSecondaryAddress(result);
                const categoryText = formatCategoryLabel(result.category);
                const isActive = idx === activeIndex;
                const isCurrent = value?.id === result.id;

                return (
                  <button
                    key={result.id}
                    id={`${id}-option-${idx}`}
                    type="button"
                    role="option"
                    aria-selected={isCurrent || isActive}
                    onMouseEnter={() => setActiveIndex(idx)}
                    onMouseDown={(e) => {
                      // Prevent input blur before click fires on desktop & touch browsers
                      e.preventDefault();
                    }}
                    onClick={() => handleSelectResult(result)}
                    className={cn(
                      'flex w-full items-start gap-3 px-3.5 py-2.5 text-left transition-colors cursor-pointer',
                      isActive ? 'bg-[#F1F5F7]' : 'hover:bg-[#F8FAFB]',
                    )}
                  >
                    <span className="mt-0.5 shrink-0">
                      <CategoryIcon category={result.category} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center justify-between gap-2">
                        <span className="truncate text-sm font-medium text-slate-900">
                          {result.name}
                        </span>
                        {categoryText && (
                          <span className="shrink-0 text-[10px] font-medium text-slate-500">
                            {categoryText}
                          </span>
                        )}
                      </span>
                      <span className="mt-0.5 block truncate text-xs text-slate-500">
                        {secondary}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          ) : showMinCharsHint ? (
            <div className="px-3.5 py-3.5 text-xs text-slate-500">
              Type at least {MIN_LOCATION_QUERY_LENGTH} characters to search real Bengaluru places (for example, Indiranagar, MG Road, Whitefield, or Airport).
            </div>
          ) : value ? (
            <div className="px-3.5 py-3 text-xs text-slate-500">
              Edit the text above to search for a different location.
            </div>
          ) : null}

          <div className="border-t border-[#F1F5F7] bg-[#F8FAFB] px-3.5 py-1.5 text-[10px] text-slate-500">
            <a
              href={OSM_ATTRIBUTION_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="underline decoration-slate-300 underline-offset-2 hover:text-slate-800"
            >
              {OSM_ATTRIBUTION_TEXT}
            </a>
          </div>
        </div>
      )}
    </div>
  );
}
