import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import { checkWorkerSchemaCompatibility } from "./schema";

function client(results: Array<{ error: unknown }>) {
  const from = vi.fn((table?: string) => {
    void table;
    return {
      select: vi.fn(() => ({
        limit: vi.fn(async () => results.shift() ?? { error: null }),
      })),
    };
  });
  const rpc = vi.fn(async () => ({
    data: { compatible: true, contractVersion: 2, requiredPrivileges: true, legacyRevocations: true, directWritesRevoked: true },
    error: null,
  }));
  return { client: { from, rpc } as unknown as SupabaseClient, from, rpc };
}

describe("worker schema compatibility", () => {
  it("checks alert delivery and both identity-qualified observation stores", async () => {
    const fake = client([{ error: null }, { error: null }, { error: null }, { error: null }]);
    await expect(checkWorkerSchemaCompatibility(fake.client)).resolves.toBe("compatible");
    expect(fake.from).toHaveBeenNthCalledWith(1, "alerts");
    expect(fake.from).toHaveBeenNthCalledWith(2, "alert_delivery_claims");
    expect(fake.from).toHaveBeenNthCalledWith(3, "market_probability_observations");
    expect(fake.from).toHaveBeenNthCalledWith(4, "market_current_snapshot_markets");
    expect(fake.rpc).toHaveBeenCalledWith("worker_database_contract_status");
  });

  it("accepts the contract when direct lease-table access is intentionally denied", async () => {
    const fake = client([{ error: null }, { error: null }, { error: null }, { error: null }]);
    fake.from.mockImplementation((table?: string) => {
      if (table === "worker_runtime_leases") throw new Error("lease table access must remain denied");
      return {
        select: vi.fn(() => ({
          limit: vi.fn(async () => ({ error: null })),
        })),
      };
    });

    await expect(checkWorkerSchemaCompatibility(fake.client)).resolves.toBe("compatible");
    expect(fake.from).not.toHaveBeenCalledWith("worker_runtime_leases");
    expect(fake.rpc).toHaveBeenCalledWith("worker_database_contract_status");
  });

  it.each([
    ["contractVersion", 1], ["requiredPrivileges", false], ["legacyRevocations", false], ["directWritesRevoked", false],
  ])("fails closed when database contract %s is invalid", async (field, value) => {
    const fake = client(Array.from({ length: 4 }, () => ({ error: null })));
    fake.rpc.mockResolvedValue({
      data: { compatible: true, contractVersion: 2, requiredPrivileges: true, legacyRevocations: true, directWritesRevoked: true, [field]: value },
      error: null,
    });
    await expect(checkWorkerSchemaCompatibility(fake.client)).resolves.toBe("incompatible");
  });

  it.each([0, 1, 2, 3])("fails closed when required schema projection %i is missing", async (missing) => {
    const results = Array.from({ length: 4 }, (_, index) => ({ error: index === missing ? { code: "42703" } : null }));
    const fake = client(results);
    await expect(checkWorkerSchemaCompatibility(fake.client)).resolves.toBe("incompatible");
  });

  it("reports unknown when the probe cannot complete", async () => {
    const fake = {
      from: vi.fn(() => { throw new Error("connection unavailable"); }),
    } as unknown as SupabaseClient;
    await expect(checkWorkerSchemaCompatibility(fake)).resolves.toBe("unknown");
  });
});
