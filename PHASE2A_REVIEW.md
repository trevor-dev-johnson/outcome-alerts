# oddsUp Phase 2A containment review

Prepared 2026-12-06. This report covers local implementation and verification only. No code was pushed, no deployment or infrastructure was changed, no migration was applied, no production record was altered, and no notification was sent.

## Executive result

The containment branch is based exactly on production commit `f8cf2b7ff16c2fc40fbffffb9a3a79207a08fe05`. The 33 production-only commits remain intact. Alert delivery now fails closed unless `ALERT_DELIVERY_MODE` is exactly `active` and the worker can verify the required generation-aware alert schema. Suspended workers do not load alerts, subscribe to alert prices, evaluate thresholds, mutate baselines, acquire claims, send alert or Radar notifications, call completion RPCs, change alert status, or ingest unqualified history.

The authoritative QA mapping for all future work is:

- QA-01: Stale market data.
- QA-02: Unidentifiable draw markets.
- QA-03a: Misleading wide-book probabilities.
- QA-03b: Misleading Telegram alerts.
- QA-04: Placeholder market titles.
- QA-05: Ambiguous duplicate market names.
- QA-06: Missing historical charts.
- QA-07: Production Trade button.

Phase 2A changes contain QA-03b and isolate the unqualified-history part of QA-01/QA-06. They do not begin Phase 2B or alter UI, naming, probability calculation, charts, or Trade behavior.

## Repository reconciliation

| Item | Verified result |
| --- | --- |
| Production source | `f8cf2b7ff16c2fc40fbffffb9a3a79207a08fe05` |
| Isolated branch | `codex/phase2a-containment` |
| Isolated worktree | `C:\Users\Trevor\.codex\worktrees\phase2a-containment\outcome-alerts` |
| GitHub `origin/main` | `a9860f9` |
| Production-only commits | 33 (`git rev-list --count origin/main..f8cf2b7`) |
| Remote preservation | No remote branch currently contains `f8cf2b7`; the production lineage is preserved locally and must be pushed only after approval |
| UI preservation | No `app/`, `components/`, style, route, or public asset file changed; Next.js production build passed |

Existing checkouts were not reset, cleaned, merged, or modified. The read-only inventory found dirty worktrees at: primary `main` (13 entries), `codex/google-sign-in` (12), `codex/hardening-auth-phase1` (1), `codex/movers-batching-review` (1), `codex/nba-search-vercel-release` (11), `codex/production-readiness-audit` (1), detached `oddsup-brand-pack-release` temp (26), and detached `brand-pack-release` (4). The Phase 2A worktree was created separately from the immutable production commit.

## Deployment reconciliation

### Vercel

- Production deployment: `dpl_6zZtTsa6wTE4wSibbJzSkbkeC9YP`, state `READY`, region `iad1`, created 2026-12-06.
- Project: `prj_t2vrggNK4dSHPENLTGy5JyMnZ8m9` (`oddsup`), project Node setting `24.x`.
- Production aliases include `oddsup.xyz`, `www.oddsup.xyz`, `outcome-alerts.vercel.app`, and `oddsup-tjohnsonaces-projects.vercel.app`.
- The accepted Phase 1 baseline reconciled this CLI deployment to `f8cf2b7`. The current Vercel deployment API reports `source: cli` with empty Git metadata, so it cannot independently reproduce the commit association. Preserve the Phase 1 artifact evidence with the release record.

### Railway — access blocked

The available Railway CLI session is unauthorized. Deployment ID, source commit, logs, replica count, variables, and effective runtime remain unverified. A Railway project member must:

1. Run `railway login` using the approved organization account, then `railway link` to the oddsUp project and alert-worker service.
2. Capture `railway status --json` and the dashboard service/deployment identifiers, without copying variables or tokens.
3. Capture the active deployment source SHA, start command, runtime image/Node version, and replica count.
4. Export only privacy-reviewed structured worker events (`worker_health`, startup, shutdown, claim/completion outcome categories). Do not export Telegram chat IDs, alert/user IDs, message bodies, tokens, or environment values.
5. Record the deployment ID and time window covering 2026-12-06 09:20–09:35 ET and an aggregate count of delivery attempts; keep private event detail in the incident evidence store.

### Supabase — access blocked

