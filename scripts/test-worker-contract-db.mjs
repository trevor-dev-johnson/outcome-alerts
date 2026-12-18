// Disposable PostgreSQL only. No hosted URLs, credentials, ports, or production access.
import { execFile, execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import assert from "node:assert/strict";

const name = `oddsup-worker-contract-${randomUUID().slice(0, 8)}`;
const docker = (args, input) => execFileSync("docker", args, {
  input, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], maxBuffer: 32 * 1024 * 1024,
}).trim();
const psqlArgs = ["exec", "-i", name, "psql", "-h", "127.0.0.1", "-U", "postgres", "-v", "ON_ERROR_STOP=1", "-qAt"];
const sql = (text) => docker(psqlArgs, text);
const asyncSql = (text) => new Promise((resolve, reject) => {
  const child = execFile("docker", psqlArgs, { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 }, (error, stdout, stderr) => {
    if (error) reject(Object.assign(error, { stdout, stderr }));
    else resolve(stdout.trim());
  });
  child.stdin.end(text);
});
const expectError = (query) => assert.throws(() => sql(query));
const service = (query) => `set role service_role; ${query}`;
const user = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const alertId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const claimId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const holderA = "11111111-1111-4111-8111-111111111111";
const holderB = "22222222-2222-4222-8222-222222222222";
const holderC = "33333333-3333-4333-8333-333333333333";
const identity = `hip4:9000:${"a".repeat(64)}`;
let created = false;

