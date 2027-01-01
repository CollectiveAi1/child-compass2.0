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

### Card payments (Square)

Families pay invoices by card from the parent portal’s Billing tab. Square’s Web Payments SDK shows the card form in Square’s own frame, so card numbers never reach this app; the API charges the resulting one-time token for the invoice’s own amount (never an amount from the browser) and records the card brand, last four digits, Square payment ID and receipt link on the invoice. Declined cards leave the invoice due, a paid invoice can’t be charged again, and each attempt carries an idempotency key.

1. In the [Square Developer Console](https://developer.squareup.com/apps), open the business’s application (or create one) and stay on the **Sandbox** tab.
2. From **Credentials**, copy the **Application ID** (starts with `sandbox-`) and the **Access token**.
3. From **Locations**, copy the **Location ID** of the location that should receive tuition.
4. Set `SQUARE_APPLICATION_ID`, `SQUARE_ACCESS_TOKEN`, `SQUARE_LOCATION_ID` and `SQUARE_ENVIRONMENT=sandbox` in the project’s environment variables and redeploy. Pay with Square’s test card `4111 1111 1111 1111` (any future expiry, any CVV, any ZIP).
5. To take real payments, switch to the **Production** tab, copy its Application ID, Access token and Location ID, set `SQUARE_ENVIRONMENT=production`, and redeploy.

Without these variables the Billing tab tells families to pay the office, and directors keep recording payments by hand. The offline demo file never takes card payments.

Family card payments charge into the single Square account set here. Once center subscriptions are on (below), many centers share this server, so family card payments stay off unless `SQUARE_FAMILY_PAYMENTS=on` confirms the server runs one center's own Square account. To let every center collect into its own account, use Connect Square (next section).

### Each center's own Square account (Connect Square)

With many centers on one server, tuition has to reach each center's own Square account, not the platform account that collects subscriptions. Directors link it themselves under **Billing → Card payments → Connect Square**: they sign in to Square, approve card payments for the app, and pick the location that receives tuition if their account has several. From then on parents' invoice payments are charged with that center's own Square token and location. A center that has linked Square is never charged into the platform account, even when Square later stops accepting the link (the director sees "Reconnect Square" and families see "pay the office" until they do).

Tokens are encrypted with AES-256-GCM (bound to the center) before they reach the database (`compass.square_connections`, migration `20261228090000`), refreshed once a week before a charge, and never sent to a browser. Disconnecting removes them and gives the grant back in Square.

1. In the Square Developer Console, open the platform application and go to **OAuth** (Sandbox tab first). Set the **Redirect URL** to `https://www.childcarecompass.net/api/square/oauth/callback` (your `APP_URL` + `/api/square/oauth/callback`) and copy the **Application secret**.
2. Set these in Vercel and redeploy:

| Variable | What it is |
| --- | --- |
| `SQUARE_APPLICATION_SECRET` | The OAuth application secret (secret) |
| `COMPASS_SQUARE_TOKEN_KEY` | 32 random bytes that encrypt stored tokens, e.g. `openssl rand -base64 32` (secret; keep it, or every center must reconnect) |
| `SQUARE_CONNECT_APPLICATION_ID`, `SQUARE_CONNECT_ENVIRONMENT` | Optional: a different Square app and environment for Connect Square than `SQUARE_APPLICATION_ID` / `SQUARE_ENVIRONMENT`, e.g. a sandbox app on a preview deployment |
| `SQUARE_PLATFORM_FEE_PERCENT` | Optional, default off: a share of each family payment Square sends to the app's own account (0 to 10). Asks centers for one more permission, so centers that linked before it was set must reconnect |

3. Sandbox test: in the Developer Console open the sandbox test account's Square Dashboard (Square's sandbox permission page only works while it is open in the same browser), then press Connect Square as a director, approve, and pay an invoice from a parent account with `4111 1111 1111 1111`.

### Each center's own Stripe account (Add Stripe)

