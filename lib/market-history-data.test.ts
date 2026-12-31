import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/lib/supabase/public", () => ({ createPublicClient: () => ({ rpc: mocks.rpc }) }));

import { getMarketHistorySeries } from "./market-history-data";

const END = "2026-12-06T15:00:00.000Z";
const START = "2026-12-05T15:00:00.000Z";
const IDENTITY = `hip4:53053:${"a".repeat(64)}`;
const CONTINUITY = "2026-12-05T14:00:00.000Z";
const SECOND = "2026-12-05T15:05:04.000Z";
const THIRD = "2026-12-05T15:15:02.000Z";
const FOURTH = "2026-12-05T15:20:03.000Z";

function row(observedAt: string, probability: unknown, overrides: Record<string, unknown> = {}) {
  const bucketAt = new Date(Math.floor(Date.parse(observedAt) / 300_000) * 300_000).toISOString();
  return {
    market_id: "53053", market_identity_key: IDENTITY, bucket_at: bucketAt,
    observed_at: observedAt, ingested_at: observedAt, continuity_started_at: CONTINUITY,
    yes_probability: probability, ...overrides,
  };
}

describe("market history availability", () => {
  beforeEach(() => mocks.rpc.mockReset());

  it("uses the named one-market RPC and splits missing buckets and continuity changes", async () => {
    mocks.rpc.mockResolvedValue({ data: [
      row(START, 0.2),
      row(SECOND, "0.30"),
      row(THIRD, 0.3),
      row(FOURTH, 0, { continuity_started_at: FOURTH }),
    ], error: null });
    await expect(getMarketHistorySeries("53053", IDENTITY, END)).resolves.toEqual({
      startAt: Date.parse(START),
      endAt: Date.parse(END),
      partial: true,
      continuityInterrupted: true,
      segments: [
        [[Date.parse(START), 0.2], [Date.parse(SECOND), 0.3]],
        [[Date.parse(THIRD), 0.3]],
        [[Date.parse(FOURTH), 0]],
      ],
    });
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("read_market_detail_probability_history", {
      p_market_identity_key: IDENTITY, p_start_at: START, p_end_at: END,
    });
  });

  it("keeps complete time coverage when adjacent observations cross a continuity reset", async () => {
    const reset = "2026-12-06T03:00:00.000Z";
    mocks.rpc.mockResolvedValue({ data: Array.from({ length: 289 }, (_, i) => {
      const at = new Date(Date.parse(START) + i * 300_000).toISOString();
      return row(at, 0.4, { continuity_started_at: i >= 144 ? reset : CONTINUITY });
    }), error: null });
    const history = await getMarketHistorySeries("53053", IDENTITY, END);
    expect(history).toMatchObject({ partial: false, continuityInterrupted: true });
    expect(history?.segments.map((segment) => segment.length)).toEqual([144, 145]);
  });

  it("labels a genuinely missing interior bucket as partial", async () => {
    mocks.rpc.mockResolvedValue({ data: Array.from({ length: 289 }, (_, i) =>
      row(new Date(Date.parse(START) + i * 300_000).toISOString(), 0.4))
      .filter((_, i) => i !== 144), error: null });
    const history = await getMarketHistorySeries("53053", IDENTITY, END);
    expect(history).toMatchObject({ partial: true, continuityInterrupted: false });
    expect(history?.segments).toHaveLength(2);
  });

  it("labels a complete continuous window accurately", async () => {
    mocks.rpc.mockResolvedValue({ data: Array.from({ length: 289 }, (_, i) =>
      row(new Date(Date.parse(START) + i * 300_000).toISOString(), 0.4)), error: null });
    const history = await getMarketHistorySeries("53053", IDENTITY, END);
    expect(history?.partial).toBe(false);
    expect(history?.segments).toHaveLength(1);
  });

  it.each([
    [[row(START, 0.2, { market_id: "other" }), row(SECOND, 0.3)]],
    [[row(START, 0.2, { market_identity_key: IDENTITY.replace(/a/g, "b") }), row(SECOND, 0.3)]],
    [[row(SECOND, 0.3), row(START, 0.2)]],
    [[row(START, 0.2), row("2026-12-05T15:00:01.000Z", 0.3)]],
    [[row(START, 0.2)]],
    [[row(START, 0.2), row(SECOND, null)]],
    [[row(START, 0.2), row(SECOND, 1.5)]],
    [[row(START, 0.2), row(SECOND, 0.3, { continuity_started_at: THIRD })]],
    [[row(START, 0.2), row(SECOND, 0.3, { ingested_at: "2026-12-06T15:00:01.000Z" })]],
    [[row(START, 0.2), row(SECOND, 0.3, { ingested_at: "2026-12-05T15:05:20.000Z" })]],
  ])("rejects insufficient, mixed, unordered, duplicate and malformed observations", async (data) => {
    mocks.rpc.mockResolvedValue({ data, error: null });
    await expect(getMarketHistorySeries("53053", IDENTITY, END)).resolves.toBeUndefined();
  });

  it("rejects mismatched identities before querying and isolates RPC errors", async () => {
    await expect(getMarketHistorySeries("53054", IDENTITY, END)).resolves.toBeUndefined();
    expect(mocks.rpc).not.toHaveBeenCalled();
    mocks.rpc.mockRejectedValueOnce(new Error("timeout"))
      .mockResolvedValueOnce({ data: null, error: { code: "PGRST202" } });
    await expect(getMarketHistorySeries("53053", IDENTITY, END)).resolves.toBeUndefined();
    await expect(getMarketHistorySeries("53053", IDENTITY, END)).resolves.toBeUndefined();
  });
});
