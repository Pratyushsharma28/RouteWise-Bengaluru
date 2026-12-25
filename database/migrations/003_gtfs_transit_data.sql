-- =============================================================================
-- RouteWise Bengaluru — Migration 003: Versioned GTFS Transit Data Schema
-- =============================================================================
-- STATUS: PREPARED FOR MANUAL REVIEW ONLY — DO NOT EXECUTE AUTOMATICALLY.
--
-- VERIFIED PREREQUISITES (checked non-destructively below; NO blind CREATE EXTENSION):
--   - Migration 001_initial_schema.sql executed (enables pgcrypto/postgis and
--     creates public.set_updated_at(), bus_*, metro_*, user_profiles, etc.).
--   - Migration 002_spatial_functions.sql executed.
--   - PostGIS 3.3.7+ installed with `geography` type available (verified in M01).
--   - `gen_random_uuid()` callable (built-in on PostgreSQL 13+ and/or pgcrypto
--     from Migration 001).
--   - Supabase database permissions for `service_role` on public schema.
--
-- SAFETY GUARANTEES:
--   - Strictly additive and idempotent (CREATE ... IF NOT EXISTS,
--     ALTER TABLE ... ADD COLUMN IF NOT EXISTS, pg_trigger/pg_constraint guards).
--   - Zero CREATE EXTENSION, zero DROP, zero TRUNCATE, zero DELETE on existing
--     tables, zero destructive table replacement.
--   - Preserves all existing tables and rows, including user_profiles,
--     saved_routes, journey_history, bus_stops, bus_routes, bus_trips,
--     metro_lines, metro_stations, and metro_schedules.
--   - All new tables enable Row Level Security (RLS) with NO anon/public or
--     authenticated policies. Access is restricted to backend service_role.
--
-- DATA LICENSING & SOURCE IDENTITY:
--   - BMTC: https://github.com/Vonter/bmtc-gtfs (ODbL-1.0; community-maintained;
--     some underlying contents remain copyright BMTC; not an official live feed).
--   - Namma Metro: https://github.com/Vonter/bmrcl-gtfs (ODbL-1.0;
--     community-maintained; derived from BMRCL timetables + OpenStreetMap;
--     not an official live feed).
--   - Every row retains import_id, provider ('bmtc' | 'metro'), original GTFS ID,
--     and source-qualified keys so BMTC and Metro IDs never collide.
--   - GTFS times may exceed 24:00:00 (e.g., 25:15:00); stored verbatim as TEXT
--     alongside total seconds and service-day offset.
--   - Service dates are interpreted in Asia/Kolkata timezone.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 0. Non-Destructive Prerequisite Verification
--    (Does not execute CREATE EXTENSION; fails fast with a clear message if
--     a required dependency from Migration 001/PostGIS is missing.)
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_postgis_schema TEXT;
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_proc AS p
    WHERE p.proname = 'gen_random_uuid'
      AND p.pronargs = 0
  ) THEN
    RAISE EXCEPTION
      'Prerequisite missing: gen_random_uuid() is not available. Ensure PostgreSQL 13+ or pgcrypto (from 001_initial_schema.sql) is enabled before running Migration 003.';
  END IF;

  -- Resolve PostGIS from pg_catalog rather than search_path-dependent to_regtype('geography').
  -- Migration 001 executes CREATE EXTENSION IF NOT EXISTS "postgis"; with no WITH SCHEMA clause,
  -- so the live extension may reside in either public or extensions.
  SELECT n.nspname
  INTO v_postgis_schema
  FROM pg_catalog.pg_extension AS e
  JOIN pg_catalog.pg_namespace AS n ON n.oid = e.extnamespace
  WHERE e.extname = 'postgis';

  IF v_postgis_schema IS NULL THEN
    RAISE EXCEPTION
      'Prerequisite missing: PostGIS extension is not installed. Ensure PostGIS (3.3.7+) is enabled before running Migration 003.';
  END IF;

  IF v_postgis_schema NOT IN ('public', 'extensions') THEN
    RAISE EXCEPTION
      'Unsupported PostGIS schema "%". Migration 002 and build_gtfs_shape_geometries() expect PostGIS in public or extensions.',
      v_postgis_schema;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_type AS t
    JOIN pg_catalog.pg_namespace AS n ON n.oid = t.typnamespace
    WHERE t.typname = 'geography'
      AND n.nspname = v_postgis_schema
  ) THEN
    RAISE EXCEPTION
      'Prerequisite missing: PostGIS geography type was not found in extension schema "%". Ensure PostGIS (3.3.7+) is healthy before running Migration 003.',
      v_postgis_schema;
  END IF;

  RAISE NOTICE 'Verified PostGIS extension schema: %', v_postgis_schema;

  -- Ensure unqualified GEOGRAPHY(...) column types and GiST operator classes below resolve
  -- against the verified PostGIS schema regardless of the session default search_path.
  PERFORM pg_catalog.set_config(
    'search_path',
    CASE
      WHEN v_postgis_schema = 'public' THEN 'public'
      ELSE format('public, %I', v_postgis_schema)
    END,
    false
  );

  IF pg_catalog.to_regprocedure('public.set_updated_at()') IS NULL THEN
    RAISE EXCEPTION
      'Prerequisite missing: public.set_updated_at() not found. Execute 001_initial_schema.sql before running Migration 003.';
  END IF;

  IF pg_catalog.to_regclass('public.bus_stops') IS NULL OR pg_catalog.to_regclass('public.metro_stations') IS NULL THEN
    RAISE EXCEPTION
      'Prerequisite missing: Milestone 01 tables (bus_stops / metro_stations) not found. Execute 001_initial_schema.sql first.';
  END IF;
