import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

const migration = (name: string) => readFile(new URL(`./${name}`, import.meta.url), "utf8");

describe("Phase 2B through 2E historical migration chain", () => {
  it("preserves the cumulative qualification, freshness, identity, and temporal contracts", async () => {
    const [phase2b, phase2c, phase2d, phase2e] = await Promise.all([
      migration("20261206000000_unified_price_quality.sql"),
      migration("20261206010000_snapshot_freshness_contract.sql"),
      migration("20261207000000_market_identity_integrity.sql"),
      migration("20261207010000_historical_data_integrity.sql"),
    ]);
    expect(phase2b).toContain("quality_status text not null default 'unverified'");
    expect(phase2c).toContain("read_market_probability_series");
    expect(phase2d).toContain("set market_identity_key = 'legacy:' || market_id");
    expect(phase2e).toContain("add column ingested_at timestamptz");
    expect(phase2e).toContain("add column continuity_started_at timestamptz");
  });

  it("requires trustworthy timestamps and canonical identity only for qualified rows", async () => {
    const sql = await migration("20261207010000_historical_data_integrity.sql");
    expect(sql).toMatch(/quality_status <> 'qualified' or[\s\S]*continuity_started_at <= observed_at[\s\S]*observed_at <= ingested_at/i);
    expect(sql).toContain("ingested_at - observed_at <= interval '15 seconds'");
    expect(sql).toContain("market_identity_key ~ ('^hip4:' || market_id || ':[0-9a-f]{64}$')");
    expect(sql).not.toMatch(/update public\.market_probability_observations[\s\S]*ingested_at/i);
  });

  it("exposes only identity-qualified continuous history through bounded RPCs", async () => {
    const sql = await migration("20261207010000_historical_data_integrity.sql");
    for (const contract of [
      "publish_history_integrity_market_snapshot",
      "read_history_integrity_market_snapshot",
      "closest_history_integrity_observations",
      "read_history_integrity_probability_series",
      "read_history_integrity_movers_fallback",
    ]) expect(sql).toContain(contract);
    expect(sql).toContain("o.quality_status='qualified'");
    expect(sql).toContain("o.continuity_started_at=m.continuity_started_at");
    expect(sql).toContain("c.continuity_started_at<>b.continuity_started_at");
  });

  it("adds the identity/time access path required by history, Movers, and Radar", async () => {
    const sql = await migration("20261207010000_historical_data_integrity.sql");
    expect(sql).toMatch(/create index market_probability_identity_qualified_time[\s\S]*\(market_identity_key, observed_at desc\)/i);
    expect(sql).toContain("include (bucket_at, ingested_at, continuity_started_at, yes_probability)");
  });
});
