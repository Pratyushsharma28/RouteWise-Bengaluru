# Database Migrations — RouteWise Bengaluru

This directory holds safe, idempotent SQL migrations for **Supabase PostgreSQL** with **PostGIS** enabled (verified on PostGIS `3.3.7`). No invented live transit data is seeded in these migrations, and no destructive `DROP` or `TRUNCATE` statements are included.

## Migration Files

1. `migrations/001_initial_schema.sql`
   - Enables `pgcrypto` and `postgis` (`IF NOT EXISTS`).
   - Creates `user_profiles`, `bus_stops`, `bus_routes`, `bus_trips`, `metro_lines`, `metro_stations`, `metro_schedules`, `saved_routes`, and `journey_history`.
   - Uses `GEOGRAPHY(POINT, 4326)` columns with `GiST` spatial indexes for `bus_stops.location` and `metro_stations.location` (plus `LINESTRING` alignments on `bus_routes` and `metro_lines`).
   - Uses idempotent `pg_trigger` checks and enables Row Level Security (RLS) on all tables.

2. `migrations/002_spatial_functions.sql`
   - `public.get_postgis_health()` — verifies PostGIS version and spatial table existence.
   - `public.find_nearby_bus_stops(target_lat, target_lng, radius_meters, result_limit)`
   - `public.find_nearby_metro_stations(target_lat, target_lng, radius_meters, result_limit)`
   - `public.find_nearby_transit_locations(target_lat, target_lng, radius_meters, result_limit)`
   - All functions validate coordinates, clamp radius/limits, use `ST_DWithin` + `ST_Distance` on `GEOGRAPHY(POINT, 4326)`, and revoke public/anon execution (granted to `service_role` only for server-side backend access).

## How to Run in Supabase SQL Editor

1. Open your Supabase project dashboard and go to **SQL Editor** → **New query**.
2. Confirm PostGIS is active (optional check):
   ```sql
   SELECT PostGIS_Lib_Version();
   ```
3. Copy the entire contents of `database/migrations/001_initial_schema.sql`, paste into the SQL Editor, and click **Run**.
4. Open a **New query**, copy the entire contents of `database/migrations/002_spatial_functions.sql`, paste, and click **Run**.
5. Verify the installation non-destructively:
   ```sql
   SELECT * FROM public.get_postgis_health();
   ```
   Expected result: `postgis_version = '3.3.7'`, `bus_stops_exists = true`, `metro_stations_exists = true`, `schema_ready = true`.

## Backend Verification

After setting `SUPABASE_URL` and `SUPABASE_SECRET_KEY` (or legacy `SUPABASE_SERVICE_ROLE_KEY`) in the backend environment, call:

```bash
curl http://localhost:5000/api/health/database
```
(Or `http://localhost:3000/api/health/database` when using the unified preview server.)