END $$;

-- -----------------------------------------------------------------------------
-- 1. Safe Additive Linkage Columns on Existing Milestone 01 Tables
--    (Preserves all existing columns, constraints, indexes, and records.)
-- -----------------------------------------------------------------------------
ALTER TABLE public.bus_stops
  ADD COLUMN IF NOT EXISTS gtfs_import_id UUID,
  ADD COLUMN IF NOT EXISTS gtfs_provider TEXT,
  ADD COLUMN IF NOT EXISTS gtfs_id TEXT,
  ADD COLUMN IF NOT EXISTS stop_code TEXT,
  ADD COLUMN IF NOT EXISTS parent_station_gtfs_id TEXT,
  ADD COLUMN IF NOT EXISTS zone_id TEXT,
  ADD COLUMN IF NOT EXISTS location_type SMALLINT DEFAULT 0,
  ADD COLUMN IF NOT EXISTS wheelchair_boarding SMALLINT DEFAULT 0;

ALTER TABLE public.bus_routes
  ADD COLUMN IF NOT EXISTS gtfs_import_id UUID,
  ADD COLUMN IF NOT EXISTS gtfs_provider TEXT,
  ADD COLUMN IF NOT EXISTS gtfs_id TEXT,
  ADD COLUMN IF NOT EXISTS agency_gtfs_id TEXT,
  ADD COLUMN IF NOT EXISTS route_type INTEGER,
  ADD COLUMN IF NOT EXISTS route_color TEXT,
  ADD COLUMN IF NOT EXISTS route_text_color TEXT;

ALTER TABLE public.bus_trips
  ADD COLUMN IF NOT EXISTS gtfs_import_id UUID,
  ADD COLUMN IF NOT EXISTS gtfs_provider TEXT,
  ADD COLUMN IF NOT EXISTS gtfs_id TEXT,
  ADD COLUMN IF NOT EXISTS service_gtfs_id TEXT,
  ADD COLUMN IF NOT EXISTS shape_gtfs_id TEXT,
  ADD COLUMN IF NOT EXISTS headsign TEXT,
  ADD COLUMN IF NOT EXISTS direction_id SMALLINT,
  ADD COLUMN IF NOT EXISTS raw_start_time TEXT,
  ADD COLUMN IF NOT EXISTS raw_end_time TEXT;

ALTER TABLE public.metro_lines
  ADD COLUMN IF NOT EXISTS gtfs_import_id UUID,
  ADD COLUMN IF NOT EXISTS gtfs_provider TEXT,
  ADD COLUMN IF NOT EXISTS gtfs_id TEXT,
  ADD COLUMN IF NOT EXISTS route_type INTEGER,
  ADD COLUMN IF NOT EXISTS route_text_color TEXT;

ALTER TABLE public.metro_stations
  ADD COLUMN IF NOT EXISTS gtfs_import_id UUID,
  ADD COLUMN IF NOT EXISTS gtfs_provider TEXT,
  ADD COLUMN IF NOT EXISTS gtfs_id TEXT,
  ADD COLUMN IF NOT EXISTS parent_station_gtfs_id TEXT,
  ADD COLUMN IF NOT EXISTS zone_id TEXT,
  ADD COLUMN IF NOT EXISTS location_type SMALLINT DEFAULT 0,
  ADD COLUMN IF NOT EXISTS wheelchair_boarding SMALLINT DEFAULT 0;

ALTER TABLE public.metro_schedules
  ADD COLUMN IF NOT EXISTS gtfs_import_id UUID,
  ADD COLUMN IF NOT EXISTS gtfs_provider TEXT,
  ADD COLUMN IF NOT EXISTS gtfs_id TEXT,
  ADD COLUMN IF NOT EXISTS service_gtfs_id TEXT,
  ADD COLUMN IF NOT EXISTS raw_first_train_time TEXT,
  ADD COLUMN IF NOT EXISTS raw_last_train_time TEXT;

-- -----------------------------------------------------------------------------
-- 2. GTFS Import Ledger (Staging, Validation & Safe Activation Control)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.gtfs_imports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider TEXT NOT NULL CHECK (provider IN ('bmtc', 'metro')),
  source_url TEXT,
  license_name TEXT,
  license_url TEXT,
  attribution TEXT,
  is_community_maintained BOOLEAN NOT NULL DEFAULT TRUE,
  is_official_live_feed BOOLEAN NOT NULL DEFAULT FALSE,
  archive_filename TEXT,
  archive_sha256 TEXT,
  archive_size_bytes BIGINT CHECK (archive_size_bytes IS NULL OR archive_size_bytes >= 0),
  feed_version TEXT,
  feed_start_date DATE,
  feed_end_date DATE,
  feed_timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'validating', 'staging', 'staged', 'activating', 'active', 'superseded', 'failed', 'rolled_back')),
  validation_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (validation_status IN ('pending', 'passed', 'passed_with_warnings', 'failed')),
  is_active BOOLEAN NOT NULL DEFAULT FALSE,
  record_counts JSONB NOT NULL DEFAULT '{}'::jsonb,
  rejected_counts JSONB NOT NULL DEFAULT '{}'::jsonb,
  error_summary TEXT,
  imported_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  validated_at TIMESTAMPTZ,
  activated_at TIMESTAMPTZ,
  superseded_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_gtfs_imports_date_range
    CHECK (feed_end_date IS NULL OR feed_start_date IS NULL OR feed_end_date >= feed_start_date),
  CONSTRAINT chk_gtfs_imports_active_must_pass_validation
    CHECK (NOT is_active OR (status = 'active' AND validation_status IN ('passed', 'passed_with_warnings')))
);

