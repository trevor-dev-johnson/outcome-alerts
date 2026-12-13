# Consolidated adversarial QA remediation review

Review date: 2026-12-13

Branch: `codex/phase2-qa-remediation`

Original release candidate: `628f42c9228dc3ed9d42b0d5d3c7a5a36343a41d`

Production source ancestor: `f8cf2b7ff16c2fc40fbffffb9a3a79207a08fe05`

## Verdict

**NO-GO for any production rollout, including a rollout with delivery suspended, until production reconciliation and a usable backup/restore path are independently verified.** The local remediation is complete enough for targeted independent verification, not production authorization.

**NO-GO for alert activation.** Activation additionally requires successful independent verification of this immutable commit, production contract and privilege checks, acknowledged subscription coverage for every deliverable alert, a suspended observation window, and explicit activation approval.

No P0 finding remains in the reviewed local implementation. The remaining release blockers are external or explicitly unverified; they are not represented as passing evidence.

## Scope and evidence rules

This review consolidates every unique issue raised by the first adversarial QA report and the second independent adversarial QA report. A finding is marked resolved only where both an implementation path and execution evidence exist. Existing Phase 2B-2F evidence was reused only where the implementation remained applicable. No hosted system, production credential, real Telegram destination, deployment, purchase, or production database was touched.

Hyperliquid's authoritative documentation currently states an aggregate limit of 1,000 subscriptions across at most 10 WebSocket connections; opening more sockets does not increase the aggregate allowance. Successful subscription acknowledgements use `subscriptionResponse`. Sources: [rate limits](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/rate-limits-and-user-limits) and [WebSocket subscriptions](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/websocket/subscriptions).

## Finding-by-finding resolution matrix

