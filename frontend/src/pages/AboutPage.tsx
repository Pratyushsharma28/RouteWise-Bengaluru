import { RefreshCw } from 'lucide-react';
import { useApiHealth } from '../hooks/useApiHealth';
import { Button } from '../components/ui/button';

export function AboutPage() {
  const { loading, error, response, refresh } = useApiHealth(true);

  const schemaTables = [
    { name: 'bus_stops', purpose: 'BMTC stops with PostGIS Point geography and accessibility flags' },
    { name: 'bus_routes', purpose: 'BMTC route numbers, service classes, and LineString alignments' },
    { name: 'bus_trips', purpose: 'Scheduled trip headways, direction, and service calendars' },
    { name: 'metro_lines', purpose: 'Namma Metro line metadata, colors, and alignments' },
    { name: 'metro_stations', purpose: 'Metro station coordinates, interchanges, and feeder support' },
    { name: 'metro_schedules', purpose: 'First/last train times and peak/off-peak frequencies' },
    { name: 'saved_routes', purpose: 'Future Supabase Auth user-saved corridors (RLS enabled)' },
    { name: 'journey_history', purpose: 'Historical planned journey records (RLS enabled)' },
    { name: 'user_profiles', purpose: 'User commute preferences and default sorting (RLS enabled)' },
  ];

  const apiEndpoints = [
    { method: 'GET', path: '/api/health', state: 'Operational' },
    { method: 'GET', path: '/api/locations/search?q=', state: 'Placeholder (PostGIS pending)' },
    { method: 'POST', path: '/api/journeys/plan', state: 'Placeholder (Routing engine pending)' },
    { method: 'GET', path: '/api/transport/bmtc/routes', state: 'Not configured (BMTC feed pending)' },
    { method: 'GET', path: '/api/transport/metro/stations', state: 'Not configured (BMRCL feed pending)' },
  ];

  return (
    <div className="mx-auto max-w-[1120px] px-4 py-12 sm:px-6 lg:px-8">
      <div className="max-w-2xl">
        <p className="text-xs font-medium text-[#0F766E]">
          About RouteWise Bengaluru · Milestone 01
        </p>
        <h1 className="mt-2 font-display text-3xl font-bold tracking-tight text-slate-900 sm:text-4xl">
          Transparent public transit planning for Bengaluru.
        </h1>
        <p className="mt-4 text-base leading-relaxed text-slate-600">
          RouteWise Bengaluru is designed to help commuters compare BMTC buses,
          Namma Metro, combined bus-and-metro trips, and walking connections with
          a focus on lowest fare, realistic duration, and minimal transfers.
          Milestone 01 establishes the frontend, Express backend, modular
          transport adapters, and Supabase PostGIS schema—without inventing live
          transit data.
        </p>
      </div>

      {/* Live Backend Health Verification */}
      <section className="mt-10 rounded-2xl border border-[#E2E8EE] bg-white p-6">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#F1F5F7] pb-4">
          <div>
            <h2 className="font-display text-lg font-semibold text-slate-900">
              Backend API verification
            </h2>
            <p className="mt-0.5 text-sm text-slate-600">
              Live check against <span className="font-mono-tabular">GET /api/health</span>
            </p>
          </div>
          <Button variant="outline" size="sm" onClick={refresh} disabled={loading}>
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Check again
          </Button>
        </div>

        <div className="mt-4 text-sm">
          {loading && <p className="text-slate-600">Checking backend health…</p>}
          {error && (
            <p className="text-red-700">
              Could not reach the backend API: {error}
            </p>
          )}
          {response && !loading && (
            <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <dt className="text-xs text-slate-500">API status</dt>
                <dd className="mt-1 font-medium text-[#0F766E] capitalize">
                  {response.status}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">Environment</dt>
                <dd className="mt-1 font-mono-tabular text-slate-900">
                  {response.data.environment}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">Supabase DB</dt>
                <dd className="mt-1 text-slate-900">
                  {response.data.database.configured
                    ? 'Configured'
                    : 'Not configured'}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">Live transit feeds</dt>
                <dd className="mt-1 text-slate-900">
                  {response.data.integrations.bmtc.configured ||
                  response.data.integrations.metro.configured
                    ? 'Connected'
                    : 'Pending verification'}
                </dd>
              </div>
            </dl>
          )}
        </div>
      </section>

      {/* REST API Overview */}
      <section className="mt-8 rounded-2xl border border-[#E2E8EE] bg-white p-6">
        <h2 className="font-display text-lg font-semibold text-slate-900">
          REST API foundation
        </h2>
        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[540px] text-left text-sm">
            <thead>
              <tr className="border-b border-[#E2E8EE] text-xs font-medium text-slate-500">
                <th className="py-2.5 pr-4">Method</th>
                <th className="py-2.5 pr-4">Endpoint</th>
                <th className="py-2.5">Milestone 01 state</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F1F5F7]">
              {apiEndpoints.map((ep) => (
                <tr key={ep.path}>
                  <td className="py-3 pr-4 font-mono-tabular text-xs font-semibold text-[#1D4ED8]">
                    {ep.method}
                  </td>
                  <td className="py-3 pr-4 font-mono-tabular text-xs text-slate-900">
                    {ep.path}
                  </td>
                  <td className="py-3 text-xs text-slate-600">{ep.state}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Supabase PostgreSQL + PostGIS Schema Plan */}
      <section className="mt-8 rounded-2xl border border-[#E2E8EE] bg-white p-6">
        <h2 className="font-display text-lg font-semibold text-slate-900">
          Supabase PostgreSQL + PostGIS schema
        </h2>
        <p className="mt-1 text-sm text-slate-600">
          Prepared in <span className="font-mono-tabular">database/migrations/001_initial_schema.sql</span> with no fabricated seed records.
        </p>
        <div className="mt-5 grid grid-cols-1 gap-x-8 gap-y-4 border-t border-[#F1F5F7] pt-5 sm:grid-cols-2 lg:grid-cols-3">
          {schemaTables.map((tbl) => (
            <div key={tbl.name}>
              <p className="font-mono-tabular text-xs font-semibold text-slate-900">
                {tbl.name}
              </p>
              <p className="mt-1 text-xs leading-relaxed text-slate-600">
                {tbl.purpose}
              </p>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
