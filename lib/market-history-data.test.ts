import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/lib/supabase/public", () => ({ createPublicClient: () => ({ rpc: mocks.rpc }) }));

import { getMarketHistorySeries } from "./market-history-data";

const END = "2026-12-06T15:00:00.000Z";
const START = "2026-12-05T15:00:00.000Z";
const IDENTITY = `hip4:53053:${"a".repeat(64)}`;

describe("market history availability", () => {
  beforeEach(() => {
    mocks.rpc.mockReset();
  });

  it("returns a bounded, ordered qualified series", async () => {
    mocks.rpc.mockResolvedValue({ data: [
      { market_id: "53053", market_identity_key: IDENTITY, observed_at: START, yes_probability: 0.2 },
      { market_id: "53053", market_identity_key: IDENTITY, observed_at: END, yes_probability: 0.3 },
    ], error: null });
    await expect(getMarketHistorySeries("53053", IDENTITY, END)).resolves.toEqual([
      [Date.parse(START), 0.2],
      [Date.parse(END), 0.3],
    ]);
    expect(mocks.rpc).toHaveBeenCalledWith("read_identity_market_probability_series", {
      p_market_ids: [IDENTITY], p_start_at: START, p_end_at: END,
    });
  });

  it.each([
    [[{ market_id: "other", observed_at: START, yes_probability: 0.2 }, { market_id: "53053", observed_at: END, yes_probability: 0.3 }]],
    [[{ market_id: "53053", observed_at: END, yes_probability: 0.3 }, { market_id: "53053", observed_at: START, yes_probability: 0.2 }]],
    [[{ market_id: "53053", observed_at: START, yes_probability: 0.2 }]],
    [[{ market_id: "53053", observed_at: START, yes_probability: 0.2 }, { market_id: "53053", observed_at: END, yes_probability: 1.5 }]],
  ])("rejects partial, mixed, unordered, and malformed series", async (data) => {
    mocks.rpc.mockResolvedValue({ data, error: null });
    await expect(getMarketHistorySeries("53053", IDENTITY, END)).resolves.toBeUndefined();
  });

  it("isolates history timeouts and upstream failures", async () => {
    mocks.rpc.mockRejectedValue(new Error("timeout"));
    await expect(getMarketHistorySeries("53053", IDENTITY, END)).resolves.toBeUndefined();
  });
});
