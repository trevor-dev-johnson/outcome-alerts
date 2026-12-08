# Phase 2F local engineering review

Date: 2026-12-07

Branch: `codex/phase2a-containment`

Starting checkpoint: `84f39f7f8faf1648b3954ff950595dceed6a1eab`

Production source ancestor: `f8cf2b7ff16c2fc40fbffffb9a3a79207a08fe05`

## Result

Phase 2F is implemented and locally verified. This is a local release candidate for independent adversarial QA, not production authorization. Nothing was pushed, deployed, migrated on a hosted database, changed in production, purchased, or sent to a real Telegram user. Alert and Radar delivery remain fail-closed and suspended.

The worker now has one database-backed, expiring owner lease. It cannot start any stream, history, alert, Radar, or Telegram polling surface unless schema compatibility and lease acquisition succeed. Lease renewal is bounded and timed out. Lease loss stops intake, drains delivery work, and exits nonzero for an orchestrator restart. A shutdown that exceeds its drain deadline deliberately leaves the lease in place to expire instead of releasing it while old work might still run.

Delivery is also fenced at the database boundary. Alert claim/completion and all Radar claim/begin/finish transitions require the current lease holder while holding the lease row lock. Service-role access to their Phase 2D/2E predecessors is revoked, so a legacy worker cannot bypass the new owner fence after the Phase 2F migration. This is independent of `ALERT_DELIVERY_MODE`, which still defaults to `suspended` for missing, empty, malformed, differently cased, or whitespace-padded values.

## Operational behavior

### Startup, restart, overlap, and shutdown

- Schema compatibility now includes the Phase 2F lease contract version. Incompatible or unreachable schema prevents worker startup.
- The lease TTL is 60 seconds, renewed every 20 seconds. Each lease request has a 5-second abort bound and the existing maximum four-attempt exponential retry policy.
- A second worker cannot acquire or renew while the current lease is valid. It starts no bot, stream, alert sync, history, or Radar work.
- Alert sync, history, Radar, and lease renewal coalesce by operation name. Slow intervals cannot accumulate overlapping copies of the same job.
- Telegram polling ending unexpectedly triggers a nonzero, drained shutdown so Railway can restart the process.
- SIGINT and SIGTERM are idempotent. Intake stops first, then alerts, Radar, WebSocket work, bot polling, and tracked operations drain for at most 20 seconds.
- A clean drain releases the holder-specific lease. A deadline exit does not; the remaining TTL prevents a replacement from overlapping the old process.
- A recovered worker receives a new in-memory price continuity segment. Existing Phase 2B/2C rules seed new baselines and cannot manufacture movement or threshold crossings.

### Retries, reconnects, concurrency, and memory

- Supabase retries remain capped at four attempts with exponential delays of 250, 500, and 1,000 ms (subject to the existing 2,000 ms ceiling). Non-transient errors are not retried.
- Hyperliquid reconnect delay remains exponential with jitter, capped at 30.5 seconds. Heartbeats remain every 50 seconds.
- WebSocket quote work is serialized per subscribed coin. At most one quote is processing and one newest quote is waiting per coin; older waiting quotes are replaced. Unsubscribed coins are ignored. This removes an unbounded promise/backlog path without synthesizing prices.
- Radar remains capped at 900 markets, 1,000 subscriptions, two concurrent history reads, 100 candidates per cycle, a 20-second cycle budget, and an 8-second Telegram send timeout. Telegram sends are never automatically retried after an ambiguous outcome.
- Invalid alert-sync intervals now fall back to 30 seconds. The accepted range is 5 seconds through 5 minutes, preventing malformed configuration from creating a hot loop.
- Qualified history retains 48 hours and is pruned at most hourly. Legacy-unverified history remains preserved and cannot satisfy qualified reads.

### Suspension and Telegram commands

While delivery is suspended, runtime tests verify no alert refresh, threshold evaluation, baseline mutation, delivery claim, Telegram alert send, completion RPC, Radar cycle, or alert status mutation. The bot still starts under the singleton lease, so `/start` connection-token replies remain available. Connection replies use the separate one-time binding RPC and do not evaluate prices or deliver alerts.

Restart, malformed configuration, lease loss, an extra replica, and revoked legacy RPCs all fail closed. In-flight alert sends remain covered by the existing durable claim/idempotency rules. If a send succeeds but lease-fenced completion cannot be proven, the unresolved claim remains suppressive rather than being retried.

## Privacy-safe operational reporting

`worker_health` remains a structured private runtime log, not a public endpoint. It reports only:

