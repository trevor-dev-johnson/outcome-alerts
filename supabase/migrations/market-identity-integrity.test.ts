import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

const migrationUrl = new URL("./20261207000000_market_identity_integrity.sql", import.meta.url);

describe("Phase 2D market identity migration", () => {
  it("preserves legacy records without guessing a canonical identity", async () => {
    const sql = await readFile(migrationUrl, "utf8");
    expect(sql).toContain("set market_identity_key = 'legacy:' || market_id");
    expect(sql).toContain("quality_status = 'unverified'");
    expect(sql).not.toMatch(/update public\.alerts[\s\S]*set market_identity_key/i);
  });

  it("requires identity-aware reads, publications, and delivery claims", async () => {
    const sql = await readFile(migrationUrl, "utf8");
    for (const contract of [
      "publish_market_current_snapshot_with_identity",
      "read_identity_qualified_market_snapshot",
      "closest_identity_market_probability_observations",
      "read_identity_market_probability_series",
      "read_identity_market_movers_fallback",
      "claim_alert_delivery_for_identity",
      "claim_radar_event_with_identity",
    ]) expect(sql).toContain(contract);
    expect(sql).toContain("revoke execute on function public.claim_alert_delivery_for_generation");
    expect(sql).toContain("revoke execute on function public.claim_radar_event(");
  });

  it("persists the verified identity on Radar events after a successful claim", async () => {
    const sql = await readFile(migrationUrl, "utf8");
    expect(sql).toContain("update public.radar_events set market_identity_key=p_market_identity_key where id=p_event");
  });
});
