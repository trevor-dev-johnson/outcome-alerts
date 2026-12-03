import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  new URL("../supabase/migrations/20261202000000_market_probability_sparklines.sql", import.meta.url),
  "utf8",
);

describe("market sparkline RPC migration", () => {
  it("is a bounded fixed-window read over fully qualified observations", () => {
    expect(migration).toMatch(/cardinality\(p_market_ids\) > 300/i);
    expect(migration).toMatch(/generate_series\(0, 24\)/i);
    expect(migration).toMatch(/interval '24 hours'/i);
    expect(migration).toMatch(/interval '10 minutes'/i);
    expect(migration).toMatch(/observation\.observed_at - \(p_end_at - interval '24 hours'\)/i);
    expect(migration).toMatch(/from public\.market_probability_observations/i);
    expect(migration).not.toMatch(/\b(insert|update|delete|truncate|alter table|grant .* on (table )?public\.market_probability_observations)\b/i);
  });

  it("deduplicates and rejects invalid or abusive public inputs", () => {
    expect(migration).toMatch(/select distinct requested\.id/i);
    expect(migration).toMatch(/not isfinite\(p_end_at\)/i);
    expect(migration).toMatch(/p_end_at < current_timestamp - interval '10 minutes'/i);
    expect(migration).toMatch(/set statement_timeout = '5s'/i);
  });

  it("uses a fixed empty search path and grants only anonymous read execution", () => {
    expect(migration).toMatch(/security definer\s+set search_path = ''/i);
    expect(migration).toMatch(/revoke all on function public\.read_market_probability_sparklines_24h\(text\[\], timestamptz\)\s+from public, anon, authenticated, service_role;/i);
    expect(migration).toMatch(/grant execute on function public\.read_market_probability_sparklines_24h\(text\[\], timestamptz\)\s+to anon;/i);
  });
});