- validated source commit;
- delivery mode and explicit `deliverySuspended` state;
- schema/database compatibility;
- worker lease state;
- upstream availability;
- last raw and qualified observation timestamps and fresh/stale/unavailable ages;
- aggregate qualified/rejected observation counts;
- aggregate identity-conflict, continuity-reset, operation-failure, and delivery-attempt counts; and
- process health state.

It contains no user, alert, chat, market, claim, holder-token, notification-content, credential, or URL value. Worker error logs now use a small code/message allowlist and redact URLs, tokens, email-like values, and structured records. Existing alert IDs, Telegram user IDs, market IDs, prices, and bot usernames were removed from delivery/error logs.

Health is degraded if the commit is unknown, schema is not compatible, the lease is not active, the upstream disconnects, or an identity conflict/lost lease is recorded. Freshness remains explicit rather than being inferred from process liveness.

## Database migration and recovery evidence

The complete migration chain was executed from a clean disposable local Supabase database, ending with:

1. `20261206000000_unified_price_quality.sql`
2. `20261206010000_snapshot_freshness_contract.sql`
3. `20261207000000_market_identity_integrity.sql`
4. `20261207010000_historical_data_integrity.sql`
5. `20261207020000_operational_worker_lease.sql`

The final rehearsal used Docker Desktop 4.101.0, Docker Engine 29.10.1, Supabase CLI 3.5.0, and Supabase PostgreSQL 17.12.0.006. The local ledger contained all 13 repository migrations in order through `20261207020000`.

Executed database assertions verified:

- anonymous/authenticated roles cannot read the lease table or call delivery fences;
- service role can call only the new alert/Radar fence RPCs;
- all five superseded alert/Radar delivery RPCs are revoked from service role;
- holder A acquires, holder B cannot acquire or renew, a stale holder cannot claim, holder-specific release works, and B can acquire only after release/expiry;
- a malformed one-second TTL raises and leaves zero lease rows, demonstrating transactional failure recovery;
- migrations preserve a pre-existing alert and Telegram-connected profile;
- concurrent Radar claims and send gates allow one winner;
- replay, pause/claim, retention/send, generation, cooldown, removal, rate-cap, and missing-endpoint races fail closed; and
- 5m, 1h, and 24h Radar movement uses qualified identity/continuity observations.

The updated `scripts/test-radar-db.mjs` passed its complete network-isolated matrix and removed its disposable container. `scripts/test-movers-snapshot-db.mjs` also passed. The five credentialed `security/user-isolation.integration.test.ts` cases passed against disposable local Auth/PostgREST and a local Next server: account switching, magic-link replacement, SSR cookie isolation, cross-user alert isolation, and Radar ownership/generation fencing. Temporary users were deleted by the test cleanup.

No production URL or credential was used. Disposable Supabase containers/volumes and generated `.temp`/`.branches` state were removed. Docker Desktop was shut down. Its Windows service is stopped, but launching the installed application changed the administrator-owned startup type from the initially observed `Disabled` to `Manual`; this shell could not restore it (`Access is denied`). See the remaining local-machine cleanup item below.

## Synthetic history benchmarks

The disposable Supabase database was loaded with 144,250 qualified rows: 250 canonical markets, 577 five-minute buckets each, covering 48 hours. Rows carried source, ingestion, continuity, provenance, quality, and BBO fields and the table was analyzed before measurement.

`EXPLAIN (ANALYZE, BUFFERS)` results on the local engine:

| Operation | Scope | Execution time | Plan evidence |
| --- | ---: | ---: | --- |
| Closest 5m observations | 100 identities | 3.868 ms | bounded function, 100 rows |
| Closest 1h observations | 100 identities | 3.818 ms | bounded function, 100 rows |
| Closest 24h observations | 100 identities | 3.985 ms | bounded function, 100 rows |
| 24h series | one identity, 288 rows | 0.361 ms | bitmap index scan on identity primary key; 35 shared buffers |
| Retention prune | 250 expired of 144,250 | 1.358 ms | bitmap index scan on `market_probability_observations_time`; 752 shared buffers |

The initial benchmark query spent about 40 ms constructing its 100-identity input by scanning the synthetic table; replacing that setup with deterministic identity generation isolated the history RPC at approximately 3.8–4.0 ms. The pruning measurement uses a stable cutoff, matching the worker's parameterized timestamp; a volatile `clock_timestamp()` exploratory plan chose a 21.6 ms sequential scan and is not the production query shape.

These measurements are local evidence, not a production latency guarantee. They are proportionate to the current two-user product and materially larger than its expected qualified-history footprint.

## Verification results