| ID | Severity | Finding from the two audits | Disposition | Implementation evidence | Verification evidence |
| --- | --- | --- | --- | --- | --- |
| CQA-01 | P1 | Older source timestamps could overwrite quote/cache/continuity state and manufacture alert crossings or history movement. Equal-timestamp conflicts were ambiguous. | Resolved locally | `worker/price-pipeline.ts:120-146` rejects older observations before state mutation, ignores exact duplicates, and drops conflicting equal-timestamp state while resetting continuity. | `worker/price-pipeline.test.ts:156` reproduces 0, 2, 1, 3 seconds; only 0, 2, 3 reach history/crossing state. `worker/price-pipeline.test.ts:195` covers duplicate and conflicting equal timestamps. Full suite passed. |
| CQA-02 | P1 | Lease fencing covered delivery but not all baseline, history, snapshot, retention, Radar cleanup, or Telegram-token mutations. Expired holders could mutate after replacement. | Resolved locally | All worker mutations use holder-bound RPCs: `worker/alerts.ts:158-184,230-242`, `worker/history.ts:68-86`, `worker/radar.ts:150-170`, `worker/telegram.ts:58-69`; functions are defined in `20261208000000_consolidated_qa_remediation.sql:35-180`. | Disposable PostgreSQL matrix rejected the expired holder across alert baseline, history, snapshot/retention, Radar retention, delivery completion, and Telegram token consumption. Replacement acquisition waited 1,659.3 ms for a delayed fenced transaction and then wrote safely. |
| CQA-03 | P1 | Obsolete alert/Radar mutation RPCs, especially `complete_alert_delivery(uuid,uuid)`, and service-role table writes could bypass the lease. | Resolved locally | Explicit RPC revocations at migration lines 243-255; direct insert/update/delete/truncate revocations at lines 257-262; effective contract catalog checks at lines 264-318. | Actual `pg_proc`, `has_function_privilege` and `has_table_privilege` catalog queries reported every inventoried legacy overload non-executable. Direct service writes were rejected, including against populated legacy delivery claims. |
| CQA-04 | P1 | Column-only schema checks could accept an incompatible database or forged contract. | Resolved locally | `worker/schema.ts:22-39` requires the database contract RPC and exact contract version; migration lines 264-318 verify required signatures, effective execution grants, reader grants, legacy revocations, and direct-write denial. Startup fails closed in `worker/index.ts:24-32`. | Contract tests in `worker/schema.test.ts`; disposable full-chain matrix exercised the real function and ACL catalog. Missing/mismatched contract cases fail closed. |
| CQA-05 | P1 | The worker could exceed Hyperliquid's aggregate subscription limit; per-socket accounting and extra sockets were unsafe assumptions. | Resolved with an explicit capacity limitation | `worker/hyperliquid.ts:13-15,65-100` enforces one aggregate 1,000-subscription ceiling. Lines 175-218 track requested, selected, acknowledged, rejected, pending, and disconnected subscriptions. | `worker/hyperliquid.test.ts:187` covers 900 markets/1,800 requested coins: 1,000 selected, 800 rejected and truthful 500-market coverage. Explicit rejection/pending states are covered at line 216. |
| CQA-06 | P2 | Markets outside subscription capacity disappeared or appeared priced; monitoring coverage was misleading. | Resolved locally | The price pipeline retains a bounded 900-market catalog and publishes unavailable rows for unacknowledged coins (`worker/price-pipeline.ts:13,98-117,164-202`). The public client reads the complete durable snapshot (`lib/hyperliquid/client.ts:75-110`). Health reports catalog/monitored/unmonitored counts (`worker/health.ts:95-110,139`). | `worker/price-pipeline.test.ts:208`, `worker/hyperliquid.test.ts:187`, `worker/health.test.ts:87`, and the 900-row database snapshot matrix passed. The current deterministic ceiling is 500 monitored markets when both outcome coins are requested for all 900. |
| CQA-07 | P1 | Health could recover on upstream reconnection while durable snapshot publication remained broken. | Resolved locally | Durable publication state and consecutive failures are independent in `worker/health.ts:28-30,81-91,133-137,168-172`; runtime records success only after the database publication returns (`worker/runtime.ts:132-142`). | `worker/health.test.ts:70` and `worker/runtime.test.ts:219` prove reconnection alone cannot recover health and a successful durable publication is required. |
| CQA-08 | P1 | Rollback assumed the Phase 2A worker was schema-compatible and could restore availability, risking unsafe delivery. | Resolved procedurally | Updated rollback below defaults to zero workers. No earlier artifact is treated as compatible without separate proof. | Document inspection; no rollback artifact was started. This is deliberately a fail-closed operating rule, not a local runtime claim. |
| CQA-09 | P2 | Harmless display metadata changes changed the canonical fingerprint and could orphan alerts/history or create same-ID replacements. | Resolved locally | `lib/market-identity.ts:48-77` limits fingerprint inputs to semantic identity fields while preserving sport/league/participant/time/line terms that change meaning. | `lib/market-identity.test.ts:68-76` proves display-only metadata changes are stable. Existing recurring-ID, ambiguity, YES/NO, settlement and duplicate-title tests remain green. |
| CQA-10 | P1 | Legacy alerts could be presented as current, joined to a same-ID replacement, or re-enabled without canonical identity. | Resolved locally | `components/alert-list.tsx:54-101` labels legacy alerts, does not join them to current market context, and exposes delete only. Activation/rearm require identity and both coins in `app/(app)/alerts/actions.ts:65-74,105-114`. | `components/alert-list.test.ts:89`, `worker/alerts.test.ts:249`, and alert action tests passed. Populated legacy alert records were preserved by all migrations. |
| CQA-11 | P1 | Ambiguous Telegram outcomes could be retried or reported as success, producing duplicates. | Resolved locally within provider limits | Telegram transport failures classify as ambiguous (`worker/telegram.ts:24-30`). Alert and Radar claims record the ambiguous state and do not automatically replay after an external send. | `worker/alerts.test.ts:455`, `worker/radar.test.ts:84`, and `worker/telegram.test.ts:78` passed. A true network timeout cannot prove whether Telegram accepted the send; the safe behavior is no automatic retry. |
| CQA-12 | P1 | Suspension/configuration bypasses or legacy delivery paths could send despite a suspended rollout. | Resolved locally | Delivery defaults to suspended unless the exact value `active` is supplied (`worker/config.ts:16-18`). Schema incompatibility forces suspension and startup failure; alert/Radar send gates remain disabled in `worker/index.ts:25-43`. Legacy RPCs and direct writes are revoked by CQA-03. | Configuration and alert containment regressions passed; database ACL matrix proved legacy mutation paths unavailable. No real notification was sent. |
| CQA-13 | P2 | Invalid or partial BBO books, companion-book failures, and fallback values could yield synthetic/misleading probabilities. | Resolved locally | `worker/price-pipeline.ts:119-202` accepts only acknowledged, temporally ordered qualified quotes and emits null/unavailable rows otherwise. Existing shared BBO qualification remains the sole probability path. | Price-pipeline and client suites cover invalid books, one valid outcome side, stale/unacknowledged data, unavailable catalog rows, and no synthetic fallback. Full regression passed. |
| CQA-14 | P2 | Historical duplicates, out-of-order ingestion, restart gaps, false zero movement, and unbounded retention could corrupt Movers/history. | Resolved locally, capacity caveat CQA-20 | Older quotes never reach history (CQA-01); holder-fenced insert/prune functions validate source/ingestion/continuity and preserve unique buckets (`worker/history.ts:117-269`, migration lines 35-61 and 151-160). | History unit tests, migration integrity tests, out-of-order pipeline regression, both disposable database matrices, and expired-holder races passed. Existing 250-market/48-hour query benchmark remains applicable. |
| CQA-15 | P2 | Populated databases, partial migration failure, or legacy records could fail despite empty-database tests. | Resolved locally | Migration is additive and preserves legacy rows while making unverified snapshot probabilities nullable. | All 14 migrations ran against populated fixtures; existing user/profile/alert rows survived. A forced failure inside a migration transaction rolled back cleanly, followed by successful recovery and the full contract check. |
| CQA-16 | P2 | Privacy-sensitive health/logging or unbounded source identity could leak data or obscure deployment identity. | Resolved locally | Health exposes aggregate states and requires a full 40-character source commit; existing privacy-safe error shaping remains in the worker. | `worker/health.test.ts:60-67` and `worker/logging.test.ts` passed; no IDs, Telegram content, secrets, or notification text were captured in the database evidence. |
| CQA-17 | P2 | The production source chain might omit the 33 production-only commits. | Resolved for local ancestry only | This remediation is a descendant of both the source ancestor and original RC. | `origin/main..f8cf2b7` = 33 commits; `origin/main..HEAD` before this checkpoint = 39; `origin/main`, `f8cf2b7`, and `628f42c` are all ancestors. `git fsck --no-dangling` passed. Production deployment identity remains unverified under CQA-19. |
| CQA-18 | P2 | Shutdown/reconnect/split-brain behavior could overlap work or continue writes after lease loss. | Resolved locally for deterministic/database races | Runtime coalescing, shutdown deadlines and lease-loss exit behavior remain; subscription state resets on disconnect and is re-acknowledged on reconnect. All mutation functions fence at transaction time. | Runtime/lease/reconnect tests passed; expired-holder and delayed-transaction database races passed. Provider restart policy and production network behavior remain unverified. |
| CQA-19 | P1 | Production Git/Vercel/Railway/Supabase identity, migration ledger, effective privileges, backup availability, and restoration are unverified. | **Unresolved production blocker** | None claimed. Local contract tooling is ready to run against an authorized environment without exposing row data. | No production access or mutation was permitted. A backup's existence is insufficient: a supported restore path must be verified before rollout. |
| CQA-20 | P2 | Storage/query evidence at the 900-market, 48-hour ceiling could be overstated. | **Partially verified; full-footprint storage unverified** | Database functions cap snapshots/history batches at 900 and use bounded indexed reads. | A single run containing one 900-row current snapshot plus one 900-row history bucket measured 1,155,072 total bytes across the three involved relations. This is neither a snapshot-only size nor a full 48-hour footprint. The prior 48-hour benchmark used 250 markets/144,250 history rows; a 900-market 48-hour five-minute footprint is 519,300 history rows plus current snapshot data and was not storage-measured. |

