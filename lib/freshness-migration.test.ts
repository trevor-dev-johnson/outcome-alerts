import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const sql = readFileSync(
  new URL("../supabase/migrations/20261206010000_snapshot_freshness_contract.sql", import.meta.url),
  "utf8",
);

describe("snapshot freshness migration", () => {
  it("requires a complete, wholly current qualified batch", () => {
    expect(sql).toMatch(/snapshot_market_count integer/i);
    expect(sql).toMatch(/counted\.quality_status = 'qualified'/i);
    expect(sql).toMatch(/counted\.price_observed_at between[\s\S]*?make_interval\(secs => p_max_age_seconds\)/i);
    expect(sql).toMatch(/\) = batch\.market_count/i);
  });

  it("retains the public read-only ACL and rejects future observations", () => {
    expect(sql).toMatch(/market\.price_observed_at between[\s\S]*?and current_timestamp/i);
    expect(sql).toMatch(/revoke all on function public\.read_qualified_market_snapshot\(integer\) from public, anon, authenticated/i);
    expect(sql).toMatch(/grant execute on function public\.read_qualified_market_snapshot\(integer\) to anon, authenticated, service_role/i);
  });

  it("anchors last-known Movers to price time rather than publication time", () => {
    expect(sql).toMatch(/create function public\.read_market_movers_fallback/i);
    expect(sql).toMatch(/min\(market\.price_observed_at\) as price_observed_at/i);
    expect(sql).toMatch(/snapshot\.price_observed_at - v_duration/i);
    expect(sql).toMatch(/counted\.price_observed_at between[\s\S]*?current_timestamp/i);
  });

  it("exposes only qualified, bounded history series", () => {
    expect(sql).toMatch(/create or replace function public\.read_market_probability_series/i);
    expect(sql).toMatch(/observation\.quality_status = 'qualified'/i);
    expect(sql).toMatch(/p_end_at - p_start_at > interval '48 hours'/i);
    expect(sql).toMatch(/cardinality\(p_market_ids\) < 1 or cardinality\(p_market_ids\) > 50/i);
  });
});
