# Phase 2E local engineering review

Date: 2026-12-07

Branch: `codex/phase2a-containment`

Starting checkpoint: `9c5ebbc868bce1bb36c85c371645377c5530b234`

Production source ancestor: `f8cf2b7ff16c2fc40fbffffb9a3a79207a08fe05`

## Result

Phase 2E is implemented and locally verified. Nothing was pushed, deployed, migrated, or changed in production. Alert delivery remains suspended. Phase 2B BBO qualification, Phase 2C freshness, Phase 2D canonical identity, existing security boundaries, and the Tide UI remain intact.

Trustworthy history now records four separate facts: canonical market identity, source observation time, ingestion time, and deterministic five-minute storage bucket. Every qualified row also carries a continuity-start timestamp. Markets, Movers, Market Detail, and Radar reject history that is malformed, delayed, duplicated, future-dated, associated with another identity, or separated from the current price by a continuity gap.

The original remediation-plan document remains unavailable as directed. This phase used `PHASE2B_REVIEW.md`, `PHASE2C_REVIEW.md`, and `PHASE2D_REVIEW.md` rather than reconstructing missing requirements.

## Historical integrity contract

### Observation and ingestion

- `observed_at` is the Hyperliquid source observation timestamp.
- `ingested_at` is when the worker accepted that qualified observation for persistence.
- `bucket_at` is the UTC floor of `observed_at` to a five-minute boundary.
- `continuity_started_at` is the first qualified source timestamp after worker startup, a feed gap, or canonical market replacement.
- A qualified observation must be ingested no earlier than its source timestamp and no more than 15 seconds later.
- A continuity boundary cannot be later than its observation.
- The canonical fingerprint must match the row's numeric market ID.

The recorder independently re-runs Phase 2B BBO qualification immediately before persistence. It rejects missing sides, inconsistent probability complements, stale or future timestamps, malformed continuity, duplicate market IDs/fingerprints/coins, closed markets, and price/provenance mismatches.

### Idempotency and ordering

The primary key remains `(market_identity_key, bucket_at)`. Inserts use duplicate-safe, first-write-wins upserts. A repeated cycle or restarted worker cannot rewrite an accepted bucket with a later, more convenient probability. Observations delayed more than the 15-second qualification window are rejected instead of being backfilled into prior history.

Worker startup creates a new continuity segment because pre-restart BBO continuity cannot be proven from five-minute storage. This is intentionally conservative: 5m, 1h, and 24h movement becomes available only after the respective window has accumulated within the new segment.

### Movement and charts

- 5m, 1h, and 24h Movers use the existing bounded target tolerances, but the baseline must have the same identity and exact continuity start as the current market.
- Duplicate candidate rows fail that market closed instead of selecting one opportunistically.
- Genuine equal probabilities produce `0` points and `flat`; missing or insufficient history produces no mover.
- Recovered data after a gap starts in `collecting` rather than comparing with an obsolete baseline.
- Market Detail requests only the current continuity segment. Rows must be ordered, in adjacent five-minute buckets, within the requested 24-hour window, and carry valid observation/ingestion times. A missing bucket yields the honest unavailable state; no probability is interpolated.
- Radar validates source time, ingestion delay, bucket, identity, continuity, current freshness, window tolerance, and threshold. Its database claim repeats the same identity/continuity checks before reserving an event.

Database and RPC failures continue to fail closed: current probabilities remain subject to the Phase 2C freshness bound, while Movers, charts, and Radar produce unavailable/collecting/no-delivery states rather than synthetic history.

## Canonical identity stability

Phase 2D fingerprints now hash parsed descriptor key/value maps in sorted key order rather than raw descriptor strings. Field ordering and surrounding whitespace therefore do not replace an otherwise identical identity. Semantic changes such as threshold, participants, settlement relationship, side mapping, venue, or quote token still change or invalidate the fingerprint.

Human-readable titles and other presentation fields are not added to historical join keys. Generic non-template outcome names remain part of identity because, without a separate authoritative semantic identifier, treating a changed name as cosmetic would be speculative.

## Retention and query efficiency