## Migration and effective-privilege evidence

The disposable worker-contract matrix executed the complete 14-migration chain against PostgreSQL with populated legacy fixtures. It verified:

- preservation of the existing auth user, profile and legacy alert;
- transactional rollback after a forced migration failure and clean reapplication;
- the exact required RPC signatures and contract version;
- effective `service_role` execution only on the holder-fenced worker RPCs;
- effective `anon`/`authenticated` access only on the intended read RPC;
- non-execution for every inventoried legacy alert/Radar overload, including both `complete_alert_delivery` overloads;
- denial of direct service-role insert/update/delete/truncate mutations on worker-owned tables and profile Telegram fields; and
- expired-holder rejection with populated claims, plus replacement-holder serialization behind a delayed transaction.

The disposable Radar and Movers matrices also passed. Local Supabase then executed the chain through a full reset, and all five credentialed account-isolation cases passed against local Auth/PostgREST.

## Verification summary

| Gate | Result |
| --- | --- |
| Complete migration chain | PASS — 14 migrations |
| Populated legacy preservation | PASS |
| Forced partial-failure rollback/recovery | PASS |
| Effective PostgreSQL ACL/RPC inventory | PASS |
| Expired/replacement holder race matrix | PASS |
| Credentialed isolation | PASS — 5/5 |
| Radar disposable matrix | PASS |
| Movers disposable matrix | PASS |
| Full Vitest regression | PASS — 81 files passed, 2 skipped; 572 tests passed, 6 intentional skips |
| ESLint | PASS — zero findings |
| TypeScript | PASS — `tsc --noEmit` |
| Configured production build | PASS — `npm run build`, Next.js 16.3.5 Turbopack; compiled, typechecked, generated all 12 static pages, finalized routes |
| `git diff --check` | PASS before checkpoint |
| Repository object/ancestry integrity | PASS |

The first configured build attempt failed before source compilation because this worktree's `node_modules` was a junction outside Turbopack's filesystem root. A lockfile-frozen offline install reused all 414 packages with zero downloads. The unchanged configured `npm run build` then passed. The temporary install was removed and the original junction restored. This was an environmental worktree condition, not an application defect; no bundler, dependency, configuration or source was changed to obtain the passing build.

