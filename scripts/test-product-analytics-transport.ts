import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Pool } from "pg";
import { analyticsPoolOptions, collectionStatusSql, recordWebEventSql } from "../lib/analytics/database";

async function main() {
  const [portArg, database, caPath] = process.argv.slice(2);
  const port = Number(portArg);
  if (!Number.isInteger(port) || port < 1024 || port > 65535
    || !/^analytics_test_[0-9a-f]{32}$/.test(database ?? "") || !caPath) {
    throw new Error("Use a disposable loopback PostgreSQL test database and its local CA");
  }
  const admin = new Pool({ host: "127.0.0.1", port, database, user: "postgres", max: 1 });
  let login: Pool | undefined;
  let enabled = false;
  try {
    const version = await admin.query("show server_version_num");
    assert.equal(version.rows[0].server_version_num, "170006");
    const dormant = await admin.query("select rolcanlogin from pg_roles where rolname = 'oddsup_analytics_ingest'");
    assert.equal(dormant.rows[0].rolcanlogin, false);
    const ca = await readFile(caPath, "utf8");
    const password = randomBytes(32).toString("hex");
    const options = analyticsPoolOptions(
      `postgresql://oddsup_analytics_ingest.abcdefghijklmnopqrst:${password}@aws-0-fixture.pooler.supabase.com:6543/postgres`, ca,
    );
    // Each override belongs to this loopback test. Production only accepts a Supabase pooler URL.
    const fixture = { ...options, host: "127.0.0.1", port, database,
      user: "oddsup_analytics_ingest", ssl: { ...options.ssl as object, servername: "localhost" } };
    await admin.query(`alter role oddsup_analytics_ingest login password '${password}'`);
    enabled = true;
    login = new Pool(fixture);
    const wrongPassword = new Pool({ ...fixture, password: "invalid-fixture-password" });
    const wrongHost = new Pool({ ...fixture, ssl: { ...fixture.ssl, servername: "invalid.example" } });
    try {
      await assert.rejects(wrongPassword.query(collectionStatusSql), { code: "28P01" });
      await assert.rejects(wrongHost.query(collectionStatusSql), { code: "ERR_TLS_CERT_ALTNAME_INVALID" });
    } finally {
      await Promise.all([wrongPassword.end(), wrongHost.end()]);
    }
    const secure = await login.query("select ssl, current_user from pg_stat_ssl where pid = pg_backend_pid()");
    assert.deepEqual(secure.rows[0], { ssl: true, current_user: "oddsup_analytics_ingest" });
    const sessionTimeout = await login.query("show statement_timeout");
    assert.equal(sessionTimeout.rows[0].statement_timeout, "1200ms");
    assert.equal((await login.query(collectionStatusSql)).rows[0].enabled, false);
    await login.query({ text: recordWebEventSql,
      values: ["landing_viewed", randomUUID(), randomUUID(), null, "x", null, null, null, null] });
    await assert.rejects(login.query("select 1 from public.alerts"), { code: "42501" });
    await assert.rejects(login.query("select oddsup_analytics.prune()"), { code: "42501" });
    assert.equal((await login.query("select count(*)::int as count from pg_prepared_statements")).rows[0].count, 0);
    console.log("PostgreSQL 17.6 native login, SCRAM, TLS identity checks, unnamed statements and fail-closed ACLs passed.");
  } finally {
    await login?.end();
    if (enabled) await admin.query("alter role oddsup_analytics_ingest nologin password null");
    await admin.end();
  }
}

main().catch((error: unknown) => {
  console.error("Local analytics transport check failed:", error instanceof Error ? error.message : "unknown error");
  process.exitCode = 1;
});
