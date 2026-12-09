# Child Care Compass

A connected child-care operations platform with distinct Admin, Teacher, and Parent experiences. Built as “soft software”: calm, playful, tactile, and fast enough for real classroom days.

Ships as one codebase with four delivery targets: **Vercel** (web + serverless API), an installable **PWA**, native **iOS/Android** shells via Capacitor, and a **desktop** app via Electron.

## Demo accounts

All demo accounts use password `demo123`.

| Portal | Email | What it demonstrates |
|---|---|---|
| Admin | `admin@compass.demo` | Center control, classroom pulse, people, billing, and compliance |
| Teacher | `teacher@compass.demo` | Living dashboard, attendance Kanban, quick logs, handover, curriculum, and messages |
| Parent | `parent@compass.demo` | Daily stories, live feed, secure messages, billing, and child profile |

## Test locally — no install needed

The fastest way to try the app is the single-file demo, **`child-compass-local.html`** in the repo root. Download that one file and double-click it (or open it in any browser). All three portals, the reports center, document uploads/downloads, messaging, and payments run entirely in the browser against a built-in demo API — no Node, no server, no install.

To regenerate it after making changes:

```bash
npm install
npm run standalone
```

## Run locally (full stack)

Requirements: Node.js 20+ and npm 10+.

```bash
npm install
npm run dev
```

Open `http://localhost:5173`. The API and Socket.IO server run on `http://localhost:4000`.

For a production-style run (one server for web + API + live sync):

```bash
npm install
npm run build
npm start   # serves everything at http://localhost:4000
```

## Deploy to Vercel

The repo is preconfigured for Vercel: `vercel.json` builds the web app as a static site and runs the whole Express API as a single serverless function (`api/index.mjs`, bundled from `apps/api/src/serverless.ts`).

```bash
npm i -g vercel
vercel
```

Or import the repo at [vercel.com/new](https://vercel.com/new) — no build settings needed. Then set a strong `JWT_SECRET` in the project’s environment variables.

To turn on the **Shop** tab (the center’s Thinkific courses and products), also set `THINKIFIC_API_KEY` and `THINKIFIC_SUBDOMAIN`, plus `THINKIFIC_STORE_URL` if the school uses a custom domain, then redeploy. The key is used only by the API, which serves a cached, public-only catalog; purchases complete on Thinkific’s own checkout. For `npm run standalone`, set the same variables to bake a snapshot of the current catalog into the demo file.

Serverless notes:

- **Real-time sync**: Vercel functions can’t hold WebSocket connections, so the client automatically falls back from Socket.IO to 15-second polling. The self-hosted server (`npm start`) keeps full WebSocket sync.
- **Storage**: see [Database](#database). Without the Supabase variables the API runs on in-memory demo data that resets whenever the instance recycles.

## Database

Center data persists in Supabase (PostgreSQL) when `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` and `COMPASS_DB_KEY` are set; leave all three unset for in-memory demo data. `GET /api/health` reports which one is active (`"storage": "supabase"` or `"memory"`).

1. Create a Supabase project and run `supabase/migrations/*.sql` (SQL editor or `supabase db push`).
2. Generate a storage key (`openssl rand -base64 36`), and store only its hash:
   `update compass.state set key_hash = extensions.digest('<the key>', 'sha256');`
3. Set `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` and `COMPASS_DB_KEY` (the key itself) on the API — on Vercel, for the Production environment only, so preview builds never write to live data.

The first request into an empty database seeds it with the demo center. Each record is a row in `compass.records`; the API loads what changed before every request and saves what the request changed before answering (a failed save answers `503` and nothing is half-written). The tables sit in a schema the Supabase Data API does not expose, behind RLS with no policies, so the publishable key alone reaches nothing: the API calls two `SECURITY DEFINER` functions that refuse any caller without the storage key. Supabase’s security advisor lists those two functions as callable without sign-in — that is expected, since the storage key is the gate.

## Mobile

The deployed site is a full **PWA**: visit it on a phone and use “Add to Home Screen” to install it (offline shell, home-screen icon, standalone window). The same works on desktop Chrome/Edge via the install icon in the address bar.

For native store builds, **Capacitor** wraps the web app (config in `apps/web/capacitor.config.ts`). Native shells talk to your deployed API, so bake its origin in at build time:

```bash
VITE_API_URL=https://your-app.vercel.app npm run build:web
npm run mobile:add:ios -w @compass/web      # once; requires Xcode
npm run mobile:add:android -w @compass/web  # once; requires Android Studio
npm run mobile:sync -w @compass/web
npm run mobile:ios -w @compass/web          # or mobile:android
```

## Desktop

`apps/desktop` is a lightweight Electron shell (kept outside the npm workspaces so the Electron binary is only downloaded when you want it):

```bash
cd apps/desktop
npm install
npm start                                    # loads http://localhost:5173 (run `npm run dev` first)
COMPASS_APP_URL=https://your-app.vercel.app npm start   # or load the deployed app
```

To package installers (dmg/nsis/AppImage), set your deployed URL in `apps/desktop/app-url.json`, then run `npm run dist` in `apps/desktop`.

## Validate

```bash
npm run typecheck
npm run lint
npm test
npm run build
npm start & npm run test:e2e   # browser QA against the built app on :4000
```

## Architecture

- `apps/web`: React 18, Vite, HashRouter, TanStack Query, Zustand, Framer Motion, Tailwind, Lucide. PWA manifest + service worker in `public/`, Capacitor config for native shells.
- `apps/api`: Express, JWT RBAC, Zod, Socket.IO; the working store (`src/store.ts`) persists to Supabase through `src/persistence.ts`. Runs as a long-lived server locally (`npm start`) and as a Vercel serverless function in production (`api/index.ts`).
- `apps/desktop`: Electron shell that loads the web app (dev server or deployed URL).
- `packages/shared`: shared entities, role routing, workflow contracts, and formatting helpers.

Every primary entity is scoped by `centerId`. REST mutations emit real-time events (WebSocket when available, polling otherwise) so attendance, activities, messages, and billing stay synchronized across connected devices. Data persists in Supabase when configured (see [Database](#database)).

## Self-hosted production build

`npm run build` creates both applications. `npm start` serves the API, WebSocket transport, and compiled web app from one Node process on any Node host.

For production, set a strong `JWT_SECRET`, configure the [Database](#database) variables, terminate TLS at the host, and configure backups and media storage.
