import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getMarketsWithFallback: vi.fn(),
  hasSupabaseEnv: vi.fn(() => true),
  createPublicClient: vi.fn(),
}));

vi.mock("@/lib/hyperliquid/client", () => ({
  getMarketsForMovers: mocks.getMarketsWithFallback,
}));
vi.mock("@/lib/env", () => ({ hasSupabaseEnv: mocks.hasSupabaseEnv }));
vi.mock("@/lib/supabase/public", () => ({ createPublicClient: mocks.createPublicClient }));

import {
  getMoversSnapshot,
  MOVERS_HISTORY_MAX_CONCURRENCY,
} from "./movers-data";
import { deriveMarketMovements24h } from "./market-movements";
import { MAX_MOVER_TOTAL_MARKET_IDS, type MoverWindow } from "./movers";

const FETCHED_AT = "2026-09-30T12:00:00.000Z";
const CONTINUITY_STARTED_AT = "2026-09-29T00:00:00.000Z";

function marketSnapshot(source: "live" | "stale" | "preview" = "live") {
  return {
    source,
    fetchedAt: FETCHED_AT,
    markets: [{
      id: "101",
      identityKey: `hip4:101:${"a".repeat(64)}`,
      name: "Will it happen?",
      yesCoin: "#1010",
      noCoin: "#1011",
      yesPrice: 0.6,
      noPrice: 0.4,
      priceObservedAt: FETCHED_AT,
      priceContinuityStartedAt: CONTINUITY_STARTED_AT,
      closesAt: "2026-10-01T00:00:00.000Z",
    }],
  };
}

function marketSnapshotWithCount(count: number) {
  return {
    ...marketSnapshot(),
    markets: Array.from({ length: count }, (_, index) => {
      const id = String(index + 1).padStart(4, "0");
      return {
        ...marketSnapshot().markets[0],
        id,
        identityKey: `hip4:${id}:${"a".repeat(64)}`,
        name: `Market ${id}`,
        yesPrice: index === count - 1 ? 0.99 : 0.6,
      };
    }),
  };
}

function historyForRpcArgs(args: {
  p_market_ids: string[];
  p_target_at: string;
}) {
  return args.p_market_ids.map((identityKey) => {
    const marketId = identityKey.split(":")[1];
    return {
    market_id: marketId,
    market_identity_key: identityKey,
    bucket_at: args.p_target_at,
    observed_at: args.p_target_at,
    ingested_at: args.p_target_at,
    continuity_started_at: CONTINUITY_STARTED_AT,
    yes_probability: marketId === "0329" ? 0.1 : 0.5,
  }; });
}