Centers that would rather take cards through Stripe press **Billing → Stripe → Add Stripe**. This uses Stripe Connect with Stripe handling pricing: Child Care Compass creates the center's own Stripe account with Accounts v2 (`POST /v2/core/accounts`: full Stripe Dashboard, Stripe collects its fees and owns losses; new Stripe platforms can no longer create accounts with `POST /v1/accounts`) and sends the director through Stripe's hosted setup pages. The center has its own relationship with Stripe, pays Stripe's card fees out of each payment, and gets its own payouts; the platform pays no Connect fees. Family payments are direct charges on the center's account (`Stripe-Account` header), so tuition never passes through the platform's balance.

Nothing secret is stored per center: the platform key acts on a center's account by its ID, which sits on the center record (directors only). No database change.

Card payments start once Stripe lets the account take charges (`charges_enabled`). A parent's payment is a PaymentIntent for the invoice's own amount; Stripe.js takes the card in Stripe's frame (3-D Secure included), and the server marks the invoice paid only after reading the PaymentIntent back from Stripe as succeeded. A second try on the same invoice reuses that PaymentIntent, so it can't charge twice.

A center with both Square and Stripe connected picks **Where families pay** in Billing; until it does, the one connected first is used. If the chosen one stops taking cards, families pay into the other of the center's own accounts. A center with any account of its own is never charged into the platform account.