-- Enforce at most one active dataset per provider at the database level
CREATE UNIQUE INDEX IF NOT EXISTS uq_gtfs_imports_one_active_per_provider
  ON public.gtfs_imports (provider)
  WHERE is_active = TRUE;

CREATE INDEX IF NOT EXISTS idx_gtfs_imports_provider_status
  ON public.gtfs_imports (provider, status, imported_at DESC);

CREATE INDEX IF NOT EXISTS idx_gtfs_imports_provider_sha256
  ON public.gtfs_imports (provider, archive_sha256);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_gtfs_imports_updated_at') THEN
    CREATE TRIGGER trg_gtfs_imports_updated_at
      BEFORE UPDATE ON public.gtfs_imports
      FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
  END IF;
END $$;

ALTER TABLE public.gtfs_imports ENABLE ROW LEVEL SECURITY;

-- Add foreign-key constraints on additive linkage columns on existing tables
-- only if they do not already exist (ON DELETE SET NULL preserves existing rows).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_bus_stops_gtfs_import') THEN
    ALTER TABLE public.bus_stops
      ADD CONSTRAINT fk_bus_stops_gtfs_import
      FOREIGN KEY (gtfs_import_id) REFERENCES public.gtfs_imports(id) ON DELETE SET NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_bus_routes_gtfs_import') THEN
    ALTER TABLE public.bus_routes
      ADD CONSTRAINT fk_bus_routes_gtfs_import
      FOREIGN KEY (gtfs_import_id) REFERENCES public.gtfs_imports(id) ON DELETE SET NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_bus_trips_gtfs_import') THEN
    ALTER TABLE public.bus_trips
      ADD CONSTRAINT fk_bus_trips_gtfs_import
      FOREIGN KEY (gtfs_import_id) REFERENCES public.gtfs_imports(id) ON DELETE SET NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_metro_lines_gtfs_import') THEN
    ALTER TABLE public.metro_lines
      ADD CONSTRAINT fk_metro_lines_gtfs_import
      FOREIGN KEY (gtfs_import_id) REFERENCES public.gtfs_imports(id) ON DELETE SET NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_metro_stations_gtfs_import') THEN
    ALTER TABLE public.metro_stations
      ADD CONSTRAINT fk_metro_stations_gtfs_import
      FOREIGN KEY (gtfs_import_id) REFERENCES public.gtfs_imports(id) ON DELETE SET NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_metro_schedules_gtfs_import') THEN
    ALTER TABLE public.metro_schedules
      ADD CONSTRAINT fk_metro_schedules_gtfs_import
      FOREIGN KEY (gtfs_import_id) REFERENCES public.gtfs_imports(id) ON DELETE SET NULL;
  END IF;
END $$;

-- -----------------------------------------------------------------------------
-- 3. Rejected Record Audit Table (capped during import to prevent bloat)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.gtfs_import_rejections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  import_id UUID NOT NULL REFERENCES public.gtfs_imports(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('bmtc', 'metro')),
  file_name TEXT NOT NULL,
  row_number INTEGER,
  record_key TEXT,
  reason_code TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_gtfs_import_rejections_import
  ON public.gtfs_import_rejections (import_id, file_name);

ALTER TABLE public.gtfs_import_rejections ENABLE ROW LEVEL SECURITY;

-- -----------------------------------------------------------------------------
-- 4. feed_info.txt
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.gtfs_feed_info (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  import_id UUID NOT NULL UNIQUE REFERENCES public.gtfs_imports(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('bmtc', 'metro')),
  feed_publisher_name TEXT,
  feed_publisher_url TEXT,
  feed_lang TEXT,
  default_lang TEXT,
  feed_start_date DATE,
  feed_end_date DATE,
  feed_version TEXT,
  feed_contact_email TEXT,
  feed_contact_url TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.gtfs_feed_info ENABLE ROW LEVEL SECURITY;

-- -----------------------------------------------------------------------------
-- 5. agency.txt
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.gtfs_agencies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  import_id UUID NOT NULL REFERENCES public.gtfs_imports(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('bmtc', 'metro')),
  agency_id TEXT NOT NULL,
  source_agency_key TEXT NOT NULL,
  agency_name TEXT NOT NULL,
  agency_url TEXT,
  agency_timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  agency_lang TEXT,
  agency_phone TEXT,
  agency_fare_url TEXT,
  agency_email TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_gtfs_agencies_import_agency UNIQUE (import_id, agency_id)
);

CREATE INDEX IF NOT EXISTS idx_gtfs_agencies_source_key
  ON public.gtfs_agencies (provider, source_agency_key);

ALTER TABLE public.gtfs_agencies ENABLE ROW LEVEL SECURITY;