- Qualified history retention remains 48 hours, sufficient for the 24-hour window plus tolerance and operational margin.
- Cleanup runs at most hourly and deletes only expired `qualified` rows by source observation time.
- Legacy rows remain preserved and unverified; cleanup does not silently delete or promote them.
- The original descending `observed_at` index remains available for retention pruning.
- Phase 2E adds a partial covering index on `(market_identity_key, observed_at desc)` for qualified history, including bucket, ingestion time, continuity, and probability. This supports bounded history, Movers, and Radar reads without scanning legacy rows.
- Public RPCs remain capped at 300 identities per request, while application readers retain their existing total-market and concurrency bounds.

## Cumulative migration review

The chain was reviewed in order:

1. `20261206000000_unified_price_quality.sql` adds BBO provenance/quality and excludes legacy rows from qualified reads.
2. `20261206010000_snapshot_freshness_contract.sql` makes incomplete, stale, future, or mixed current snapshots unavailable.
3. `20261207000000_market_identity_integrity.sql` isolates legacy history under `legacy:<market-id>`, changes the history key to canonical identity plus bucket, and introduces identity-aware reads and claims.
4. `20261207010000_historical_data_integrity.sql` adds ingestion/continuity facts, temporal constraints, continuity-aware reads, the identity/time index, and a self-contained identity-aware Radar claim that no longer delegates to the ambiguous raw-ID claim.

The Phase 2E migration is additive. Existing legacy observation timestamps are not guessed into new ingestion or continuity fields. Existing alerts and historical rows remain intact.

## Disposable migration rehearsal

A local rehearsal was attempted without contacting any hosted project:

- `supabase/config.toml` exists.
- Docker CLI is installed at `C:\Program Files\Docker\Docker\resources\bin\docker.exe`.
- Docker Desktop launch was attempted through the existing installation, including a hidden launch. It did not remain running.
- An unrestricted `docker version` check failed because `//./pipe/dockerDesktopLinuxEngine` does not exist; there is no local Docker daemon.
- Neither `supabase` nor `psql` is installed or available on `PATH`.
- `pnpm exec supabase --version` could not resolve a local executable and produced no result; it was terminated. No package was installed and no network or hosted database connection was used.

Therefore the cumulative SQL chain could not be executed. Static migration-contract tests pass, but an actual disposable Supabase/PostgreSQL rehearsal remains the principal deployment blocker.

## Deterministic regression coverage

New and revised tests cover:

- source, ingestion, bucket, and continuity timestamp separation;
- stale, delayed, future, malformed, and incorrectly associated observations;
- duplicate observations and identity/coin collisions;
- immutable repeated writes and worker restart behavior;
- feed gaps, worker restarts, and market replacement continuity resets;
- 5m, 1h, and 24h target timing;
- genuine zero movement versus missing/insufficient history;
- continuity-aware Market Detail series and missing-bucket rejection;
- identity/continuity-aware Movers fallback and Radar claims;
- qualified-only retention with legacy preservation;
- semantic fingerprint stability under descriptor reordering/whitespace; and
- the cumulative Phase 2B–2E migration contract and query index.

Verification results:

- Vitest: 77 files passed, 2 files skipped; 542 tests passed, 6 skipped.
- TypeScript: passed (`tsc --noEmit`).
- ESLint: passed with zero warnings.
- Next.js 16.3.5 production build: passed.
- `git diff --check`: passed; Git emitted only line-ending conversion advisories.

The six skips are unchanged:

- Five hosted/disposable Supabase user-isolation cases require explicit authorization, service-role access, database writes, two temporary users, and cleanup. They were not run because no disposable local Supabase is available and hosted mutations are prohibited.
- One opt-in Movers HTML fixture generator requires `MOVERS_FIXTURE_OUTPUT`; it is not a reliability assertion.

## Files changed and rationale