The linked project reference is `wycjfjyyxxmubrmiscby`, but no authenticated Supabase CLI/session is available. The last Phase 1 ledger evidence showed migrations through `20261016000000`; this repository's generation-aware worker requires `20261017000000_alert_arm_generation.sql`. Effective production compatibility is therefore unknown and potentially incompatible. The new worker probes the required columns read-only and remains suspended unless they exist.

An authorized database administrator must, in a read-only session:

1. Run `supabase login`, `supabase link --project-ref wycjfjyyxxmubrmiscby`, and `supabase migration list --linked`; retain only version/name/status.
2. Compare `information_schema.columns` for `public.alerts` (`arm_generation`, `last_observed_price`) and `public.alert_delivery_claims` (`arm_generation`, `claimed_at`, `completed_at`) with local migrations.
3. Compare `pg_proc` signatures and execute grants for `claim_alert_delivery_for_generation(uuid,bigint,uuid,numeric)` and `complete_alert_delivery_for_generation(uuid,bigint,uuid)`; do not invoke either RPC.
4. Produce privacy-safe delivery aggregates only:

```sql
select
  date_trunc('hour', claimed_at) as hour_utc,
  count(*) as claims,
  count(*) filter (where completed_at is not null) as completed,
  count(*) filter (where completed_at is null) as unresolved
from public.alert_delivery_claims
group by 1
order by 1;
```

Do not select `telegram_chat_id`, `claim_id`, `alert_id`, market metadata, notification content, or profile/user columns.

### Runtime and dependencies

The local review environment is Node `v24.13.1`. The locked install resolved Next.js `16.3.5`, Supabase JS `2.116.0`, grammY `1.46.0`, and `ws` `8.21.3`. Railway runtime/dependency versions remain an access blocker. Vercel's project setting is Node `24.x`.

## Containment design

1. `getAlertDeliveryMode` recognizes only the exact value `active`. Missing, blank, whitespace-padded, case-changed, or unknown values resolve to `suspended`.
2. A read-only schema probe checks generation-aware columns. Configured `active` is reduced to effective `suspended` if the probe is incompatible or unknown.
3. Suspended runtime starts health reporting and bot polling only. It does not synchronize alerts/history, start the market stream, or create alert/history timers. Radar is not instantiated.
4. The evaluator has a second delivery gate before price evaluation, providing defense in depth for direct or future callers.
5. Every active process discards persisted baselines in memory for newly loaded alert generations. Its first current observation is baseline-only and is checkpointed; it cannot cross against an observation from before suspension or restart.
6. Existing generation-aware database claims and completion retry behavior remain unchanged, preserving cross-replica idempotency.
7. Market-history ingestion is deliberately disabled in this build. The current schema cannot mark provenance or qualification, so writing those observations would misrepresent them as trustworthy.

In-flight limitation: configuration is process-local. An already running pre-containment worker does not understand `ALERT_DELIVERY_MODE` and could finish a delivery during a rolling replacement. The production procedure therefore requires scaling the old service to zero and verifying zero replicas before changing configuration or starting this build.

## Privacy-safe observability

The worker emits a structured `worker_health` event at startup, every 60 seconds, and shutdown with:

- validated source commit or `unknown`;
- effective delivery mode;
- health state;
- last raw observation timestamp;
- last qualified observation timestamp (currently `null`, because qualification is not implemented in Phase 2A);
- process-lifetime delivery-attempt count;
- schema compatibility status.

No public health endpoint was added. The event contains no user, alert, market, Telegram, credential, token, or message fields.

## Files changed

- `worker/config.ts`, `worker/config.test.ts`: exact fail-closed delivery-mode parser and tests.
- `worker/runtime.ts`, `worker/runtime.test.ts`: suspend alert/history startup and timers; preserve bot lifecycle and graceful shutdown; zero-side-effect tests.
- `worker/alerts.ts`, `worker/alerts.test.ts`: defense-in-depth gate, fresh-baseline reactivation, delivery attempt hook, and idempotency/regression coverage.
- `worker/health.ts`, `worker/health.test.ts`: privacy-safe structured runtime status.
- `worker/schema.ts`: read-only core schema compatibility probe.
- `worker/index.ts`: compose configured/effective mode, schema gate, health reporting, disabled unqualified history, and disabled Radar while contained.
- `README.md`: operator configuration and containment behavior.
- `PHASE2A_REVIEW.md`: reconciliation, access requirements, tests, deployment, and rollback record.