-- -----------------------------------------------------------------------------
-- 6. stops.txt (PostGIS GEOGRAPHY(POINT, 4326) + GiST spatial index)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.gtfs_stops (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  import_id UUID NOT NULL REFERENCES public.gtfs_imports(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('bmtc', 'metro')),
  stop_id TEXT NOT NULL,
  source_stop_key TEXT NOT NULL,
  stop_code TEXT,
  stop_name TEXT NOT NULL,
  tts_stop_name TEXT,
  stop_desc TEXT,
  stop_lat NUMERIC(10, 7) NOT NULL CHECK (stop_lat >= -90 AND stop_lat <= 90),
  stop_lon NUMERIC(10, 7) NOT NULL CHECK (stop_lon >= -180 AND stop_lon <= 180),
  location GEOGRAPHY(POINT, 4326) NOT NULL,
  zone_id TEXT,
  stop_url TEXT,
  location_type SMALLINT NOT NULL DEFAULT 0 CHECK (location_type BETWEEN 0 AND 4),
  parent_station TEXT,
  stop_timezone TEXT,
  wheelchair_boarding SMALLINT NOT NULL DEFAULT 0 CHECK (wheelchair_boarding BETWEEN 0 AND 2),
  platform_code TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_gtfs_stops_import_stop UNIQUE (import_id, stop_id)
);

CREATE INDEX IF NOT EXISTS idx_gtfs_stops_location
  ON public.gtfs_stops USING GIST (location);
CREATE INDEX IF NOT EXISTS idx_gtfs_stops_provider_name
  ON public.gtfs_stops (provider, lower(stop_name));
CREATE INDEX IF NOT EXISTS idx_gtfs_stops_import_zone
  ON public.gtfs_stops (import_id, zone_id);
CREATE INDEX IF NOT EXISTS idx_gtfs_stops_source_key
  ON public.gtfs_stops (provider, source_stop_key);

ALTER TABLE public.gtfs_stops ENABLE ROW LEVEL SECURITY;

-- -----------------------------------------------------------------------------
-- 7. routes.txt
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.gtfs_routes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  import_id UUID NOT NULL REFERENCES public.gtfs_imports(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('bmtc', 'metro')),
  route_id TEXT NOT NULL,
  source_route_key TEXT NOT NULL,
  agency_id TEXT,
  route_short_name TEXT,
  route_long_name TEXT,
  route_desc TEXT,
  route_type INTEGER NOT NULL,
  route_url TEXT,
  route_color TEXT,
  route_text_color TEXT,
  route_sort_order INTEGER,
  continuous_pickup SMALLINT,
  continuous_drop_off SMALLINT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_gtfs_routes_import_route UNIQUE (import_id, route_id),
  CONSTRAINT fk_gtfs_routes_agency
    FOREIGN KEY (import_id, agency_id)
    REFERENCES public.gtfs_agencies (import_id, agency_id)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_gtfs_routes_import_short_name
  ON public.gtfs_routes (import_id, route_short_name);
CREATE INDEX IF NOT EXISTS idx_gtfs_routes_source_key
  ON public.gtfs_routes (provider, source_route_key);

ALTER TABLE public.gtfs_routes ENABLE ROW LEVEL SECURITY;

-- -----------------------------------------------------------------------------
-- 8. calendar.txt (dates interpreted in Asia/Kolkata)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.gtfs_calendar (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  import_id UUID NOT NULL REFERENCES public.gtfs_imports(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('bmtc', 'metro')),
  service_id TEXT NOT NULL,
  source_service_key TEXT NOT NULL,
  monday BOOLEAN NOT NULL DEFAULT FALSE,
  tuesday BOOLEAN NOT NULL DEFAULT FALSE,
  wednesday BOOLEAN NOT NULL DEFAULT FALSE,
  thursday BOOLEAN NOT NULL DEFAULT FALSE,
  friday BOOLEAN NOT NULL DEFAULT FALSE,
  saturday BOOLEAN NOT NULL DEFAULT FALSE,
  sunday BOOLEAN NOT NULL DEFAULT FALSE,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_gtfs_calendar_import_service UNIQUE (import_id, service_id),
  CONSTRAINT chk_gtfs_calendar_dates CHECK (end_date >= start_date)
);

CREATE INDEX IF NOT EXISTS idx_gtfs_calendar_import_dates
  ON public.gtfs_calendar (import_id, start_date, end_date);

ALTER TABLE public.gtfs_calendar ENABLE ROW LEVEL SECURITY;

-- -----------------------------------------------------------------------------
-- 9. calendar_dates.txt (service exceptions)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.gtfs_calendar_dates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  import_id UUID NOT NULL REFERENCES public.gtfs_imports(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('bmtc', 'metro')),
  service_id TEXT NOT NULL,
  source_service_key TEXT NOT NULL,
  service_date DATE NOT NULL,
  exception_type SMALLINT NOT NULL CHECK (exception_type IN (1, 2)),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_gtfs_calendar_dates_import_key UNIQUE (import_id, service_id, service_date)
);

CREATE INDEX IF NOT EXISTS idx_gtfs_calendar_dates_import_date
  ON public.gtfs_calendar_dates (import_id, service_date);

ALTER TABLE public.gtfs_calendar_dates ENABLE ROW LEVEL SECURITY;

-- -----------------------------------------------------------------------------
-- 10. shapes (parent header) & shape_points (shapes.txt)
--     shape_geometry is populated safely by build_gtfs_shape_geometries() ONLY
--     for shapes containing >= 2 distinct ordered valid points.
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.gtfs_shapes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  import_id UUID NOT NULL REFERENCES public.gtfs_imports(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('bmtc', 'metro')),
  shape_id TEXT NOT NULL,
  source_shape_key TEXT NOT NULL,
  point_count INTEGER NOT NULL DEFAULT 0 CHECK (point_count >= 0),
  total_distance_traveled NUMERIC(12, 3),
  shape_geometry GEOGRAPHY(LINESTRING, 4326),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_gtfs_shapes_import_shape UNIQUE (import_id, shape_id)
);

