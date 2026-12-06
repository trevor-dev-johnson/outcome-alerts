# Phase 2C local engineering review

Date: 2026-12-06

Branch: `codex/phase2a-containment`

Starting checkpoint: `1742e9f4eeb144b42b0384155469beff5b43560c`

Production source ancestor: `f8cf2b7ff16c2fc40fbffffb9a3a79207a08fe05`

## Result

Phase 2C is implemented and locally verified. Nothing was pushed, deployed, migrated, or changed in production. Alert delivery remains suspended and activation still requires separate approval.

The public price surfaces now share one durable qualified snapshot rather than independent Hyperliquid result caches. Markets, Movers, Market Detail, and qualified history use the same observation timestamp. Expired or failed current reads preserve descriptive metadata but expose prices as unknown. Movers can label a bounded durable snapshot as last-known, but cannot represent it as current or combine it with a newer market snapshot. Detail history reads only qualified observations.

The separate “established Phase 2 remediation plan” requested for this phase was not present in this worktree or any reachable Git history. `PHASE1_REVIEW.md`, `PHASE2A_REVIEW.md`, and `PHASE2B_REVIEW.md` were available and used. The missing plan remains an evidence gap rather than an inferred document.

## Freshness contract

| Data | Maximum age | Behavior after expiry |
| --- | ---: | --- |
| BBO input at qualification | 15 seconds | Rejected as unqualified; cannot persist a qualified observation or evaluate an alert |
| Public current snapshot | 60 seconds | Prices are nulled and the source is `stale`; no movement is calculated |
| Movers durable last-known snapshot | 10 minutes | Explicitly `last-known`; after 10 minutes Movers is stale/unavailable with no rankings |
| Optional volume metadata | Cached 60 seconds per process | Price remains qualified; volume is `null`/Unavailable |
| Public database request | 2.5-second deadline | Surface fails closed to stale, unavailable, or unknown as appropriate |
| Optional Hyperliquid volume request | 1.5-second deadline | Price remains available; volume is unknown |

These are upper bounds, not freshness extensions. Source observation time is retained throughout the path. Batch publication time never refreshes the price age, and future timestamps fail closed.

## Architecture and changes

### Shared current-price path

- `lib/freshness.ts` centralizes BBO, current-price, and last-known time limits plus deterministic current/expired/future/invalid classification.
- `lib/hyperliquid/client.ts` removes the Next/Vercel `unstable_cache` price cache. It reads `read_qualified_market_snapshot`, independently re-runs the Phase 2B BBO qualification rules over stored bids/asks, verifies probability and spread equality, rejects incomplete/mixed/duplicate snapshots, and anchors `fetchedAt` to the oldest price observation.
- The only current-price coalescing is an instance-local one-second window plus an in-flight promise. Every caller rechecks source age. A serverless instance cannot extend the source timestamp, and a new instance reads the same Supabase snapshot contract.
- The Markets API is `no-store`; client polling also requests `no-store`. CDN/browser stale-while-revalidate can no longer present expired data as current.
- On a current-read failure, the last successful market metadata may remain visible, but YES/NO prices are set to `null` and quality is changed to `unverified`. A cold failure uses null-price preview rows. No synthetic probability is introduced.

### Movers and continuity

- `lib/markets-data.ts` passes its exact current snapshot into the 24-hour Movers calculation. This reduces the Markets presentation path from two current-snapshot reads to one.
- `lib/movers-data.ts` removes the 25-second result cache. Concurrent same-window calculations coalesce only while in flight; sequential requests re-read durable history.
- Live movements require an exact timestamp match between the market snapshot, Movers snapshot, and every mover observation. Mixed snapshots produce no movement.
- Last-known results come only from the shared durable fallback RPC and are bounded to 10 minutes. An in-memory result is never promoted to last-known.
- Recovery after a continuity gap remains governed by the Phase 2B worker baseline rule: the recovered observation seeds state but cannot manufacture an alert crossing. The same timestamp matching prevents recovered prices from being compared with obsolete presentation history.

