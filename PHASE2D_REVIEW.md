# Phase 2D local engineering review

Date: 2026-12-07

Branch: `codex/phase2a-containment`

Starting checkpoint: `1e2c5ebddca8364e148f730714629d63d48b1325`

Production source ancestor: `f8cf2b7ff16c2fc40fbffffb9a3a79207a08fe05`

## Result

Phase 2D is implemented and locally verified. Nothing was pushed, deployed, migrated, or changed in production. Phase 2A alert suspension, Phase 2B price qualification, Phase 2C freshness controls, existing authentication boundaries, and the Tide UI remain in place. Alert activation still requires separate approval.

Every price-bearing application surface now uses a canonical market identity derived from authoritative HIP-4 outcome metadata. A numeric outcome ID is no longer sufficient to join current prices, Movers, Market Detail history, alerts, or Radar. Unresolved, conflicting, settled, removed, or replaced identities fail closed.

The separate “established Phase 2 remediation plan” requested for this phase was not present in this worktree or reachable Git history. `PHASE2B_REVIEW.md` and `PHASE2C_REVIEW.md` were available and used. The missing plan remains an evidence gap rather than an inferred document.

## Authoritative identity contract

`lib/market-identity.ts` is the single metadata-to-market assembler. It:

- validates canonical safe-integer outcome and question identifiers;
- rejects duplicate outcome IDs, duplicate question IDs, conflicting parent mappings, malformed settled mappings, duplicate side coins, duplicate fingerprints, and ambiguous canonical titles;
- supports explicit `Yes`/`No` side labels in either order, including their `template:` forms;
- supports the observed direct sports-winner `{shortNameA}`/`{shortNameB}` sides only when the authoritative sports template, participants, distinct short names, and supported sport metadata agree;
- rejects `Long`/`Short` scalar semantics because the current product is a YES/NO interface and must not relabel those sides;
- derives sports participant and draw titles from parent participants, competition, and scheduled date, preventing recurring matchups from sharing a title;
- excludes fallback outcomes, settled named outcomes, unsupported templates, non-USDC outcomes, missing expirations, and malformed descriptors; and
- produces `hip4:<outcome-id>:<sha256>` from the outcome definition, side order, venue, quote token, and parent question identity/metadata.

The fingerprint changes when a reusable numeric outcome ID receives a different authoritative definition. Exact-contest category terms are inherited only when authoritative participants and scheduled time match unambiguously.

## Cross-surface behavior

### Markets and Market Detail

`lib/hyperliquid/client.ts` builds upstream markets exclusively through the canonical assembler. Durable snapshot reads require a valid identity matching the row's numeric market ID. Market Detail requests history with both market ID and fingerprint, so a replacement cannot inherit an older contract's chart.

### Movers and history

Current and historical observations carry `market_identity_key`. Movers group and join on the fingerprint, not the reusable numeric ID. History publication uses an identity-aware conflict key. A same-ID replacement starts without history and continuity rather than manufacturing movement.

### Alerts

Alert creation ignores client-supplied names, prices, and coins. It re-reads a live qualified snapshot and persists the canonical fingerprint, title, side coins, and current qualified baseline. Evaluation requires the persisted fingerprint to match the current coin identity. Identity-less legacy alerts are preserved but ineligible for evaluation or claims; they are not silently attached to a current market. Baseline writes and delivery claims are identity-scoped.

On catalog replacement, the worker discards the prior quotes and continuity baseline for that numeric ID. The first qualified observation for the replacement is discontinuous and can seed state only; it cannot create a threshold crossing.

### Radar

Market-specific subscriptions persist the fingerprint and match only that exact identity. Category subscriptions continue to resolve dynamically against current canonical markets. Radar history and event claims require identity-specific current and baseline observations, and successful events persist the fingerprint.

## Settlement, removal, and replacement

- Authoritative `settledNamedOutcomes` are excluded from the active catalog.
- A successfully refreshed catalog removes absent outcomes and their quotes.
- A same-ID fingerprint change clears quotes and alert continuity before accepting replacement observations.
- A metadata-integrity conflict clears the worker catalog, quotes, and continuity state rather than retaining a potentially misassociated universe.
- A transient upstream fetch failure still retains the last verified catalog under the Phase 2C bounded refresh contract; it does not invent new identity data.

