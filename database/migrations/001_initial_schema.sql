-- =============================================================================
-- RouteWise Bengaluru — Initial Schema (Supabase PostgreSQL + PostGIS 3.3.7+)
-- =============================================================================
-- SAFE & IDEMPOTENT:
-- - Uses CREATE ... IF NOT EXISTS and pg_trigger guards (no DROP / TRUNCATE).
-- - Structural migration only: does NOT insert invented transit datasets,
--   fares, schedules, or live vehicle positions.
-- - Run this file first in the Supabase SQL Editor, then run
--   002_spatial_functions.sql.
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";
CREATE EXTENSION IF NOT EXISTS "postgis";

-- Shared updated_at trigger helper
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

-- -----------------------------------------------------------------------------
-- 1. User Profiles (future Supabase Auth integration)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.user_profiles (
  id UUID PRIMARY KEY,
  display_name TEXT,
  preferred_sort TEXT NOT NULL DEFAULT 'cheapest'
    CHECK (preferred_sort IN ('cheapest', 'fastest', 'least_walking', 'fewest_transfers')),
  max_walk_meters INTEGER NOT NULL DEFAULT 1200 CHECK (max_walk_meters >= 100),
  preferred_modes TEXT[] NOT NULL DEFAULT ARRAY['bmtc', 'metro', 'walk'],
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_user_profiles_updated_at') THEN
    CREATE TRIGGER trg_user_profiles_updated_at
      BEFORE UPDATE ON public.user_profiles
      FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
  END IF;
END $$;

ALTER TABLE public.user_profiles ENABLE ROW LEVEL SECURITY;

-- -----------------------------------------------------------------------------
-- 2. BMTC Bus Stops
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.bus_stops (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  external_stop_id TEXT UNIQUE,
  name TEXT NOT NULL,
  name_kn TEXT,
  locality TEXT,
  location GEOGRAPHY(POINT, 4326) NOT NULL,
  is_shelter_available BOOLEAN NOT NULL DEFAULT FALSE,
  is_accessible BOOLEAN NOT NULL DEFAULT FALSE,
  source_name TEXT NOT NULL DEFAULT 'unverified_placeholder',
  source_updated_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_bus_stops_location
  ON public.bus_stops USING GIST (location);
CREATE INDEX IF NOT EXISTS idx_bus_stops_name
  ON public.bus_stops (lower(name));

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_bus_stops_updated_at') THEN
    CREATE TRIGGER trg_bus_stops_updated_at
      BEFORE UPDATE ON public.bus_stops
      FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
  END IF;
END $$;

ALTER TABLE public.bus_stops ENABLE ROW LEVEL SECURITY;

-- -----------------------------------------------------------------------------
-- 3. BMTC Bus Routes
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.bus_routes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  external_route_id TEXT UNIQUE,
  route_number TEXT NOT NULL,
  route_name TEXT NOT NULL,
  service_class TEXT NOT NULL DEFAULT 'ordinary'
    CHECK (service_class IN ('ordinary', 'vajra_ac', 'vayu_vajra', 'feeder', 'express', 'other')),
  origin_stop_id UUID REFERENCES public.bus_stops(id) ON DELETE SET NULL,
  destination_stop_id UUID REFERENCES public.bus_stops(id) ON DELETE SET NULL,
  route_geometry GEOGRAPHY(LINESTRING, 4326),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  source_name TEXT NOT NULL DEFAULT 'unverified_placeholder',
  source_updated_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_bus_routes_number
  ON public.bus_routes (route_number);
CREATE INDEX IF NOT EXISTS idx_bus_routes_geometry
  ON public.bus_routes USING GIST (route_geometry);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_bus_routes_updated_at') THEN
    CREATE TRIGGER trg_bus_routes_updated_at
      BEFORE UPDATE ON public.bus_routes
      FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
  END IF;
END $$;

ALTER TABLE public.bus_routes ENABLE ROW LEVEL SECURITY;

-- -----------------------------------------------------------------------------
-- 4. BMTC Bus Trips
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.bus_trips (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  external_trip_id TEXT UNIQUE,
  route_id UUID NOT NULL REFERENCES public.bus_routes(id) ON DELETE CASCADE,
  direction TEXT NOT NULL DEFAULT 'outbound'
    CHECK (direction IN ('outbound', 'inbound', 'circular')),
  service_calendar TEXT NOT NULL DEFAULT 'daily',
  departure_time TIME,
  arrival_time TIME,
  headway_minutes INTEGER CHECK (headway_minutes > 0),
  source_name TEXT NOT NULL DEFAULT 'unverified_placeholder',
  source_updated_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_bus_trips_route_id
  ON public.bus_trips (route_id);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_bus_trips_updated_at') THEN
    CREATE TRIGGER trg_bus_trips_updated_at
      BEFORE UPDATE ON public.bus_trips
      FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
  END IF;
END $$;

ALTER TABLE public.bus_trips ENABLE ROW LEVEL SECURITY;

-- -----------------------------------------------------------------------------
-- 5. Namma Metro Lines
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.metro_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  color_hex TEXT NOT NULL,
  operator TEXT NOT NULL DEFAULT 'BMRCL',
  alignment GEOGRAPHY(LINESTRING, 4326),
  is_operational BOOLEAN NOT NULL DEFAULT TRUE,
  source_name TEXT NOT NULL DEFAULT 'unverified_placeholder',
  source_updated_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_metro_lines_alignment
  ON public.metro_lines USING GIST (alignment);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_metro_lines_updated_at') THEN
    CREATE TRIGGER trg_metro_lines_updated_at
      BEFORE UPDATE ON public.metro_lines
      FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
  END IF;
END $$;

ALTER TABLE public.metro_lines ENABLE ROW LEVEL SECURITY;

-- -----------------------------------------------------------------------------
-- 6. Namma Metro Stations
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.metro_stations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  external_station_id TEXT UNIQUE,
  station_code TEXT,
  name TEXT NOT NULL,
  name_kn TEXT,
  primary_line_id UUID REFERENCES public.metro_lines(id) ON DELETE SET NULL,
  is_interchange BOOLEAN NOT NULL DEFAULT FALSE,
  has_parking BOOLEAN NOT NULL DEFAULT FALSE,
  has_feeder_bus BOOLEAN NOT NULL DEFAULT FALSE,
  location GEOGRAPHY(POINT, 4326) NOT NULL,
  source_name TEXT NOT NULL DEFAULT 'unverified_placeholder',
  source_updated_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_metro_stations_location
  ON public.metro_stations USING GIST (location);
CREATE INDEX IF NOT EXISTS idx_metro_stations_name
  ON public.metro_stations (lower(name));

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_metro_stations_updated_at') THEN
    CREATE TRIGGER trg_metro_stations_updated_at
      BEFORE UPDATE ON public.metro_stations
      FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
  END IF;
END $$;

ALTER TABLE public.metro_stations ENABLE ROW LEVEL SECURITY;

-- -----------------------------------------------------------------------------
-- 7. Namma Metro Schedules
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.metro_schedules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  line_id UUID NOT NULL REFERENCES public.metro_lines(id) ON DELETE CASCADE,
  station_id UUID NOT NULL REFERENCES public.metro_stations(id) ON DELETE CASCADE,
  direction TEXT NOT NULL,
  service_day TEXT NOT NULL CHECK (service_day IN ('weekday', 'saturday', 'sunday', 'holiday')),
  first_train_time TIME,
  last_train_time TIME,
  peak_frequency_minutes NUMERIC(5,2),
  off_peak_frequency_minutes NUMERIC(5,2),
  source_name TEXT NOT NULL DEFAULT 'unverified_placeholder',
  source_updated_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_metro_schedules_line_station
  ON public.metro_schedules (line_id, station_id);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_metro_schedules_updated_at') THEN
    CREATE TRIGGER trg_metro_schedules_updated_at
      BEFORE UPDATE ON public.metro_schedules
      FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
  END IF;
END $$;

ALTER TABLE public.metro_schedules ENABLE ROW LEVEL SECURITY;

-- -----------------------------------------------------------------------------
-- 8. Saved Routes (per authenticated user)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.saved_routes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.user_profiles(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  origin_name TEXT NOT NULL,
  origin_location GEOGRAPHY(POINT, 4326) NOT NULL,
  destination_name TEXT NOT NULL,
  destination_location GEOGRAPHY(POINT, 4326) NOT NULL,
  preferred_mode TEXT NOT NULL DEFAULT 'any'
    CHECK (preferred_mode IN ('any', 'bmtc_only', 'metro_only', 'bus_metro')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_saved_routes_user_id
  ON public.saved_routes (user_id);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_saved_routes_updated_at') THEN
    CREATE TRIGGER trg_saved_routes_updated_at
      BEFORE UPDATE ON public.saved_routes
      FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
  END IF;
END $$;

ALTER TABLE public.saved_routes ENABLE ROW LEVEL SECURITY;

-- -----------------------------------------------------------------------------
-- 9. Journey History (future authenticated / anonymized analytics)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.journey_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES public.user_profiles(id) ON DELETE SET NULL,
  origin_name TEXT NOT NULL,
  origin_location GEOGRAPHY(POINT, 4326) NOT NULL,
  destination_name TEXT NOT NULL,
  destination_location GEOGRAPHY(POINT, 4326) NOT NULL,
  selected_mode TEXT NOT NULL,
  estimated_fare_inr NUMERIC(8,2),
  estimated_duration_minutes INTEGER,
  walking_distance_meters INTEGER,
  transfers INTEGER NOT NULL DEFAULT 0,
  departed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_journey_history_user_id
  ON public.journey_history (user_id);
CREATE INDEX IF NOT EXISTS idx_journey_history_departed_at
  ON public.journey_history (departed_at DESC);

ALTER TABLE public.journey_history ENABLE ROW LEVEL SECURITY;

-- Note: All tables have Row Level Security (RLS) enabled with no permissive
-- anon policies yet. Server-side requests use SUPABASE_SECRET_KEY (or legacy
-- SUPABASE_SERVICE_ROLE_KEY). Explicit public read policies for verified
-- transit catalogs and auth-scoped user policies will be added in Milestone 02+.
