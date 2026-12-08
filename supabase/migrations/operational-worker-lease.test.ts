import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

const sql = await readFile(new URL("./20261207020000_operational_worker_lease.sql", import.meta.url), "utf8");

describe("operational worker lease migration", () => {
  it("provides one expiring service-only worker lease", () => {
    expect(sql).toContain("create table public.worker_runtime_leases");
    expect(sql).toContain("lease_name text primary key");
    expect(sql).toContain("where public.worker_runtime_leases.expires_at <= clock_timestamp()");
    expect(sql).toContain("and holder_id=p_holder_id and expires_at > clock_timestamp()");
    expect(sql).toContain("from public,anon,authenticated");
    expect(sql).toContain("to service_role");
    expect(sql).toContain("claim_alert_delivery_with_worker_lease");
    expect(sql).toContain("complete_alert_delivery_with_worker_lease");
    expect(sql).toContain("claim_radar_event_with_worker_lease");
    expect(sql).toContain("begin_radar_delivery_with_worker_lease");
    expect(sql).toContain("finish_radar_delivery_with_worker_lease");
    expect(sql).toContain("revoke execute on function public.claim_alert_delivery_for_identity");
    expect(sql).toContain("public.complete_alert_delivery_for_generation");
    expect(sql).toContain("public.claim_radar_event_with_identity");
  });
});