## Acceptance criteria and verification

| Criterion | Test/evidence |
| --- | --- |
| Missing mode fails closed | `worker/config.test.ts` |
| Invalid mode fails closed | `worker/config.test.ts` |
| Suspended mode has zero delivery side effects | evaluator and runtime tests assert zero refresh, stream start, baseline update, claim, send, completion, and status change |
| Existing alert state/config is preserved | suspended evaluator assertions retain status and baseline; runtime performs no alert writes |
| Suspended restart cannot deliver | every startup resolves the mode before runtime starts; suspended runtime never starts price intake |
| Reactivation ignores obsolete baseline | fresh-baseline test requires one baseline-only observation before a later crossing |
| Idempotency is preserved | existing concurrent-claim, ambiguous-claim, completion-retry, unresolved-claim, and generation tests remain passing |
| Existing interface preserved | no UI files changed; production build must pass |

Verification completed locally:

- Full Vitest suite: 67 files passed, 2 skipped; 476 tests passed, 6 skipped.
- ESLint: passed with no findings.
- TypeScript `--noEmit`: passed.
- Next.js 16.3.5 production build: passed; all routes compiled and 12/12 static pages generated.
- `git diff --check`: passed.

The local commit SHA is recorded in the final handoff after committing this report and implementation.

## Exact production containment procedure (requires separate approval)

1. Confirm the reviewed commit SHA and artifact digest. Do not deploy an uncommitted worktree.
2. In Railway, scale the alert-worker service to **zero replicas**. Wait for all old replicas to exit and verify there are no continuing worker/Telegram delivery logs. This is mandatory because `f8cf2b7` ignores the new variable.
3. Set service-level `ALERT_DELIVERY_MODE=suspended` as a non-secret configuration value. Do not alter alert rows, claims, baselines, or user configuration.
4. Deploy the reviewed containment commit to the worker service while replicas remain zero. Do not deploy it to Vercel unless a separately reviewed web deployment is required; Phase 2A changes are worker-side.
5. Verify the deployment source SHA, Node/dependency versions, and start command. Confirm the schema probe reports `compatible` or `incompatible`; either way effective mode must report `suspended`.
6. Scale to exactly one replica. Verify repeated `worker_health` events show `deliveryMode: suspended`, `deliveryAttemptCount: 0`, and null observation timestamps. Confirm no claim/completion RPCs and no Telegram alert sends in aggregate logs.
7. Keep `ALERT_DELIVERY_MODE=suspended` until a separate, reviewed authorization to resume. Before any future activation, reconcile the migration ledger and test the fresh-baseline warm-up with non-production recipients.

Multiple replicas are safe only after every replica runs this containment commit. Do not use a rolling overlap with an older worker.

## Rollback procedure that cannot resume delivery

1. Scale the Railway worker to **zero replicas before any rollback**.
2. Keep the service-level `ALERT_DELIVERY_MODE=suspended` unchanged.
3. Never start `f8cf2b7` or any earlier build: those builds do not honor the suspension variable. A code rollback to a pre-containment artifact is permitted only while replica count remains zero.
4. Preferred rollback is to the last reviewed containment artifact, then verify its SHA and `worker_health` at zero replicas before scaling to one.
5. If the containment artifact cannot start or cannot prove effective suspended mode, leave replicas at zero. Bot polling and ingestion may remain unavailable; delivery safety takes precedence.
6. Scaling above zero or changing the mode to `active` requires separate incident-lead approval and a documented fresh-baseline verification.

## Remaining blockers

- Railway authenticated access for deployment ID, source SHA, logs, replica count, variables, runtime, and dependency evidence.
- Supabase authenticated read-only access for the complete migration ledger, effective schema/RPC grants, and aggregate delivery counts.
- Independent preservation of the Phase 1 CLI-deployment-to-commit evidence because Vercel's current API has empty Git metadata.
- Production review/approval for the scale-to-zero containment deployment.
- Phase 2B design for qualified market observations, provenance, timestamp/freshness enforcement, and data-quality gating. Phase 2B has not begun.
