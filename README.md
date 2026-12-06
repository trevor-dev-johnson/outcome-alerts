# oddsup

oddsup monitors Hyperliquid HIP-4 outcome markets and sends a one-time Telegram notification when an outcome probability crosses a user-defined threshold.

## Architecture

- **Next.js 16 / Vercel** — authenticated market browser, alert management, and Telegram connection UI
- **Supabase** — passwordless authentication, Postgres persistence, and per-user row-level security
- **Railway worker** — one shared Hyperliquid WebSocket, active-alert synchronization, crossing evaluation, and grammY bot polling
- **Hyperliquid** — `outcomeMeta` discovery and `activeAssetCtx` live midpoint subscriptions

The worker keeps one connection and deduplicates subscriptions by HIP-4 side coin. It refreshes active alerts every 15 seconds by default, automatically resubscribes after disconnects, and treats the first observation after a re-arm as a baseline rather than a trigger. Before sending Telegram, it atomically claims the alert in Postgres; completion retries reuse that claim so an ambiguous database response cannot cause a second notification.

## Local setup

1. Install dependencies with `pnpm install`.
2. Copy `.env.example` to `.env.local` and add your credentials.
3. Create a Supabase project and apply every migration in `supabase/migrations/` in timestamp order, either in the SQL editor or with the Supabase CLI.
4. In Supabase Auth, add `http://localhost:3000/auth/callback` and your production callback URL to the allowed redirect URLs.
5. Create a Telegram bot using BotFather and set `TELEGRAM_BOT_TOKEN` and `TELEGRAM_BOT_USERNAME`.
6. Run the web app with `pnpm dev`.
7. In a second process, run the worker with `pnpm worker`.

When Supabase variables are absent, the web app runs in a clearly marked preview mode with sample HIP-4 markets. Authentication, persistence, and Telegram linking require real credentials.

## Deploy

### Vercel

Deploy the repository as a Next.js project and configure:

- `NEXT_PUBLIC_SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`
- `NEXT_PUBLIC_APP_URL`
- `TELEGRAM_BOT_USERNAME`
- `INDEXNOW_KEY` (optional; server-only key used by the explicit IndexNow submission command)

`SUPABASE_SERVICE_ROLE_KEY` and `TELEGRAM_BOT_TOKEN` are not needed by the browser app. If configured for any server route, they must remain server-only.

### Railway worker

Create a second service from the same repository. `railway.json` starts `pnpm worker`. Configure:

- `NEXT_PUBLIC_SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY`
- `TELEGRAM_BOT_TOKEN`
- `HYPERLIQUID_WS_URL` (optional)
- `ALERT_SYNC_INTERVAL_MS` (optional)
- `ALERT_DELIVERY_MODE` — only the exact value `active` enables alert evaluation and delivery; missing, blank, or malformed values are `suspended`

The worker's database-backed generation claim retains delivery idempotency across replicas. A newly started active process seeds a current baseline before it can evaluate a crossing. During Phase 2A containment, market-history ingestion and Radar delivery remain disabled because observations do not yet carry a durable qualification/provenance status.

The worker also records one shared YES midpoint per active HIP-4 market in each
five-minute bucket for the public Movers page. Apply the market-history migration
before deploying a worker version that includes Movers. Observations are retained
for 48 hours and duplicate bucket writes are ignored.

## Commands

```bash
pnpm dev        # Next.js development server
pnpm worker     # Railway alert evaluator + Telegram bot
pnpm test       # pure threshold crossing tests
pnpm typecheck  # TypeScript
pnpm lint       # ESLint
pnpm build      # production build
pnpm indexnow   # explicitly submit sitemap-listed public URLs to IndexNow
```

`pnpm indexnow` submits only the public canonical URLs listed by `app/sitemap.ts`.
It skips safely when `INDEXNOW_KEY` is absent and never runs during page requests or builds.

## Crossing semantics

- Above: `previous < threshold && current >= threshold`
- Below: `previous > threshold && current <= threshold`

An alert becomes `triggered` after a successful Telegram send. Re-arming clears its prior baseline, so its next live price initializes observation state without firing immediately.

## Security notes

- RLS restricts profiles, alerts, and connection tokens to the authenticated owner.
- Raw Telegram connection tokens are never stored; only SHA-256 hashes are persisted.
- Tokens expire after ten minutes and are consumed atomically by a service-role-only database function.
- Alert delivery claims are service-role-only and are cleared when a user explicitly re-arms an alert.
- Telegram numeric user and chat IDs are the identity keys; usernames are display-only.
- Service-role and Telegram bot secrets are never exposed through `NEXT_PUBLIC_` variables.
