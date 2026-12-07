import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/lib/supabase/public", () => ({ createPublicClient: () => ({ rpc: mocks.rpc }) }));

import { getMarketHistorySeries } from "./market-history-data";

const END = "2026-12-06T15:00:00.000Z";
const START = "2026-12-05T15:00:00.000Z";
const IDENTITY = `hip4:53053:${"a".repeat(64)}`;
const CONTINUITY = "2026-12-05T14:00:00.000Z";
const SECOND = "2026-12-05T15:05:00.000Z";

function row(observedAt: string, probability: number, overrides: Record<string, unknown> = {}) {
  const bucketAt = new Date(Math.floor(Date.parse(observedAt) / 300_000) * 300_000).toISOString();
  return {
    market_id: "53053", market_identity_key: IDENTITY, bucket_at: bucketAt,
    observed_at: observedAt, ingested_at: observedAt, continuity_started_at: CONTINUITY,
    yes_probability: probability, ...overrides,
  };
}

describe("market history availability", () => {
  beforeEach(() => {
    mocks.rpc.mockReset();
  });

  it("returns a bounded, ordered qualified series", async () => {
    mocks.rpc.mockResolvedValue({ data: [
      row(START, 0.2),
      row(SECOND, 0.3),
    ], error: null });
    await expect(getMarketHistorySeries("53053", IDENTITY, END, CONTINUITY)).resolves.toEqual([
      [Date.parse(START), 0.2],
      [Date.parse(SECOND), 0.3],
    ]);
    expect(mocks.rpc).toHaveBeenCalledWith("read_history_integrity_probability_series", {
      p_market_ids: [IDENTITY], p_start_at: START, p_end_at: END,
      p_continuity_started_at: CONTINUITY,
    });
  });

  it.each([
    [[row(START, 0.2, { market_id: "other" }), row(SECOND, 0.3)]],
    [[row(SECOND, 0.3), row(START, 0.2)]],
    [[row(START, 0.2)]],
    [[row(START, 0.2), row(SECOND, 1.5)]],
    [[row(START, 0.2), row("2026-12-05T15:10:00.000Z", 0.3, { continuity_started_at: "2026-12-05T15:06:00.000Z" })]],
    [[row(START, 0.2), row("2026-12-05T15:10:00.000Z", 0.3)]],
    [[row(START, 0.2), row(SECOND, 0.3, { ingested_at: "2026-12-06T15:00:01.000Z" })]],
    [[row(START, 0.2), row(SECOND, 0.3, { ingested_at: "2026-12-05T15:05:16.000Z" })]],
  ])("rejects partial, mixed, unordered, and malformed series", async (data) => {
    mocks.rpc.mockResolvedValue({ data, error: null });
    await expect(getMarketHistorySeries("53053", IDENTITY, END, CONTINUITY)).resolves.toBeUndefined();
  });

  it("isolates history timeouts and upstream failures", async () => {
    mocks.rpc.mockRejectedValue(new Error("timeout"));
    await expect(getMarketHistorySeries("53053", IDENTITY, END, CONTINUITY)).resolves.toBeUndefined();
  });
});
