import { RotateCcw } from 'lucide-react';
import type {
  JourneyFilterState,
  ModeFilterOption,
  SortOption,
} from '../types/journey';
import { cn } from '../utils/cn';
import { formatDistance, formatFareInr } from '../utils/format';

interface JourneyFiltersBarProps {
  filters: JourneyFilterState;
  onChange: (next: JourneyFilterState) => void;
  onReset: () => void;
  resultCount: number;
  totalCount: number;
  dataMode?: 'idle' | 'metro_gtfs' | 'unavailable';
}

const MODE_OPTIONS: { value: ModeFilterOption; label: string }[] = [
  { value: 'all', label: 'All modes' },
  { value: 'bmtc_only', label: 'BMTC only' },
  { value: 'metro_only', label: 'Metro only' },
  { value: 'bus_metro', label: 'Bus + Metro' },
];

const SORT_OPTIONS: { value: SortOption; label: string }[] = [
  { value: 'cheapest', label: 'Cheapest' },
  { value: 'fastest', label: 'Fastest' },
  { value: 'least_walking', label: 'Least walking' },
  { value: 'fewest_transfers', label: 'Fewest transfers' },
];

export function JourneyFiltersBar({
  filters,
  onChange,
  onReset,
  resultCount,
  totalCount,
  dataMode = 'idle',
}: JourneyFiltersBarProps) {
  const isModified =
    filters.modeFilter !== 'all' ||
    filters.maxFareInr < 80 ||
    filters.maxWalkMeters < 1500 ||
    filters.sortBy !== 'fastest';

  const countSuffix =
    dataMode === 'metro_gtfs' ? 'scheduled Metro routes' : 'routes';

  return (
    <div className="space-y-4 rounded-xl border border-[#E2E8EE] bg-white p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-slate-600 tabular-nums">
          Showing <span className="font-semibold text-slate-900">{resultCount}</span> of{' '}
          {totalCount} {countSuffix}
        </p>
        {isModified && (
          <button
            type="button"
            onClick={onReset}
            className="inline-flex items-center gap-1 text-xs font-medium text-[#1D4ED8] hover:text-[#1E40AF] cursor-pointer whitespace-nowrap"
          >
            <RotateCcw className="h-3 w-3" />
            Reset filters
          </button>
        )}
      </div>

      {/* Mode filter segmented control */}
      <div>
        <span className="mb-1.5 block text-xs font-medium text-slate-600">
          Transport mode
        </span>
        <div
          role="group"
          aria-label="Filter by transport mode"
          className="grid grid-cols-2 gap-1 rounded-lg bg-[#F1F5F7] p-1 sm:grid-cols-4"
        >
          {MODE_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              onClick={() => onChange({ ...filters, modeFilter: opt.value })}
              className={cn(
                'rounded-md px-2.5 py-2 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap',
                filters.modeFilter === opt.value
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900',
              )}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {/* Sort segmented control */}
      <div>
        <span className="mb-1.5 block text-xs font-medium text-slate-600">
          Sort journeys by
        </span>
        <div
          role="group"
          aria-label="Sort journeys"
          className="grid grid-cols-2 gap-1 rounded-lg bg-[#F1F5F7] p-1 sm:grid-cols-4"
        >
          {SORT_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              onClick={() => onChange({ ...filters, sortBy: opt.value })}
              className={cn(
                'rounded-md px-2.5 py-2 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap',
                filters.sortBy === opt.value
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900',
              )}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {/* Range sliders for Max Fare & Max Walking Distance */}
      <div className="grid grid-cols-1 gap-4 pt-1 sm:grid-cols-2">
        <div>
          <div className="mb-1.5 flex items-center justify-between text-xs">
            <label htmlFor="filter-max-fare" className="font-medium text-slate-600">
              Maximum fare
            </label>
            <span className="font-mono-tabular font-medium text-slate-900">
              {formatFareInr(filters.maxFareInr)}
            </span>
          </div>
          <input
            id="filter-max-fare"
            type="range"
            min={15}
            max={80}
            step={5}
            value={filters.maxFareInr}
            onChange={(e) =>
              onChange({ ...filters, maxFareInr: Number(e.target.value) })
            }
            className="h-2 w-full cursor-pointer appearance-none rounded-lg bg-[#E2E8EE] accent-[#0F766E]"
          />
          <div className="mt-1 flex justify-between text-[10px] text-slate-500 tabular-nums">
            <span>₹15</span>
            <span>₹80</span>
          </div>
        </div>

        <div>
          <div className="mb-1.5 flex items-center justify-between text-xs">
            <label htmlFor="filter-max-walk" className="font-medium text-slate-600">
              Maximum walking
            </label>
            <span className="font-mono-tabular font-medium text-slate-900">
              {formatDistance(filters.maxWalkMeters)}
            </span>
          </div>
          <input
            id="filter-max-walk"
            type="range"
            min={300}
            max={1500}
            step={100}
            value={filters.maxWalkMeters}
            onChange={(e) =>
              onChange({ ...filters, maxWalkMeters: Number(e.target.value) })
            }
            className="h-2 w-full cursor-pointer appearance-none rounded-lg bg-[#E2E8EE] accent-[#1D4ED8]"
          />
          <div className="mt-1 flex justify-between text-[10px] text-slate-500 tabular-nums">
            <span>300 m</span>
            <span>1.5 km</span>
          </div>
        </div>
      </div>
    </div>
  );
}
