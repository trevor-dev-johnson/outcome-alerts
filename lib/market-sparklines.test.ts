import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  hasSupabaseEnv: vi.fn(() => true),
  rpc: vi.fn(),
  cache: new Map<string, { storedAt: number; value: Promise<unknown> }>(),
  cacheOptions: null as null | { revalidate?: number; tags?: string[] },
}));

vi.mock("next/cache", () => ({
  unstable_cache: <T extends (...args: never[]) => unknown>(
    callback: T,
    keyParts: string[],
    options: { revalidate?: number; tags?: string[] },
  ) => {
    mocks.cacheOptions = options;
    return (...args: Parameters<T>) => {
      const key = JSON.stringify([keyParts, args]);
      const existing = mocks.cache.get(key);
      const ttlMs = (options.revalidate ?? 0) * 1_000;
      if (existing && Date.now() - existing.storedAt < ttlMs) return existing.value;
      const value = Promise.resolve(callback(...args));
      mocks.cache.set(key, { storedAt: Date.now(), value });
      return value;
    };
  },
}));
vi.mock("@/lib/env", () => ({ hasSupabaseEnv: mocks.hasSupabaseEnv }));
vi.mock("@/lib/supabase/public", () => ({ createPublicClient: () => ({ rpc: mocks.rpc }) }));

import {
  getMarketSparklines24h,
  SPARKLINE_CACHE_SECONDS,
  validateMarketSparklineSeries,
} from "@/lib/market-sparklines";
import type { MarketMovement24hByMarket } from "@/lib/market-movements";
import type { MarketSnapshot } from "@/lib/types";

const endAt = "2026-12-02T17:00:00.000Z";
const endAtMs = Date.parse(endAt);

function rawSeries(missing: number[] = [], probability = (index: number) => 0.3 + index / 100) {
  return Array.from({ length: 25 }, (_, index) => missing.includes(index)
    ? null
    : [index * 3_600, probability(index)]);
}

function snapshot(count: number, source: MarketSnapshot["source"] = "live"): MarketSnapshot {
  return {
    source,
    fetchedAt: endAt,
    volume24hUsd: 0,
    markets: Array.from({ length: count }, (_, index) => ({
      id: String(index + 1),
      name: `Market ${index + 1}`,
      yesCoin: `#${index * 2}`,
      noCoin: `#${index * 2 + 1}`,
      yesPrice: 0.5,
      noPrice: 0.5,
    })),
  };
}

function movements(count: number): MarketMovement24hByMarket {
  return Object.fromEntries(Array.from({ length: count }, (_, index) => [String(index + 1), {
    deltaPoints: 1,
    direction: "up" as const,
    currentObservedAt: endAt,
    historicalObservedAt: "2026-12-01T17:00:00.000Z",
  }]));
}

describe("24-hour market sparkline validation", () => {
  it("accepts actual well-spaced observations and preserves gaps", () => {
    const value = validateMarketSparklineSeries(rawSeries([6, 7, 13, 20]), endAt);
    expect(value).not.toBeNull();
    expect(value?.[6]).toBeNull();
    expect(value?.[8]).toEqual([endAtMs - 86_400_000 + 8 * 3_600_000, 0.38]);
  });

  it("rejects missing starting/recent observations, sparse series, and long gaps", () => {
    expect(validateMarketSparklineSeries(rawSeries([0]), endAt)).toBeNull();
    expect(validateMarketSparklineSeries(rawSeries([24]), endAt)).toBeNull();
    expect(validateMarketSparklineSeries(rawSeries([3, 6, 9, 12, 15, 18, 21, 22]), endAt)).toBeNull();
    expect(validateMarketSparklineSeries(rawSeries([10, 11, 12]), endAt)).toBeNull();
  });

  it("rejects malformed, out-of-range, out-of-tolerance, and non-monotonic samples", () => {
    const outOfRange = rawSeries(); outOfRange[4] = [4 * 3_600, 1.1];
    const outOfTolerance = rawSeries(); outOfTolerance[4] = [4 * 3_600 + 601, 0.4];
    const reversed = rawSeries(); reversed[4] = [2 * 3_600, 0.4];
    expect(validateMarketSparklineSeries(outOfRange, endAt)).toBeNull();
    expect(validateMarketSparklineSeries(outOfTolerance, endAt)).toBeNull();
    expect(validateMarketSparklineSeries(reversed, endAt)).toBeNull();
    expect(validateMarketSparklineSeries(rawSeries().slice(1), endAt)).toBeNull();
  });
});

