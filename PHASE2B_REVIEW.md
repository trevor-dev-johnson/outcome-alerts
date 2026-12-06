# Phase 2B local engineering review

Date: 2026-12-06  
Branch: `codex/phase2a-containment`  
Baseline: `1426c5ab2c020785dea83fce22bc19fc1d68cf77`  
Production source ancestor: `f8cf2b7ff16c2fc40fbffffb9a3a79207a08fe05`

## Result

The unified price-quality path is implemented and locally verified. It is not deployed, pushed, migrated, or authorized for alert activation.

- Hyperliquid BBO is the sole qualified price input. `allMids`, `midPx`, and `markPx` are not used by a production price consumer.
- A book must be fresh (15 seconds or less), two-sided, non-crossed, and no wider than 10 percentage points.
- Dual YES/NO books must agree within 5 percentage points. Their complementary midpoints are averaged.
- A missing or rejected value remains unknown. Static preview rows now carry null prices.
- Markets, Movers, history, and alerts consume the same persisted qualified snapshot/probabilities.
- A stale public snapshot has its prices nulled before presentation.
- Legacy observations acquire `unverified` / `legacy-unverified` classification and are excluded from charts and Movers.
- The first qualified observation at startup or after a greater-than-15-second continuity gap may seed a baseline but cannot trigger a crossing.
- Phase 2A delivery suspension remains intact. Telegram connection-command replies remain available because bot polling is independent of delivery evaluation.

## QA mapping

This phase directly addresses QA-01 (stale market data), QA-03a (wide-book probabilities), QA-03b (misleading Telegram alerts), and the ingestion/retrieval portion of QA-06 (missing history). It does not implement QA-02, QA-04, QA-05, or QA-07.

## Verification

- Tests: 493 passed; 6 skipped.
- Skips: five credentialed/destructive Supabase isolation tests and one Movers fixture-render test, unchanged from Phase 2A.
- TypeScript: passed (`tsc --noEmit`).
- ESLint: passed.
- Next.js 16.3.5 production build: passed.
- `git diff --check`: passed (one existing line-ending advisory for `worker/schema.ts`).

Key regression coverage includes the production-incident-shaped 0.77%-to-99% wide book, missing/malformed/one-sided/crossed/stale/future books, incompatible YES/NO books, absence of 50% defaults, recovery baseline suppression, suspended qualified-history intake, BBO parsing, schema fail-closed checks, and SQL qualification filters.

## Repository reconciliation

The isolated worktree remains based on the accepted Phase 2A commit. The production commit is an ancestor. `git rev-list --count origin/main..f8cf2b7ff16c2fc40fbffffb9a3a79207a08fe05` returns 33, so all 33 production-only commits remain reachable and reproducible. Other worktrees were enumerated read-only and were not changed. No push occurred.

## Production access and aggregate counts

The current shell has no Railway or Supabase credential environment variables. Railway CLI 4.33.0 is installed but `railway status` returns `Unauthorized`. Supabase CLI is not installed. Therefore registered-user, active-alert, delivery-record, Railway deployment/replica, and effective-schema counts remain unverified. The stated two genuine users cannot be independently distinguished from QA accounts using aggregate-only queries.

Run the following from a separate temporary audit directory so linking metadata does not dirty this worktree:

```powershell
$auditDir = Join-Path $env:TEMP "oddsup-production-audit"
New-Item -ItemType Directory -Force -Path $auditDir | Out-Null
Set-Location $auditDir

railway login
railway whoami
railway link
railway status --json
railway deployment list --service "<alert-worker-service>" --environment "production" --limit 20 --json
railway service status --all --environment "production" --json
railway logs --service "<alert-worker-service>" --environment "production" --since 24h --filter '"worker_health"' --json
```

Do not run `railway variable list` for this review because it can print secret values. In the Railway dashboard, select the production environment and alert-worker service, then record: active deployment ID, source commit, deployment status, region/replica count, start command, Node/runtime version, and health-only log entries. Do not copy Telegram messages or user identifiers.

For Supabase, prefer the dashboard SQL Editor under the production project. Run only aggregate/read-only statements:

```sql
select
  (select count(*) from auth.users) as registered_users,
  (select count(*) from public.alerts where status = 'active') as active_alerts,
  (select count(*) from public.alert_delivery_claims) as delivery_claims,
  (select count(*) from public.alert_delivery_claims where completed_at is not null) as completed_deliveries;

select version, name
from supabase_migrations.schema_migrations
order by version;
```

Export only the aggregate result and migration versions. Do not select IDs, email addresses, Telegram fields, claim IDs, notification text, or tokens.

If CLI schema reconciliation is required, use the browser login flow and a temporary output path:

```powershell
npx supabase@latest login
npx supabase@latest link --project-ref "<production-project-ref>"
npx supabase@latest migration list --linked
$schemaFile = Join-Path $env:TEMP "oddsup-production-public-schema.sql"
npx supabase@latest db dump --linked --schema public --file $schemaFile
```

Compare the exported schema locally, then delete the temporary schema file after review. Never paste access tokens into the command line or commit linked-project metadata.

## Reviewed production rollout (requires separate approval)

The standalone Phase 2A containment release remains deferred. For a future Phase 2B rollout:

1. Confirm `ALERT_DELIVERY_MODE=suspended` in Railway without displaying any other variable values.
2. Record aggregate counts, the active deployment ID/source commit, and current replica count.
3. Scale the legacy alert worker to zero and verify the dashboard shows zero running replicas/instances. Wait for its deployment to reach a stopped state; verify no legacy worker health logs appear during a five-minute observation window.
4. Apply only the reviewed `20261206000000_unified_price_quality.sql` migration. Confirm its ledger entry and the new columns/RPCs.
5. Deploy the reviewed web and worker artifact from the same approved commit. Keep delivery suspended. Do not reuse or redeploy the legacy worker artifact.
6. Verify worker health reports the approved source commit, `deliveryMode: suspended`, compatible schema, zero delivery attempts, recent raw observations, and recent qualified observations. Verify exactly the intended new-worker replica count and zero legacy replicas.
7. Verify Markets and Movers use one snapshot timestamp and that stale/unavailable books render unknown. Verify newly written history rows are `qualified`; old rows remain `unverified`.
8. Leave delivery suspended. Alert activation is a separate approval and must begin with fresh baselines.

## Rollback

Do not roll the worker back to the pre-containment production artifact. First confirm delivery remains suspended, then stop the Phase 2B worker and deploy commit `1426c5ab2c020785dea83fce22bc19fc1d68cf77` as the containment worker if necessary. That worker keeps history disabled and delivery suspended. Leave the additive migration in place; reverting it is unnecessary and would be destructive. Keep the Phase 2B web artifact if possible because it fails to unknown when the qualified snapshot is unavailable. Never change delivery mode to active as part of rollback.

## Remaining risks and blockers

- Production aggregates, Railway source/replicas/logs, migration ledger, and effective schema are still inaccessible and must be reconciled before rollout authorization.
- The migration has not been executed against a disposable Supabase/Postgres instance; its contract is covered by static regression tests and TypeScript callers, but an actual migration rehearsal remains required.
- Hyperliquid subscription capacity for the full active outcome universe must be observed in a non-delivering environment. If the venue rejects subscriptions, the system fails closed (missing qualified prices) but coverage will be incomplete.
- A 10-percentage-point maximum spread and 5-point complementary divergence are explicit initial safety limits. They are conservative qualification policy, not a claim of fair value, and should be reviewed against recorded BBO distributions before alert activation.
- QA-02, QA-04, QA-05, and QA-07 remain outside this phase.
