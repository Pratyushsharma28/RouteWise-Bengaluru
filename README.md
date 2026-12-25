# RouteWise Bengaluru

Smart public transportation journey planner for Bengaluru, India — comparing **BMTC buses**, **Namma Metro**, **bus + metro combinations**, and **walking connections** by estimated fare, travel time, walking distance, and transfers.

> **Milestone 01 Scope**: This repository establishes the full-stack architecture, interactive frontend, modular Express backend, BMTC/Metro service interfaces, and Supabase PostgreSQL + PostGIS database migration schema. Journey results and map transit stops currently use clearly labelled **demonstration data**; live vehicle positions and verified transit feeds will be integrated in later milestones.

## Project Structure

```text
routewise-bengaluru/
  frontend/
    src/
      assets/          # Generated Bengaluru visual assets references
      components/      # MapLibre map, autocomplete, search form, filters, journey cards, shadcn/ui primitives
      data/            # Clearly labelled demonstration Bengaluru locations & transit stops
      hooks/           # Journey planner state & API health check hooks
      layouts/         # 3-zone top bar navigation & footer layout
      pages/           # Home, Plan Journey, About
      services/        # Centralized REST API client & endpoint wrappers
      types/           # Strict frontend TypeScript types
      utils/           # Formatting, distance math, demo itinerary filter/sort engine
      App.tsx
      main.tsx
    index.html
    package.json
    tsconfig.json
    vite.config.ts
  backend/
    src/
      algorithms/      # Modular routing engine placeholder (Milestone 02)
      config/          # Zod-validated environment configuration
      controllers/     # Express route controllers
      database/        # Lazy server-side Supabase PostgreSQL/PostGIS client
      integrations/
        bmtc/          # BMTC interfaces & unconfigured Milestone 01 adapter
        metro/         # Namma Metro interfaces & unconfigured Milestone 01 adapter
      middleware/      # Origin-allowlisted CORS, Zod request validation, centralized error handler
      routes/          # /health, /locations, /journeys, /transport
      services/        # Domain service layer
      types/           # Shared backend API & domain types
      app.ts           # Reusable Express app factory
      server.ts        # Standalone backend entrypoint (default PORT=5000)
    package.json
    tsconfig.json
  database/
    migrations/
      001_initial_schema.sql
    README.md
  server.ts            # Unified preview/full-stack server (port 3000)
  .env.example
```

## REST API Endpoints

| Method | Endpoint | Milestone 01 Status |
| --- | --- | --- |
| `GET` | `/api/health` | **Operational** — reports service, database, and adapter readiness |
| `GET` | `/api/locations/search?q=` | Placeholder (`not_configured`) — PostGIS query pending |
| `POST` | `/api/journeys/plan` | Placeholder (`placeholder`) — routing engine pending |
| `GET` | `/api/transport/bmtc/routes` | Placeholder (`not_configured`) — BMTC adapter pending |
| `GET` | `/api/transport/metro/stations` | Placeholder (`not_configured`) — Namma Metro adapter pending |

## Environment Variables

Copy `.env.example` to `.env` and populate when connecting Supabase or a custom map tile provider:

- `PORT` (default `5000` for standalone backend)
- `NODE_ENV` (`development` | `production` | `test`)
- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY` (server-side only — never expose to the frontend)
- `FRONTEND_URL` (allowed CORS origin(s), comma-separated)
- `MAP_TILE_URL`
- `MAP_TILE_API_KEY`

Optional frontend overrides:
- `VITE_API_BASE_URL` (defaults to `/api`)
- `VITE_MAP_STYLE_URL`
- `VITE_MAP_TILE_API_KEY`

## Commands

### Unified Full-Stack (AI Studio / Monorepo Root)
- `npm run dev` — Starts unified Express API + Vite dev server on port `3000`
- `npm run build` — Production build of the frontend (`dist/`)
- `npm run build:backend` — Compiles standalone backend TypeScript (`backend/dist/`)
- `npm run lint` — Typechecks both frontend and backend

### Standalone Backend (`backend/`)
- `npm --prefix backend run dev` — Runs Express API with watch mode on `PORT=5000`
- `npm --prefix backend run build` — Compiles TypeScript to `backend/dist/`
- `npm --prefix backend start` — Runs compiled server `backend/dist/server.js`

### Standalone Frontend (`frontend/`)
- `npm --prefix frontend run dev` — Starts Vite dev server on port `5173` proxying `/api` to `http://localhost:5000`
- `npm --prefix frontend run build` — Production Vite build

## Hosting Readiness

- **Frontend**: Deploy `frontend/` (or root `dist/`) to **Vercel**.
- **Backend**: Deploy `backend/` to **Render** (`build`: `npm run build`, `start`: `npm start`).
- **Database**: Apply `database/migrations/001_initial_schema.sql` to **Supabase PostgreSQL** with PostGIS enabled.
