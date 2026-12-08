import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createRadarStore } from "./radar";

describe("Radar history read bounds", () => {
  it("uses lease-fenced RPCs for every Radar delivery transition", async () => {
    const rpc = vi.fn((name: string, args: Record<string, unknown>) => {
      expect(args.p_holder_id).toBe("lease-holder");
      return {
        abortSignal: async () => ({ data: name.includes("begin") ? 123 : name.includes("finish") ? null : true, error: null }),
      };
    });
    const store = createRadarStore({ rpc } as unknown as SupabaseClient, "lease-holder");
    const candidate = {
      subscription: { id: "sub", generation: 1 },
      market: { id: "1", identityKey: `hip4:1:${"a".repeat(64)}` },
      current: { bucket_at: "current" }, baseline: { bucket_at: "baseline" },
    } as never;
    await expect(store.claim(candidate, "event")).resolves.toBe(true);
    await expect(store.begin("event")).resolves.toBe(123);
    await expect(store.finish("event", "sent")).resolves.toBeUndefined();
    expect(rpc.mock.calls.map(([name]) => name)).toEqual([
      "claim_radar_event_with_worker_lease",
      "begin_radar_delivery_with_worker_lease",
      "finish_radar_delivery_with_worker_lease",
    ]);
    for (const [, args] of rpc.mock.calls) expect(args).toEqual(expect.objectContaining({ p_holder_id: "lease-holder" }));
  });

  it.each([299, 300, 301, 329, 600, 900])("batches %i IDs and never exceeds two in-flight reads", async (count) => {
    const ids = Array.from({ length: count }, (_, i) => String(i));
    let active = 0, peak = 0;
    const batches: string[][] = [];
    const read = async (batch: string[]) => {
      active++; peak = Math.max(peak, active); batches.push(batch);
      await new Promise((resolve) => setTimeout(resolve, 1)); active--;
      return { data: batch.map((market_id) => ({ market_id })), error: null };
    };
    let pending: string[] = [];
    const client = {
      rpc: vi.fn((_name, args) => ({ abortSignal: () => read(args.p_market_ids) })),
      from: vi.fn(() => ({ select: () => ({ in: (_field: string, batch: string[]) => {
        pending = batch;
        const captured = pending;
        const chain = { eq: () => chain, abortSignal: () => read(captured) };
        return chain;
      } }) })),
    };
    const result = await createRadarStore(client as unknown as SupabaseClient, "lease-holder").observations(ids, "bucket", ["5m", "1h", "24h"], Date.now());
    expect(peak).toBeLessThanOrEqual(2);
    expect(batches.every((b) => b.length <= 300)).toBe(true);
    expect(client.rpc).toHaveBeenCalledTimes(Math.ceil(count / 300) * 3);
    for (const rows of [result.current, ...Object.values(result.history)])
      expect(rows!.map((r) => r.market_id).sort()).toEqual([...ids].sort());
  });
  it("rejects oversized universes before a query", async () => {
    const client = { rpc: vi.fn(), from: vi.fn() };
    await expect(createRadarStore(client as unknown as SupabaseClient, "lease-holder").observations(Array(901).fill("1"), "bucket", ["5m"], Date.now())).rejects.toThrow("radar_market_limit");
    expect(client.from).not.toHaveBeenCalled();
  });
  it("detects server-side subscription truncation rather than processing a partial audience", async () => {
    const result = { data: Array(1000).fill({}), error: null, count: 1001 };
    const client = { from: () => ({ select: () => ({ eq: () => ({ order: () => ({ limit: () => ({ abortSignal: async () => result }) }) }) }) }) };
    await expect(createRadarStore(client as unknown as SupabaseClient, "lease-holder").subscriptions()).rejects.toThrow("radar_subscription_limit");
  });
});