- Vitest: 80 files passed, 2 skipped; 556 tests passed, 6 skipped.
- Credentialed disposable Supabase isolation: 5 of 5 passed separately.
- Disposable Radar database matrix: passed.
- Disposable Movers database matrix: passed.
- TypeScript: passed (`tsc --noEmit`).
- ESLint: passed with zero warnings.
- Next.js 16.3.5 production build: passed.
- `git diff --check`: passed; Git emitted only line-ending conversion advisories.

The six normal-suite skips are intentional and accounted for:

- Five isolation cases are gated to prevent accidental hosted writes. They were explicitly enabled against localhost and all passed.
- One deterministic Movers HTML fixture writer requires `MOVERS_FIXTURE_OUTPUT`; it generates review artifacts and is not a reliability assertion.

## Files changed and rationale

- `worker/lease.ts` and tests: bounded Supabase lease acquisition, renewal, release, timeout, and holder identity.
- `worker/runtime.ts` and tests: lease-gated startup, coalesced operations, lease-loss/bot-loss restart behavior, safe drain/release ordering, and deadline fencing.
- `worker/hyperliquid.ts` and tests: bounded per-coin latest-quote queue, reconnect/availability reporting, and privacy-safe errors.
- `worker/health.ts`, `worker/logging.ts`, and tests: privacy-safe operational health/freshness/counters and error redaction.
- `worker/config.ts` and tests: bounded alert synchronization configuration while preserving exact fail-closed delivery mode semantics.
- `worker/alerts.ts`, `worker/radar.ts`, `worker/index.ts`, and tests: lease-fenced delivery RPCs and singleton wiring.
- `worker/schema.ts` and tests: Phase 2F contract-version compatibility probe.
- `worker/telegram.ts`: privacy-safe connection/bot errors; connection-command behavior remains independent of alert delivery.
- `supabase/migrations/20261207020000_operational_worker_lease.sql` and test: singleton lease, delivery fencing, permissions, and legacy RPC revocation.
- `security/user-isolation.integration.test.ts`: current identity/continuity fixtures plus lease-fenced Radar transitions.
- `scripts/test-radar-db.mjs`: current canonical identity, qualified history, and lease-fenced disposable database matrix.

No product feature, UI surface, Tide design, authentication boundary, pricing rule, identity rule, or synthetic fallback was added.

## Preservation checks

- Phase 2A missing/malformed delivery mode remains suspended; Telegram alert delivery is not activated.
- Phase 2B Hyperliquid BBO qualification remains the only qualified price source.
- Phase 2C freshness, cache isolation, and recovery-baseline behavior remain in force.
- Phase 2D canonical identity remains required for alerts, Radar, snapshots, and qualified history.
- Phase 2E source/ingestion/bucket/continuity semantics and legacy-unverified isolation remain intact.
- Existing alert configurations and records are not migrated, re-owned, deleted, or status-changed.
- `f8cf2b7ff16c2fc40fbffffb9a3a79207a08fe05` remains an ancestor.
- `origin/main..f8cf2b7ff16c2fc40fbffffb9a3a79207a08fe05` remains exactly 33 commits.

## Production reconciliation still required

Production authorization remains blocked until authorized read-only evidence records:

1. GitHub main SHA and comparison with this exact release candidate.
2. Vercel production deployment ID, source SHA, runtime, dependency/build output, and environment assignment without printing values.
3. Railway production deployment ID, source SHA, start command, Node runtime, region, replica count, restart policy, and privacy-safe health logs.
4. Supabase aggregate registered-user, active-alert, delivery-claim/status counts; migration ledger; effective columns, constraints, indexes, RLS/grants, and RPC signatures. Export aggregates only—no user IDs, emails, Telegram fields, claim IDs, notification content, or secrets.
5. Confirmation that production still contains only the expected genuine users plus QA accounts, without identifying them in the engineering artifact.

## Exact rollout sequence (requires separate approval)

1. Approve one immutable commit SHA for web, worker, and migrations. Rebuild both artifacts from that SHA; do not promote a floating branch.
2. Confirm Railway `ALERT_DELIVERY_MODE=suspended` and `RADAR_NOTIFICATIONS_ENABLED` is not `true`. Inspect variable names/status in the dashboard without exporting secret values.
3. Scale every legacy worker deployment to zero. Verify the dashboard shows zero running legacy replicas and no legacy worker health/start logs for at least five minutes. Do not apply migrations while a legacy worker is running.
4. Capture the read-only Supabase aggregates and ledger. Take the provider-supported database backup/restore point.
5. Apply the five Phase 2B–2F migrations in the order listed above. Stop on the first error. Confirm every ledger entry, refresh PostgREST schema visibility, and verify old delivery RPC privileges are false before starting a worker.
6. Deploy the web artifact from the approved SHA. Confirm Markets, Movers, Market Detail, Radar, Alerts, and Settings degrade to truthful collecting/unavailable/last-known states; no route may display an expired observation as current.
7. Deploy exactly one worker replica from the same SHA. Extra replicas should fail lease acquisition and restart, but exactly one avoids pointless churn.
8. Confirm health reports the approved SHA, `deliveryMode: suspended`, `deliverySuspended: true`, compatible schema/database, active lease, available upstream, zero delivery attempts, and fresh raw/qualified observation ages. Identity conflicts and operation failures must remain zero.
9. Observe for at least ten minutes: one lease holder only, heartbeat age under 30 seconds, zero legacy replicas, zero new delivery claims/completions/status changes, no Telegram alert sends, qualified snapshot age at most 60 seconds, and no duplicate identity/bucket history rows.
10. Verify Telegram connection-token replies with an authorized non-delivery test account only if separately approved; do not create a price crossing or send an alert.
11. Leave delivery suspended. Alert activation and any legacy-alert remediation require separate review and authorization.