1. In the Stripe Dashboard (test mode first): **Settings → Connect** — finish the platform profile and branding (name, icon, color: Stripe's setup pages need them).
2. Optional but recommended: **Developers → Webhooks → Add endpoint** at `https://www.childcarecompass.net/api/stripe/webhook`, listening to **Connected accounts** events `payment_intent.succeeded` and `account.updated`. It marks invoices paid even when a parent closes the page mid-payment.
3. Set these in Vercel and redeploy:

| Variable | What it is |
| --- | --- |
| `STRIPE_SECRET_KEY` | The platform's secret key, `sk_test_…` first, later `sk_live_…` (secret). Turns Add Stripe on together with the next one |
| `STRIPE_PUBLISHABLE_KEY` | The same account's publishable key, `pk_test_…` / `pk_live_…` (public) |
| `STRIPE_WEBHOOK_SECRET` | Optional: the webhook endpoint's signing secret, `whsec_…` (secret) |
| `STRIPE_PLATFORM_FEE_PERCENT` | Optional, default off: a share of each family payment sent to the platform's Stripe account (0 to 10) |
| `STRIPE_ACCOUNT_COUNTRY` | Optional, default `US`: the country new center accounts are opened in |

4. Test: as a director press Add Stripe and fill Stripe's test setup (Stripe offers test data and a "use test phone number" shortcut), come back to Billing, then pay an invoice from a parent account with `4242 4242 4242 4242`, any future date and any CVC.

Test-mode and live-mode accounts are separate: switching the keys to live asks every center to add Stripe again.

### Center subscriptions (Square)

Centers pay a monthly Child Care Compass plan through Square: **Essentials** ($99/month, up to 75 enrolled children) and **Professional** ($179/month, up to 200 children, adds the Financial and CACFP reports). Square is the record of who paid; the app mirrors it.

- **New center:** a subscriber pays on Square's checkout (the plan links on the marketing site, or **See plans and subscribe** on the sign-in page). Square calls `POST /api/square/webhook`; once Square shows the first invoice paid, the app opens a center named for the subscriber's business, makes them its director on the plan they bought, and emails them a link to set a password and sign in (the Supabase invite email, which you can reword under Authentication → Email Templates → Invite user). A center is never opened before payment is verified.
- **Existing center:** a director with no plan picks one on the **Subscription** tab, pays on Square's checkout with their sign-in email, and the subscription joins their center.
- **Monthly charges:** Square charges the saved card each month. When a charge fails, Square emails the subscriber the invoice and the center shows **Payment due** with Square's pay link. After 14 days unpaid the center becomes read-only: the director can still read everything and fix billing, staff and families see a paused message. Paying the invoice turns it back on.
- **Upgrade / downgrade:** from the Subscription tab. Square bills the new price from the next billing date; an upgrade's higher child limit and reports apply immediately, a downgrade waits for the billing date and is refused while more children are enrolled than the smaller plan covers.
- **Cancel:** takes effect at the end of the paid month and can be taken back until then. After that the center is read-only.
- **Enrollment limits:** adding a child or enrolling an application past the plan's limit is refused with a message to upgrade.
- **New card:** directors save one in Square's card form on the Subscription tab (needs `SQUARE_APPLICATION_ID`).

Setup, in Square sandbox first:

1. Create the plan: `SQUARE_ACCESS_TOKEN=... SQUARE_LOCATION_ID=... node scripts/square-setup.mjs --links` (run on your own computer) prints the two plan **variation** IDs and a checkout link for each. If the plan already exists in Square Dashboard, use its variation IDs instead.
2. In the Developer Console → the application → **Webhooks** → **Subscriptions**, add an endpoint at `https://<your domain>/api/square/webhook` with the events `subscription.created`, `subscription.updated`, `invoice.payment_made`, `invoice.scheduled_charge_failed` and `invoice.updated`, and copy its **Signature key**.
3. Set the variables below, apply `supabase/migrations/20261218090000_compass_subscriptions.sql`, and redeploy.
4. Subscribe with Square's test card `4111 1111 1111 1111`. Use the sandbox's **Send test event**, or `POST /api/square/sync` with header `x-compass-ops-key`, to re-read every subscription (this also brings in anyone who subscribed before the webhook was set up).

| Variable | What it is |
| --- | --- |
| `SQUARE_ACCESS_TOKEN`, `SQUARE_LOCATION_ID`, `SQUARE_ENVIRONMENT`, `SQUARE_APPLICATION_ID` | Shared with card payments above |
| `SQUARE_WEBHOOK_SIGNATURE_KEY` | The webhook subscription's signature key (secret) |
| `SQUARE_WEBHOOK_URL` | The exact notification URL saved in Square |
| `SQUARE_PLAN_ESSENTIALS_ID`, `SQUARE_PLAN_PROFESSIONAL_ID` | Plan variation IDs (comma-separated if a plan has more than one) |
| `SQUARE_CHECKOUT_ESSENTIALS_URL`, `SQUARE_CHECKOUT_PROFESSIONAL_URL` | Optional: the public checkout links shown on the sign-in page |
| `COMPASS_OPS_KEY` | Optional secret that unlocks `POST /api/square/sync` |
| `COMPASS_OPEN_SIGNUP` | Free center sign-up is off while subscriptions are on; `1` turns it back on |
| `COMPASS_UNSUBSCRIBED_PLAN` | Optional: `essentials` holds a center with no subscription to Essentials' features and 75 children. Unset, such centers keep everything |
| `COMPASS_FULL_ACCESS_CENTERS` | Optional: comma-separated center ids (test and demo centers) that keep everything while they have no subscription, even with `COMPASS_UNSUBSCRIBED_PLAN=essentials`. A listed center that subscribes follows its plan |
| `COMPASS_SUPPORT_EMAIL` | Optional: where Contact Support writes (default `support@childcarecompass.net`); Professional centers' mail is marked PRIORITY |

**What each plan includes** (from the Subscription Package Guide). Every plan has the core tools: enrollment and child records, attendance and check-in, classrooms, staff records, tuition and billing, parent accounts and messaging, daily activities, CACFP meal tracking, licensing documentation, curriculum, files, the standard reports and email support. Essentials covers up to 75 enrolled children ($99/month). Professional ($179/month) covers up to 200 and adds:

- **Advanced reporting**: ten reports built by the API (`GET /api/reports/:id`): monthly and annual attendance, financial performance, collections and unpaid balances, enrollment trends, classroom capacity and utilization, staff credentials and compliance, detailed CACFP, licensing readiness, child file compliance and a management summary.
- **Training resources**: the files in the storage bucket's `training/` folder, listed on the Training tab with five-minute download links (`GET /api/training`).
- **Priority support**: Contact Support mail is marked PRIORITY.

Other plans get `403 plan_required` from those routes, and the enrollment limit is checked on every new child and every enrollment approval.

A half-finished setup (some of the required variables set, some missing) logs which ones are missing and leaves subscriptions off.

**New-center alerts.** When a subscription opens a new center, or an existing center subscribes from the app, the people who run Child Care Compass get one email with the center's name, plan, director, director's email and time, and whether the director's login email went out. If Square takes a payment but no center can be opened (the customer has no email address in Square), they get an "Action needed" email instead, once per paid invoice. Supabase only sends its own sign-in emails, so alerts go straight through the same SMTP account Supabase uses (Supabase → Authentication → Emails → SMTP settings). An alert that fails or takes more than 4 seconds is logged and skipped: it never stops a center opening or its welcome email.

| Variable | What it is |
| --- | --- |
| `COMPASS_ALERT_EMAILS` | Who gets alerts, comma-separated. Unset, alerts are off |
| `COMPASS_SMTP_HOST`, `COMPASS_SMTP_PORT` | The SMTP server and port (default `465`; `587` uses STARTTLS) |
| `COMPASS_SMTP_USER`, `COMPASS_SMTP_PASS` | The SMTP username and password (secret) |
| `COMPASS_SMTP_FROM` | The sender, e.g. `Child Care Compass <noreply@yourdomain.com>` |
| `COMPASS_ALERT_TIME_ZONE` | Optional: the time zone alert times are given in (default `America/New_York`) |
| `COMPASS_ALERT_TEST_EMAIL` | Optional: where `POST /api/ops/test-alert` (header `x-compass-ops-key`, needs `COMPASS_OPS_KEY`) sends one sample alert marked TEST, to check the email settings. It never goes to the real recipients |

Serverless notes:

- **Real-time sync**: Vercel functions can’t hold WebSocket connections, so the client automatically falls back from Socket.IO to 15-second polling. The self-hosted server (`npm start`) keeps full WebSocket sync.
- **Storage**: see [Database](#database). Without the Supabase variables the API runs on in-memory demo data that resets whenever the instance recycles.

## CACFP (food program)

The CACFP tab prepares Child and Adult Care Food Program records and claim estimates for ordinary child care centers. It doesn't certify compliance or file official claims: those still go to the state agency or sponsor (in Ohio, through CRRS).

- **Site date:** every center has a time zone (`center.timeZone`, America/New_York when unset). "Today" and every meal service date follow the site's zone on the server and in the app, so 9 p.m. in Columbus is never tomorrow.
- **Meal roster:** teachers mark each child actually served, per classroom and approved meal service, at service time. Checking a child in never creates a meal. Adult meals are counted apart and never claimed. A canceled service needs a reason, and changes to an earlier day (or to a month whose claim is certified) need one too.
- **Rules:** `packages/shared/src/cacfp.ts` keeps excluded meals on record but out of the claim: not marked present, duplicate, unapproved service, closed day, outside the agreement, no current CACFP enrollment form, canceled service, and over the daily limit (2 meals + 1 snack or 1 meal + 2 snacks). Directors can approve a documented exception for a missing attendance mark or a closed day.
- **Eligibility:** each child's enrollment form, free/reduced/paid category, determination and renewal date, child care subsidy (Title XX), and a linked file. Directors only; teachers never receive these records. Without a current determination a child claims as paid.
- **Claims:** versioned USDA center rates (July 2025–June 2026 and July 2026–June 2027) by region, with the actual-category, claiming-percentage and blended-rate methods and the for-profit 25% test. A claim stays an internal draft until its month ends and a claim preparer certifies it; the certified calculation is saved and never changed. Submitted, approved, denied and paid each need a date and reference. A correction after submission starts a new revision and keeps the earlier one and its outcome.
- **Also:** menus (planned vs. actually served, meal pattern check), a food program ledger kept apart from tuition, renewals and training with an Ohio starter list, reports, a printable audit packet, and an append-only change history (`cacfpAudit`).

All CACFP records are collections in the existing record store, so no database migration is needed. The older center-wide meal totals stay on record, read-only.

## Database

Center data persists in Supabase (PostgreSQL) when `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` and `COMPASS_DB_KEY` are set; leave all three unset for in-memory demo data. `GET /api/health` reports which one is active (`"storage": "supabase"` or `"memory"`).

1. Create a Supabase project and run `supabase/migrations/*.sql` (SQL editor or `supabase db push`).
2. Generate a storage key (`openssl rand -base64 36`), and store only its hash:
   `update compass.state set key_hash = extensions.digest('<the key>', 'sha256');`
3. Set `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` and `COMPASS_DB_KEY` (the key itself) on the API — on Vercel, for the Production environment only, so preview builds never write to live data.

Every center keeps its own records: each row in `compass.records` belongs to one center (`center_id`), each center has its own revision in `compass.centers`, and the API loads and saves only the center of the person making the request, so one center can never read another's. Before every request the API loads what changed in that center, and it saves what the request changed before answering (a failed save answers `503` and nothing is half-written). The tables sit in a schema the Supabase Data API does not expose, behind RLS with no policies, so the publishable key alone reaches nothing: the API calls `SECURITY DEFINER` functions that refuse any caller without the storage key. Supabase’s security advisor lists those functions as callable without sign-in; that is expected, since the storage key is the gate.

The demo center (and the `demo123` demo logins) only exists when `COMPASS_DEMO_LOGIN=1`; without Supabase the API always runs the in-memory demo.

## Accounts and sign-in

Real centers sign in with an email and password through Supabase Auth. The API talks to Supabase Auth itself (the browser never holds a Supabase key), checks the password, finds the person's center in `compass.members`, and issues its own session token.

- **Opening a center**: anyone can set up a center from the sign-in page (turn this off with `COMPASS_OPEN_SIGNUP=0`). The director gets an email to choose a password and signs in to an empty center.
- **Staff**: adding a team member emails them an invite. **Parents**: a guardian email on a new child, an enrolled family's guardians, or *Invite a parent* on a child's profile all send an invite, and the parent sees only their own children and invoices. *Resend invite* sends a fresh one.
- **Forgot password**: emails a reset link. Invite and reset links land on the app's own *Choose your password* screen.

Setup:

1. Run the migrations (above), and keep `JWT_SECRET` set to a long random value; real sign-in stays off while the demo secret is in use.
2. Set `SUPABASE_SERVICE_ROLE_KEY` on the API (Supabase → Project Settings → API keys → a secret key). It is used only on the server, to send invites.
3. In Supabase → Authentication → URL Configuration, set the Site URL to the app's address and add `https://<your app>/**` to the redirect URLs. Optionally set `APP_URL` on the API to the same address (on Vercel it defaults to the production domain).
4. In Supabase → Authentication → Emails, set up custom SMTP. Supabase's built-in email only reaches members of your Supabase team and is heavily rate-limited.
5. Turn off *Allow new users to sign up* in Supabase → Authentication → Sign In / Providers. Invites keep working; nobody can create a Supabase account around the app.

One email can belong to one center at a time.

## Center files

Every portal has a **Files** tab.

- **Directors** upload forms, policies, newsletters and records, and choose who can see each one: directors only, all staff, one classroom (its teachers and families), one family, or everyone at the center. They can rename, reshare or remove any file.
- **Teachers** download what is shared with staff, their classrooms and their families, and upload their own files for directors, staff, their classroom or one of its families. They can change or remove only what they uploaded.
- **Parents** download what is shared with everyone, their child's classroom or their family.

A file nobody can see reads as missing, and each center sees only its own files. Older files with no sharing choice count as staff files.

Storage:

- **Without file storage** (the default), files up to 3 MB are kept with the center's records.
- **With file storage**, files up to 25 MB go to a private Supabase Storage bucket. The browser uploads straight to the bucket through a one-time link and downloads through a five-minute link, so large files never pass through the API. To turn it on:
  1. Run `supabase/migrations/20261217090000_center_files_bucket.sql`. It creates the private `center-files` bucket with no storage policies, so only the API's service key reaches it.
  2. Set `COMPASS_FILES_BUCKET=center-files` on the API (it also needs `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`), and redeploy.

  Files saved before that keep downloading as they are.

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