## Database compatibility and migration

The additive, unapplied migration `20261207000000_market_identity_integrity.sql`:

- adds nullable identity and authoritative coin columns to alerts, preserving every existing alert unchanged;
- marks all pre-Phase 2D history as `legacy:<market-id>`, `unverified`, and `legacy-unverified`, preserving rows while preventing them from satisfying qualified identity reads;
- changes the history primary key to `(market_identity_key, bucket_at)`;
- adds identity to the current snapshot, Radar subscriptions, and Radar events;
- introduces identity-aware current snapshot, history, Movers, alert-claim, Radar-create, and Radar-claim RPCs; and
- revokes service-role execution of legacy raw-ID alert/Radar claim RPCs so an old worker fails closed after migration.

Compatibility is intentionally one-way at rollout: Phase 2D callers require this migration, while legacy workers lose delivery-claim capability. Existing alert configurations remain intact but have `market_identity_key = null` and cannot deliver. Re-authorizing or recreating them requires a separate reviewed user-facing plan; this phase does not guess or migrate ownership between contracts.

Worker schema health now probes identity columns in alerts, history, and current snapshots in addition to delivery claims. Any missing projection is `incompatible`; probe failure is `unknown`. Both states force delivery mode to suspended and disable history writes.

## Deterministic regression coverage

New and revised tests cover:

- reversed explicit YES/NO labels and rejection of Long/Short relabeling;
- authoritative parent participant/draw titles and recurring-match date disambiguation;
- duplicate IDs, conflicting parents, malformed mappings, settlement, and replacement fingerprints;
- catalog removal, identity replacement continuity reset, and whole-catalog fail-closed behavior on collisions;
- identity-qualified current snapshots, Movers joins, history reads/publication, and Market Detail lookup;
- alert creation from server-derived canonical metadata;
- preservation and non-delivery of identity-less legacy alerts;
- rejection of a price observation belonging to another same-ID identity;
- identity-aware Radar matching and claims;
- migration preservation/revocation contracts; and
- fail-closed schema compatibility for each required store.

Verification results:

- Vitest: 76 files passed, 2 files skipped; 528 tests passed, 6 skipped.
- TypeScript: passed (`tsc --noEmit`).
- ESLint: passed with zero warnings.
- Next.js 16.3.5 production build: passed.
- `git diff --check`: passed; Git emitted only line-ending conversion advisories.

The six skips are intentional and unchanged:

- Five `security/user-isolation.integration.test.ts` cases require an explicitly authorized hosted or disposable local Supabase, service-role access, two temporary users, database writes, and cleanup. They were not run because this phase prohibits hosted mutations and no disposable local Supabase is available.
- One `scripts/render-movers-fixtures.test.ts` case requires `MOVERS_FIXTURE_OUTPUT` and writes manual HTML visual fixtures. It is an opt-in artifact generator, not a reliability assertion.

## Files changed and rationale

- `lib/market-identity.ts` and tests: canonical metadata validation, fingerprints, titles, side mappings, and collisions.
- `lib/hyperliquid/client.ts` and tests: canonical catalog assembly and identity-qualified snapshot reads.
- `worker/price-pipeline.ts` and tests: removal/replacement cleanup and continuity reset.
- `worker/history.ts`, `lib/market-history-data.ts`, `lib/movers.ts`, `lib/movers-data.ts` and tests: identity-qualified persistence and retrieval.
- `app/(app)/markets/actions.ts`, `components/alert-form.tsx`, `worker/alerts.ts` and tests: server-derived alert identity and identity-scoped evaluation/claims.
- `lib/radar.ts`, `app/(app)/radar/actions.ts`, `worker/radar.ts` and tests: exact identity for market follows and observations.
- `lib/types.ts`, `worker/index.ts`, `worker/schema.ts` and tests: shared identity fields and compatibility gating.
- `app/markets/[id]/page.tsx` and tests: identity-qualified chart retrieval without layout/style changes.
- `supabase/migrations/20261207000000_market_identity_integrity.sql` and static tests: additive persistence/RPC contract and legacy-data isolation.

