import { afterEach, describe, expect, it, vi } from "vitest";
import { rpcWithTimeout } from "./rpc";

afterEach(() => {
  vi.useRealTimers();
});

describe("public RPC deadlines", () => {
  it("passes an abort signal and resolves a successful request", async () => {
    const abortSignal = vi.fn(async (signal: AbortSignal) => {
      void signal;
      return { data: [1], error: null };
    });
    const client = { rpc: vi.fn(() => ({ abortSignal })) };
    await expect(rpcWithTimeout<number[]>(client as never, "read", {}, 25)).resolves.toEqual({ data: [1], error: null });
    expect(abortSignal.mock.calls[0][0]).toBeInstanceOf(AbortSignal);
  });

  it("aborts and rejects a request that exceeds its deadline", async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const client = {
      rpc: vi.fn(() => ({
        abortSignal: (value: AbortSignal) => {
          signal = value;
          return new Promise(() => undefined);
        },
      })),
    };
    const request = rpcWithTimeout(client as never, "read", {}, 25);
    const assertion = expect(request).rejects.toThrow("timed out");
    await vi.advanceTimersByTimeAsync(25);
    await assertion;
    expect(signal?.aborted).toBe(true);
  });
});