### History and optional data

- `read_market_probability_series` exposes only `quality_status = 'qualified'` observations in a caller-bounded window. Market Detail validates market ID, order, uniqueness, range, probability, and sample bounds before rendering.
- A history timeout, partial/mixed result, or malformed row affects only the chart. It cannot invalidate the current qualified price.
- Hyperliquid volume is fetched independently, coalesced, cached for 60 seconds per process, and bounded by a 1.5-second timeout. Missing or malformed volume remains unknown and cannot invalidate a price.
- `worker/price-pipeline.ts` caches the metadata catalog for at most 60 seconds, coalesces concurrent refreshes, preserves the last valid catalog on refresh failure, and removes quotes for markets no longer in a successful catalog. Qualified prices for the existing catalog therefore survive a temporary optional-metadata refresh failure without inventing new metadata.

### Database contract

The local additive migration `20261206010000_snapshot_freshness_contract.sql`:

- makes the qualified snapshot readable only when every advertised market has a current qualified price;
- returns the advertised row count so callers independently reject partial PostgREST responses;
- anchors Movers fallback age to the oldest qualified price observation, not batch publication time; and
- adds a bounded, read-only qualified-history RPC.

The migration has not been applied anywhere. The accepted Phase 2B migration was not rewritten.

## Measured request and recovery behavior

- Markets presentation current-snapshot reads: 2 to 1 per request.
- Concurrent same-process current reads: N callers to 1 RPC during the one-second coalescing window.
- Sequential reads after the window: one fresh RPC each; there is no retained platform result cache.
- Concurrent same-window Movers reads: N callers to 1 calculation while in flight; subsequent requests re-read history.
- Worker metadata catalog: at most one upstream refresh per 60 seconds per worker process, with concurrent refreshes coalesced.
- Optional volume: at most one upstream read per 60 seconds per web process, independent of current-price reads.

Serverless processes do not share in-memory coalescing, so concurrent instances may still duplicate Supabase or optional-volume reads. This is a cost/efficiency limitation, not a consistency bypass: qualification and freshness are enforced again against the shared durable source on every instance. No paid cache or new infrastructure was introduced.

## Deterministic regression coverage

New and revised tests cover:

- missing, invalid, expired, and future timestamps;
- concurrent current-price and Movers requests;
- cache-window expiry and sequential refresh;
- upstream/database timeout and recovery;
- incomplete, mixed, duplicate, malformed, and manipulated snapshots;
- independent volume failure and partial volume responses;
- metadata refresh failure while retaining a previously valid catalog;
- exact timestamp continuity across Markets and Movers;
- stale snapshots exposing unknown prices rather than old current values;
- qualified-only bounded history and invalid history isolation;
- no direct Hyperliquid price fallback around Phase 2B qualification; and
- preservation of alert continuity-gap and idempotency protections in the full suite.

Verification results:

- Vitest: 74 files passed, 2 files skipped; 513 tests passed, 6 skipped.
- TypeScript: passed (`tsc --noEmit`).
- ESLint: passed with zero warnings.
- Next.js 16.3.5 production build: passed.
- `git diff --check`: passed; Git emitted only existing line-ending conversion advisories.

The six skips are unchanged and intentional:

- Five `security/user-isolation.integration.test.ts` cases require explicit `RUN_SUPABASE_ISOLATION_TESTS=1` or local equivalent, a service-role key, two temporary users, database writes, and cleanup. They were not run because this phase prohibits hosted mutations and no disposable local Supabase is available.
- One `scripts/render-movers-fixtures.test.ts` case runs only when `MOVERS_FIXTURE_OUTPUT` is provided and writes deterministic HTML fixtures. It is a manual visual artifact generator, not a reliability assertion.

## Preservation checks

