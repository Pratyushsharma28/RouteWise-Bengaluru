import { ArrowRight } from 'lucide-react';
import { APP_IMAGES } from '../assets/images';
import { POPULAR_DEMO_CORRIDORS } from '../data/demoBengaluruData';
import type {
  BengaluruLocation,
  Coordinates,
  DetectedCurrentLocation,
} from '../types/journey';
import { JourneySearchForm } from '../components/JourneySearchForm';
import { Button } from '../components/ui/button';

interface HomePageProps {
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
  userLocation: Coordinates | null;
  onLaunchSearch: () => void;
  onSelectCorridor: (fromId: string, toId: string) => void;
  onOpenAbout: () => void;
}

export function HomePage({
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
  onLaunchSearch,
  onSelectCorridor,
  onOpenAbout,
}: HomePageProps) {
  return (
    <div className="bg-[#F8FAFB]">
      {/* Hero Section */}
      <section className="mx-auto max-w-[1440px] px-4 pb-10 pt-10 sm:px-6 lg:px-8 lg:pb-14 lg:pt-14">
        <div className="grid grid-cols-1 items-stretch gap-8 lg:grid-cols-12 lg:gap-10">
          <div className="flex flex-col justify-center lg:col-span-6">
            <p className="text-xs font-medium text-[#0F766E]">
              Bengaluru public transit planner · Real location search
            </p>
            <h1
              className="mt-3 max-w-2xl font-display font-bold tracking-tight text-slate-900"
              style={{
                fontSize: 'clamp(2.25rem, 4vw, 3.5rem)',
                lineHeight: 1.08,
                textWrap: 'balance',
              }}
            >
              Find the cheapest way across Bengaluru by bus and metro.
            </h1>
            <p className="mt-4 max-w-xl text-base leading-relaxed text-slate-600">
              Compare BMTC buses, Namma Metro lines, combined multimodal trips,
              and walking connections side by side—prioritising fare, travel
              time, walking distance, and transfers.
            </p>
            <div className="mt-7 flex flex-wrap items-center gap-3">
              <Button size="lg" onClick={onLaunchSearch}>
                Plan a Journey
                <ArrowRight className="h-4 w-4" />
              </Button>
              <Button variant="ghost" size="lg" onClick={onOpenAbout}>
                How RouteWise works
              </Button>
            </div>
          </div>

          <div className="lg:col-span-6">
            <div className="relative h-full min-h-[260px] overflow-hidden rounded-2xl border border-[#E2E8EE] bg-gradient-to-br from-[#ECFDF5] via-[#F1F5F7] to-[#EFF6FF]">
              <img
                src={APP_IMAGES.heroMetro}
                alt="Elevated Namma Metro train gliding above a tree-lined avenue in Bengaluru"
                referrerPolicy="no-referrer"
                className="aspect-[16/9] h-full w-full object-cover lg:aspect-auto"
              />
            </div>
          </div>
        </div>

        {/* Full-width quick journey search panel */}
        <div className="mt-8 rounded-2xl border border-[#E2E8EE] bg-white p-5 shadow-[0_8px_30px_rgba(15,23,42,0.04)] sm:p-6">
          <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="font-display text-base font-semibold text-slate-900">
              Quick route search
            </h2>
            <p className="text-xs text-slate-500">
              Real Bengaluru location search · Live transit routing pending
            </p>
          </div>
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
            onSubmit={onLaunchSearch}
            searching={searching}
            searchError={searchError}
          />
        </div>
      </section>

      {/* Popular Demonstration Corridors */}
      <section className="mx-auto max-w-[1440px] px-4 py-10 sm:px-6 lg:px-8">
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#E2E8EE] pb-4">
          <div>
            <h2 className="font-display text-2xl font-semibold tracking-tight text-slate-900">
              Explore sample Bengaluru corridors
            </h2>
            <p className="mt-1 text-sm text-slate-600">
              Select a corridor to compare demonstration bus, metro, and combined itineraries on the map.
            </p>
          </div>
        </div>

        <div className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {POPULAR_DEMO_CORRIDORS.map((corridor) => (
            <button
              key={corridor.id}
              type="button"
              onClick={() => onSelectCorridor(corridor.fromId, corridor.toId)}
              className="group flex flex-col justify-between rounded-xl border border-[#E2E8EE] bg-white p-5 text-left transition-colors hover:border-[#0F766E] cursor-pointer"
            >
              <div>
                <p className="font-display text-base font-semibold text-slate-900 group-hover:text-[#0F766E] transition-colors">
                  {corridor.label}
                </p>
                <p className="mt-1.5 text-sm text-slate-600">{corridor.summary}</p>
              </div>
              <span className="mt-5 inline-flex items-center gap-1 text-xs font-medium text-[#1D4ED8]">
                Compare routes
                <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
              </span>
            </button>
          ))}
        </div>
      </section>

      {/* Editorial Capabilities & Architecture Section */}
      <section className="mx-auto max-w-[1440px] px-4 pb-16 pt-8 sm:px-6 lg:px-8">
        <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
          <div className="lg:col-span-5">
            <h2
              className="font-display text-2xl font-semibold tracking-tight text-slate-900 sm:text-3xl"
              style={{ textWrap: 'balance' }}
            >
              Designed around how Bengaluru actually moves.
            </h2>
            <p className="mt-3 max-w-md text-sm leading-relaxed text-slate-600">
              Instead of hiding affordable buses behind private cab suggestions,
              RouteWise puts public transit combinations front and centre with
              transparent data freshness labels.
            </p>

            <div className="mt-8 space-y-6 border-t border-[#E2E8EE] pt-6">
              <div>
                <h3 className="font-display text-base font-semibold text-slate-900">
                  01. Fare-first comparison
                </h3>
                <p className="mt-1 text-sm text-slate-600">
                  Results sort from lowest estimated fare to highest by default,
                  with one-click switching to fastest, least walking, or fewest transfers.
                </p>
              </div>
              <div>
                <h3 className="font-display text-base font-semibold text-slate-900">
                  02. Modular transit adapters
                </h3>
                <p className="mt-1 text-sm text-slate-600">
                  Dedicated backend service interfaces separate BMTC and Namma
                  Metro integrations so verified feeds can be connected without
                  rewriting the planner.
                </p>
              </div>
              <div>
                <h3 className="font-display text-base font-semibold text-slate-900">
                  03. Honest data boundaries
                </h3>
                <p className="mt-1 text-sm text-slate-600">
                  No fabricated live vehicle dots or invented arrival times. Every
                  demonstration route is clearly marked until official data sources
                  are verified.
                </p>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:col-span-7">
            <div className="overflow-hidden rounded-2xl border border-[#E2E8EE] bg-white">
              <div className="aspect-[4/3] w-full overflow-hidden bg-[#F1F5F7]">
                <img
                  src={APP_IMAGES.bmtcBus}
                  alt="Electric city bus arriving at a shaded Bengaluru bus stop"
                  referrerPolicy="no-referrer"
                  className="h-full w-full object-cover"
                />
              </div>
              <div className="p-5">
                <h3 className="font-display text-base font-semibold text-slate-900">
                  BMTC Bus Corridors
                </h3>
                <p className="mt-1 text-sm text-slate-600">
                  Ordinary, feeder, and express bus options structured for
                  upcoming GTFS and timetable ingestion.
                </p>
              </div>
            </div>

            <div className="overflow-hidden rounded-2xl border border-[#E2E8EE] bg-white">
              <div className="aspect-[4/3] w-full overflow-hidden bg-[#F1F5F7]">
                <img
                  src={APP_IMAGES.interchange}
                  alt="Modern public transit interchange linking metro platforms and bus bays"
                  referrerPolicy="no-referrer"
                  className="h-full w-full object-cover"
                />
              </div>
              <div className="p-5">
                <h3 className="font-display text-base font-semibold text-slate-900">
                  Metro + Bus Interchanges
                </h3>
                <p className="mt-1 text-sm text-slate-600">
                  Designed for hybrid journeys that pair Namma Metro reliability
                  with short BMTC feeder or walking legs.
                </p>
              </div>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
