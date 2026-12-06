import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const sql = readFileSync(
  new URL("../supabase/migrations/20261206000000_unified_price_quality.sql", import.meta.url),
  "utf8",
);

describe("unified price-quality migration", () => {
  it("classifies pre-migration observations as unverified", () => {
    expect(sql).toMatch(/quality_status text not null default 'unverified'/i);
    expect(sql).toMatch(/provenance text not null default 'legacy-unverified'/i);
  });

  it("rejects stale, wide, non-complementary, and non-BBO snapshot writes", () => {
    expect(sql).toMatch(/price_observed_at < p_observed_at - interval '15 seconds'/i);
    expect(sql).toMatch(/market\.max_spread not between 0 and 0\.10/i);
    expect(sql).toMatch(/market\.yes_best_ask - market\.yes_best_bid > market\.max_spread/i);
    expect(sql).toMatch(/market\.provenance = 'hyperliquid-bbo-dual'/i);
    expect(sql).toMatch(/abs\(\(market\.yes_probability \+ market\.no_probability\) - 1\) > 0\.000001/i);
    expect(sql).toMatch(/market\.provenance not in \('hyperliquid-bbo-yes', 'hyperliquid-bbo-no', 'hyperliquid-bbo-dual'\)/i);
  });

  it("exposes and ranks only qualified current and historical observations", () => {
    expect(sql).toMatch(/create or replace function public\.read_qualified_market_snapshot/i);
    expect(sql.match(/quality_status = 'qualified'/gi)?.length).toBeGreaterThanOrEqual(6);
    expect(sql).toMatch(/create or replace function public\.closest_market_probability_observations/i);
    expect(sql).toMatch(/create or replace function public\.read_market_movers_fallback/i);
  });
});
