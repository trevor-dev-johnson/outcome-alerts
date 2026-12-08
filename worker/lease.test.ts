import { describe, expect, it, vi } from "vitest";
import { createSupabaseWorkerLease } from "./lease";

describe("worker runtime lease", () => {
  it("uses one opaque holder for acquire, renew, and release", async () => {
    const abortSignal = vi.fn(async () => ({ data: true, error: null }));
    const rpc = vi.fn(() => ({ abortSignal }));
    const lease = createSupabaseWorkerLease({ rpc } as never, {
      holderId: "11111111-1111-4111-8111-111111111111",
      ttlSeconds: 60,
      retry: { maxAttempts: 1 },
    });
    await expect(lease.acquire()).resolves.toBe(true);
    await expect(lease.renew()).resolves.toBe(true);
    await expect(lease.release()).resolves.toBeUndefined();
    expect(lease.holderId).toBe("11111111-1111-4111-8111-111111111111");
    expect(rpc).toHaveBeenNthCalledWith(1, "acquire_worker_runtime_lease", {
      p_holder_id: "11111111-1111-4111-8111-111111111111", p_ttl_seconds: 60,
    });
    expect(rpc).toHaveBeenNthCalledWith(2, "renew_worker_runtime_lease", {
      p_holder_id: "11111111-1111-4111-8111-111111111111",
    });
    expect(rpc).toHaveBeenNthCalledWith(3, "release_worker_runtime_lease", {
      p_holder_id: "11111111-1111-4111-8111-111111111111",
    });
  });

  it("fails closed when acquire is rejected or unavailable", async () => {
    const rejected = createSupabaseWorkerLease({ rpc: vi.fn(() => ({ abortSignal: async () => ({ data: false, error: null }) })) } as never,
      { retry: { maxAttempts: 1 } });
    await expect(rejected.acquire()).resolves.toBe(false);
    const unavailable = createSupabaseWorkerLease({ rpc: vi.fn(() => ({ abortSignal: async () => ({ data: null, error: new Error("offline") }) })) } as never,
      { retry: { maxAttempts: 1 } });
    await expect(unavailable.acquire()).rejects.toThrow("offline");
  });
});
