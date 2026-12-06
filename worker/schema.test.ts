import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import { checkWorkerSchemaCompatibility } from "./schema";

function client(results: Array<{ error: unknown }>) {
  const from = vi.fn(() => ({
    select: vi.fn(() => ({
      limit: vi.fn(async () => results.shift() ?? { error: null }),
    })),
  }));
  return { client: { from } as unknown as SupabaseClient, from };
}

describe("worker schema compatibility", () => {
  it("checks only the required alert and claim projections", async () => {
    const fake = client([{ error: null }, { error: null }]);
    await expect(checkWorkerSchemaCompatibility(fake.client)).resolves.toBe("compatible");
    expect(fake.from).toHaveBeenNthCalledWith(1, "alerts");
    expect(fake.from).toHaveBeenNthCalledWith(2, "alert_delivery_claims");
  });

  it("fails closed for a missing required column", async () => {
    const fake = client([{ error: { code: "42703" } }, { error: null }]);
    await expect(checkWorkerSchemaCompatibility(fake.client)).resolves.toBe("incompatible");
  });

  it("reports unknown when the probe cannot complete", async () => {
    const fake = {
      from: vi.fn(() => { throw new Error("connection unavailable"); }),
    } as unknown as SupabaseClient;
    await expect(checkWorkerSchemaCompatibility(fake)).resolves.toBe("unknown");
  });
});
