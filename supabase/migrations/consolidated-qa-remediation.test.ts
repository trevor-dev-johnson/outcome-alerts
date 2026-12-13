import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const sql = readFileSync(new URL("./20261208000000_consolidated_qa_remediation.sql", import.meta.url), "utf8");

describe("consolidated QA database contract", () => {
  it("fences every worker mutation surface named by the remediation", () => {
    for (const name of [
      "checkpoint_alert_baseline_with_worker_lease",
      "insert_history_with_worker_lease",
      "publish_worker_market_snapshot_with_worker_lease",
      "prune_history_with_worker_lease",
      "prune_radar_events_with_worker_lease",
      "consume_telegram_connection_token_with_worker_lease",
    ]) {
      expect(sql).toContain(`create function public.${name}`);
    }
    expect(sql.match(/worker_runtime_lease_is_current\(p_holder_id\)/g)).toHaveLength(6);
  });

  it("revokes the missed legacy delivery overload and direct service-role writes", () => {
    expect(sql).toContain("public.complete_alert_delivery(uuid,uuid)");
    expect(sql).toContain("revoke insert,update,delete,truncate on public.alerts");
    expect(sql).toContain("revoke update on public.profiles from service_role");
  });

  it("exposes a versioned effective privilege contract rather than a column-only probe", () => {
    expect(sql).toContain("worker_database_contract_status");
    expect(sql).toContain("has_function_privilege('service_role'");
    expect(sql).toContain("has_table_privilege('service_role'");
    expect(sql).toContain("'contractVersion',2");
  });
});