## Measurable post-deployment acceptance criteria

- Deployed web and worker SHA exactly match the approved release commit.
- All five migration versions are present and effective schema/grants match the review.
- Zero legacy worker replicas; exactly one current lease holder; intended worker replica count exactly one.
- Delivery mode suspended, Radar delivery off, delivery-attempt counter zero, and no alert/Radar delivery table deltas during the observation window.
- Raw and qualified observation ages are each at most 60 seconds when the upstream is producing valid books; otherwise the affected surface says unavailable rather than extending freshness.
- No identity conflicts; no unbounded retry/reconnect loop; stable memory/CPU and no repeated worker-lease acquisition churn.
- Current snapshots contain only qualified canonical identities and valid source/ingestion/continuity timestamps.
- 5m movement becomes eligible only after a continuous appropriately timed baseline; 1h and 24h remain collecting until their real windows exist.
- Market Detail charts require at least two adjacent qualified buckets and never interpolate a gap.
- Existing legacy alerts remain intact but cannot deliver because they lack a verified canonical identity and delivery is suspended.

## Expected user-facing limitations after rollout

- Current prices may be temporarily unavailable until the worker has a fresh qualified two-sided book.
- 5m, 1h, and 24h movement/history must warm up after deployment or worker restart. A conservative restart can make 24h movement unavailable for roughly 24 hours.
- Market Detail charts remain unavailable across a missing five-minute bucket; no line is drawn through the gap.
- Legacy history remains stored as unverified and never satisfies qualified reads.
- Existing legacy alerts remain preserved but non-deliverable. They are not silently mapped to a new market identity.
- Delivery remains suspended even after all data surfaces recover.

## Rollback

1. Keep `ALERT_DELIVERY_MODE=suspended`; never use activation as a recovery step.
2. Scale all Phase 2F worker replicas to zero and verify no running/current worker before starting any rollback artifact.
3. Leave the additive Phase 2B–2F migrations and legacy classifications in place. Do not drop columns, indexes, lease rows, or RPCs as an application rollback.
4. Prefer retaining the Phase 2F web artifact because it has the strongest truthful unavailable states. If web rollback is required, use an approved Phase 2E web artifact only after compatibility verification.
5. For worker containment, use accepted Phase 2A commit `1426c5ab2c020785dea83fce22bc19fc1d68cf77` only with delivery suspended and Phase 2F workers at zero. Do not start Phase 2B–2E workers: the Phase 2F migration intentionally revokes their delivery RPCs.
6. If no compatible worker is healthy, run zero workers. The web must show unavailable/last-known states; this is safer than reviving a legacy worker.
7. Re-verify zero delivery attempts, zero legacy replicas, no claim/status deltas, and no real Telegram notifications. A rollback never authorizes alert activation.

## Remaining risks and blockers

- Railway, Vercel, GitHub-main, and production Supabase reconciliation remains unavailable from this local shell and is required before rollout authorization.
- No production-scale network/load or Railway restart-policy test was performed; local deterministic tests and database execution cannot prove provider behavior.
- The singleton lease makes database availability a worker availability dependency. On database failure the worker exits or degrades rather than delivering; Telegram connection replies are also unavailable until a compatible worker can reacquire.
- History restart semantics intentionally trade availability for truth: continuous 24h movement can require a full 24-hour warm-up.
- Legacy-unverified history is preserved indefinitely by current cleanup. A separate reviewed archival/deletion policy is needed only if that finite footprint becomes material.
- Local Docker Desktop is stopped, but its service startup type is `Manual` instead of the initially observed `Disabled`. Restoring it requires an elevated PowerShell prompt: `Set-Service -Name com.docker.service -StartupType Disabled`. This is a local-machine cleanup item, not a product release blocker.

Phase 2F stops here for independent adversarial QA.