describe("public Movers data access", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date(FETCHED_AT));
    mocks.hasSupabaseEnv.mockReturnValue(true);
    mocks.getMarketsWithFallback.mockResolvedValue(marketSnapshot());
    mocks.createPublicClient.mockReturnValue({
      rpc: vi.fn(async () => ({ data: [], error: null })),
    });
  });

  function durableRows(overrides: Record<string, unknown> = {}) {
    return [{
      snapshot_observed_at: FETCHED_AT,
      snapshot_market_count: 1,
      market_id: "101",
      market_identity_key: `hip4:101:${"a".repeat(64)}`,
      market_name: "Will it happen?",
      category: "Sports",
      venue: "out",
      protocol_native: false,
      closes_at: "2026-10-01T00:00:00.000Z",
      yes_probability: 0.6,
      no_probability: 0.4,
      price_observed_at: FETCHED_AT,
      continuity_started_at: CONTINUITY_STARTED_AT,
      historical_bucket_at: "2026-09-30T11:55:00.000Z",
      historical_observed_at: "2026-09-30T11:55:00.000Z",
      historical_ingested_at: "2026-09-30T11:55:00.000Z",
      historical_continuity_started_at: CONTINUITY_STARTED_AT,
      historical_yes_probability: 0.5,
      ...overrides,
    }];
  }

  it("reads only shared market history and never user-owned tables", async () => {
    const data = [{
      market_id: "101",
      market_identity_key: `hip4:101:${"a".repeat(64)}`,
      bucket_at: "2026-09-30T11:00:00.000Z",
      observed_at: "2026-09-30T11:00:00.000Z",
      ingested_at: "2026-09-30T11:00:00.000Z",
      continuity_started_at: CONTINUITY_STARTED_AT,
      yes_probability: 0.5,
      user_id: "must-not-enter-cache-output",
    }];
    const rpc = vi.fn(async () => ({ data, error: null }));
    const from = vi.fn();
    mocks.createPublicClient.mockReturnValue({ rpc, from });

    const result = await getMoversSnapshot("1h", Date.parse(FETCHED_AT));

    expect(result.state).toBe("live");
    expect(result.movers[0].deltaPoints).toBe(10);
    expect(from).not.toHaveBeenCalled();
    expect(rpc).toHaveBeenCalledWith("read_guarded_hour_mover_baselines", {
      p_market_ids: [`hip4:101:${"a".repeat(64)}`],
      p_target_at: "2026-09-30T11:00:00.000Z",
      p_tolerance_seconds: 300,
      p_continuity_started_at: [CONTINUITY_STARTED_AT],
    });
    expect(JSON.stringify(result)).not.toMatch(/user_id|email|telegram|profile|alert/i);
  });

  it("preserves 24-hour movements while omitting unavailable sparklines", async () => {
    const rpc = vi.fn(async () => ({
      data: [{
        market_id: "101",
        market_identity_key: `hip4:101:${"a".repeat(64)}`,
        bucket_at: "2026-09-29T12:00:00.000Z",
        observed_at: "2026-09-29T12:00:00.000Z",
        ingested_at: "2026-09-29T12:00:00.000Z",
        continuity_started_at: CONTINUITY_STARTED_AT,
        yes_probability: 0.5,
      }],
      error: null,
    }));
    mocks.createPublicClient.mockReturnValue({ rpc });

    const day = await getMoversSnapshot("24h", Date.parse(FETCHED_AT));

    expect(day.movers[0]).toMatchObject({ marketId: "101", deltaPoints: 10, direction: "up" });
    expect(day.sparkline24hByMarket).toEqual({});

    const hour = await getMoversSnapshot("1h", Date.parse(FETCHED_AT));
    expect(hour.sparkline24hByMarket).toEqual({});
  });

  it("uses an explicitly guarded one-hour baseline in live and durable comparison paths", async () => {
    const run = "2026-09-30T11:30:00.000Z";
    const baseline = "2026-09-30T11:00:00.000Z";
    const primary = marketSnapshot();
    mocks.getMarketsWithFallback.mockResolvedValue({
      ...primary,
      markets: [{ ...primary.markets[0], priceQuality: "qualified", priceContinuityStartedAt: run }],
    });
    const rpc = vi.fn(async (name: string, args: Parameters<typeof historyForRpcArgs>[0]) =>
      name === "read_guarded_hour_movers_fallback" ? {
        data: durableRows({
          continuity_started_at: run, historical_bucket_at: baseline, historical_observed_at: baseline,
          historical_ingested_at: baseline, comparison_kind: "guarded",
        }), error: null,
      } : {
        data: historyForRpcArgs(args).map((row) => ({ ...row, comparison_kind: "guarded" })), error: null,
      });
    mocks.createPublicClient.mockReturnValue({ rpc });
    const live = await getMoversSnapshot("1h");
    expect(live).toMatchObject({ state: "live", movers: [{ deltaPoints: 10, interruptedMonitoring: true }] });

    mocks.getMarketsWithFallback.mockResolvedValue({
      ...primary,
      markets: [{
        ...primary.markets[0], priceQuality: "qualified",
        priceContinuityStartedAt: "2026-09-30T11:59:01.000Z",
      }],
    });
    expect(await getMoversSnapshot("1h")).toMatchObject({ state: "rebuilding", movers: [] });

    mocks.getMarketsWithFallback.mockResolvedValue({
      ...primary,
      markets: [{ ...primary.markets[0], priceQuality: "qualified", priceContinuityStartedAt: run }],
    });
    const short = await getMoversSnapshot("5m");
    expect(short).toMatchObject({ state: "collecting", movers: [] });

    mocks.getMarketsWithFallback.mockResolvedValue(marketSnapshot("preview"));
    const fallback = await getMoversSnapshot("1h");
    expect(fallback).toMatchObject({
      state: "last-known",
      movers: [{
        marketId: live.movers[0].marketId, deltaPoints: live.movers[0].deltaPoints,
        currentProbability: live.movers[0].currentProbability, historicalProbability: live.movers[0].historicalProbability,
        historicalObservedAt: live.movers[0].historicalObservedAt, interruptedMonitoring: true,
      }],
    });
    expect(rpc).toHaveBeenCalledWith("read_guarded_hour_movers_fallback", { p_max_age_seconds: 600 });
  });

  it("rebuilds short-window history only when an otherwise valid baseline predates a reset", async () => {
    mocks.getMarketsWithFallback.mockResolvedValue({
      ...marketSnapshot(),
      markets: [{ ...marketSnapshot().markets[0], priceQuality: "qualified", priceContinuityStartedAt: "2026-09-30T11:59:50.000Z" }],
    });
    const rpc = vi.fn(async (_name: string, args: Parameters<typeof historyForRpcArgs>[0]) =>
      ({ data: historyForRpcArgs(args), error: null }));
    mocks.createPublicClient.mockReturnValue({ rpc });
    for (const window of ["5m", "1h"] as const) {
      expect(await getMoversSnapshot(window)).toMatchObject({ state: "rebuilding", movers: [] });
    }
    rpc.mockImplementationOnce(async (_name, args) => ({
      data: historyForRpcArgs(args).map((row) => ({ ...row, market_id: "wrong" })), error: null,
    }));
    expect(await getMoversSnapshot("5m")).toMatchObject({ state: "collecting", movers: [] });
    rpc.mockResolvedValueOnce({ data: [], error: null });
    expect(await getMoversSnapshot("5m")).toMatchObject({ state: "collecting", movers: [] });
  });

  it("keeps an upstream failure visible when a durable short-window batch has no usable comparison", async () => {
    mocks.getMarketsWithFallback.mockResolvedValue(marketSnapshot("preview"));
    mocks.createPublicClient.mockReturnValue({ rpc: vi.fn().mockResolvedValue({
      data: durableRows({ historical_observed_at: null }), error: null,
    }) });
    expect(await getMoversSnapshot("5m")).toMatchObject({ state: "upstream-error", movers: [] });
  });

  it("reports insufficient history without inventing a comparison", async () => {
    mocks.createPublicClient.mockReturnValue({ rpc: vi.fn(async () => ({ data: [], error: null })) });
    const result = await getMoversSnapshot("24h", Date.parse(FETCHED_AT));
    expect(result).toMatchObject({
      state: "collecting",
      movers: [],
      eligibleMarketCount: 1,
      insufficientHistoryCount: 1,
    });
  });

  it("does not calculate from preview or expired current data on a cold cache", async () => {
    mocks.getMarketsWithFallback.mockResolvedValue(marketSnapshot("preview"));
    const result = await getMoversSnapshot("5m", Date.parse(FETCHED_AT));
    expect(result).toMatchObject({ state: "upstream-error", movers: [] });

    mocks.getMarketsWithFallback.mockResolvedValue(marketSnapshot("stale"));
    vi.setSystemTime(Date.parse(FETCHED_AT) + 61_000);
    const stale = await getMoversSnapshot("5m", Date.parse(FETCHED_AT) + 61_000);
    expect(stale).toMatchObject({ state: "stale", movers: [] });
  });

  it("uses a complete durable snapshot on a cold upstream failure", async () => {
    mocks.getMarketsWithFallback.mockResolvedValue(marketSnapshot("preview"));
    const rpc = vi.fn(async (name: string) => name === "read_history_integrity_movers_fallback"
      ? { data: durableRows(), error: null }
      : { data: [], error: null });
    mocks.createPublicClient.mockReturnValue({ rpc });

    const result = await getMoversSnapshot("5m", Date.parse(FETCHED_AT) + 30_000);

    expect(result).toMatchObject({
      state: "last-known",
      fetchedAt: FETCHED_AT,
      movers: [{ marketId: "101", deltaPoints: 10, category: "Sports", venue: "out" }],
    });
    expect(rpc).toHaveBeenCalledWith("read_history_integrity_movers_fallback", {
      p_window: "5m",
      p_max_age_seconds: 600,
    });
  });

  it("uses qualified 24h fallback endpoints across segments at the existing last-known age", async () => {
    mocks.getMarketsWithFallback.mockResolvedValue(marketSnapshot("preview"));
    const rpc = vi.fn().mockResolvedValue({ data: durableRows({
      continuity_started_at: "2026-09-30T11:59:00.000Z",
      historical_bucket_at: "2026-09-29T12:00:00.000Z",
      historical_observed_at: "2026-09-29T12:00:00.000Z",
      historical_ingested_at: "2026-09-29T12:00:01.000Z",
      historical_yes_probability: 0.48,
    }), error: null });
    mocks.createPublicClient.mockReturnValue({ rpc });
    expect(await getMoversSnapshot("24h", Date.parse(FETCHED_AT) + 120_000)).toMatchObject({
      state: "last-known", movers: [{ marketId: "101", deltaPoints: 12 }],
    });
    expect(await getMoversSnapshot("24h", Date.parse(FETCHED_AT) + 600_001))
      .toMatchObject({ state: "upstream-error", movers: [] });
  });

  it("rejects expired or incomplete durable snapshots", async () => {
    mocks.getMarketsWithFallback.mockResolvedValue(marketSnapshot("preview"));
    const rpc = vi.fn()
      .mockResolvedValueOnce({ data: durableRows(), error: null })
      .mockResolvedValueOnce({
        data: durableRows({ snapshot_market_count: 2 }),
        error: null,
      });
    mocks.createPublicClient.mockReturnValue({ rpc });

    expect(await getMoversSnapshot("5m", Date.parse(FETCHED_AT) + 10 * 60_000 + 1))
      .toMatchObject({ state: "upstream-error", movers: [] });
    expect(await getMoversSnapshot("5m", Date.parse(FETCHED_AT) + 30_000))
      .toMatchObject({ state: "upstream-error", movers: [] });
  });

  it("keeps a bounded last-known result during a transient upstream failure", async () => {
    const rpc = vi.fn(async (name: string, args: { p_target_at: string }) => name === "read_history_integrity_movers_fallback"
      ? { data: durableRows(), error: null }
      : { data: [{ market_id: "101", market_identity_key: `hip4:101:${"a".repeat(64)}`, bucket_at: args.p_target_at, observed_at: args.p_target_at, ingested_at: args.p_target_at, continuity_started_at: CONTINUITY_STARTED_AT, yes_probability: 0.5 }], error: null });
    mocks.createPublicClient.mockReturnValue({ rpc });

    expect((await getMoversSnapshot("5m")).state).toBe("live");
    vi.advanceTimersByTime(61_000);
    mocks.getMarketsWithFallback.mockResolvedValue(marketSnapshot("preview"));

    const lastKnown = await getMoversSnapshot("5m");
    expect(lastKnown).toMatchObject({
      state: "last-known",
      fetchedAt: FETCHED_AT,
      movers: [{ currentProbability: 0.6, historicalProbability: 0.5 }],
    });
  });

  it("stops displaying a last-known result after the ten-minute bound", async () => {
    const rpc = vi.fn(async (_name: string, args: { p_target_at: string }) => ({
      data: [{
        market_id: "101",
        market_identity_key: `hip4:101:${"a".repeat(64)}`,
        bucket_at: args.p_target_at,
        observed_at: args.p_target_at,
        ingested_at: args.p_target_at,
        continuity_started_at: CONTINUITY_STARTED_AT,
        yes_probability: 0.5,
      }],
      error: null,
    }));
    mocks.createPublicClient.mockReturnValue({ rpc });
    await getMoversSnapshot("1h");

    vi.advanceTimersByTime(10 * 60_000 + 1);
    mocks.getMarketsWithFallback.mockResolvedValue(marketSnapshot("preview"));

    expect(await getMoversSnapshot("1h")).toMatchObject({ state: "upstream-error", movers: [] });
  });

  it("restores live 24h Movers and Markets after a feed reset using the same qualified endpoints", async () => {
    const snapshot = {
      ...marketSnapshot(), source: "live" as const, volume24hUsd: null,
      markets: [{ ...marketSnapshot().markets[0], priceQuality: "qualified" as const,
        priceContinuityStartedAt: "2026-09-30T11:59:50.000Z" }],
    };
    mocks.getMarketsWithFallback.mockResolvedValue(snapshot);
    const rpc = vi.fn(async (_name: string, args: Parameters<typeof historyForRpcArgs>[0]) =>
      ({ data: historyForRpcArgs(args), error: null }));
    mocks.createPublicClient.mockReturnValue({ rpc });
    const movers = await getMoversSnapshot("24h");
    expect(movers).toMatchObject({ state: "live", movers: [{ marketId: "101", deltaPoints: 10 }] });
    const shared = await getMoversSnapshot("24h", Date.now(), snapshot);
    expect(deriveMarketMovements24h(snapshot, shared)["101"]).toMatchObject({ deltaPoints: 10, direction: "up" });
  });

  it("does not manufacture movement when fresh data recovers after a continuity gap", async () => {
    const rpc = vi.fn(async (name: string, args: { p_target_at: string }) => name === "read_history_integrity_movers_fallback"
      ? { data: durableRows({
          historical_bucket_at: "2026-09-29T12:00:00.000Z",
          historical_observed_at: "2026-09-29T12:00:00.000Z",
          historical_ingested_at: "2026-09-29T12:00:00.000Z",
          historical_continuity_started_at: CONTINUITY_STARTED_AT,
        }), error: null }
      : { data: [{ market_id: "101", market_identity_key: `hip4:101:${"a".repeat(64)}`, bucket_at: args.p_target_at, observed_at: args.p_target_at, ingested_at: args.p_target_at, continuity_started_at: CONTINUITY_STARTED_AT, yes_probability: 0.5 }], error: null });
    mocks.createPublicClient.mockReturnValue({ rpc });
    await getMoversSnapshot("24h");

    vi.advanceTimersByTime(61_000);
    mocks.getMarketsWithFallback.mockResolvedValue(marketSnapshot("preview"));
    expect((await getMoversSnapshot("24h")).state).toBe("last-known");

    const recoveredAt = new Date(Date.now()).toISOString();
    mocks.getMarketsWithFallback.mockResolvedValue({
      ...marketSnapshot(),
      fetchedAt: recoveredAt,
      markets: [{ ...marketSnapshot().markets[0], yesPrice: 0.7, noPrice: 0.3,
        priceObservedAt: recoveredAt, priceContinuityStartedAt: recoveredAt }],
    });
    await getMoversSnapshot("24h");

    expect(await getMoversSnapshot("24h")).toMatchObject({
      state: "collecting",
      fetchedAt: recoveredAt,
      movers: [],
    });
  });

  it("fails closed for a future market timestamp", async () => {
    mocks.getMarketsWithFallback.mockResolvedValue({
      ...marketSnapshot(),
      fetchedAt: new Date(Date.parse(FETCHED_AT) + 1).toISOString(),
    });
    expect(await getMoversSnapshot("5m")).toMatchObject({ state: "stale", movers: [] });
  });

  it("never calculates movement from a snapshot labeled stale", async () => {
    mocks.getMarketsWithFallback.mockResolvedValue(marketSnapshot("stale"));
    const data = [{
      market_id: "101",
      market_identity_key: `hip4:101:${"a".repeat(64)}`,
      bucket_at: "2026-09-30T11:55:00.000Z",
      observed_at: "2026-09-30T11:55:00.000Z",
      ingested_at: "2026-09-30T11:55:00.000Z",
      continuity_started_at: CONTINUITY_STARTED_AT,
      yes_probability: 0.5,
    }];
    mocks.createPublicClient.mockReturnValue({ rpc: vi.fn(async () => ({ data, error: null })) });
    const result = await getMoversSnapshot("5m", Date.parse(FETCHED_AT) + 20_000);
    expect(result).toMatchObject({ state: "stale", movers: [] });
  });

  it("fails closed when shared-history storage is unavailable", async () => {
    mocks.hasSupabaseEnv.mockReturnValue(false);
    const result = await getMoversSnapshot("1h", Date.parse(FETCHED_AT));
    expect(result).toMatchObject({ state: "unavailable", movers: [] });
    expect(mocks.createPublicClient).not.toHaveBeenCalled();
  });

  it("fails closed before RPC when the active universe exceeds the bounded total", async () => {
    mocks.getMarketsWithFallback.mockResolvedValue(
      marketSnapshotWithCount(MAX_MOVER_TOTAL_MARKET_IDS + 1),
    );
    const rpc = vi.fn(async () => ({ data: [], error: null }));
    mocks.createPublicClient.mockReturnValue({ rpc });

    const result = await getMoversSnapshot("1h", Date.parse(FETCHED_AT));

    expect(result).toMatchObject({
      state: "unavailable",
      eligibleMarketCount: MAX_MOVER_TOTAL_MARKET_IDS + 1,
      insufficientHistoryCount: MAX_MOVER_TOTAL_MARKET_IDS + 1,
    });
    expect(rpc).toHaveBeenCalledOnce();
    expect(rpc).toHaveBeenCalledWith("read_guarded_hour_movers_fallback", {
      p_max_age_seconds: 600,
    });
  });

  it.each([
    [299, [299]],
    [300, [300]],
    [301, [300, 1]],
    [329, [300, 29]],
    [600, [300, 300]],
  ] as const)("batches %i markets within the existing RPC bound", async (count, batchSizes) => {
    mocks.getMarketsWithFallback.mockResolvedValue(marketSnapshotWithCount(count));
    const rpc = vi.fn(async (_name: string, args: {
      p_market_ids: string[];
      p_target_at: string;
    }) => ({ data: historyForRpcArgs(args), error: null }));
    mocks.createPublicClient.mockReturnValue({ rpc });

    const result = await getMoversSnapshot("1h", Date.parse(FETCHED_AT));
    const calls = rpc.mock.calls as unknown as Array<[string, { p_market_ids: string[] }]>;
    const requestedIds = calls.flatMap((call) => call[1].p_market_ids);

    expect(calls.map((call) => call[1].p_market_ids.length)).toEqual(batchSizes);
    expect(requestedIds).toEqual([...requestedIds].sort((a, b) => a.localeCompare(b)));
    expect(new Set(requestedIds).size).toBe(count);
    expect(result).toMatchObject({
      state: "live",
      eligibleMarketCount: count,
      insufficientHistoryCount: 0,
    });
    expect(result.movers).toHaveLength(count);
    expect(new Set(result.movers.map((mover) => mover.marketId)).size).toBe(count);
  });

  it.each(["5m", "1h", "24h"] as const)(
    "calculates globally ranked %s Movers across a 600-market batched universe",
    async (window: MoverWindow) => {
      mocks.getMarketsWithFallback.mockResolvedValue(marketSnapshotWithCount(600));
      const rpc = vi.fn(async (_name: string, args: {
        p_market_ids: string[];
        p_target_at: string;
      }) => ({ data: historyForRpcArgs(args), error: null }));
      mocks.createPublicClient.mockReturnValue({ rpc });

      const result = await getMoversSnapshot(window, Date.parse(FETCHED_AT));

      expect(result.state).toBe("live");
      expect(result.movers).toHaveLength(600);
      expect(result.movers[0]).toMatchObject({ marketId: "0329", window });
      expect(new Set(result.movers.map((mover) => mover.marketId)).size).toBe(600);
    },
  );

  it("fails the whole snapshot closed when any required batch fails", async () => {
    mocks.getMarketsWithFallback.mockResolvedValue(marketSnapshotWithCount(329));
    let call = 0;
    const rpc = vi.fn(async (name: string, args: {
      p_market_ids: string[];
      p_target_at: string;
    }) => {
      if (name === "read_guarded_hour_movers_fallback") return { data: [], error: null };
      call += 1;
      return call === 2
        ? { data: null, error: { code: "PGRST500" } }
        : { data: historyForRpcArgs(args), error: null };
    });
    mocks.createPublicClient.mockReturnValue({ rpc });

    const result = await getMoversSnapshot("1h", Date.parse(FETCHED_AT));

    expect(rpc).toHaveBeenCalledTimes(3);
    expect(result).toMatchObject({
      state: "unavailable",
      movers: [],
      eligibleMarketCount: 329,
      insufficientHistoryCount: 329,
    });
  });

  it("bounds concurrent RPC batches", async () => {
    mocks.getMarketsWithFallback.mockResolvedValue(
      marketSnapshotWithCount(MAX_MOVER_TOTAL_MARKET_IDS),
    );
    let active = 0;
    let maxActive = 0;
    const rpc = vi.fn(async (_name: string, args: {
      p_market_ids: string[];
      p_target_at: string;
    }) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await Promise.resolve();
      active -= 1;
      return { data: historyForRpcArgs(args), error: null };
    });
    mocks.createPublicClient.mockReturnValue({ rpc });

    await getMoversSnapshot("1h", Date.parse(FETCHED_AT));

    expect(MOVERS_HISTORY_MAX_CONCURRENCY).toBe(2);
    expect(maxActive).toBeLessThanOrEqual(MOVERS_HISTORY_MAX_CONCURRENCY);
  });

  it("coalesces concurrent history reads without retaining a cross-request result cache", async () => {
    const rpc = vi.fn(async () => ({ data: [], error: null }));
    mocks.createPublicClient.mockReturnValue({ rpc });

    await Promise.all([
      getMoversSnapshot("5m", Date.now()),
      getMoversSnapshot("5m", Date.now()),
      getMoversSnapshot("5m", Date.now()),
    ]);

    expect(rpc).toHaveBeenCalledTimes(1);
    await getMoversSnapshot("5m", Date.now());
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it("keeps each supported Movers window in an independent cache entry", async () => {
    const rpc = vi.fn(async () => ({ data: [], error: null }));
    mocks.createPublicClient.mockReturnValue({ rpc });

    await getMoversSnapshot("5m", Date.now());
    await getMoversSnapshot("1h", Date.now());
    await getMoversSnapshot("24h", Date.now());
    await getMoversSnapshot("1h", Date.now());

    expect(rpc).toHaveBeenCalledTimes(4);
    const calls = rpc.mock.calls as unknown as Array<[string, { p_target_at: string }]>;
    expect(calls.map((call) => call[1].p_target_at)).toEqual([
      "2026-09-30T11:55:00.000Z",
      "2026-09-30T11:00:00.000Z",
      "2026-09-29T12:00:00.000Z",
      "2026-09-30T11:00:00.000Z",
    ]);
  });

  it("performs a fresh history RPC for each sequential request", async () => {
    const rpc = vi.fn(async () => ({ data: [], error: null }));
    mocks.createPublicClient.mockReturnValue({ rpc });

    await getMoversSnapshot("5m", Date.now());
    await getMoversSnapshot("5m", Date.now());

    expect(rpc).toHaveBeenCalledTimes(2);
  });
});
