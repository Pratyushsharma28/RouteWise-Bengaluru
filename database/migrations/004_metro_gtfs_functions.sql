-- =============================================================================
-- RouteWise Bengaluru — Migration 004: Read-Only Namma Metro GTFS RPC Functions
-- =============================================================================
-- STATUS: PREPARED FOR MANUAL EXECUTION — DO NOT RUN DESTRUCTIVE COMMANDS.
--
-- PURPOSE:
--   Provides parameterized, read-only, index-friendly SQL RPC functions over the
--   active Namma Metro GTFS import in public.gtfs_* so the backend never loads
--   all 94,510+ stop_time rows into memory for individual requests.
--
-- PREREQUISITES:
--   - Migration 001_initial_schema.sql executed.
--   - Migration 002_spatial_functions.sql executed.
--   - Migration 003_gtfs_transit_data.sql executed.
--   - PostGIS installed in schema `extensions` (verified live: postgis | extensions).
--   - Active Metro GTFS dataset present (provider = 'metro', is_active = TRUE,
--     status = 'active'). All functions return 0 rows cleanly if none is active.
--
-- SAFETY GUARANTEES:
--   - Strictly read-only (all functions STABLE, zero INSERT/UPDATE/DELETE/DROP/TRUNCATE).
--   - Zero CREATE EXTENSION; zero modification to existing tables or active GTFS data.
--   - Explicit table aliases on every column reference to prevent PL/pgSQL
--     RETURNS TABLE output-variable ambiguity.
--   - PostGIS functions use SET search_path = public, extensions (matching 002 & 003).
--   - Access restricted to backend service_role only (REVOKE from PUBLIC/anon/authenticated).
--   - Respects GTFS service calendars (gtfs_calendar) AND date exceptions
--     (gtfs_calendar_dates: 1 = added, 2 = removed), including after-midnight
--     trips (departure_seconds >= 86400) rolling over from the previous service day.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Active Metro GTFS Dataset Metadata
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_active_metro_gtfs_metadata()
RETURNS TABLE (
  import_id UUID,
  provider TEXT,
  feed_version TEXT,
  feed_start_date DATE,
  feed_end_date DATE,
  feed_timezone TEXT,
  source_url TEXT,
  license_name TEXT,
  license_url TEXT,
  attribution TEXT,
  is_community_maintained BOOLEAN,
  is_official_live_feed BOOLEAN,
  record_counts JSONB,
  activated_at TIMESTAMPTZ
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT
    gi.id AS import_id,
    gi.provider,
    gi.feed_version,
    gi.feed_start_date,
    gi.feed_end_date,
    gi.feed_timezone,
    gi.source_url,
    gi.license_name,
    gi.license_url,
    gi.attribution,
    gi.is_community_maintained,
    gi.is_official_live_feed,
    gi.record_counts,
    gi.activated_at
  FROM public.gtfs_imports AS gi
  WHERE gi.provider = 'metro'
    AND gi.is_active = TRUE
    AND gi.status = 'active'
  ORDER BY gi.activated_at DESC NULLS LAST
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.get_active_metro_gtfs_metadata() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_active_metro_gtfs_metadata() TO service_role;

-- -----------------------------------------------------------------------------
-- 2. Active Metro Lines / Routes (with real trip/stop counts & optional shapes)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_metro_gtfs_lines()
RETURNS TABLE (
  route_id TEXT,
  code TEXT,
  name TEXT,
  long_name TEXT,
  description TEXT,
  route_type INTEGER,
  color_hex TEXT,
  text_color_hex TEXT,
  trip_count INTEGER,
  stop_count INTEGER
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  WITH active_import AS (
    SELECT gi.id AS import_id
    FROM public.gtfs_imports AS gi
    WHERE gi.provider = 'metro'
      AND gi.is_active = TRUE
      AND gi.status = 'active'
    ORDER BY gi.activated_at DESC NULLS LAST
    LIMIT 1
  ),
  route_stats AS (
    SELECT
      gt.import_id,
      gt.route_id,
      COUNT(DISTINCT gt.trip_id)::INTEGER AS trip_count
    FROM public.gtfs_trips AS gt
    JOIN active_import AS ai ON ai.import_id = gt.import_id
    GROUP BY gt.import_id, gt.route_id
  ),
  route_stops AS (
    SELECT
      gt.import_id,
      gt.route_id,
      COUNT(DISTINCT COALESCE(NULLIF(gs.parent_station, ''), gs.stop_id))::INTEGER AS stop_count
    FROM public.gtfs_trips AS gt
    JOIN active_import AS ai ON ai.import_id = gt.import_id
    JOIN public.gtfs_stop_times AS gst
      ON gst.import_id = gt.import_id AND gst.trip_id = gt.trip_id
    JOIN public.gtfs_stops AS gs
      ON gs.import_id = gst.import_id AND gs.stop_id = gst.stop_id
    GROUP BY gt.import_id, gt.route_id
  )
  SELECT
    gr.route_id,
    COALESCE(NULLIF(gr.route_short_name, ''), gr.route_id) AS code,
    COALESCE(NULLIF(gr.route_long_name, ''), NULLIF(gr.route_short_name, ''), gr.route_id) AS name,
    gr.route_long_name AS long_name,
    gr.route_desc AS description,
    gr.route_type,
    CASE
      WHEN gr.route_color IS NOT NULL AND gr.route_color ~* '^#?[0-9a-f]{6}$' THEN
        CASE WHEN LEFT(gr.route_color, 1) = '#' THEN UPPER(gr.route_color) ELSE '#' || UPPER(gr.route_color) END
      ELSE NULL
    END AS color_hex,
    CASE
      WHEN gr.route_text_color IS NOT NULL AND gr.route_text_color ~* '^#?[0-9a-f]{6}$' THEN
        CASE WHEN LEFT(gr.route_text_color, 1) = '#' THEN UPPER(gr.route_text_color) ELSE '#' || UPPER(gr.route_text_color) END
      ELSE NULL
    END AS text_color_hex,
    COALESCE(rs.trip_count, 0) AS trip_count,
    COALESCE(rst.stop_count, 0) AS stop_count
  FROM public.gtfs_routes AS gr
  JOIN active_import AS ai ON ai.import_id = gr.import_id
  LEFT JOIN route_stats AS rs
    ON rs.import_id = gr.import_id AND rs.route_id = gr.route_id
  LEFT JOIN route_stops AS rst
    ON rst.import_id = gr.import_id AND rst.route_id = gr.route_id
  ORDER BY code ASC, gr.route_id ASC;
$$;

REVOKE ALL ON FUNCTION public.get_metro_gtfs_lines() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_metro_gtfs_lines() TO service_role;

-- -----------------------------------------------------------------------------
-- 3. Active Metro Stations List & Search (handles parent stations & platforms)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_metro_gtfs_stations(
  p_line_code TEXT DEFAULT NULL,
  p_search TEXT DEFAULT NULL,
  p_limit INTEGER DEFAULT 200,
  p_include_nodes BOOLEAN DEFAULT FALSE
)
RETURNS TABLE (
  stop_id TEXT,
  stop_code TEXT,
  stop_name TEXT,
  parent_station TEXT,
  location_type SMALLINT,
  platform_code TEXT,
  wheelchair_boarding SMALLINT,
  lat DOUBLE PRECISION,
  lng DOUBLE PRECISION,
  line_codes TEXT[],
  route_ids TEXT[],
  is_interchange BOOLEAN
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public, extensions
AS $$
DECLARE
  v_import_id UUID;
  v_line_filter TEXT;
  v_search_pattern TEXT;
  v_prefix_pattern TEXT;
  v_limit INTEGER;
BEGIN
  SELECT gi.id INTO v_import_id
  FROM public.gtfs_imports AS gi
  WHERE gi.provider = 'metro'
    AND gi.is_active = TRUE
    AND gi.status = 'active'
  ORDER BY gi.activated_at DESC NULLS LAST
  LIMIT 1;

  IF v_import_id IS NULL THEN
    RETURN;
  END IF;

  v_line_filter := NULLIF(LOWER(BTRIM(COALESCE(p_line_code, ''))), '');
  v_limit := LEAST(GREATEST(COALESCE(p_limit, 200), 1), 600);

  IF NULLIF(BTRIM(COALESCE(p_search, '')), '') IS NOT NULL THEN
    v_search_pattern := '%' || REPLACE(REPLACE(REPLACE(LOWER(BTRIM(p_search)), '\', '\\'), '%', '\%'), '_', '\_') || '%';
    v_prefix_pattern := REPLACE(REPLACE(REPLACE(LOWER(BTRIM(p_search)), '\', '\\'), '%', '\%'), '_', '\_') || '%';
  END IF;

  RETURN QUERY
  WITH stop_route_links AS (
    SELECT DISTINCT
      gst.stop_id AS direct_stop_id,
      COALESCE(NULLIF(gs_child.parent_station, ''), gs_child.stop_id) AS logical_station_id,
      gr.route_id,
      COALESCE(NULLIF(gr.route_short_name, ''), gr.route_id) AS line_code,
      LOWER(COALESCE(gr.route_long_name, '')) AS route_long_lower
    FROM public.gtfs_stop_times AS gst
    JOIN public.gtfs_stops AS gs_child
      ON gs_child.import_id = gst.import_id AND gs_child.stop_id = gst.stop_id
    JOIN public.gtfs_trips AS gt
      ON gt.import_id = gst.import_id AND gt.trip_id = gst.trip_id
    JOIN public.gtfs_routes AS gr
      ON gr.import_id = gt.import_id AND gr.route_id = gt.route_id
    WHERE gst.import_id = v_import_id
  ),
  station_lines AS (
    SELECT
      mapped.station_id,
      ARRAY_AGG(DISTINCT mapped.line_code ORDER BY mapped.line_code) AS line_codes,
      ARRAY_AGG(DISTINCT mapped.route_id ORDER BY mapped.route_id) AS route_ids,
      BOOL_OR(
        v_line_filter IS NOT NULL AND (
          LOWER(mapped.route_id) = v_line_filter
          OR LOWER(mapped.line_code) = v_line_filter
          OR mapped.route_long_lower LIKE '%' || v_line_filter || '%'
        )
      ) AS matches_line
    FROM (
      SELECT srl.direct_stop_id AS station_id, srl.line_code, srl.route_id, srl.route_long_lower
      FROM stop_route_links AS srl
      UNION
      SELECT srl.logical_station_id AS station_id, srl.line_code, srl.route_id, srl.route_long_lower
      FROM stop_route_links AS srl
    ) AS mapped
    GROUP BY mapped.station_id
  ),
  has_parent_stations AS (
    SELECT EXISTS (
      SELECT 1
      FROM public.gtfs_stops AS gs_chk
      WHERE gs_chk.import_id = v_import_id
        AND gs_chk.location_type = 1
    ) AS any_parents
  )
  SELECT
    gs.stop_id,
    gs.stop_code,
    gs.stop_name,
    gs.parent_station,
    gs.location_type,
    gs.platform_code,
    gs.wheelchair_boarding,
    gs.stop_lat::DOUBLE PRECISION AS lat,
    gs.stop_lon::DOUBLE PRECISION AS lng,
    COALESCE(sl.line_codes, ARRAY[]::TEXT[]) AS line_codes,
    COALESCE(sl.route_ids, ARRAY[]::TEXT[]) AS route_ids,
    (COALESCE(CARDINALITY(sl.line_codes), 0) > 1) AS is_interchange
  FROM public.gtfs_stops AS gs
  CROSS JOIN has_parent_stations AS hps
  LEFT JOIN station_lines AS sl ON sl.station_id = gs.stop_id
  WHERE gs.import_id = v_import_id
    AND (
      p_include_nodes = TRUE
      OR (
        gs.location_type IN (0, 1)
        AND (
          NOT hps.any_parents
          OR gs.location_type = 1
          OR NULLIF(gs.parent_station, '') IS NULL
        )
      )
    )
    AND (v_line_filter IS NULL OR COALESCE(sl.matches_line, FALSE) = TRUE)
    AND (
      v_search_pattern IS NULL
      OR LOWER(gs.stop_name) LIKE v_search_pattern ESCAPE '\'
      OR LOWER(COALESCE(gs.stop_code, '')) LIKE v_search_pattern ESCAPE '\'
      OR LOWER(gs.stop_id) LIKE v_search_pattern ESCAPE '\'
    )
  ORDER BY
    CASE
      WHEN v_prefix_pattern IS NULL THEN 2
      WHEN LOWER(gs.stop_name) = LOWER(BTRIM(p_search)) THEN 0
      WHEN LOWER(gs.stop_name) LIKE v_prefix_pattern ESCAPE '\' THEN 1
      ELSE 2
    END ASC,
    gs.location_type DESC,
    gs.stop_name ASC,
    gs.stop_id ASC
  LIMIT v_limit;
END;
$$;

REVOKE ALL ON FUNCTION public.get_metro_gtfs_stations(TEXT, TEXT, INTEGER, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_metro_gtfs_stations(TEXT, TEXT, INTEGER, BOOLEAN) TO service_role;

-- -----------------------------------------------------------------------------
-- 4. Adjacent Metro Station Connections (from actual consecutive stop_times)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_metro_gtfs_connections(
  p_stop_id TEXT,
  p_limit INTEGER DEFAULT 50
)
RETURNS TABLE (
  from_station_id TEXT,
  from_station_name TEXT,
  to_station_id TEXT,
  to_station_name TEXT,
  route_id TEXT,
  line_code TEXT,
  direction TEXT,
  duration_minutes DOUBLE PRECISION,
  distance_meters DOUBLE PRECISION,
  trip_count INTEGER
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public, extensions
AS $$
DECLARE
  v_import_id UUID;
  v_limit INTEGER;
  v_clean_stop_id TEXT;
BEGIN
  v_clean_stop_id := NULLIF(BTRIM(COALESCE(p_stop_id, '')), '');
  IF v_clean_stop_id IS NULL THEN
    RETURN;
  END IF;

  SELECT gi.id INTO v_import_id
  FROM public.gtfs_imports AS gi
  WHERE gi.provider = 'metro'
    AND gi.is_active = TRUE
    AND gi.status = 'active'
  ORDER BY gi.activated_at DESC NULLS LAST
  LIMIT 1;

  IF v_import_id IS NULL THEN
    RETURN;
  END IF;

  v_limit := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 100);

  RETURN QUERY
  WITH matching_stops AS (
    SELECT gs.stop_id
    FROM public.gtfs_stops AS gs
    WHERE gs.import_id = v_import_id
      AND (gs.stop_id = v_clean_stop_id OR gs.parent_station = v_clean_stop_id)
  ),
  origin_stop_times AS (
    SELECT
      gst.trip_id,
      gst.stop_id,
      gst.stop_sequence,
      gst.departure_seconds,
      gt.route_id,
      gt.trip_headsign,
      gt.direction_id
    FROM public.gtfs_stop_times AS gst
    JOIN matching_stops AS ms ON ms.stop_id = gst.stop_id
    JOIN public.gtfs_trips AS gt
      ON gt.import_id = gst.import_id AND gt.trip_id = gst.trip_id
    WHERE gst.import_id = v_import_id
  ),
  next_hops AS (
    SELECT
      ost.route_id,
      COALESCE(NULLIF(gr.route_short_name, ''), ost.route_id) AS line_code,
      COALESCE(NULLIF(ost.trip_headsign, ''), NULLIF(ost.direction_id::TEXT, ''), '') AS direction,
      COALESCE(NULLIF(gs_from.parent_station, ''), gs_from.stop_id) AS from_id,
      COALESCE(NULLIF(gs_to.parent_station, ''), gs_to.stop_id) AS to_id,
      (nxt.arrival_seconds - ost.departure_seconds)::DOUBLE PRECISION AS seg_seconds,
      ost.trip_id
    FROM origin_stop_times AS ost
    JOIN public.gtfs_routes AS gr
      ON gr.import_id = v_import_id AND gr.route_id = ost.route_id
    JOIN LATERAL (
      SELECT
        gst2.stop_id,
        gst2.arrival_seconds
      FROM public.gtfs_stop_times AS gst2
      WHERE gst2.import_id = v_import_id
        AND gst2.trip_id = ost.trip_id
        AND gst2.stop_sequence > ost.stop_sequence
      ORDER BY gst2.stop_sequence ASC
      LIMIT 1
    ) AS nxt ON TRUE
    JOIN public.gtfs_stops AS gs_from
      ON gs_from.import_id = v_import_id AND gs_from.stop_id = ost.stop_id
    JOIN public.gtfs_stops AS gs_to
      ON gs_to.import_id = v_import_id AND gs_to.stop_id = nxt.stop_id
    WHERE COALESCE(NULLIF(gs_from.parent_station, ''), gs_from.stop_id)
          <> COALESCE(NULLIF(gs_to.parent_station, ''), gs_to.stop_id)
  )
  SELECT
    nh.from_id AS from_station_id,
    sf.stop_name AS from_station_name,
    nh.to_id AS to_station_id,
    st.stop_name AS to_station_name,
    nh.route_id,
    nh.line_code,
    nh.direction,
    ROUND(
      COALESCE(
        PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY nh.seg_seconds) FILTER (WHERE nh.seg_seconds IS NOT NULL AND nh.seg_seconds > 0),
        0
      )::NUMERIC / 60.0,
      1
    )::DOUBLE PRECISION AS duration_minutes,
    ROUND(ST_Distance(sf.location, st.location)::NUMERIC, 0)::DOUBLE PRECISION AS distance_meters,
    COUNT(DISTINCT nh.trip_id)::INTEGER AS trip_count
  FROM next_hops AS nh
  JOIN public.gtfs_stops AS sf
    ON sf.import_id = v_import_id AND sf.stop_id = nh.from_id
  JOIN public.gtfs_stops AS st
    ON st.import_id = v_import_id AND st.stop_id = nh.to_id
  GROUP BY
    nh.from_id, sf.stop_name, sf.location,
    nh.to_id, st.stop_name, st.location,
    nh.route_id, nh.line_code, nh.direction
  ORDER BY nh.line_code ASC, st.stop_name ASC
  LIMIT v_limit;
END;
$$;

REVOKE ALL ON FUNCTION public.get_metro_gtfs_connections(TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_metro_gtfs_connections(TEXT, INTEGER) TO service_role;

-- -----------------------------------------------------------------------------
-- 5. Scheduled Metro Departures (respects calendar + calendar_dates + >= 24h)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_metro_gtfs_departures(
  p_stop_id TEXT,
  p_service_date DATE DEFAULT NULL,
  p_after_seconds INTEGER DEFAULT NULL,
  p_window_seconds INTEGER DEFAULT 7200,
  p_line_code TEXT DEFAULT NULL,
  p_limit INTEGER DEFAULT 25
)
RETURNS TABLE (
  trip_id TEXT,
  route_id TEXT,
  line_code TEXT,
  route_name TEXT,
  color_hex TEXT,
  direction_id SMALLINT,
  headsign TEXT,
  stop_id TEXT,
  stop_name TEXT,
  platform_code TEXT,
  arrival_time TEXT,
  departure_time TEXT,
  departure_seconds INTEGER,
  day_offset SMALLINT,
  effective_seconds INTEGER,
  service_date DATE,
  service_id TEXT,
  shape_id TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_import_id UUID;
  v_clean_stop_id TEXT;
  v_service_date DATE;
  v_prev_date DATE;
  v_after_sec INTEGER;
  v_window_sec INTEGER;
  v_line_filter TEXT;
  v_limit INTEGER;
BEGIN
  v_clean_stop_id := NULLIF(BTRIM(COALESCE(p_stop_id, '')), '');
  IF v_clean_stop_id IS NULL THEN
    RETURN;
  END IF;

  SELECT gi.id INTO v_import_id
  FROM public.gtfs_imports AS gi
  WHERE gi.provider = 'metro'
    AND gi.is_active = TRUE
    AND gi.status = 'active'
  ORDER BY gi.activated_at DESC NULLS LAST
  LIMIT 1;

  IF v_import_id IS NULL THEN
    RETURN;
  END IF;

  v_service_date := COALESCE(p_service_date, (NOW() AT TIME ZONE 'Asia/Kolkata')::DATE);
  v_prev_date := v_service_date - 1;
  v_after_sec := GREATEST(0, COALESCE(
    p_after_seconds,
    (EXTRACT(HOUR FROM (NOW() AT TIME ZONE 'Asia/Kolkata'))::INTEGER * 3600) +
    (EXTRACT(MINUTE FROM (NOW() AT TIME ZONE 'Asia/Kolkata'))::INTEGER * 60) +
    EXTRACT(SECOND FROM (NOW() AT TIME ZONE 'Asia/Kolkata'))::INTEGER
  ));
  v_window_sec := LEAST(GREATEST(COALESCE(p_window_seconds, 7200), 300), 86400);
  v_line_filter := NULLIF(LOWER(BTRIM(COALESCE(p_line_code, ''))), '');
  v_limit := LEAST(GREATEST(COALESCE(p_limit, 25), 1), 100);

  RETURN QUERY
  WITH active_services AS (
    -- Services active on requested service date (offset = 0) and previous date (offset = -1 for >= 24:00:00 trips)
    SELECT d.svc_date, d.day_shift, svc.service_id
    FROM (
      VALUES (v_service_date, 0), (v_prev_date, -86400)
    ) AS d(svc_date, day_shift)
    CROSS JOIN LATERAL (
      SELECT gc.service_id
      FROM public.gtfs_calendar AS gc
      WHERE gc.import_id = v_import_id
        AND d.svc_date BETWEEN gc.start_date AND gc.end_date
        AND (
          (EXTRACT(ISODOW FROM d.svc_date) = 1 AND gc.monday)
          OR (EXTRACT(ISODOW FROM d.svc_date) = 2 AND gc.tuesday)
          OR (EXTRACT(ISODOW FROM d.svc_date) = 3 AND gc.wednesday)
          OR (EXTRACT(ISODOW FROM d.svc_date) = 4 AND gc.thursday)
          OR (EXTRACT(ISODOW FROM d.svc_date) = 5 AND gc.friday)
          OR (EXTRACT(ISODOW FROM d.svc_date) = 6 AND gc.saturday)
          OR (EXTRACT(ISODOW FROM d.svc_date) = 7 AND gc.sunday)
        )
      UNION
      SELECT gcd_add.service_id
      FROM public.gtfs_calendar_dates AS gcd_add
      WHERE gcd_add.import_id = v_import_id
        AND gcd_add.service_date = d.svc_date
        AND gcd_add.exception_type = 1
      EXCEPT
      SELECT gcd_rem.service_id
      FROM public.gtfs_calendar_dates AS gcd_rem
      WHERE gcd_rem.import_id = v_import_id
        AND gcd_rem.service_date = d.svc_date
        AND gcd_rem.exception_type = 2
    ) AS svc(service_id)
  ),
  matching_stops AS (
    SELECT gs.stop_id, gs.stop_name, gs.platform_code
    FROM public.gtfs_stops AS gs
    WHERE gs.import_id = v_import_id
      AND (gs.stop_id = v_clean_stop_id OR gs.parent_station = v_clean_stop_id)
  )
  SELECT
    gt.trip_id,
    gr.route_id,
    COALESCE(NULLIF(gr.route_short_name, ''), gr.route_id) AS line_code,
    COALESCE(NULLIF(gr.route_long_name, ''), NULLIF(gr.route_short_name, ''), gr.route_id) AS route_name,
    CASE
      WHEN gr.route_color IS NOT NULL AND gr.route_color ~* '^#?[0-9a-f]{6}$' THEN
        CASE WHEN LEFT(gr.route_color, 1) = '#' THEN UPPER(gr.route_color) ELSE '#' || UPPER(gr.route_color) END
      ELSE NULL
    END AS color_hex,
    gt.direction_id,
    COALESCE(NULLIF(gst.stop_headsign, ''), NULLIF(gt.trip_headsign, '')) AS headsign,
    ms.stop_id,
    ms.stop_name,
    ms.platform_code,
    gst.arrival_time,
    gst.departure_time,
    gst.departure_seconds,
    COALESCE(gst.departure_day_offset, 0)::SMALLINT AS day_offset,
    (gst.departure_seconds + asvc.day_shift)::INTEGER AS effective_seconds,
    asvc.svc_date AS service_date,
    gt.service_id,
    gt.shape_id
  FROM matching_stops AS ms
  JOIN public.gtfs_stop_times AS gst
    ON gst.import_id = v_import_id
    AND gst.stop_id = ms.stop_id
    AND gst.departure_seconds IS NOT NULL
  JOIN public.gtfs_trips AS gt
    ON gt.import_id = v_import_id AND gt.trip_id = gst.trip_id
  JOIN active_services AS asvc
    ON asvc.service_id = gt.service_id
  JOIN public.gtfs_routes AS gr
    ON gr.import_id = v_import_id AND gr.route_id = gt.route_id
  WHERE (
    (asvc.day_shift = 0 AND gst.departure_seconds >= v_after_sec AND gst.departure_seconds <= v_after_sec + v_window_sec)
    OR (asvc.day_shift = -86400 AND gst.departure_seconds >= 86400 + v_after_sec AND gst.departure_seconds <= 86400 + v_after_sec + v_window_sec)
  )
    AND (
      v_line_filter IS NULL
      OR LOWER(gr.route_id) = v_line_filter
      OR LOWER(COALESCE(gr.route_short_name, '')) = v_line_filter
      OR LOWER(COALESCE(gr.route_long_name, '')) LIKE '%' || v_line_filter || '%'
    )
    AND COALESCE(gst.pickup_type, 0) <> 1
  ORDER BY (gst.departure_seconds + asvc.day_shift) ASC, gt.trip_id ASC
  LIMIT v_limit;
END;
$$;

REVOKE ALL ON FUNCTION public.get_metro_gtfs_departures(TEXT, DATE, INTEGER, INTEGER, TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_metro_gtfs_departures(TEXT, DATE, INTEGER, INTEGER, TEXT, INTEGER) TO service_role;

-- -----------------------------------------------------------------------------
-- 6. Station Timetable Summary (first/last train & actual headways by service date)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_metro_gtfs_timetable_summary(
  p_stop_id TEXT,
  p_service_date DATE DEFAULT NULL
)
RETURNS TABLE (
  station_id TEXT,
  route_id TEXT,
  line_code TEXT,
  direction TEXT,
  first_train_time TEXT,
  last_train_time TEXT,
  peak_frequency_minutes NUMERIC,
  off_peak_frequency_minutes NUMERIC,
  trip_count INTEGER,
  service_date DATE
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_import_id UUID;
  v_clean_stop_id TEXT;
  v_service_date DATE;
BEGIN
  v_clean_stop_id := NULLIF(BTRIM(COALESCE(p_stop_id, '')), '');
  IF v_clean_stop_id IS NULL THEN
    RETURN;
  END IF;

  SELECT gi.id INTO v_import_id
  FROM public.gtfs_imports AS gi
  WHERE gi.provider = 'metro'
    AND gi.is_active = TRUE
    AND gi.status = 'active'
  ORDER BY gi.activated_at DESC NULLS LAST
  LIMIT 1;

  IF v_import_id IS NULL THEN
    RETURN;
  END IF;

  v_service_date := COALESCE(p_service_date, (NOW() AT TIME ZONE 'Asia/Kolkata')::DATE);

  RETURN QUERY
  WITH active_services AS (
    SELECT gc.service_id
    FROM public.gtfs_calendar AS gc
    WHERE gc.import_id = v_import_id
      AND v_service_date BETWEEN gc.start_date AND gc.end_date
      AND (
        (EXTRACT(ISODOW FROM v_service_date) = 1 AND gc.monday)
        OR (EXTRACT(ISODOW FROM v_service_date) = 2 AND gc.tuesday)
        OR (EXTRACT(ISODOW FROM v_service_date) = 3 AND gc.wednesday)
        OR (EXTRACT(ISODOW FROM v_service_date) = 4 AND gc.thursday)
        OR (EXTRACT(ISODOW FROM v_service_date) = 5 AND gc.friday)
        OR (EXTRACT(ISODOW FROM v_service_date) = 6 AND gc.saturday)
        OR (EXTRACT(ISODOW FROM v_service_date) = 7 AND gc.sunday)
      )
    UNION
    SELECT gcd_add.service_id
    FROM public.gtfs_calendar_dates AS gcd_add
    WHERE gcd_add.import_id = v_import_id
      AND gcd_add.service_date = v_service_date
      AND gcd_add.exception_type = 1
    EXCEPT
    SELECT gcd_rem.service_id
    FROM public.gtfs_calendar_dates AS gcd_rem
    WHERE gcd_rem.import_id = v_import_id
      AND gcd_rem.service_date = v_service_date
      AND gcd_rem.exception_type = 2
  ),
  matching_stops AS (
    SELECT gs.stop_id
    FROM public.gtfs_stops AS gs
    WHERE gs.import_id = v_import_id
      AND (gs.stop_id = v_clean_stop_id OR gs.parent_station = v_clean_stop_id)
  ),
  deps AS (
    SELECT
      gr.route_id,
      COALESCE(NULLIF(gr.route_short_name, ''), gr.route_id) AS line_code,
      COALESCE(NULLIF(gst.stop_headsign, ''), NULLIF(gt.trip_headsign, ''), COALESCE(gt.direction_id::TEXT, 'unknown')) AS direction,
      gst.departure_time,
      gst.departure_seconds,
      LAG(gst.departure_seconds) OVER (
        PARTITION BY gr.route_id, COALESCE(NULLIF(gst.stop_headsign, ''), NULLIF(gt.trip_headsign, ''), COALESCE(gt.direction_id::TEXT, 'unknown'))
        ORDER BY gst.departure_seconds ASC
      ) AS prev_dep_seconds
    FROM matching_stops AS ms
    JOIN public.gtfs_stop_times AS gst
      ON gst.import_id = v_import_id
      AND gst.stop_id = ms.stop_id
      AND gst.departure_seconds IS NOT NULL
    JOIN public.gtfs_trips AS gt
      ON gt.import_id = v_import_id AND gt.trip_id = gst.trip_id
    JOIN active_services AS asvc
      ON asvc.service_id = gt.service_id
    JOIN public.gtfs_routes AS gr
      ON gr.import_id = v_import_id AND gr.route_id = gt.route_id
    WHERE COALESCE(gst.pickup_type, 0) <> 1
  ),
  summary AS (
    SELECT
      d.route_id,
      d.line_code,
      d.direction,
      (ARRAY_AGG(d.departure_time ORDER BY d.departure_seconds ASC))[1] AS first_train_time,
      (ARRAY_AGG(d.departure_time ORDER BY d.departure_seconds DESC))[1] AS last_train_time,
      PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY (d.departure_seconds - d.prev_dep_seconds))
        FILTER (
          WHERE d.prev_dep_seconds IS NOT NULL
            AND (d.departure_seconds - d.prev_dep_seconds) > 0
            AND (
              (d.departure_seconds % 86400) BETWEEN 25200 AND 39600 -- 07:00-11:00
              OR (d.departure_seconds % 86400) BETWEEN 61200 AND 75600 -- 17:00-21:00
            )
        ) AS peak_gap_sec,
      PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY (d.departure_seconds - d.prev_dep_seconds))
        FILTER (
          WHERE d.prev_dep_seconds IS NOT NULL
            AND (d.departure_seconds - d.prev_dep_seconds) > 0
            AND NOT (
              (d.departure_seconds % 86400) BETWEEN 25200 AND 39600
              OR (d.departure_seconds % 86400) BETWEEN 61200 AND 75600
            )
        ) AS off_peak_gap_sec,
      COUNT(*)::INTEGER AS trip_count
    FROM deps AS d
    GROUP BY d.route_id, d.line_code, d.direction
  )
  SELECT
    v_clean_stop_id AS station_id,
    s.route_id,
    s.line_code,
    s.direction,
    s.first_train_time,
    s.last_train_time,
    CASE WHEN s.peak_gap_sec IS NOT NULL THEN ROUND((s.peak_gap_sec / 60.0)::NUMERIC, 1) ELSE NULL END AS peak_frequency_minutes,
    CASE WHEN s.off_peak_gap_sec IS NOT NULL THEN ROUND((s.off_peak_gap_sec / 60.0)::NUMERIC, 1) ELSE NULL END AS off_peak_frequency_minutes,
    s.trip_count,
    v_service_date AS service_date
  FROM summary AS s
  ORDER BY s.line_code ASC, s.direction ASC;
END;
$$;

REVOKE ALL ON FUNCTION public.get_metro_gtfs_timetable_summary(TEXT, DATE) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_metro_gtfs_timetable_summary(TEXT, DATE) TO service_role;

-- -----------------------------------------------------------------------------
-- 7. Actual GTFS Route Shape Geometries (GeoJSON from PostGIS shape_geometry)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_metro_gtfs_route_shapes(
  p_route_id TEXT DEFAULT NULL
)
RETURNS TABLE (
  route_id TEXT,
  line_code TEXT,
  route_name TEXT,
  color_hex TEXT,
  shape_id TEXT,
  direction_id SMALLINT,
  headsign TEXT,
  point_count INTEGER,
  total_distance_meters DOUBLE PRECISION,
  geojson JSONB
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, extensions
AS $$
  WITH active_import AS (
    SELECT gi.id AS import_id
    FROM public.gtfs_imports AS gi
    WHERE gi.provider = 'metro'
      AND gi.is_active = TRUE
      AND gi.status = 'active'
    ORDER BY gi.activated_at DESC NULLS LAST
    LIMIT 1
  ),
  distinct_route_shapes AS (
    SELECT DISTINCT ON (gt.route_id, gt.shape_id)
      gt.import_id,
      gt.route_id,
      gt.shape_id,
      gt.direction_id,
      gt.trip_headsign
    FROM public.gtfs_trips AS gt
    JOIN active_import AS ai ON ai.import_id = gt.import_id
    WHERE gt.shape_id IS NOT NULL
      AND (
        NULLIF(BTRIM(COALESCE(p_route_id, '')), '') IS NULL
        OR gt.route_id = BTRIM(p_route_id)
        OR LOWER(gt.route_id) = LOWER(BTRIM(p_route_id))
      )
    ORDER BY gt.route_id, gt.shape_id, gt.direction_id NULLS LAST
  )
  SELECT
    gr.route_id,
    COALESCE(NULLIF(gr.route_short_name, ''), gr.route_id) AS line_code,
    COALESCE(NULLIF(gr.route_long_name, ''), NULLIF(gr.route_short_name, ''), gr.route_id) AS route_name,
    CASE
      WHEN gr.route_color IS NOT NULL AND gr.route_color ~* '^#?[0-9a-f]{6}$' THEN
        CASE WHEN LEFT(gr.route_color, 1) = '#' THEN UPPER(gr.route_color) ELSE '#' || UPPER(gr.route_color) END
      ELSE NULL
    END AS color_hex,
    gs.shape_id,
    drs.direction_id,
    drs.trip_headsign AS headsign,
    gs.point_count,
    ROUND(ST_Length(gs.shape_geometry)::NUMERIC, 1)::DOUBLE PRECISION AS total_distance_meters,
    ST_AsGeoJSON(gs.shape_geometry::GEOMETRY)::JSONB AS geojson
  FROM distinct_route_shapes AS drs
  JOIN public.gtfs_routes AS gr
    ON gr.import_id = drs.import_id AND gr.route_id = drs.route_id
  JOIN public.gtfs_shapes AS gs
    ON gs.import_id = drs.import_id AND gs.shape_id = drs.shape_id
  WHERE gs.shape_geometry IS NOT NULL
  ORDER BY line_code ASC, gr.route_id ASC, drs.direction_id NULLS LAST, gs.shape_id ASC;
$$;

REVOKE ALL ON FUNCTION public.get_metro_gtfs_route_shapes(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_metro_gtfs_route_shapes(TEXT) TO service_role;

-- -----------------------------------------------------------------------------
-- 8. Station-to-Station Metro GTFS Journeys (Direct + 1-Transfer with Shapes)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.find_metro_gtfs_journeys(
  p_from_stop_id TEXT,
  p_to_stop_id TEXT,
  p_service_date DATE DEFAULT NULL,
  p_after_seconds INTEGER DEFAULT NULL,
  p_limit INTEGER DEFAULT 5,
  p_min_transfer_seconds INTEGER DEFAULT 180,
  p_max_transfer_seconds INTEGER DEFAULT 2700
)
RETURNS TABLE (
  itinerary_id TEXT,
  transfers INTEGER,
  service_date DATE,
  departure_time TEXT,
  arrival_time TEXT,
  departure_seconds INTEGER,
  arrival_seconds INTEGER,
  total_duration_seconds INTEGER,
  total_distance_meters DOUBLE PRECISION,
  legs JSONB
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public, extensions
AS $$
DECLARE
  v_import_id UUID;
  v_from_id TEXT;
  v_to_id TEXT;
  v_service_date DATE;
  v_prev_date DATE;
  v_after_sec INTEGER;
  v_limit INTEGER;
  v_min_xfer INTEGER;
  v_max_xfer INTEGER;
BEGIN
  v_from_id := NULLIF(BTRIM(COALESCE(p_from_stop_id, '')), '');
  v_to_id := NULLIF(BTRIM(COALESCE(p_to_stop_id, '')), '');
  IF v_from_id IS NULL OR v_to_id IS NULL OR v_from_id = v_to_id THEN
    RETURN;
  END IF;

  SELECT gi.id INTO v_import_id
  FROM public.gtfs_imports AS gi
  WHERE gi.provider = 'metro'
    AND gi.is_active = TRUE
    AND gi.status = 'active'
  ORDER BY gi.activated_at DESC NULLS LAST
  LIMIT 1;

  IF v_import_id IS NULL THEN
    RETURN;
  END IF;

  v_service_date := COALESCE(p_service_date, (NOW() AT TIME ZONE 'Asia/Kolkata')::DATE);
  v_prev_date := v_service_date - 1;
  v_after_sec := GREATEST(0, COALESCE(
    p_after_seconds,
    (EXTRACT(HOUR FROM (NOW() AT TIME ZONE 'Asia/Kolkata'))::INTEGER * 3600) +
    (EXTRACT(MINUTE FROM (NOW() AT TIME ZONE 'Asia/Kolkata'))::INTEGER * 60) +
    EXTRACT(SECOND FROM (NOW() AT TIME ZONE 'Asia/Kolkata'))::INTEGER
  ));
  v_limit := LEAST(GREATEST(COALESCE(p_limit, 5), 1), 10);
  v_min_xfer := LEAST(GREATEST(COALESCE(p_min_transfer_seconds, 180), 60), 1800);
  v_max_xfer := LEAST(GREATEST(COALESCE(p_max_transfer_seconds, 2700), v_min_xfer), 7200);

  RETURN QUERY
  WITH active_services AS (
    SELECT d.svc_date, d.day_shift, svc.service_id
    FROM (
      VALUES (v_service_date, 0), (v_prev_date, -86400)
    ) AS d(svc_date, day_shift)
    CROSS JOIN LATERAL (
      SELECT gc.service_id
      FROM public.gtfs_calendar AS gc
      WHERE gc.import_id = v_import_id
        AND d.svc_date BETWEEN gc.start_date AND gc.end_date
        AND (
          (EXTRACT(ISODOW FROM d.svc_date) = 1 AND gc.monday)
          OR (EXTRACT(ISODOW FROM d.svc_date) = 2 AND gc.tuesday)
          OR (EXTRACT(ISODOW FROM d.svc_date) = 3 AND gc.wednesday)
          OR (EXTRACT(ISODOW FROM d.svc_date) = 4 AND gc.thursday)
          OR (EXTRACT(ISODOW FROM d.svc_date) = 5 AND gc.friday)
          OR (EXTRACT(ISODOW FROM d.svc_date) = 6 AND gc.saturday)
          OR (EXTRACT(ISODOW FROM d.svc_date) = 7 AND gc.sunday)
        )
      UNION
      SELECT gcd_add.service_id
      FROM public.gtfs_calendar_dates AS gcd_add
      WHERE gcd_add.import_id = v_import_id
        AND gcd_add.service_date = d.svc_date
        AND gcd_add.exception_type = 1
      EXCEPT
      SELECT gcd_rem.service_id
      FROM public.gtfs_calendar_dates AS gcd_rem
      WHERE gcd_rem.import_id = v_import_id
        AND gcd_rem.service_date = d.svc_date
        AND gcd_rem.exception_type = 2
    ) AS svc(service_id)
  ),
  origin_stops AS (
    SELECT gs.stop_id, gs.stop_name, gs.location
    FROM public.gtfs_stops AS gs
    WHERE gs.import_id = v_import_id
      AND (gs.stop_id = v_from_id OR gs.parent_station = v_from_id)
  ),
  dest_stops AS (
    SELECT gs.stop_id, gs.stop_name, gs.location
    FROM public.gtfs_stops AS gs
    WHERE gs.import_id = v_import_id
      AND (gs.stop_id = v_to_id OR gs.parent_station = v_to_id)
  ),
  interchange_stops AS (
    SELECT DISTINCT
      COALESCE(NULLIF(gs_i.parent_station, ''), gs_i.stop_id) AS station_group_id
    FROM (
      SELECT
        COALESCE(NULLIF(gs_s.parent_station, ''), gs_s.stop_id) AS station_group_id
      FROM public.gtfs_stop_times AS gst_s
      JOIN public.gtfs_stops AS gs_s
        ON gs_s.import_id = gst_s.import_id AND gs_s.stop_id = gst_s.stop_id
      JOIN public.gtfs_trips AS gt_s
        ON gt_s.import_id = gst_s.import_id AND gt_s.trip_id = gst_s.trip_id
      WHERE gst_s.import_id = v_import_id
      GROUP BY COALESCE(NULLIF(gs_s.parent_station, ''), gs_s.stop_id)
      HAVING COUNT(DISTINCT gt_s.route_id) > 1
      UNION
      SELECT COALESCE(NULLIF(gs_t.parent_station, ''), gs_t.stop_id) AS station_group_id
      FROM public.gtfs_transfers AS gtr
      JOIN public.gtfs_stops AS gs_t
        ON gs_t.import_id = gtr.import_id AND gs_t.stop_id = gtr.from_stop_id
      WHERE gtr.import_id = v_import_id
        AND gtr.transfer_type <> 3
    ) AS raw_ic
    JOIN public.gtfs_stops AS gs_i
      ON gs_i.import_id = v_import_id
      AND COALESCE(NULLIF(gs_i.parent_station, ''), gs_i.stop_id) = raw_ic.station_group_id
  ),
  direct_raw AS (
    SELECT DISTINCT ON (gt.trip_id)
      gt.trip_id,
      gt.route_id,
      gt.shape_id,
      gt.trip_headsign,
      gt.direction_id,
      asvc.svc_date,
      asvc.day_shift,
      st_from.stop_id AS from_stop_id,
      os.stop_name AS from_stop_name,
      os.location AS from_loc,
      st_from.stop_sequence AS from_seq,
      st_from.departure_time AS dep_time,
      (st_from.departure_seconds + asvc.day_shift)::INTEGER AS eff_dep,
      st_from.shape_dist_traveled AS from_dist,
      st_to.stop_id AS to_stop_id,
      ds.stop_name AS to_stop_name,
      ds.location AS to_loc,
      st_to.stop_sequence AS to_seq,
      st_to.arrival_time AS arr_time,
      (st_to.arrival_seconds + asvc.day_shift)::INTEGER AS eff_arr,
      st_to.shape_dist_traveled AS to_dist
    FROM origin_stops AS os
    JOIN public.gtfs_stop_times AS st_from
      ON st_from.import_id = v_import_id
      AND st_from.stop_id = os.stop_id
      AND st_from.departure_seconds IS NOT NULL
      AND COALESCE(st_from.pickup_type, 0) <> 1
    JOIN public.gtfs_trips AS gt
      ON gt.import_id = v_import_id AND gt.trip_id = st_from.trip_id
    JOIN active_services AS asvc
      ON asvc.service_id = gt.service_id
    JOIN public.gtfs_stop_times AS st_to
      ON st_to.import_id = v_import_id
      AND st_to.trip_id = st_from.trip_id
      AND st_to.stop_sequence > st_from.stop_sequence
      AND st_to.arrival_seconds IS NOT NULL
      AND COALESCE(st_to.drop_off_type, 0) <> 1
    JOIN dest_stops AS ds
      ON ds.stop_id = st_to.stop_id
    WHERE (
      (asvc.day_shift = 0 AND st_from.departure_seconds >= v_after_sec)
      OR (asvc.day_shift = -86400 AND st_from.departure_seconds >= 86400 + v_after_sec)
    )
    ORDER BY gt.trip_id, (st_to.arrival_seconds + asvc.day_shift) ASC, (st_from.departure_seconds + asvc.day_shift) ASC
  ),
  direct_candidates AS (
    SELECT DISTINCT ON (dr.route_id, dr.eff_dep, dr.eff_arr)
      dr.*
    FROM direct_raw AS dr
    ORDER BY dr.route_id, dr.eff_dep, dr.eff_arr, dr.trip_id ASC
  ),
  direct_limited AS (
    SELECT dc.*
    FROM direct_candidates AS dc
    ORDER BY dc.eff_arr ASC, dc.eff_dep ASC
    LIMIT v_limit
  ),
  direct_enriched AS (
    SELECT
      ('direct:' || dc.trip_id) AS itinerary_id,
      0 AS transfers,
      dc.svc_date AS service_date,
      dc.dep_time AS departure_time,
      dc.arr_time AS arrival_time,
      dc.eff_dep AS departure_seconds,
      dc.eff_arr AS arrival_seconds,
      (dc.eff_arr - dc.eff_dep)::INTEGER AS total_duration_seconds,
      COALESCE(leg_geom.distance_meters, ST_Distance(dc.from_loc, dc.to_loc))::DOUBLE PRECISION AS total_distance_meters,
      jsonb_build_array(
        jsonb_build_object(
          'tripId', dc.trip_id,
          'routeId', gr.route_id,
          'lineCode', COALESCE(NULLIF(gr.route_short_name, ''), gr.route_id),
          'routeName', COALESCE(NULLIF(gr.route_long_name, ''), NULLIF(gr.route_short_name, ''), gr.route_id),
          'colorHex', CASE
            WHEN gr.route_color IS NOT NULL AND gr.route_color ~* '^#?[0-9a-f]{6}$' THEN
              CASE WHEN LEFT(gr.route_color, 1) = '#' THEN UPPER(gr.route_color) ELSE '#' || UPPER(gr.route_color) END
            ELSE NULL
          END,
          'directionId', dc.direction_id,
          'headsign', dc.trip_headsign,
          'fromStopId', dc.from_stop_id,
          'fromStopName', dc.from_stop_name,
          'toStopId', dc.to_stop_id,
          'toStopName', dc.to_stop_name,
          'departureTime', dc.dep_time,
          'arrivalTime', dc.arr_time,
          'departureSeconds', dc.eff_dep,
          'arrivalSeconds', dc.eff_arr,
          'durationSeconds', (dc.eff_arr - dc.eff_dep),
          'stopsCount', leg_stops.stops_count,
          'stops', leg_stops.stops_json,
          'distanceMeters', ROUND(COALESCE(leg_geom.distance_meters, ST_Distance(dc.from_loc, dc.to_loc))::NUMERIC, 1),
          'shapeId', dc.shape_id,
          'geometrySource', leg_geom.geom_source,
          'geometry', leg_geom.geojson
        )
      ) AS legs
    FROM direct_limited AS dc
    JOIN public.gtfs_routes AS gr
      ON gr.import_id = v_import_id AND gr.route_id = dc.route_id
    CROSS JOIN LATERAL (
      SELECT
        GREATEST(1, COUNT(*)::INTEGER - 1) AS stops_count,
        COALESCE(
          JSONB_AGG(
            JSONB_BUILD_OBJECT(
              'stopId', gs_sq.stop_id,
              'stopName', gs_sq.stop_name,
              'arrivalTime', gst_sq.arrival_time,
              'departureTime', gst_sq.departure_time,
              'stopSequence', gst_sq.stop_sequence
            )
            ORDER BY gst_sq.stop_sequence ASC
          ),
          '[]'::JSONB
        ) AS stops_json
      FROM public.gtfs_stop_times AS gst_sq
      JOIN public.gtfs_stops AS gs_sq
        ON gs_sq.import_id = gst_sq.import_id AND gs_sq.stop_id = gst_sq.stop_id
      WHERE gst_sq.import_id = v_import_id
        AND gst_sq.trip_id = dc.trip_id
        AND gst_sq.stop_sequence BETWEEN dc.from_seq AND dc.to_seq
    ) AS leg_stops
    CROSS JOIN LATERAL (
      SELECT
        CASE
          WHEN sh.shape_geometry IS NOT NULL
            AND ABS(
              LEAST(1.0, GREATEST(0.0, ST_LineLocatePoint(sh.shape_geometry::GEOMETRY, dc.from_loc::GEOMETRY)))
              - LEAST(1.0, GREATEST(0.0, ST_LineLocatePoint(sh.shape_geometry::GEOMETRY, dc.to_loc::GEOMETRY)))
            ) > 0.000001
          THEN 'gtfs_shape'
          ELSE 'stop_sequence'
        END AS geom_source,
        CASE
          WHEN sh.shape_geometry IS NOT NULL
            AND ABS(
              LEAST(1.0, GREATEST(0.0, ST_LineLocatePoint(sh.shape_geometry::GEOMETRY, dc.from_loc::GEOMETRY)))
              - LEAST(1.0, GREATEST(0.0, ST_LineLocatePoint(sh.shape_geometry::GEOMETRY, dc.to_loc::GEOMETRY)))
            ) > 0.000001
          THEN
            ST_AsGeoJSON(
              CASE
                WHEN LEAST(1.0, GREATEST(0.0, ST_LineLocatePoint(sh.shape_geometry::GEOMETRY, dc.from_loc::GEOMETRY)))
                     < LEAST(1.0, GREATEST(0.0, ST_LineLocatePoint(sh.shape_geometry::GEOMETRY, dc.to_loc::GEOMETRY)))
                THEN ST_LineSubstring(
                  sh.shape_geometry::GEOMETRY,
                  LEAST(1.0, GREATEST(0.0, ST_LineLocatePoint(sh.shape_geometry::GEOMETRY, dc.from_loc::GEOMETRY))),
                  LEAST(1.0, GREATEST(0.0, ST_LineLocatePoint(sh.shape_geometry::GEOMETRY, dc.to_loc::GEOMETRY)))
                )
                ELSE ST_Reverse(
                  ST_LineSubstring(
                    sh.shape_geometry::GEOMETRY,
                    LEAST(1.0, GREATEST(0.0, ST_LineLocatePoint(sh.shape_geometry::GEOMETRY, dc.to_loc::GEOMETRY))),
                    LEAST(1.0, GREATEST(0.0, ST_LineLocatePoint(sh.shape_geometry::GEOMETRY, dc.from_loc::GEOMETRY)))
                  )
                )
              END
            )::JSONB
          ELSE (
            SELECT
              CASE
                WHEN COUNT(*) >= 2 THEN ST_AsGeoJSON(ST_MakeLine(gs_l.location::GEOMETRY ORDER BY gst_l.stop_sequence))::JSONB
                ELSE NULL
              END
            FROM public.gtfs_stop_times AS gst_l
            JOIN public.gtfs_stops AS gs_l
              ON gs_l.import_id = gst_l.import_id AND gs_l.stop_id = gst_l.stop_id
            WHERE gst_l.import_id = v_import_id
              AND gst_l.trip_id = dc.trip_id
              AND gst_l.stop_sequence BETWEEN dc.from_seq AND dc.to_seq
          )
        END AS geojson,
        CASE
          WHEN sh.shape_geometry IS NOT NULL
            AND ABS(
              LEAST(1.0, GREATEST(0.0, ST_LineLocatePoint(sh.shape_geometry::GEOMETRY, dc.from_loc::GEOMETRY)))
              - LEAST(1.0, GREATEST(0.0, ST_LineLocatePoint(sh.shape_geometry::GEOMETRY, dc.to_loc::GEOMETRY)))
            ) > 0.000001
          THEN
            ST_Length(
              (CASE
                WHEN LEAST(1.0, GREATEST(0.0, ST_LineLocatePoint(sh.shape_geometry::GEOMETRY, dc.from_loc::GEOMETRY)))
                     < LEAST(1.0, GREATEST(0.0, ST_LineLocatePoint(sh.shape_geometry::GEOMETRY, dc.to_loc::GEOMETRY)))
                THEN ST_LineSubstring(
                  sh.shape_geometry::GEOMETRY,
                  LEAST(1.0, GREATEST(0.0, ST_LineLocatePoint(sh.shape_geometry::GEOMETRY, dc.from_loc::GEOMETRY))),
                  LEAST(1.0, GREATEST(0.0, ST_LineLocatePoint(sh.shape_geometry::GEOMETRY, dc.to_loc::GEOMETRY)))
                )
                ELSE ST_LineSubstring(
                  sh.shape_geometry::GEOMETRY,
                  LEAST(1.0, GREATEST(0.0, ST_LineLocatePoint(sh.shape_geometry::GEOMETRY, dc.to_loc::GEOMETRY))),
                  LEAST(1.0, GREATEST(0.0, ST_LineLocatePoint(sh.shape_geometry::GEOMETRY, dc.from_loc::GEOMETRY)))
                )
              END)::GEOGRAPHY
            )
          ELSE NULL
        END AS distance_meters
      FROM (SELECT dc.shape_id) AS sref
      LEFT JOIN public.gtfs_shapes AS sh
        ON sh.import_id = v_import_id AND sh.shape_id = sref.shape_id
    ) AS leg_geom
  ),
  direct_count AS (
    SELECT COUNT(*)::INTEGER AS cnt FROM direct_limited
  ),
  -- Only search 1-transfer trips via real interchange stations when direct results do not fill p_limit
  transfer_raw AS (
    SELECT
      l1.trip_id AS trip1_id,
      l1.route_id AS route1_id,
      l1.shape_id AS shape1_id,
      l1.trip_headsign AS headsign1,
      l1.direction_id AS dir1,
      l1.svc_date,
      l1.from_stop_id,
      l1.from_stop_name,
      l1.from_loc,
      l1.from_seq,
      l1.dep_time AS dep1_time,
      l1.eff_dep AS eff_dep1,
      l1.xfer_stop_id AS xfer1_stop_id,
      l1.xfer_stop_name AS xfer1_stop_name,
      l1.xfer_loc AS xfer1_loc,
      l1.xfer_group_id,
      l1.xfer_seq AS xfer1_seq,
      l1.arr_time AS arr1_time,
      l1.eff_arr AS eff_arr1,
      l2.trip_id AS trip2_id,
      l2.route_id AS route2_id,
      l2.shape_id AS shape2_id,
      l2.trip_headsign AS headsign2,
      l2.direction_id AS dir2,
      l2.xfer_stop_id AS xfer2_stop_id,
      l2.xfer_stop_name AS xfer2_stop_name,
      l2.xfer_loc AS xfer2_loc,
      l2.xfer_seq AS xfer2_seq,
      l2.dep_time AS dep2_time,
      l2.eff_dep AS eff_dep2,
      l2.to_stop_id,
      l2.to_stop_name,
      l2.to_loc,
      l2.to_seq,
      l2.arr_time AS arr2_time,
      l2.eff_arr AS eff_arr2
    FROM (
      SELECT
        gt1.trip_id,
        gt1.route_id,
        gt1.shape_id,
        gt1.trip_headsign,
        gt1.direction_id,
        asvc1.svc_date,
        st_f.stop_id AS from_stop_id,
        os.stop_name AS from_stop_name,
        os.location AS from_loc,
        st_f.stop_sequence AS from_seq,
        st_f.departure_time AS dep_time,
        (st_f.departure_seconds + asvc1.day_shift)::INTEGER AS eff_dep,
        st_x.stop_id AS xfer_stop_id,
        gs_x.stop_name AS xfer_stop_name,
        gs_x.location AS xfer_loc,
        ic1.station_group_id AS xfer_group_id,
        st_x.stop_sequence AS xfer_seq,
        st_x.arrival_time AS arr_time,
        (st_x.arrival_seconds + asvc1.day_shift)::INTEGER AS eff_arr
      FROM origin_stops AS os
      JOIN public.gtfs_stop_times AS st_f
        ON st_f.import_id = v_import_id
        AND st_f.stop_id = os.stop_id
        AND st_f.departure_seconds IS NOT NULL
        AND COALESCE(st_f.pickup_type, 0) <> 1
      JOIN public.gtfs_trips AS gt1
        ON gt1.import_id = v_import_id AND gt1.trip_id = st_f.trip_id
      JOIN active_services AS asvc1
        ON asvc1.service_id = gt1.service_id
      JOIN public.gtfs_stop_times AS st_x
        ON st_x.import_id = v_import_id
        AND st_x.trip_id = st_f.trip_id
        AND st_x.stop_sequence > st_f.stop_sequence
        AND st_x.arrival_seconds IS NOT NULL
        AND COALESCE(st_x.drop_off_type, 0) <> 1
      JOIN public.gtfs_stops AS gs_x
        ON gs_x.import_id = v_import_id AND gs_x.stop_id = st_x.stop_id
      JOIN interchange_stops AS ic1
        ON ic1.station_group_id = COALESCE(NULLIF(gs_x.parent_station, ''), gs_x.stop_id)
      WHERE (SELECT dcnt.cnt FROM direct_count AS dcnt) < v_limit
        AND (
          (asvc1.day_shift = 0 AND st_f.departure_seconds >= v_after_sec AND st_f.departure_seconds <= v_after_sec + 10800)
          OR (asvc1.day_shift = -86400 AND st_f.departure_seconds >= 86400 + v_after_sec AND st_f.departure_seconds <= 86400 + v_after_sec + 10800)
        )
      ORDER BY eff_dep ASC
      LIMIT 400
    ) AS l1
    JOIN (
      SELECT
        gt2.trip_id,
        gt2.route_id,
        gt2.shape_id,
        gt2.trip_headsign,
        gt2.direction_id,
        st_x2.stop_id AS xfer_stop_id,
        gs_x2.stop_name AS xfer_stop_name,
        gs_x2.location AS xfer_loc,
        ic2.station_group_id AS xfer_group_id,
        st_x2.stop_sequence AS xfer_seq,
        st_x2.departure_time AS dep_time,
        (st_x2.departure_seconds + asvc2.day_shift)::INTEGER AS eff_dep,
        st_t.stop_id AS to_stop_id,
        ds.stop_name AS to_stop_name,
        ds.location AS to_loc,
        st_t.stop_sequence AS to_seq,
        st_t.arrival_time AS arr_time,
        (st_t.arrival_seconds + asvc2.day_shift)::INTEGER AS eff_arr
      FROM dest_stops AS ds
      JOIN public.gtfs_stop_times AS st_t
        ON st_t.import_id = v_import_id
        AND st_t.stop_id = ds.stop_id
        AND st_t.arrival_seconds IS NOT NULL
        AND COALESCE(st_t.drop_off_type, 0) <> 1
      JOIN public.gtfs_trips AS gt2
        ON gt2.import_id = v_import_id AND gt2.trip_id = st_t.trip_id
      JOIN active_services AS asvc2
        ON asvc2.service_id = gt2.service_id
      JOIN public.gtfs_stop_times AS st_x2
        ON st_x2.import_id = v_import_id
        AND st_x2.trip_id = st_t.trip_id
        AND st_x2.stop_sequence < st_t.stop_sequence
        AND st_x2.departure_seconds IS NOT NULL
        AND COALESCE(st_x2.pickup_type, 0) <> 1
      JOIN public.gtfs_stops AS gs_x2
        ON gs_x2.import_id = v_import_id AND gs_x2.stop_id = st_x2.stop_id
      JOIN interchange_stops AS ic2
        ON ic2.station_group_id = COALESCE(NULLIF(gs_x2.parent_station, ''), gs_x2.stop_id)
      WHERE (SELECT dcnt.cnt FROM direct_count AS dcnt) < v_limit
        AND (
          (asvc2.day_shift = 0 AND st_x2.departure_seconds >= v_after_sec + v_min_xfer AND st_x2.departure_seconds <= v_after_sec + 14400)
          OR (asvc2.day_shift = -86400 AND st_x2.departure_seconds >= 86400 + v_after_sec + v_min_xfer AND st_x2.departure_seconds <= 86400 + v_after_sec + 14400)
        )
      ORDER BY eff_arr ASC
      LIMIT 400
    ) AS l2
      ON l1.xfer_group_id = l2.xfer_group_id
      AND l1.route_id <> l2.route_id
      AND l2.eff_dep BETWEEN
        l1.eff_arr + GREATEST(
          v_min_xfer,
          COALESCE(
            (
              SELECT gtr_m.min_transfer_time
              FROM public.gtfs_transfers AS gtr_m
              WHERE gtr_m.import_id = v_import_id
                AND gtr_m.from_stop_id = l1.xfer_stop_id
                AND gtr_m.to_stop_id = l2.xfer_stop_id
                AND gtr_m.transfer_type <> 3
                AND gtr_m.min_transfer_time IS NOT NULL
              LIMIT 1
            ),
            0
          )
        )
        AND l1.eff_arr + v_max_xfer
  ),
  transfer_dedup AS (
    SELECT DISTINCT ON (tr.route1_id, tr.route2_id, tr.xfer_group_id, tr.eff_dep1, tr.eff_arr2)
      tr.*
    FROM transfer_raw AS tr
    ORDER BY tr.route1_id, tr.route2_id, tr.xfer_group_id, tr.eff_dep1, tr.eff_arr2, (tr.eff_dep2 - tr.eff_arr1) ASC, tr.trip1_id ASC, tr.trip2_id ASC
  ),
  transfer_candidates AS (
    SELECT td.*
    FROM transfer_dedup AS td
    ORDER BY td.eff_arr2 ASC, td.eff_dep1 ASC
    LIMIT GREATEST(0, v_limit - (SELECT dcnt.cnt FROM direct_count AS dcnt))
  ),
  transfer_enriched AS (
    SELECT
      ('xfer:' || tc.trip1_id || ':' || tc.trip2_id) AS itinerary_id,
      1 AS transfers,
      tc.svc_date AS service_date,
      tc.dep1_time AS departure_time,
      tc.arr2_time AS arrival_time,
      tc.eff_dep1 AS departure_seconds,
      tc.eff_arr2 AS arrival_seconds,
      (tc.eff_arr2 - tc.eff_dep1)::INTEGER AS total_duration_seconds,
      (COALESCE(g1.distance_meters, ST_Distance(tc.from_loc, tc.xfer1_loc))
       + COALESCE(g2.distance_meters, ST_Distance(tc.xfer2_loc, tc.to_loc)))::DOUBLE PRECISION AS total_distance_meters,
      jsonb_build_array(
        jsonb_build_object(
          'tripId', tc.trip1_id,
          'routeId', r1.route_id,
          'lineCode', COALESCE(NULLIF(r1.route_short_name, ''), r1.route_id),
          'routeName', COALESCE(NULLIF(r1.route_long_name, ''), NULLIF(r1.route_short_name, ''), r1.route_id),
          'colorHex', CASE
            WHEN r1.route_color IS NOT NULL AND r1.route_color ~* '^#?[0-9a-f]{6}$' THEN
              CASE WHEN LEFT(r1.route_color, 1) = '#' THEN UPPER(r1.route_color) ELSE '#' || UPPER(r1.route_color) END
            ELSE NULL
          END,
          'directionId', tc.dir1,
          'headsign', tc.headsign1,
          'fromStopId', tc.from_stop_id,
          'fromStopName', tc.from_stop_name,
          'toStopId', tc.xfer1_stop_id,
          'toStopName', tc.xfer1_stop_name,
          'departureTime', tc.dep1_time,
          'arrivalTime', tc.arr1_time,
          'departureSeconds', tc.eff_dep1,
          'arrivalSeconds', tc.eff_arr1,
          'durationSeconds', (tc.eff_arr1 - tc.eff_dep1),
          'stopsCount', s1.stops_count,
          'stops', s1.stops_json,
          'distanceMeters', ROUND(COALESCE(g1.distance_meters, ST_Distance(tc.from_loc, tc.xfer1_loc))::NUMERIC, 1),
          'shapeId', tc.shape1_id,
          'geometrySource', g1.geom_source,
          'geometry', g1.geojson
        ),
        jsonb_build_object(
          'tripId', tc.trip2_id,
          'routeId', r2.route_id,
          'lineCode', COALESCE(NULLIF(r2.route_short_name, ''), r2.route_id),
          'routeName', COALESCE(NULLIF(r2.route_long_name, ''), NULLIF(r2.route_short_name, ''), r2.route_id),
          'colorHex', CASE
            WHEN r2.route_color IS NOT NULL AND r2.route_color ~* '^#?[0-9a-f]{6}$' THEN
              CASE WHEN LEFT(r2.route_color, 1) = '#' THEN UPPER(r2.route_color) ELSE '#' || UPPER(r2.route_color) END
            ELSE NULL
          END,
          'directionId', tc.dir2,
          'headsign', tc.headsign2,
          'fromStopId', tc.xfer2_stop_id,
          'fromStopName', tc.xfer2_stop_name,
          'toStopId', tc.to_stop_id,
          'toStopName', tc.to_stop_name,
          'departureTime', tc.dep2_time,
          'arrivalTime', tc.arr2_time,
          'departureSeconds', tc.eff_dep2,
          'arrivalSeconds', tc.eff_arr2,
          'durationSeconds', (tc.eff_arr2 - tc.eff_dep2),
          'stopsCount', s2.stops_count,
          'stops', s2.stops_json,
          'distanceMeters', ROUND(COALESCE(g2.distance_meters, ST_Distance(tc.xfer2_loc, tc.to_loc))::NUMERIC, 1),
          'shapeId', tc.shape2_id,
          'geometrySource', g2.geom_source,
          'geometry', g2.geojson
        )
      ) AS legs
    FROM transfer_candidates AS tc
    JOIN public.gtfs_routes AS r1
      ON r1.import_id = v_import_id AND r1.route_id = tc.route1_id
    JOIN public.gtfs_routes AS r2
      ON r2.import_id = v_import_id AND r2.route_id = tc.route2_id
    CROSS JOIN LATERAL (
      SELECT
        GREATEST(1, COUNT(*)::INTEGER - 1) AS stops_count,
        COALESCE(
          JSONB_AGG(
            JSONB_BUILD_OBJECT(
              'stopId', gs_s1.stop_id,
              'stopName', gs_s1.stop_name,
              'arrivalTime', gst_c1.arrival_time,
              'departureTime', gst_c1.departure_time,
              'stopSequence', gst_c1.stop_sequence
            )
            ORDER BY gst_c1.stop_sequence ASC
          ),
          '[]'::JSONB
        ) AS stops_json
      FROM public.gtfs_stop_times AS gst_c1
      JOIN public.gtfs_stops AS gs_s1
        ON gs_s1.import_id = gst_c1.import_id AND gs_s1.stop_id = gst_c1.stop_id
      WHERE gst_c1.import_id = v_import_id
        AND gst_c1.trip_id = tc.trip1_id
        AND gst_c1.stop_sequence BETWEEN tc.from_seq AND tc.xfer1_seq
    ) AS s1
    CROSS JOIN LATERAL (
      SELECT
        GREATEST(1, COUNT(*)::INTEGER - 1) AS stops_count,
        COALESCE(
          JSONB_AGG(
            JSONB_BUILD_OBJECT(
              'stopId', gs_s2.stop_id,
              'stopName', gs_s2.stop_name,
              'arrivalTime', gst_c2.arrival_time,
              'departureTime', gst_c2.departure_time,
              'stopSequence', gst_c2.stop_sequence
            )
            ORDER BY gst_c2.stop_sequence ASC
          ),
          '[]'::JSONB
        ) AS stops_json
      FROM public.gtfs_stop_times AS gst_c2
      JOIN public.gtfs_stops AS gs_s2
        ON gs_s2.import_id = gst_c2.import_id AND gs_s2.stop_id = gst_c2.stop_id
      WHERE gst_c2.import_id = v_import_id
        AND gst_c2.trip_id = tc.trip2_id
        AND gst_c2.stop_sequence BETWEEN tc.xfer2_seq AND tc.to_seq
    ) AS s2
    CROSS JOIN LATERAL (
      SELECT
        CASE
          WHEN sh1.shape_geometry IS NOT NULL
            AND ABS(
              LEAST(1.0, GREATEST(0.0, ST_LineLocatePoint(sh1.shape_geometry::GEOMETRY, tc.from_loc::GEOMETRY)))
              - LEAST(1.0, GREATEST(0.0, ST_LineLocatePoint(sh1.shape_geometry::GEOMETRY, tc.xfer1_loc::GEOMETRY)))
            ) > 0.000001
          THEN 'gtfs_shape'
          ELSE 'stop_sequence'
        END AS geom_source,
        CASE
          WHEN sh1.shape_geometry IS NOT NULL
            AND ABS(
              LEAST(1.0, GREATEST(0.0, ST_LineLocatePoint(sh1.shape_geometry::GEOMETRY, tc.from_loc::GEOMETRY)))
              - LEAST(1.0, GREATEST(0.0, ST_LineLocatePoint(sh1.shape_geometry::GEOMETRY, tc.xfer1_loc::GEOMETRY)))
            ) > 0.000001
          THEN
            ST_AsGeoJSON(
              CASE
                WHEN LEAST(1.0, GREATEST(0.0, ST_LineLocatePoint(sh1.shape_geometry::GEOMETRY, tc.from_loc::GEOMETRY)))
                     < LEAST(1.0, GREATEST(0.0, ST_LineLocatePoint(sh1.shape_geometry::GEOMETRY, tc.xfer1_loc::GEOMETRY)))
                THEN ST_LineSubstring(
                  sh1.shape_geometry::GEOMETRY,
                  LEAST(1.0, GREATEST(0.0, ST_LineLocatePoint(sh1.shape_geometry::GEOMETRY, tc.from_loc::GEOMETRY))),
                  LEAST(1.0, GREATEST(0.0, ST_LineLocatePoint(sh1.shape_geometry::GEOMETRY, tc.xfer1_loc::GEOMETRY)))
                )
                ELSE ST_Reverse(
                  ST_LineSubstring(
                    sh1.shape_geometry::GEOMETRY,
                    LEAST(1.0, GREATEST(0.0, ST_LineLocatePoint(sh1.shape_geometry::GEOMETRY, tc.xfer1_loc::GEOMETRY))),
                    LEAST(1.0, GREATEST(0.0, ST_LineLocatePoint(sh1.shape_geometry::GEOMETRY, tc.from_loc::GEOMETRY)))
                  )
                )
              END
            )::JSONB
          ELSE (
            SELECT
              CASE
                WHEN COUNT(*) >= 2 THEN ST_AsGeoJSON(ST_MakeLine(gs_l1.location::GEOMETRY ORDER BY gst_l1.stop_sequence))::JSONB
                ELSE NULL
              END
            FROM public.gtfs_stop_times AS gst_l1
            JOIN public.gtfs_stops AS gs_l1
              ON gs_l1.import_id = gst_l1.import_id AND gs_l1.stop_id = gst_l1.stop_id
            WHERE gst_l1.import_id = v_import_id
              AND gst_l1.trip_id = tc.trip1_id
              AND gst_l1.stop_sequence BETWEEN tc.from_seq AND tc.xfer1_seq
          )
        END AS geojson,
        CASE
          WHEN sh1.shape_geometry IS NOT NULL
            AND ABS(
              LEAST(1.0, GREATEST(0.0, ST_LineLocatePoint(sh1.shape_geometry::GEOMETRY, tc.from_loc::GEOMETRY)))
              - LEAST(1.0, GREATEST(0.0, ST_LineLocatePoint(sh1.shape_geometry::GEOMETRY, tc.xfer1_loc::GEOMETRY)))
            ) > 0.000001
          THEN
            ST_Length(
              (CASE
                WHEN LEAST(1.0, GREATEST(0.0, ST_LineLocatePoint(sh1.shape_geometry::GEOMETRY, tc.from_loc::GEOMETRY)))
                     < LEAST(1.0, GREATEST(0.0, ST_LineLocatePoint(sh1.shape_geometry::GEOMETRY, tc.xfer1_loc::GEOMETRY)))
                THEN ST_LineSubstring(
                  sh1.shape_geometry::GEOMETRY,
                  LEAST(1.0, GREATEST(0.0, ST_LineLocatePoint(sh1.shape_geometry::GEOMETRY, tc.from_loc::GEOMETRY))),
                  LEAST(1.0, GREATEST(0.0, ST_LineLocatePoint(sh1.shape_geometry::GEOMETRY, tc.xfer1_loc::GEOMETRY)))
                )
                ELSE ST_LineSubstring(
                  sh1.shape_geometry::GEOMETRY,
                  LEAST(1.0, GREATEST(0.0, ST_LineLocatePoint(sh1.shape_geometry::GEOMETRY, tc.xfer1_loc::GEOMETRY))),
                  LEAST(1.0, GREATEST(0.0, ST_LineLocatePoint(sh1.shape_geometry::GEOMETRY, tc.from_loc::GEOMETRY)))
                )
              END)::GEOGRAPHY
            )
          ELSE NULL
        END AS distance_meters
      FROM (SELECT tc.shape1_id) AS sref1
      LEFT JOIN public.gtfs_shapes AS sh1
        ON sh1.import_id = v_import_id AND sh1.shape_id = sref1.shape1_id
    ) AS g1
    CROSS JOIN LATERAL (
      SELECT
        CASE
          WHEN sh2.shape_geometry IS NOT NULL
            AND ABS(
              LEAST(1.0, GREATEST(0.0, ST_LineLocatePoint(sh2.shape_geometry::GEOMETRY, tc.xfer2_loc::GEOMETRY)))
              - LEAST(1.0, GREATEST(0.0, ST_LineLocatePoint(sh2.shape_geometry::GEOMETRY, tc.to_loc::GEOMETRY)))
            ) > 0.000001
          THEN 'gtfs_shape'
          ELSE 'stop_sequence'
        END AS geom_source,
        CASE
          WHEN sh2.shape_geometry IS NOT NULL
            AND ABS(
              LEAST(1.0, GREATEST(0.0, ST_LineLocatePoint(sh2.shape_geometry::GEOMETRY, tc.xfer2_loc::GEOMETRY)))
              - LEAST(1.0, GREATEST(0.0, ST_LineLocatePoint(sh2.shape_geometry::GEOMETRY, tc.to_loc::GEOMETRY)))
            ) > 0.000001
          THEN
            ST_AsGeoJSON(
              CASE
                WHEN LEAST(1.0, GREATEST(0.0, ST_LineLocatePoint(sh2.shape_geometry::GEOMETRY, tc.xfer2_loc::GEOMETRY)))
                     < LEAST(1.0, GREATEST(0.0, ST_LineLocatePoint(sh2.shape_geometry::GEOMETRY, tc.to_loc::GEOMETRY)))
                THEN ST_LineSubstring(
                  sh2.shape_geometry::GEOMETRY,
                  LEAST(1.0, GREATEST(0.0, ST_LineLocatePoint(sh2.shape_geometry::GEOMETRY, tc.xfer2_loc::GEOMETRY))),
                  LEAST(1.0, GREATEST(0.0, ST_LineLocatePoint(sh2.shape_geometry::GEOMETRY, tc.to_loc::GEOMETRY)))
                )
                ELSE ST_Reverse(
                  ST_LineSubstring(
                    sh2.shape_geometry::GEOMETRY,
                    LEAST(1.0, GREATEST(0.0, ST_LineLocatePoint(sh2.shape_geometry::GEOMETRY, tc.to_loc::GEOMETRY))),
                    LEAST(1.0, GREATEST(0.0, ST_LineLocatePoint(sh2.shape_geometry::GEOMETRY, tc.xfer2_loc::GEOMETRY)))
                  )
                )
              END
            )::JSONB
          ELSE (
            SELECT
              CASE
                WHEN COUNT(*) >= 2 THEN ST_AsGeoJSON(ST_MakeLine(gs_l2.location::GEOMETRY ORDER BY gst_l2.stop_sequence))::JSONB
                ELSE NULL
              END
            FROM public.gtfs_stop_times AS gst_l2
            JOIN public.gtfs_stops AS gs_l2
              ON gs_l2.import_id = gst_l2.import_id AND gs_l2.stop_id = gst_l2.stop_id
            WHERE gst_l2.import_id = v_import_id
              AND gst_l2.trip_id = tc.trip2_id
              AND gst_l2.stop_sequence BETWEEN tc.xfer2_seq AND tc.to_seq
          )
        END AS geojson,
        CASE
          WHEN sh2.shape_geometry IS NOT NULL
            AND ABS(
              LEAST(1.0, GREATEST(0.0, ST_LineLocatePoint(sh2.shape_geometry::GEOMETRY, tc.xfer2_loc::GEOMETRY)))
              - LEAST(1.0, GREATEST(0.0, ST_LineLocatePoint(sh2.shape_geometry::GEOMETRY, tc.to_loc::GEOMETRY)))
            ) > 0.000001
          THEN
            ST_Length(
              (CASE
                WHEN LEAST(1.0, GREATEST(0.0, ST_LineLocatePoint(sh2.shape_geometry::GEOMETRY, tc.xfer2_loc::GEOMETRY)))
                     < LEAST(1.0, GREATEST(0.0, ST_LineLocatePoint(sh2.shape_geometry::GEOMETRY, tc.to_loc::GEOMETRY)))
                THEN ST_LineSubstring(
                  sh2.shape_geometry::GEOMETRY,
                  LEAST(1.0, GREATEST(0.0, ST_LineLocatePoint(sh2.shape_geometry::GEOMETRY, tc.xfer2_loc::GEOMETRY))),
                  LEAST(1.0, GREATEST(0.0, ST_LineLocatePoint(sh2.shape_geometry::GEOMETRY, tc.to_loc::GEOMETRY)))
                )
                ELSE ST_LineSubstring(
                  sh2.shape_geometry::GEOMETRY,
                  LEAST(1.0, GREATEST(0.0, ST_LineLocatePoint(sh2.shape_geometry::GEOMETRY, tc.to_loc::GEOMETRY))),
                  LEAST(1.0, GREATEST(0.0, ST_LineLocatePoint(sh2.shape_geometry::GEOMETRY, tc.xfer2_loc::GEOMETRY)))
                )
              END)::GEOGRAPHY
            )
          ELSE NULL
        END AS distance_meters
      FROM (SELECT tc.shape2_id) AS sref2
      LEFT JOIN public.gtfs_shapes AS sh2
        ON sh2.import_id = v_import_id AND sh2.shape_id = sref2.shape2_id
    ) AS g2
  )
  SELECT
    combined.itinerary_id,
    combined.transfers,
    combined.service_date,
    combined.departure_time,
    combined.arrival_time,
    combined.departure_seconds,
    combined.arrival_seconds,
    combined.total_duration_seconds,
    ROUND(combined.total_distance_meters::NUMERIC, 1)::DOUBLE PRECISION AS total_distance_meters,
    combined.legs
  FROM (
    SELECT * FROM direct_enriched
    UNION ALL
    SELECT * FROM transfer_enriched
  ) AS combined
  ORDER BY combined.transfers ASC, combined.arrival_seconds ASC, combined.departure_seconds ASC
  LIMIT v_limit;
END;
$$;

REVOKE ALL ON FUNCTION public.find_metro_gtfs_journeys(TEXT, TEXT, DATE, INTEGER, INTEGER, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.find_metro_gtfs_journeys(TEXT, TEXT, DATE, INTEGER, INTEGER, INTEGER, INTEGER) TO service_role;

-- -----------------------------------------------------------------------------
-- 9. Metro GTFS Fare Lookup (returns 0 rows if active dataset has no fare rules)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_metro_gtfs_fare(
  p_from_stop_id TEXT,
  p_to_stop_id TEXT
)
RETURNS TABLE (
  from_station_id TEXT,
  to_station_id TEXT,
  fare_id TEXT,
  price NUMERIC,
  currency TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_import_id UUID;
  v_from_zone TEXT;
  v_to_zone TEXT;
BEGIN
  SELECT gi.id INTO v_import_id
  FROM public.gtfs_imports AS gi
  WHERE gi.provider = 'metro'
    AND gi.is_active = TRUE
    AND gi.status = 'active'
  ORDER BY gi.activated_at DESC NULLS LAST
  LIMIT 1;

  IF v_import_id IS NULL THEN
    RETURN;
  END IF;

  SELECT NULLIF(BTRIM(gs_f.zone_id), '') INTO v_from_zone
  FROM public.gtfs_stops AS gs_f
  WHERE gs_f.import_id = v_import_id
    AND (gs_f.stop_id = BTRIM(p_from_stop_id) OR gs_f.parent_station = BTRIM(p_from_stop_id))
    AND NULLIF(BTRIM(gs_f.zone_id), '') IS NOT NULL
  ORDER BY (gs_f.stop_id = BTRIM(p_from_stop_id)) DESC, gs_f.stop_id ASC
  LIMIT 1;

  SELECT NULLIF(BTRIM(gs_t.zone_id), '') INTO v_to_zone
  FROM public.gtfs_stops AS gs_t
  WHERE gs_t.import_id = v_import_id
    AND (gs_t.stop_id = BTRIM(p_to_stop_id) OR gs_t.parent_station = BTRIM(p_to_stop_id))
    AND NULLIF(BTRIM(gs_t.zone_id), '') IS NOT NULL
  ORDER BY (gs_t.stop_id = BTRIM(p_to_stop_id)) DESC, gs_t.stop_id ASC
  LIMIT 1;

  IF v_from_zone IS NULL OR v_to_zone IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    BTRIM(p_from_stop_id) AS from_station_id,
    BTRIM(p_to_stop_id) AS to_station_id,
    fa.fare_id,
    fa.price,
    COALESCE(NULLIF(fa.currency_type, ''), 'INR') AS currency
  FROM public.gtfs_fare_rules AS fr
  JOIN public.gtfs_fare_attributes AS fa
    ON fa.import_id = fr.import_id AND fa.fare_id = fr.fare_id
  WHERE fr.import_id = v_import_id
    AND fr.origin_id = v_from_zone
    AND fr.destination_id = v_to_zone
  ORDER BY fa.price ASC
  LIMIT 1;
END;
$$;

REVOKE ALL ON FUNCTION public.get_metro_gtfs_fare(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_metro_gtfs_fare(TEXT, TEXT) TO service_role;