describe("batched market sparkline loading", () => {
  beforeEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
    mocks.cache.clear();
    mocks.hasSupabaseEnv.mockReturnValue(true);
    mocks.rpc.mockImplementation(async (_name, args: { p_market_ids: string[] }) => ({
      data: args.p_market_ids.map((marketId) => ({ market_id: marketId, samples: rawSeries() })),
      error: null,
    }));
  });
  afterEach(() => vi.useRealTimers());

  it("uses one compact public RPC per 300 IDs with at most two concurrent batches", async () => {
    let active = 0;
    let maximumActive = 0;
    mocks.rpc.mockImplementation(async (_name, args: { p_market_ids: string[] }) => {
      active += 1;
      maximumActive = Math.max(maximumActive, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      return { data: args.p_market_ids.map((marketId) => ({ market_id: marketId, samples: rawSeries() })), error: null };
    });

    const result = await getMarketSparklines24h(snapshot(601), movements(601));

    expect(Object.keys(result)).toHaveLength(601);
    expect(mocks.rpc).toHaveBeenCalledTimes(3);
    expect(mocks.rpc.mock.calls.map((call) => call[1].p_market_ids.length)).toEqual([300, 300, 1]);
    expect(maximumActive).toBe(2);
  });

  it("caches identical series reads for 60 seconds", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-02T17:00:20.000Z"));
    await getMarketSparklines24h(snapshot(2), movements(2));
    await getMarketSparklines24h(snapshot(2), movements(2));
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    expect(mocks.cacheOptions).toEqual(expect.objectContaining({ revalidate: SPARKLINE_CACHE_SECONDS }));

    vi.setSystemTime(new Date("2026-12-02T17:01:21.000Z"));
    await getMarketSparklines24h(snapshot(2), movements(2));
    expect(mocks.rpc).toHaveBeenCalledTimes(2);
  });

  it("queries only live markets with trustworthy 24-hour movement and fails closed", async () => {
    const partialMovement = movements(3);
    partialMovement["3"] = { ...partialMovement["3"], historicalObservedAt: "2026-12-01T16:30:00.000Z" };
    const result = await getMarketSparklines24h(snapshot(3), partialMovement);
    expect(Object.keys(result)).toEqual(["1", "2"]);
    expect(mocks.rpc.mock.calls[0][0]).toBe("read_market_probability_sparklines_24h");
    expect(mocks.rpc.mock.calls[0][1]).toMatchObject({ p_market_ids: ["1", "2"], p_end_at: endAt });

    mocks.cache.clear();
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { code: "57014" } });
    expect(await getMarketSparklines24h(snapshot(1), movements(1))).toEqual({});
    expect(await getMarketSparklines24h(snapshot(901), movements(901))).toEqual({});
  });

  it("does not query without public Supabase configuration or for non-live data", async () => {
    mocks.hasSupabaseEnv.mockReturnValue(false);
    expect(await getMarketSparklines24h(snapshot(1), movements(1))).toEqual({});
    mocks.hasSupabaseEnv.mockReturnValue(true);
    expect(await getMarketSparklines24h(snapshot(1, "stale"), movements(1))).toEqual({});
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("omits invalid and duplicate response rows instead of trusting them", async () => {
    mocks.rpc.mockResolvedValueOnce({
      data: [
        { market_id: "1", samples: rawSeries() },
        { market_id: "1", samples: rawSeries() },
        { market_id: "2", samples: rawSeries([10, 11, 12]) },
        { market_id: "not-requested", samples: rawSeries() },
      ],
      error: null,
    });
    expect(await getMarketSparklines24h(snapshot(2), movements(2))).toEqual({});
  });
});