- `worker/price-pipeline.ts`, `lib/types.ts` and tests: expose and reset the qualified continuity segment.
- `worker/history.ts` and tests: requalify before persistence; persist source, ingestion, bucket, identity, and continuity; preserve first-write idempotency and legacy rows.
- `lib/movers.ts`, `lib/movers-data.ts` and tests: reject duplicates, delayed rows, identity mismatch, and cross-gap movement while retaining genuine zero movement.
- `lib/market-history-data.ts`, `app/markets/[id]/page.tsx` and tests: read only the current continuous, adjacent-bucket series.
- `lib/radar.ts`, `worker/radar.ts` and tests: validate and retrieve identity/continuity-qualified observations.
- `lib/hyperliquid/client.ts`, `worker/schema.ts` and tests: require continuity in current snapshots and schema compatibility.
- `lib/market-identity.ts` and tests: canonicalize semantic descriptor ordering before fingerprinting.
- `supabase/migrations/20261207010000_historical_data_integrity.sql` and static tests: cumulative temporal, continuity, retention-query, and claim contract.

No styles, design tokens, layouts, authentication flows, Telegram connection-command behavior, or delivery activation logic changed.

## Preservation checks

- Phase 2A delivery remains fail-closed and suspended.
- Phase 2B BBO qualification remains authoritative and is re-applied before historical persistence.
- Phase 2C current-price freshness and cache isolation remain unchanged.
- Phase 2D canonical identity remains the only join key for qualified history.
- `f8cf2b7ff16c2fc40fbffffb9a3a79207a08fe05` remains an ancestor.
- `origin/main..f8cf2b7ff16c2fc40fbffffb9a3a79207a08fe05` still contains 33 commits.
- No push, deployment, hosted migration, production mutation, infrastructure purchase, notification, or alert activation occurred.

## Deployment prerequisites

Production deployment is not authorized. Before requesting it:

1. Restore or provide a disposable local Docker/PostgreSQL/Supabase environment and execute the complete Phase 2B–2E migration chain from a clean pre-2B schema.
2. Rehearse legacy rows, duplicate IDs, same-ID replacement, repeated buckets, future/delayed observations, missing buckets, retention cleanup, current snapshot publication, all public history RPCs, and identity-aware Radar claims.
3. Capture `EXPLAIN (ANALYZE, BUFFERS)` for the 5m, 1h, 24h, series, and pruning queries with production-scale synthetic row counts. Verify use of the identity-qualified and observation-time indexes.
4. Complete the outstanding read-only Railway reconciliation and Supabase aggregate/migration-ledger/effective-schema reconciliation.
5. Confirm `ALERT_DELIVERY_MODE=suspended`, stop all legacy worker replicas, and verify zero legacy replicas before applying migrations.
6. Apply Phase 2B, 2C, 2D, and 2E migrations in order. Confirm ledger entries and PostgREST schema visibility.
7. Deploy web and worker from the same approved Phase 2E commit, with alert and Radar delivery suspended.
8. Verify source SHA, compatible schema health, intended replica count, zero delivery attempts, recent qualified source/ingestion timestamps, canonical identities, continuity starts, retention behavior, and truthful collecting/unavailable states.
9. Leave delivery suspended. Activation requires separate approval and enough uninterrupted history for each enabled movement window.

## Rollback

1. Confirm delivery remains suspended and stop all Phase 2E worker replicas.
2. Do not start a pre-identity or pre-containment worker against the migrated schema.
3. If an application rollback is required, use the accepted Phase 2A containment worker checkpoint `1426c5ab2c020785dea83fce22bc19fc1d68cf77`, still suspended, while retaining the newest safe web artifact where possible.
4. Leave all additive migrations and legacy classifications in place. Dropping identity, ingestion, or continuity columns is destructive and is not a rollback action.
5. Verify zero delivery attempts and zero legacy replicas. Never activate alerts during rollback.

## Remaining risks and blockers

- The Phase 2B–2E SQL chain has not run against PostgreSQL/Supabase because the local Docker engine and database tooling are unavailable.
- Query plans have static index support but cannot be measured until a disposable database is available.
- A worker restart conservatively resets continuity. This can make 24h Movers unavailable for 24 hours after a restart; retaining the prior segment without tick-level continuity evidence would be unsafe.
- Market Detail intentionally renders unavailable when its current continuity segment contains a missing five-minute bucket. It does not draw a line across missing data.
- Legacy history remains stored indefinitely by this worker. A separate reviewed archival/deletion policy would be required if its finite storage footprint becomes material.
- Railway and Supabase production reconciliation remains outstanding.