## Performance and storage measurements

The 900-market contract run measured:

- durable snapshot publication: 248.4 ms;
- one 900-row history insertion: 200.9 ms;
- complete snapshot read execution: 4.152 ms; and
- total relation storage after one 900-row snapshot and one 900-row history bucket: 1,155,072 bytes.

These are local measurements, not production latency guarantees. The storage number includes tables and indexes for `market_probability_observations`, `market_current_snapshot_batches`, and `market_current_snapshot_markets`; it must not be described as either one snapshot's isolated size or a complete retention footprint.

The existing 48-hour benchmark contains 144,250 rows for 250 markets and demonstrated approximately 3.8-4.0 ms bounded baseline reads, a 0.361 ms single-market 24-hour series, and a 1.358 ms indexed retention prune. At 900 markets, five-minute retention requires 519,300 observation rows. That full storage footprint was not measured and remains an explicit capacity-validation gap before alert activation or a claim of full-scale production readiness.

## Unverified assumptions and remaining blockers

1. The production Git SHA, Vercel artifact, Railway artifact/runtime/replica policy, and Supabase project have not been reconciled to this commit.
2. Production migration ledger, effective privileges, populated data shape and aggregate delivery state have not been read back.
3. A provider-supported backup and a credible restoration procedure have not been verified. No production rollout is authorized without them.
4. Hyperliquid may change documented limits or acknowledgement behavior; re-check the official documentation immediately before rollout.
5. At the current 900-market catalog, requesting both outcome coins yields truthful coverage of at most 500 markets under the 1,000-subscription ceiling. Unmonitored markets remain discoverable but unavailable. Alert activation must prove every enabled alert's required coin is selected and acknowledged; Radar cannot be described as full-catalog monitoring.
6. Full 900-market/48-hour storage consumption was not measured. Local query timings do not establish Supabase free-tier production performance.
7. Telegram timeouts remain intrinsically ambiguous. The implementation prevents automatic replay; it cannot prove whether Telegram accepted an individual timed-out request.
8. Production network partitions, Railway restart behavior, and real provider disconnect patterns were not exercised.

## Controlled rollout procedure — delivery remains suspended

This procedure requires a new explicit authorization after the blockers above are cleared.

1. Select this exact immutable commit for web, worker and migrations; reconcile GitHub, Vercel and Railway source identities.
2. Verify a usable backup/restore point and record the production migration ledger and privacy-safe aggregate counts.
3. Set and independently confirm `ALERT_DELIVERY_MODE=suspended`; keep Radar notification delivery disabled.
4. Scale every worker artifact to zero. Verify zero legacy and current replicas before applying migrations.
5. Apply migrations in ledger order. Stop on the first error; do not start a worker to compensate for a migration failure.
6. Run the exact database contract RPC plus catalog/ACL queries. Require correct version/signatures, fenced service execution, legacy revocations, direct-write denial and intended reader grants.
7. Deploy the web artifact from the same commit and verify truthful unavailable/legacy states.
8. Start exactly one worker from the same commit. Require compatible contract, one lease holder, suspended delivery, Radar delivery off, successful durable publication, acknowledged subscription accounting and the expected source SHA.
9. Observe at least ten minutes: no claims/completions/status deltas, no Telegram sends, no duplicate buckets, one lease holder, current durable snapshots, stable resource use and truthful unavailable coverage.
10. Leave delivery suspended and stop for a separate activation review.

## Rollback procedure

1. Keep delivery suspended and Radar delivery disabled.
2. Scale all workers to zero and verify the lease is no longer current.
3. Do not start Phase 2A or any other prior worker merely to restore availability. No prior worker artifact is considered contract-compatible without separate verification.
4. Leave additive migrations in place. Do not drop columns, constraints, indexes, leases or revocations during an application rollback.
5. Roll back the web only to an independently verified artifact that truthfully handles the current schema and unavailable states.
6. If no compatible worker exists, continue with zero workers. Stale/unavailable data is safer than unsafe delivery.
7. Re-check zero delivery attempts, zero running legacy workers and no alert/Radar mutation deltas. Rollback never authorizes activation.

## Alert activation readiness

Alert activation is **NO-GO**. Before a separate activation decision, all production blockers must be cleared, the full database contract must pass in production, every enabled alert must map to a canonical identity and an acknowledged monitored coin, legacy alerts must remain non-deliverable until explicitly recreated, a suspended soak must show durable publication and stable ownership, and an independent reviewer must approve the immutable SHA and activation runbook. The unmeasured 900-market/48-hour footprint and partial broad-market monitoring must be explicitly accepted or remediated; neither may be hidden by optimistic health reporting.

This remediation stops at the independent-verification checkpoint. It does not begin another engineering phase.