try {
  docker(["run", "--detach", "--name", name, "--network", "none", "--env", "POSTGRES_HOST_AUTH_METHOD=trust", "postgres:17"]);
  created = true;
  for (let attempt = 0; ; attempt += 1) {
    try { sql("select 1;"); break; }
    catch (error) { if (attempt >= 30) throw error; await new Promise((resolve) => setTimeout(resolve, 500)); }
  }
  sql(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as 'select nullif(current_setting(''request.jwt.claim.sub'',true),'''')::uuid';
    grant usage on schema auth,public to anon,authenticated,service_role;
    grant execute on function auth.uid() to anon,authenticated,service_role;
    alter default privileges in schema public grant all on tables to anon,authenticated,service_role;`);

  const migrations = readdirSync(new URL("../supabase/migrations/", import.meta.url)).filter((file) => file.endsWith(".sql")).sort();
  for (const file of migrations) {
    if (file.endsWith("_radar.sql")) {
      sql(`insert into auth.users(id) values('${user}');
        update public.profiles set telegram_chat_id=778899 where id='${user}';
        insert into public.alerts(id,user_id,market_id,market_name,outcome,operator,threshold,last_observed_price)
        values('${alertId}','${user}','9000','Populated legacy alert','YES','above',.7,.6);`);
    }
    const migrationSql = readFileSync(new URL(`../supabase/migrations/${file}`, import.meta.url), "utf8");
    if (file === "20261208000000_consolidated_qa_remediation.sql") {
      expectError(`begin;\n${migrationSql}\nselect 1/0;\ncommit;`);
      assert.equal(sql("select to_regprocedure('public.worker_database_contract_status()') is null;"), "t");
      assert.equal(sql("select column_default from information_schema.columns where table_schema='public' and table_name='worker_runtime_leases' and column_name='contract_version';"), "1");
    }
    sql(migrationSql);
  }
  assert.equal(sql(`select count(*) from public.alerts where id='${alertId}' and user_id='${user}';`), "1");
  assert.equal(sql(`select telegram_chat_id from public.profiles where id='${user}';`), "778899");
  console.log(`PASS complete migration chain (${migrations.length} files) preserved populated legacy user, profile, and alert`);
  console.log("PASS forced partial migration rolled back atomically and clean reapplication recovered");

  const contract = JSON.parse(sql(service("select public.worker_database_contract_status();")));
  assert.deepEqual(contract, {
    compatible: true, contractVersion: 2, directWritesRevoked: true,
    legacyRevocations: true, requiredPrivileges: true,
  });
  const inventory = sql(`select p.proname||'('||pg_get_function_identity_arguments(p.oid)||')='||
      has_function_privilege('service_role',p.oid,'EXECUTE')
    from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.proname in (
      'claim_alert_delivery','complete_alert_delivery','claim_alert_delivery_for_generation',
      'complete_alert_delivery_for_generation','claim_alert_delivery_for_identity',
      'claim_radar_event','claim_radar_event_with_identity','begin_radar_delivery','finish_radar_delivery',
      'publish_market_current_snapshot','publish_market_current_snapshot_with_identity',
      'publish_history_integrity_market_snapshot','consume_telegram_connection_token')
    order by 1;`);
  for (const line of inventory.split(/\r?\n/)) assert.match(line, /=false$/);
  assert.equal(sql("select has_function_privilege('service_role','public.complete_alert_delivery(uuid,uuid)','EXECUTE');"), "f");
  for (const table of ["alerts", "alert_delivery_claims", "market_probability_observations", "market_current_snapshot_batches",
    "market_current_snapshot_markets", "radar_accounts", "radar_subscriptions", "radar_events", "telegram_connection_tokens",
    "worker_runtime_leases"]) {
    for (const privilege of ["INSERT", "UPDATE", "DELETE", "TRUNCATE"]) {
      assert.equal(sql(`select has_table_privilege('service_role','public.${table}','${privilege}');`), "f");
    }
  }
  assert.equal(sql("select has_table_privilege('service_role','public.profiles','UPDATE');"), "f");
  expectError(service(`update public.alerts set last_observed_price=.1 where id='${alertId}';`));
  expectError(service("truncate public.alert_delivery_claims;"));
  for (const role of ["anon", "authenticated", "service_role"]) {
    for (const privilege of ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER", "MAINTAIN"]) {
      assert.equal(sql(`select has_table_privilege('${role}','public.worker_runtime_leases','${privilege}');`), "f");
    }
    for (const privilege of ["SELECT", "INSERT", "UPDATE", "REFERENCES"]) {
      assert.equal(sql(`select has_any_column_privilege('${role}','public.worker_runtime_leases','${privilege}');`), "f");
    }
  }
  expectError(service("select * from public.worker_runtime_leases;"));
  // Temporary permission changes must make the contract incompatible.
  // Every change is rolled back inside this disposable database.
  for (const grant of [
    "grant select on public.worker_runtime_leases to service_role",
    "grant update on public.worker_runtime_leases to service_role",
    "grant select(contract_version) on public.worker_runtime_leases to authenticated",
    "grant select on public.worker_runtime_leases to public",
  ]) {
    assert.equal(sql(`begin; ${grant}; set local role service_role;
      select public.worker_database_contract_status()->>'compatible'; rollback;`), "false");
  }
  assert.equal(JSON.parse(sql(service("select public.worker_database_contract_status();"))).compatible, true);
  console.log("PASS effective catalog ACL inventory, legacy RPC revocation, direct-write denial, and lease permission drift detection");

  // Populate a legacy claim as the owner, then prove service_role cannot use the obsolete completion overload.
  sql(`update public.alerts set market_identity_key='${identity}',yes_coin='#90000',no_coin='#90001' where id='${alertId}';
    select public.claim_alert_delivery_for_identity('${alertId}',1,'${claimId}',.8,'${identity}');`);
  assert.equal(sql(`select count(*) from public.alert_delivery_claims where alert_id='${alertId}' and claim_id='${claimId}';`), "1");
  expectError(service(`select public.complete_alert_delivery('${alertId}','${claimId}');`));

  assert.equal(sql(service(`select public.acquire_worker_runtime_lease('${holderA}',300);`)), "t");
  sql(`insert into public.telegram_connection_tokens(user_id,token_hash,expires_at) values('${user}','token-a',clock_timestamp()+interval '5 minutes');
    update public.worker_runtime_leases set heartbeat_at=clock_timestamp()-interval '2 minutes',expires_at=clock_timestamp()-interval '1 minute';`);
  const expiredRace = await Promise.allSettled([
    asyncSql(service(`select public.checkpoint_alert_baseline_with_worker_lease('${alertId}',1,'${identity}',.65,'${holderA}');`)),
    asyncSql(service(`select public.insert_history_with_worker_lease('${holderA}','[]'::jsonb);`)),
    asyncSql(service(`select public.acquire_worker_runtime_lease('${holderB}',300);`)),
  ]);
  assert.equal(expiredRace[0].status, "fulfilled"); assert.equal(expiredRace[0].value, "f");
  assert.equal(expiredRace[1].status, "rejected");
  assert.equal(expiredRace[2].status, "fulfilled"); assert.equal(expiredRace[2].value, "t");
  assert.equal(sql(service(`select public.complete_alert_delivery_with_worker_lease('${alertId}',1,'${claimId}','${holderA}');`)), "f");
  assert.equal(sql(service(`select public.consume_telegram_connection_token_with_worker_lease('token-a',1,2,'expired','${holderA}');`)), "f");
  expectError(service(`select public.prune_history_with_worker_lease('${holderA}',clock_timestamp());`));
  expectError(service(`select public.prune_radar_events_with_worker_lease(clock_timestamp(),'${holderA}');`));
  console.log("PASS expired holder loses baseline, history, retention, alert completion, and Telegram mutation races");

  assert.equal(sql(service(`select public.checkpoint_alert_baseline_with_worker_lease('${alertId}',1,'${identity}',.65,'${holderB}');`)), "t");
  assert.equal(sql(service(`select public.consume_telegram_connection_token_with_worker_lease('token-a',11,22,'replacement','${holderB}');`)), "t");
  assert.equal(sql(`select last_observed_price from public.alerts where id='${alertId}';`), "0.65");

  // A valid holder operation locks the lease row until commit. Replacement acquisition cannot overlap it,
  // even when wall-clock expiry passes while the database response is delayed.
  sql("update public.worker_runtime_leases set heartbeat_at=clock_timestamp(),expires_at=clock_timestamp()+interval '3 seconds';");
  const slow = asyncSql(`set application_name='lease_fence_slow'; begin; set role service_role;
    select public.checkpoint_alert_baseline_with_worker_lease('${alertId}',1,'${identity}',.66,'${holderB}');
    select pg_sleep(5); commit;`);
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (sql("select count(*) from pg_stat_activity where application_name='lease_fence_slow' and wait_event='PgSleep';") === "1") break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  await new Promise((resolve) => setTimeout(resolve, 3_200));
  const acquireStarted = performance.now();
  const acquiredC = await asyncSql(service(`select public.acquire_worker_runtime_lease('${holderC}',300);`));
  const acquireWaitMs = performance.now() - acquireStarted;
  await slow;
  assert.equal(acquiredC, "t");
  assert.ok(acquireWaitMs >= 1_000, `replacement acquisition did not wait for fenced transaction: ${acquireWaitMs}ms`);
  assert.equal(sql(`select last_observed_price from public.alerts where id='${alertId}';`), "0.66");
  console.log(`PASS delayed database response serialized replacement holder acquisition (${acquireWaitMs.toFixed(1)} ms wait)`);

  const observedAt = new Date().toISOString();
  const markets = Array.from({ length: 900 }, (_, index) => {
    const base = {
      market_id: String(index), market_identity_key: `hip4:${index}:${index.toString(16).padStart(64, "0")}`,
      market_name: `Ceiling market ${index}`, yes_coin: `#${index}0`, no_coin: `#${index}1`,
      category: "Test", venue: null, protocol_native: false, closes_at: null,
    };
    return index === 0 ? {
      ...base, yes_probability: .6, no_probability: .4, price_observed_at: observedAt,
      continuity_started_at: observedAt, quality_status: "qualified", provenance: "hyperliquid-bbo-yes",
      yes_best_bid: .59, yes_best_ask: .61, no_best_bid: null, no_best_ask: null, max_spread: .02,
    } : {
      ...base, yes_probability: null, no_probability: null, price_observed_at: null,
      continuity_started_at: null, quality_status: "unavailable", provenance: "legacy-unverified",
      yes_best_bid: null, yes_best_ask: null, no_best_bid: null, no_best_ask: null, max_spread: null,
    };
  });
  const escaped = JSON.stringify(markets).replaceAll("'", "''");
  const publishStarted = performance.now();
  assert.equal(sql(service(`select public.publish_worker_market_snapshot_with_worker_lease('${holderC}','${observedAt}','${escaped}'::jsonb);`)), "900");
  const publishMs = performance.now() - publishStarted;
  assert.equal(sql("select count(*) from public.read_worker_market_snapshot(60);"), "900");
  assert.equal(sql("select count(*) from public.read_worker_market_snapshot(60) where price_available;"), "1");
  const oversized = JSON.stringify([...markets, { ...markets[899], market_id: "900", market_identity_key: `hip4:900:${"f".repeat(64)}`, yes_coin: "#9000", no_coin: "#9001" }]).replaceAll("'", "''");
  expectError(service(`select public.publish_worker_market_snapshot_with_worker_lease('${holderC}',clock_timestamp(),'${oversized}'::jsonb);`));

  const historyRows = markets.map((market, index) => ({
    market_id: market.market_id, market_identity_key: market.market_identity_key,
    bucket_at: observedAt, observed_at: observedAt, ingested_at: observedAt, continuity_started_at: observedAt,
    yes_probability: (index % 100) / 100, quality_status: "qualified", provenance: "hyperliquid-bbo-yes",
    yes_best_bid: Math.max(0, (index % 100) / 100 - .01), yes_best_ask: Math.min(1, (index % 100) / 100 + .01),
    no_best_bid: null, no_best_ask: null, max_spread: .02,
  }));
  const historyEscaped = JSON.stringify(historyRows).replaceAll("'", "''");
  const historyStarted = performance.now();
  assert.equal(sql(service(`select public.insert_history_with_worker_lease('${holderC}','${historyEscaped}'::jsonb);`)), "900");
  const historyMs = performance.now() - historyStarted;
  const plan = JSON.parse(sql("explain (analyze,buffers,format json) select * from public.read_worker_market_snapshot(60);"));
  const readExecutionMs = plan[0]["Execution Time"];
  const storageBytes = Number(sql(`select sum(pg_total_relation_size(quote_ident(schemaname)||'.'||quote_ident(relname)))
    from pg_stat_user_tables where relname in ('market_probability_observations','market_current_snapshot_batches','market_current_snapshot_markets');`));
  assert.ok(publishMs < 10_000); assert.ok(historyMs < 10_000); assert.ok(readExecutionMs < 1_000);
  console.log(`PERF 900 markets: snapshot_publish_ms=${publishMs.toFixed(1)} history_insert_ms=${historyMs.toFixed(1)} read_execution_ms=${readExecutionMs.toFixed(3)} storage_bytes=${storageBytes}`);

  assert.equal(sql(service(`select public.complete_alert_delivery_with_worker_lease('${alertId}',1,'${claimId}','${holderC}');`)), "t");
  assert.equal(sql(`select status from public.alerts where id='${alertId}';`), "triggered");
  console.log("WORKER CONTRACT DATABASE MATRIX PASSED");
  console.log("LEGACY RPC INVENTORY\n" + inventory);
} finally {
  if (created) docker(["rm", "--force", "--volumes", name]);
  console.log("Disposable worker-contract container removed; production untouched.");
}