CREATE INDEX IF NOT EXISTS idx_gtfs_shapes_geometry
  ON public.gtfs_shapes USING GIST (shape_geometry);

ALTER TABLE public.gtfs_shapes ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.gtfs_shape_points (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  import_id UUID NOT NULL REFERENCES public.gtfs_imports(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('bmtc', 'metro')),
  shape_id TEXT NOT NULL,
  shape_pt_sequence INTEGER NOT NULL CHECK (shape_pt_sequence >= 0),
  shape_pt_lat NUMERIC(10, 7) NOT NULL CHECK (shape_pt_lat >= -90 AND shape_pt_lat <= 90),
  shape_pt_lon NUMERIC(10, 7) NOT NULL CHECK (shape_pt_lon >= -180 AND shape_pt_lon <= 180),
  location GEOGRAPHY(POINT, 4326) NOT NULL,
  shape_dist_traveled NUMERIC(12, 3),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_gtfs_shape_points_import_seq UNIQUE (import_id, shape_id, shape_pt_sequence),
  CONSTRAINT fk_gtfs_shape_points_shape
    FOREIGN KEY (import_id, shape_id)
    REFERENCES public.gtfs_shapes (import_id, shape_id)
    ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_gtfs_shape_points_location
  ON public.gtfs_shape_points USING GIST (location);

ALTER TABLE public.gtfs_shape_points ENABLE ROW LEVEL SECURITY;

-- -----------------------------------------------------------------------------
-- 11. trips.txt
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.gtfs_trips (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  import_id UUID NOT NULL REFERENCES public.gtfs_imports(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('bmtc', 'metro')),
  trip_id TEXT NOT NULL,
  source_trip_key TEXT NOT NULL,
  route_id TEXT NOT NULL,
  service_id TEXT NOT NULL,
  trip_headsign TEXT,
  trip_short_name TEXT,
  direction_id SMALLINT CHECK (direction_id IS NULL OR direction_id IN (0, 1)),
  block_id TEXT,
  shape_id TEXT,
  wheelchair_accessible SMALLINT CHECK (wheelchair_accessible IS NULL OR wheelchair_accessible BETWEEN 0 AND 2),
  bikes_allowed SMALLINT CHECK (bikes_allowed IS NULL OR bikes_allowed BETWEEN 0 AND 2),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_gtfs_trips_import_trip UNIQUE (import_id, trip_id),
  CONSTRAINT fk_gtfs_trips_route
    FOREIGN KEY (import_id, route_id)
    REFERENCES public.gtfs_routes (import_id, route_id)
    ON DELETE RESTRICT,
  CONSTRAINT fk_gtfs_trips_shape
    FOREIGN KEY (import_id, shape_id)
    REFERENCES public.gtfs_shapes (import_id, shape_id)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_gtfs_trips_import_route
  ON public.gtfs_trips (import_id, route_id);
CREATE INDEX IF NOT EXISTS idx_gtfs_trips_import_service
  ON public.gtfs_trips (import_id, service_id);
CREATE INDEX IF NOT EXISTS idx_gtfs_trips_source_key
  ON public.gtfs_trips (provider, source_trip_key);

ALTER TABLE public.gtfs_trips ENABLE ROW LEVEL SECURITY;

-- -----------------------------------------------------------------------------
-- 12. stop_times.txt (preserves GTFS times >= 24:00:00 and day offsets)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.gtfs_stop_times (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  import_id UUID NOT NULL REFERENCES public.gtfs_imports(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('bmtc', 'metro')),
  trip_id TEXT NOT NULL,
  stop_sequence INTEGER NOT NULL CHECK (stop_sequence >= 0),
  stop_id TEXT NOT NULL,
  arrival_time TEXT,
  departure_time TEXT,
  arrival_seconds INTEGER CHECK (arrival_seconds IS NULL OR arrival_seconds >= 0),
  departure_seconds INTEGER CHECK (departure_seconds IS NULL OR departure_seconds >= 0),
  arrival_day_offset SMALLINT CHECK (arrival_day_offset IS NULL OR arrival_day_offset >= 0),
  departure_day_offset SMALLINT CHECK (departure_day_offset IS NULL OR departure_day_offset >= 0),
  stop_headsign TEXT,
  pickup_type SMALLINT CHECK (pickup_type IS NULL OR pickup_type BETWEEN 0 AND 3),
  drop_off_type SMALLINT CHECK (drop_off_type IS NULL OR drop_off_type BETWEEN 0 AND 3),
  continuous_pickup SMALLINT,
  continuous_drop_off SMALLINT,
  shape_dist_traveled NUMERIC(12, 3),
  timepoint SMALLINT CHECK (timepoint IS NULL OR timepoint IN (0, 1)),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_gtfs_stop_times_import_trip_seq UNIQUE (import_id, trip_id, stop_sequence),
  CONSTRAINT fk_gtfs_stop_times_trip
    FOREIGN KEY (import_id, trip_id)
    REFERENCES public.gtfs_trips (import_id, trip_id)
    ON DELETE CASCADE,
  CONSTRAINT fk_gtfs_stop_times_stop
    FOREIGN KEY (import_id, stop_id)
    REFERENCES public.gtfs_stops (import_id, stop_id)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_gtfs_stop_times_import_stop_time
  ON public.gtfs_stop_times (import_id, stop_id, departure_seconds);
CREATE INDEX IF NOT EXISTS idx_gtfs_stop_times_import_trip
  ON public.gtfs_stop_times (import_id, trip_id, stop_sequence);

ALTER TABLE public.gtfs_stop_times ENABLE ROW LEVEL SECURITY;

-- -----------------------------------------------------------------------------
-- 13. transfers.txt
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.gtfs_transfers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  import_id UUID NOT NULL REFERENCES public.gtfs_imports(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('bmtc', 'metro')),
  transfer_key TEXT NOT NULL,
  from_stop_id TEXT,
  to_stop_id TEXT,
  from_route_id TEXT,
  to_route_id TEXT,
  from_trip_id TEXT,
  to_trip_id TEXT,
  transfer_type SMALLINT NOT NULL DEFAULT 0 CHECK (transfer_type BETWEEN 0 AND 5),
  min_transfer_time INTEGER CHECK (min_transfer_time IS NULL OR min_transfer_time >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_gtfs_transfers_import_key UNIQUE (import_id, transfer_key),
  CONSTRAINT fk_gtfs_transfers_from_stop
    FOREIGN KEY (import_id, from_stop_id)
    REFERENCES public.gtfs_stops (import_id, stop_id)
    ON DELETE RESTRICT,
  CONSTRAINT fk_gtfs_transfers_to_stop
    FOREIGN KEY (import_id, to_stop_id)
    REFERENCES public.gtfs_stops (import_id, stop_id)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_gtfs_transfers_import_stops
  ON public.gtfs_transfers (import_id, from_stop_id, to_stop_id);

ALTER TABLE public.gtfs_transfers ENABLE ROW LEVEL SECURITY;

-- -----------------------------------------------------------------------------
-- 14. fare_attributes.txt
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.gtfs_fare_attributes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  import_id UUID NOT NULL REFERENCES public.gtfs_imports(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('bmtc', 'metro')),
  fare_id TEXT NOT NULL,
  source_fare_key TEXT NOT NULL,
  price NUMERIC(10, 2) NOT NULL CHECK (price >= 0),
  currency_type TEXT NOT NULL DEFAULT 'INR',
  payment_method SMALLINT NOT NULL CHECK (payment_method IN (0, 1)),
  transfers SMALLINT CHECK (transfers IS NULL OR transfers IN (0, 1, 2)),
  agency_id TEXT,
  transfer_duration INTEGER CHECK (transfer_duration IS NULL OR transfer_duration >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_gtfs_fare_attributes_import_fare UNIQUE (import_id, fare_id),
  CONSTRAINT fk_gtfs_fare_attributes_agency
    FOREIGN KEY (import_id, agency_id)
    REFERENCES public.gtfs_agencies (import_id, agency_id)
    ON DELETE RESTRICT
);

ALTER TABLE public.gtfs_fare_attributes ENABLE ROW LEVEL SECURITY;

-- -----------------------------------------------------------------------------
-- 15. fare_rules.txt
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.gtfs_fare_rules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  import_id UUID NOT NULL REFERENCES public.gtfs_imports(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('bmtc', 'metro')),
  rule_key TEXT NOT NULL,
  fare_id TEXT NOT NULL,
  route_id TEXT,
  origin_id TEXT,
  destination_id TEXT,
  contains_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_gtfs_fare_rules_import_key UNIQUE (import_id, rule_key),
  CONSTRAINT fk_gtfs_fare_rules_fare
    FOREIGN KEY (import_id, fare_id)
    REFERENCES public.gtfs_fare_attributes (import_id, fare_id)
    ON DELETE CASCADE,
  CONSTRAINT fk_gtfs_fare_rules_route
    FOREIGN KEY (import_id, route_id)
    REFERENCES public.gtfs_routes (import_id, route_id)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_gtfs_fare_rules_import_lookup
  ON public.gtfs_fare_rules (import_id, route_id, origin_id, destination_id);

ALTER TABLE public.gtfs_fare_rules ENABLE ROW LEVEL SECURITY;

-- -----------------------------------------------------------------------------
-- 16. PostGIS Shape Geometry Builder (service_role only)
--     Builds valid GEOGRAPHY(LINESTRING, 4326) ONLY when a shape has >= 2
--     distinct ordered valid coordinates; degenerate shapes remain NULL.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.build_gtfs_shape_geometries(p_import_id UUID)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, extensions
AS $$
DECLARE
  v_updated INTEGER := 0;
BEGIN
  WITH ordered_lines AS (
    SELECT
      sp.import_id,
      sp.shape_id,
      ST_MakeLine(sp.location::geometry ORDER BY sp.shape_pt_sequence) AS raw_line,
      COUNT(DISTINCT (sp.shape_pt_lon, sp.shape_pt_lat)) AS distinct_coords
    FROM public.gtfs_shape_points AS sp
    WHERE sp.import_id = p_import_id
    GROUP BY sp.import_id, sp.shape_id
  ),
  valid_lines AS (
    SELECT
      ol.import_id,
      ol.shape_id,
      ol.raw_line::geography AS geo_line
    FROM ordered_lines AS ol
    WHERE ol.distinct_coords >= 2
      AND ST_NPoints(ol.raw_line) >= 2
      AND ST_IsValid(ol.raw_line)
      AND ST_Length(ol.raw_line::geography) > 0
  )
  UPDATE public.gtfs_shapes AS s
  SET shape_geometry = vl.geo_line
  FROM valid_lines AS vl
  WHERE s.import_id = vl.import_id
    AND s.shape_id = vl.shape_id;

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.build_gtfs_shape_geometries(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.build_gtfs_shape_geometries(UUID) TO service_role;

-- -----------------------------------------------------------------------------
-- 17. Exact Staging Row-Count Verification Function (service_role only)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_gtfs_import_counts(p_import_id UUID)
RETURNS JSONB
LANGUAGE sql
SECURITY INVOKER
STABLE
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'agencies',       (SELECT COUNT(*)::int FROM public.gtfs_agencies        WHERE import_id = p_import_id),
    'stops',          (SELECT COUNT(*)::int FROM public.gtfs_stops           WHERE import_id = p_import_id),
    'routes',         (SELECT COUNT(*)::int FROM public.gtfs_routes          WHERE import_id = p_import_id),
    'calendar',       (SELECT COUNT(*)::int FROM public.gtfs_calendar        WHERE import_id = p_import_id),
    'calendarDates',  (SELECT COUNT(*)::int FROM public.gtfs_calendar_dates  WHERE import_id = p_import_id),
    'shapes',         (SELECT COUNT(*)::int FROM public.gtfs_shapes          WHERE import_id = p_import_id),
    'shapePoints',    (SELECT COUNT(*)::int FROM public.gtfs_shape_points    WHERE import_id = p_import_id),
    'trips',          (SELECT COUNT(*)::int FROM public.gtfs_trips           WHERE import_id = p_import_id),
    'stopTimes',      (SELECT COUNT(*)::int FROM public.gtfs_stop_times      WHERE import_id = p_import_id),
    'transfers',      (SELECT COUNT(*)::int FROM public.gtfs_transfers       WHERE import_id = p_import_id),
    'fareAttributes', (SELECT COUNT(*)::int FROM public.gtfs_fare_attributes WHERE import_id = p_import_id),
    'fareRules',      (SELECT COUNT(*)::int FROM public.gtfs_fare_rules      WHERE import_id = p_import_id),
    'feedInfo',       (SELECT COUNT(*)::int FROM public.gtfs_feed_info       WHERE import_id = p_import_id)
  );
$$;

REVOKE ALL ON FUNCTION public.get_gtfs_import_counts(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_gtfs_import_counts(UUID) TO service_role;

-- -----------------------------------------------------------------------------
-- 18. Transactional Staging Activation & Rollback Functions (service_role only)
--     - Atomic activation ensures an unvalidated/failed/empty import can never
--       go live.
--     - Previous active dataset rows are preserved and marked 'superseded'
--       (never deleted during activation).
--     - Rollback/cleanup strictly refuses BOTH active and superseded imports.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.activate_gtfs_import(p_import_id UUID)
RETURNS TABLE (
  import_id UUID,
  provider TEXT,
  status TEXT,
  activated_at TIMESTAMPTZ,
  previous_active_import_id UUID
)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_provider TEXT;
  v_target public.gtfs_imports%ROWTYPE;
  v_prev_id UUID;
  v_now TIMESTAMPTZ := NOW();
BEGIN
  -- Peek provider without holding a row lock first so concurrent activations for
  -- the same provider serialize consistently on the transaction advisory lock.
  SELECT gi.provider INTO v_provider
  FROM public.gtfs_imports AS gi
  WHERE gi.id = p_import_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'GTFS import % not found', p_import_id;
  END IF;

  -- Serialize concurrent activations per provider for this transaction.
  -- Released automatically on commit or rollback; unique partial index remains
  -- active as a second database-level layer of protection.
  PERFORM pg_advisory_xact_lock(hashtext('routewise_gtfs_activate'), hashtext(v_provider));

  SELECT gi.* INTO v_target
  FROM public.gtfs_imports AS gi
  WHERE gi.id = p_import_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'GTFS import % not found', p_import_id;
  END IF;

  IF v_target.provider <> v_provider THEN
    RAISE EXCEPTION 'GTFS import % provider changed concurrently; retry activation', p_import_id;
  END IF;

  IF v_target.validation_status NOT IN ('passed', 'passed_with_warnings') THEN
    RAISE EXCEPTION 'Cannot activate GTFS import % with validation_status=%',
      p_import_id, v_target.validation_status;
  END IF;

  IF v_target.status = 'active' AND v_target.is_active THEN
    RETURN QUERY SELECT
      v_target.id,
      v_target.provider,
      v_target.status,
      v_target.activated_at,
      NULL::UUID;
    RETURN;
  END IF;

  IF v_target.status <> 'staged' THEN
    RAISE EXCEPTION 'Cannot activate GTFS import % with status=% (expected staged)',
      p_import_id, v_target.status;
  END IF;

  -- DB-level defense-in-depth: refuse activation if any core table is empty.
  -- Aliases prevent ambiguity with RETURNS TABLE output variable `import_id`.
  IF NOT EXISTS (SELECT 1 FROM public.gtfs_agencies AS ga WHERE ga.import_id = p_import_id)
     OR NOT EXISTS (SELECT 1 FROM public.gtfs_stops AS gs WHERE gs.import_id = p_import_id)
     OR NOT EXISTS (SELECT 1 FROM public.gtfs_routes AS gr WHERE gr.import_id = p_import_id)
     OR NOT EXISTS (SELECT 1 FROM public.gtfs_trips AS gt WHERE gt.import_id = p_import_id)
     OR NOT EXISTS (SELECT 1 FROM public.gtfs_stop_times AS gst WHERE gst.import_id = p_import_id) THEN
    RAISE EXCEPTION 'Cannot activate GTFS import %: one or more core GTFS tables have zero staged rows',
      p_import_id;
  END IF;

  -- Lock & supersede any existing active import for this provider without deleting data
  SELECT gi.id INTO v_prev_id
  FROM public.gtfs_imports AS gi
  WHERE gi.provider = v_target.provider
    AND gi.is_active = TRUE
    AND gi.id <> v_target.id
  FOR UPDATE;

  IF v_prev_id IS NOT NULL THEN
    UPDATE public.gtfs_imports AS gi
    SET is_active = FALSE,
        status = 'superseded',
        superseded_at = v_now
    WHERE gi.id = v_prev_id;
  END IF;

  UPDATE public.gtfs_imports AS gi
  SET is_active = TRUE,
      status = 'active',
      activated_at = v_now,
      superseded_at = NULL
  WHERE gi.id = v_target.id;

  RETURN QUERY SELECT
    v_target.id,
    v_target.provider,
    'active'::TEXT,
    v_now,
    v_prev_id;
END;
$$;

REVOKE ALL ON FUNCTION public.activate_gtfs_import(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.activate_gtfs_import(UUID) TO service_role;

CREATE OR REPLACE FUNCTION public.rollback_gtfs_import(
  p_import_id UUID,
  p_reason TEXT DEFAULT 'Import rolled back prior to activation'
)
RETURNS TABLE (
  import_id UUID,
  provider TEXT,
  status TEXT
)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_target public.gtfs_imports%ROWTYPE;
BEGIN
  SELECT * INTO v_target
  FROM public.gtfs_imports
  WHERE id = p_import_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'GTFS import % not found', p_import_id;
  END IF;

  IF v_target.is_active OR v_target.status = 'active' THEN
    RAISE EXCEPTION 'Refusing to roll back active GTFS import %; stage and activate a replacement first', p_import_id;
  END IF;

  IF v_target.status = 'superseded' THEN
    RAISE EXCEPTION 'Refusing to roll back superseded GTFS import %; historical datasets are protected from cleanup', p_import_id;
  END IF;

  -- Remove only staged child rows belonging to this unactivated incomplete import
  DELETE FROM public.gtfs_stop_times WHERE import_id = p_import_id;
  DELETE FROM public.gtfs_transfers WHERE import_id = p_import_id;
  DELETE FROM public.gtfs_fare_rules WHERE import_id = p_import_id;
  DELETE FROM public.gtfs_fare_attributes WHERE import_id = p_import_id;
  DELETE FROM public.gtfs_trips WHERE import_id = p_import_id;
  DELETE FROM public.gtfs_shape_points WHERE import_id = p_import_id;
  DELETE FROM public.gtfs_shapes WHERE import_id = p_import_id;
  DELETE FROM public.gtfs_calendar_dates WHERE import_id = p_import_id;
  DELETE FROM public.gtfs_calendar WHERE import_id = p_import_id;
  DELETE FROM public.gtfs_routes WHERE import_id = p_import_id;
  DELETE FROM public.gtfs_stops WHERE import_id = p_import_id;
  DELETE FROM public.gtfs_agencies WHERE import_id = p_import_id;
  DELETE FROM public.gtfs_feed_info WHERE import_id = p_import_id;

  UPDATE public.gtfs_imports
  SET status = 'rolled_back',
      is_active = FALSE,
      error_summary = left(COALESCE(p_reason, 'Rolled back'), 2000)
  WHERE id = p_import_id;

  RETURN QUERY SELECT v_target.id, v_target.provider, 'rolled_back'::TEXT;
END;
$$;

REVOKE ALL ON FUNCTION public.rollback_gtfs_import(UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rollback_gtfs_import(UUID, TEXT) TO service_role;

-- -----------------------------------------------------------------------------
-- 19. Least-Privilege Role Grants (service_role only; NO anon/public access)
-- -----------------------------------------------------------------------------
GRANT USAGE ON SCHEMA public TO service_role;

REVOKE ALL ON TABLE
  public.gtfs_imports,
  public.gtfs_import_rejections,
  public.gtfs_feed_info,
  public.gtfs_agencies,
  public.gtfs_stops,
  public.gtfs_routes,
  public.gtfs_calendar,
  public.gtfs_calendar_dates,
  public.gtfs_shapes,
  public.gtfs_shape_points,
  public.gtfs_trips,
  public.gtfs_stop_times,
  public.gtfs_transfers,
  public.gtfs_fare_attributes,
  public.gtfs_fare_rules
FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  public.gtfs_imports,
  public.gtfs_import_rejections,
  public.gtfs_feed_info,
  public.gtfs_agencies,
  public.gtfs_stops,
  public.gtfs_routes,
  public.gtfs_calendar,
  public.gtfs_calendar_dates,
  public.gtfs_shapes,
  public.gtfs_shape_points,
  public.gtfs_trips,
  public.gtfs_stop_times,
  public.gtfs_transfers,
  public.gtfs_fare_attributes,
  public.gtfs_fare_rules
TO service_role;