## Preservation checks

- `f8cf2b7ff16c2fc40fbffffb9a3a79207a08fe05` remains an ancestor of this branch.
- `git rev-list --count origin/main..f8cf2b7ff16c2fc40fbffffb9a3a79207a08fe05` remains `33`; all production-only commits are reachable and reproducible.
- No worktree was reset, discarded, merged, or overwritten.
- No Phase 2A suspension or Telegram connection-command path was weakened.
- No Tide styles, design tokens, layout, or Trade-button behavior changed.
- No push, deployment, hosted migration, production configuration change, user-record mutation, or notification occurred.

## Deployment prerequisites and sequence

Production deployment is not authorized. Before requesting it:

1. Complete the outstanding read-only Railway reconciliation: deployment ID/source SHA, worker replica count, runtime/dependencies, start command, and privacy-safe health logs.
2. Complete the outstanding read-only Supabase reconciliation: aggregate registered-user and active-alert counts, delivery aggregates, migration ledger, and effective table/RPC schema.
3. Rehearse the Phase 2B, Phase 2C, and Phase 2D migrations in order against a disposable Supabase/Postgres environment. Exercise complete, partial, duplicate, settled, replacement, and legacy fixtures. The Phase 2D SQL has static coverage but has not been executed locally.
4. Confirm Railway `ALERT_DELIVERY_MODE=suspended` without displaying other variable values. Verify zero running legacy-worker replicas before applying migrations or starting the reviewed worker.
5. Apply the three reviewed migrations in order and confirm their ledger entries plus PostgREST schema visibility.
6. Deploy web and worker from the same approved Phase 2D commit. Keep alert delivery and Radar delivery suspended.
7. Verify the exact source SHA, compatible schema health, intended new-worker replica count, zero legacy replicas, zero delivery attempts, and recent identity-qualified observations.
8. Verify Markets, Movers, Detail, history, alerts, and Radar resolve the same fingerprint for sampled markets; settled/removed/replaced fixtures remain unavailable or start without inherited state.
9. Leave delivery suspended. Alert activation and treatment of preserved legacy alerts require separate review and approval.

## Rollback

Rollback must not resume unsafe delivery:

1. Confirm `ALERT_DELIVERY_MODE=suspended`, then stop every Phase 2D worker replica and verify zero running replicas.
2. Do not roll back to a legacy pre-containment worker: the Phase 2D migration deliberately revokes its claim RPCs and older artifacts do not understand identity-qualified state.
3. If application rollback is required, use the accepted Phase 2A containment worker checkpoint `1426c5ab2c020785dea83fce22bc19fc1d68cf77`, still suspended. Keep the newest safe web artifact where possible.
4. Leave all additive migrations in place. Reverting identity columns or rewriting legacy rows is destructive and is not part of rollback.
5. Re-verify suspended health, zero delivery attempts, and zero legacy replicas. Never activate delivery as part of rollback.

## Remaining risks and blockers

- Railway and Supabase production reconciliation remains inaccessible from this shell and must be completed through authorized read-only access.
- The Phase 2D migration has not been executed against PostgreSQL/Supabase. Migration rehearsal is the main technical blocker to deployment authorization.
- Existing alerts are intentionally preserved but ineligible until their exact market identity is explicitly reviewed; there is no silent backfill.
- Legacy history is intentionally unavailable to qualified charts and Movers. New identity-qualified history must accumulate after an approved rollout.
- Unsupported scalar `Long`/`Short` markets remain unavailable because the current UI and alert model cannot represent their semantics truthfully.
- Entire-catalog integrity conflicts deliberately make current data unavailable. Privacy-safe health logs must make this operationally visible before alert activation.
- Serverless instances still perform independent metadata refreshes under Phase 2C; there is no paid shared cache, and no cache may bypass canonical assembly or BBO qualification.
- The separate Phase 2 remediation-plan document remains inaccessible.