- Phase 2A delivery configuration, worker suspension, delivery claims, completion calls, Telegram sends, and alert-state code were not changed.
- Telegram connection-command handling remains independent and permitted during suspension.
- Phase 2B `qualifyMarketPrice` remains the authority and is also re-applied at the public read boundary.
- Existing authentication, middleware, RLS-oriented tests, and security boundaries pass unchanged.
- No Tide styling or layout rules changed; the Market Detail page only receives qualified history data through its existing chart component.
- `f8cf2b7ff16c2fc40fbffffb9a3a79207a08fe05` remains an ancestor. `origin/main..f8cf2b7` still contains 33 commits, so all production-only commits remain reachable and reproducible.

## Deployment prerequisites and sequence

Production deployment is not authorized. Before requesting it:

1. Complete the outstanding read-only Railway reconciliation: active deployment ID/source commit, worker replica count, runtime/dependency versions, start command, and health-only logs.
2. Complete the outstanding read-only Supabase reconciliation: aggregate registered-user/active-alert/delivery counts, migration ledger, and effective RPC/table schema. Do not retrieve user identifiers or notification contents.
3. Rehearse both `20261206000000_unified_price_quality.sql` and `20261206010000_snapshot_freshness_contract.sql`, in order, against a disposable Postgres/Supabase environment. Exercise the RPCs with complete, partial, stale, future, and malformed fixtures. No local Postgres daemon was available for this review, so SQL execution remains unverified.
4. Confirm Railway `ALERT_DELIVERY_MODE=suspended` without displaying other variables. Alert activation is not part of this rollout.
5. Verify zero running legacy-worker replicas before starting the reviewed artifact. Keep the legacy worker stopped throughout migration and validation.
6. Apply the two reviewed migrations in order. Confirm both ledger entries and refresh PostgREST schema visibility before deploying web or worker callers.
7. Deploy web and worker from the same approved Phase 2C commit with delivery suspended. Verify the source SHA, schema compatibility, intended replica count, current raw and qualified observation timestamps, and zero delivery attempts.
8. Verify Markets, Movers, and Detail share the same qualified timestamp; stale data renders unknown; history contains only new qualified observations; optional-volume failure does not remove prices; and no legacy replica is running.
9. Leave delivery suspended. Resumption requires separate review and fresh-baseline verification.

## Rollback

Rollback must not activate alerts:

1. Confirm `ALERT_DELIVERY_MODE=suspended` before any artifact change.
2. Stop all Phase 2C worker replicas and verify zero running replicas.
3. If application rollback is required, deploy the accepted Phase 2A containment commit `1426c5ab2c020785dea83fce22bc19fc1d68cf77` for the worker. Do not deploy the pre-containment production artifact.
4. Leave both additive migrations in place. Removing them is unnecessary, destructive, and could break concurrent readers. The Phase 2A worker does not depend on alert activation or the new history path.
5. Keep the Phase 2C web artifact if possible because it fails to unknown. If it must be rolled back, use an approved artifact that does not bypass the qualified snapshot contract.
6. Re-verify suspended health, zero delivery attempts, and zero legacy replicas. Never switch delivery mode to active as a rollback step.

## Remaining risks and blockers

- Railway deployment/replica/log reconciliation, Supabase aggregate counts, migration ledger, and effective schema remain inaccessible from this shell and must be completed through authorized read-only access.
- The Phase 2C SQL migration is statically tested but has not been executed against PostgreSQL. This is the main technical blocker to deployment authorization.
- Instance-local coalescing cannot eliminate duplicate reads across separate serverless instances. A shared cache was deliberately not added because it would add infrastructure and another route around the durable freshness contract.
- A database outage makes current prices unavailable even if Hyperliquid is healthy. This is deliberate fail-closed behavior; descriptive last-known metadata remains, but no old probability is presented as current.
- The 60-second public-current bound permits one missed 30-second worker snapshot cycle but never changes the underlying observation time. Operational telemetry must confirm this bound is met before alert activation.
- Detail charts require at least two valid qualified samples. Newly migrated production history remains unavailable until qualified observations accumulate; legacy rows remain unverified.
- The separate Phase 2 remediation-plan document remains inaccessible.
- QA-02, QA-04, QA-05, and QA-07 remain outside Phase 2C. No Phase 2B or UI scope was expanded.
