import {
  Bus,
  ChevronDown,
  ChevronUp,
  Footprints,
  TrainFront,
} from 'lucide-react';
import type { JourneyOption, TransportMode } from '../types/journey';
import { cn } from '../utils/cn';
import { formatDistance, formatDuration, formatFareInr } from '../utils/format';

interface JourneyCardProps {
  journey: JourneyOption;
  selected: boolean;
  expanded: boolean;
  isCheapest: boolean;
  onSelect: () => void;
  onToggleExpand: () => void;
}

function ModeIcon({ mode }: { mode: TransportMode }) {
  if (mode === 'metro') {
    return <TrainFront className="h-3.5 w-3.5 text-[#1D4ED8]" />;
  }
  if (mode === 'bmtc') {
    return <Bus className="h-3.5 w-3.5 text-[#0F766E]" />;
  }
  return <Footprints className="h-3.5 w-3.5 text-slate-500" />;
}

function modeLabel(mode: TransportMode): string {
  if (mode === 'metro') return 'Namma Metro';
  if (mode === 'bmtc') return 'BMTC';
  return 'Walk';
}

export function JourneyCard({
  journey,
  selected,
  expanded,
  isCheapest,
  onSelect,
  onToggleExpand,
}: JourneyCardProps) {
  const isScheduled = journey.freshnessKind === 'scheduled_gtfs';

  return (
    <article
      className={cn(
        'rounded-xl border bg-white transition-all duration-150',
        selected
          ? 'border-[#1D4ED8] shadow-[0_4px_18px_rgba(29,78,216,0.08)]'
          : 'border-[#E2E8EE] hover:border-slate-300',
      )}
    >
      <div
        role="button"
        tabIndex={0}
        onClick={onSelect}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onSelect();
          }
        }}
        className="w-full cursor-pointer p-4 text-left sm:p-5"
      >
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
              <span>{journey.modes.map(modeLabel).join(' + ')}</span>
              {isCheapest && journey.totalFareInr !== null && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-semibold text-[#0F766E]">
                    Lowest fare
                  </span>
                </>
              )}
              {selected && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-medium text-[#1D4ED8]">
                    Selected option
                  </span>
                </>
              )}
            </div>

            <h3 className="mt-1 font-display text-base font-semibold text-slate-900">
              {journey.title}
            </h3>

            {/* Unboxed metadata row with typographic separators */}
            <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-600 tabular-nums">
              <span className="font-medium text-slate-900">
                {formatDuration(journey.durationMinutes)}
              </span>
              {journey.walkingDistanceMeters > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{formatDistance(journey.walkingDistanceMeters)} walk</span>
                </>
              )}
              <span aria-hidden="true">·</span>
              <span>
                {journey.transfers === 0
                  ? 'Direct'
                  : `1 transfer${journey.transferStationName ? ` (${journey.transferStationName})` : ''}`}
              </span>
              <span aria-hidden="true">·</span>
              <span>
                {journey.departureLabel}–{journey.arrivalLabel}
              </span>
            </div>
          </div>

          <div className="shrink-0 text-right">
            {journey.totalFareInr !== null ? (
              <>
                <p className="font-mono-tabular text-xl font-semibold text-slate-900">
                  {formatFareInr(journey.totalFareInr)}
                </p>
                <p className="text-[11px] text-[#0F766E]">
                  {journey.fareSource === 'gtfs_verified' ? 'GTFS fare' : 'Est. fare'}
                </p>
              </>
            ) : (
              <>
                <p className="text-xs font-medium text-slate-500">Fare N/A</p>
                <p className="text-[10px] text-slate-400">Not in GTFS</p>
              </>
            )}
          </div>
        </div>

        {/* Clean visual leg sequence */}
        <div className="mt-4 flex flex-wrap items-center gap-x-2 gap-y-1.5 border-t border-[#F1F5F7] pt-3">
          {journey.legs.map((leg, idx) => (
            <div key={leg.id} className="inline-flex items-center gap-1.5 text-xs text-slate-700">
              <span
                className="inline-block h-2 w-2 rounded-full"
                style={{ backgroundColor: leg.colorHex }}
                aria-hidden="true"
              />
              <ModeIcon mode={leg.mode} />
              <span className="font-medium">{leg.lineOrRoute}</span>
              {idx < journey.legs.length - 1 && (
                <span aria-hidden="true" className="ml-0.5 text-slate-300">
                  →
                </span>
              )}
            </div>
          ))}
        </div>
      </div>

      {/* Expandable journey breakdown & data freshness row */}
      <div className="flex items-center justify-between gap-3 border-t border-[#F1F5F7] px-4 py-2.5 sm:px-5">
        <span className="truncate text-[11px] text-slate-500">
          {journey.freshnessLabel}
        </span>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onToggleExpand();
          }}
          aria-expanded={expanded}
          className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-[#1D4ED8] hover:text-[#1E40AF] cursor-pointer whitespace-nowrap"
        >
          {expanded ? 'Hide steps' : 'View breakdown'}
          {expanded ? (
            <ChevronUp className="h-3.5 w-3.5" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5" />
          )}
        </button>
      </div>

      {expanded && (
        <div className="border-t border-[#E2E8EE] bg-[#F8FAFB] px-4 py-4 sm:px-5">
          <ol className="space-y-4">
            {journey.legs.map((leg, idx) => (
              <li key={leg.id} className="flex items-start gap-3">
                <div
                  className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full"
                  style={{ backgroundColor: leg.colorHex }}
                  aria-hidden="true"
                />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <p className="text-sm font-medium text-slate-900">
                      {leg.label} · {leg.lineOrRoute}
                    </p>
                    <p className="font-mono-tabular text-xs text-slate-600">
                      {formatDuration(leg.durationMinutes)}
                      {leg.fareInr !== null && leg.fareInr > 0
                        ? ` · ${formatFareInr(leg.fareInr)}`
                        : ''}
                    </p>
                  </div>
                  <p className="mt-0.5 text-xs text-slate-600 tabular-nums">
                    {leg.fromName}
                    {leg.departureTime ? ` (${leg.departureTime})` : ''} → {leg.toName}
                    {leg.arrivalTime ? ` (${leg.arrivalTime})` : ''}
                    {leg.stopsCount
                      ? ` · ${leg.stopsCount} ${leg.stopsCount === 1 ? 'stop' : 'stops'}${isScheduled ? '' : ' (demo)'}`
                      : ''}
                    {leg.distanceMeters > 0 ? ` · ${formatDistance(leg.distanceMeters)}` : ''}
                  </p>

                  {leg.stops && leg.stops.length > 0 && (
                    <ol className="mt-2 space-y-1 border-l border-[#CBD5E1] pl-3">
                      {leg.stops.map((stop) => (
                        <li
                          key={`${leg.id}-${stop.stopSequence}-${stop.stopId}`}
                          className="flex items-center justify-between gap-2 text-[11px] text-slate-600"
                        >
                          <span className="truncate">{stop.stopName}</span>
                          <span className="shrink-0 font-mono-tabular text-slate-500">
                            {stop.departureTime || stop.arrivalTime || ''}
                          </span>
                        </li>
                      ))}
                    </ol>
                  )}

                  {idx < journey.legs.length - 1 && journey.transferStationName && (
                    <p className="mt-2 text-[11px] font-medium text-amber-800">
                      Transfer at {journey.transferStationName}
                    </p>
                  )}
                </div>
              </li>
            ))}
          </ol>
        </div>
      )}
    </article>
  );
}
