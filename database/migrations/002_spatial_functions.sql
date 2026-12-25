-- =============================================================================
-- RouteWise Bengaluru — Parameterized PostGIS Spatial Functions
-- =============================================================================
-- Run this migration AFTER 001_initial_schema.sql in the Supabase SQL Editor.
-- Safe and idempotent: uses CREATE OR REPLACE FUNCTION with no destructive DDL.
-- Access is restricted to the backend service_role until Milestone 02 explicitly
-- defines public read policies for verified transit datasets.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Backend-Only PostGIS & Schema Health Check
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_postgis_health()
RETURNS TABLE (
  postgis_version TEXT,
  bus_stops_exists BOOLEAN,
  metro_stations_exists BOOLEAN,
  schema_ready BOOLEAN
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public, extensions
AS $$
DECLARE
  v_bus_stops_exists BOOLEAN;
  v_metro_stations_exists BOOLEAN;
BEGIN
  v_bus_stops_exists := to_regclass('public.bus_stops') IS NOT NULL;
  v_metro_stations_exists := to_regclass('public.metro_stations') IS NOT NULL;

  RETURN QUERY
  SELECT
    PostGIS_Lib_Version()::TEXT AS postgis_version,
    v_bus_stops_exists AS bus_stops_exists,
    v_metro_stations_exists AS metro_stations_exists,
    (v_bus_stops_exists AND v_metro_stations_exists) AS schema_ready;
END;
$$;

REVOKE ALL ON FUNCTION public.get_postgis_health() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_postgis_health() TO service_role;

-- -----------------------------------------------------------------------------
-- 2. Nearby BMTC Bus Stops (parameterized ST_DWithin + ST_Distance on geography)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.find_nearby_bus_stops(
  target_lat DOUBLE PRECISION,
  target_lng DOUBLE PRECISION,
  radius_meters DOUBLE PRECISION DEFAULT 1000,
  result_limit INTEGER DEFAULT 20
)
RETURNS TABLE (
  id UUID,
  external_stop_id TEXT,
  name TEXT,
  name_kn TEXT,
  locality TEXT,
  lat DOUBLE PRECISION,
  lng DOUBLE PRECISION,
  distance_meters DOUBLE PRECISION,
  is_shelter_available BOOLEAN,
  is_accessible BOOLEAN,
  source_name TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public, extensions
AS $$
DECLARE
  v_radius DOUBLE PRECISION;
  v_limit INTEGER;
  v_origin GEOGRAPHY(POINT, 4326);
BEGIN
  IF target_lat < -90 OR target_lat > 90 THEN
    RAISE EXCEPTION 'target_lat must be between -90 and 90';
  END IF;
  IF target_lng < -180 OR target_lng > 180 THEN
    RAISE EXCEPTION 'target_lng must be between -180 and 180';
  END IF;

  v_radius := LEAST(GREATEST(COALESCE(radius_meters, 1000), 50), 25000);
  v_limit := LEAST(GREATEST(COALESCE(result_limit, 20), 1), 100);
  v_origin := ST_SetSRID(ST_MakePoint(target_lng, target_lat), 4326)::GEOGRAPHY;

  RETURN QUERY
  SELECT
    bs.id,
    bs.external_stop_id,
    bs.name,
    bs.name_kn,
    bs.locality,
    ST_Y(bs.location::GEOMETRY) AS lat,
    ST_X(bs.location::GEOMETRY) AS lng,
    ST_Distance(bs.location, v_origin) AS distance_meters,
    bs.is_shelter_available,
    bs.is_accessible,
    bs.source_name
  FROM public.bus_stops AS bs
  WHERE ST_DWithin(bs.location, v_origin, v_radius)
  ORDER BY distance_meters ASC
  LIMIT v_limit;
END;
$$;

REVOKE ALL ON FUNCTION public.find_nearby_bus_stops(DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.find_nearby_bus_stops(DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION, INTEGER) TO service_role;

-- -----------------------------------------------------------------------------
-- 3. Nearby Namma Metro Stations
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.find_nearby_metro_stations(
  target_lat DOUBLE PRECISION,
  target_lng DOUBLE PRECISION,
  radius_meters DOUBLE PRECISION DEFAULT 1500,
  result_limit INTEGER DEFAULT 20
)
RETURNS TABLE (
  id UUID,
  external_station_id TEXT,
  station_code TEXT,
  name TEXT,
  name_kn TEXT,
  is_interchange BOOLEAN,
  has_parking BOOLEAN,
  has_feeder_bus BOOLEAN,
  lat DOUBLE PRECISION,
  lng DOUBLE PRECISION,
  distance_meters DOUBLE PRECISION,
  source_name TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public, extensions
AS $$
DECLARE
  v_radius DOUBLE PRECISION;
  v_limit INTEGER;
  v_origin GEOGRAPHY(POINT, 4326);
BEGIN
  IF target_lat < -90 OR target_lat > 90 THEN
    RAISE EXCEPTION 'target_lat must be between -90 and 90';
  END IF;
  IF target_lng < -180 OR target_lng > 180 THEN
    RAISE EXCEPTION 'target_lng must be between -180 and 180';
  END IF;

  v_radius := LEAST(GREATEST(COALESCE(radius_meters, 1500), 50), 25000);
  v_limit := LEAST(GREATEST(COALESCE(result_limit, 20), 1), 100);
  v_origin := ST_SetSRID(ST_MakePoint(target_lng, target_lat), 4326)::GEOGRAPHY;

  RETURN QUERY
  SELECT
    ms.id,
    ms.external_station_id,
    ms.station_code,
    ms.name,
    ms.name_kn,
    ms.is_interchange,
    ms.has_parking,
    ms.has_feeder_bus,
    ST_Y(ms.location::GEOMETRY) AS lat,
    ST_X(ms.location::GEOMETRY) AS lng,
    ST_Distance(ms.location, v_origin) AS distance_meters,
    ms.source_name
  FROM public.metro_stations AS ms
  WHERE ST_DWithin(ms.location, v_origin, v_radius)
  ORDER BY distance_meters ASC
  LIMIT v_limit;
END;
$$;

REVOKE ALL ON FUNCTION public.find_nearby_metro_stations(DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.find_nearby_metro_stations(DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION, INTEGER) TO service_role;

-- -----------------------------------------------------------------------------
-- 4. Combined Nearby Transit Locations (Bus Stops + Metro Stations)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.find_nearby_transit_locations(
  target_lat DOUBLE PRECISION,
  target_lng DOUBLE PRECISION,
  radius_meters DOUBLE PRECISION DEFAULT 1200,
  result_limit INTEGER DEFAULT 25
)
RETURNS TABLE (
  id UUID,
  kind TEXT,
  name TEXT,
  locality TEXT,
  lat DOUBLE PRECISION,
  lng DOUBLE PRECISION,
  distance_meters DOUBLE PRECISION,
  source_name TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public, extensions
AS $$
DECLARE
  v_radius DOUBLE PRECISION;
  v_limit INTEGER;
  v_origin GEOGRAPHY(POINT, 4326);
BEGIN
  IF target_lat < -90 OR target_lat > 90 THEN
    RAISE EXCEPTION 'target_lat must be between -90 and 90';
  END IF;
  IF target_lng < -180 OR target_lng > 180 THEN
    RAISE EXCEPTION 'target_lng must be between -180 and 180';
  END IF;

  v_radius := LEAST(GREATEST(COALESCE(radius_meters, 1200), 50), 25000);
  v_limit := LEAST(GREATEST(COALESCE(result_limit, 25), 1), 100);
  v_origin := ST_SetSRID(ST_MakePoint(target_lng, target_lat), 4326)::GEOGRAPHY;

  RETURN QUERY
  SELECT * FROM (
    SELECT
      bs.id,
      'bus_stop'::TEXT AS kind,
      bs.name,
      bs.locality,
      ST_Y(bs.location::GEOMETRY) AS lat,
      ST_X(bs.location::GEOMETRY) AS lng,
      ST_Distance(bs.location, v_origin) AS distance_meters,
      bs.source_name
    FROM public.bus_stops AS bs
    WHERE ST_DWithin(bs.location, v_origin, v_radius)

    UNION ALL

    SELECT
      ms.id,
      'metro_station'::TEXT AS kind,
      ms.name,
      NULL::TEXT AS locality,
      ST_Y(ms.location::GEOMETRY) AS lat,
      ST_X(ms.location::GEOMETRY) AS lng,
      ST_Distance(ms.location, v_origin) AS distance_meters,
      ms.source_name
    FROM public.metro_stations AS ms
    WHERE ST_DWithin(ms.location, v_origin, v_radius)
  ) AS combined
  ORDER BY combined.distance_meters ASC
  LIMIT v_limit;
END;
$$;

REVOKE ALL ON FUNCTION public.find_nearby_transit_locations(DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.find_nearby_transit_locations(DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION, INTEGER) TO service_role;
