import { describe, expect, it, vi } from "vitest";
import type { Market } from "@/lib/types";
import {
  MarketHistoryRecorder,
  createSupabaseMarketHistoryStore,
  type CurrentMarketSnapshotRow,
  type MarketHistoryRow,
  type MarketHistoryStore,
} from "./history";

const NOW = Date.parse("2026-09-30T12:02:00.000Z");

function activeMarket(overrides: Partial<Market> = {}): Market {
  return {
    id: "101",
    identityKey: `hip4:101:${"a".repeat(64)}`,
    name: "Active market",
    yesCoin: "#1010",
    noCoin: "#1011",
    yesPrice: 0.62,
    noPrice: 0.38,
    priceQuality: "qualified",
    priceProvenance: "hyperliquid-bbo-dual",
    priceObservedAt: "2026-09-30T12:01:55.000Z",
    priceContinuityStartedAt: "2026-09-30T11:00:00.000Z",
    yesBestBid: 0.61,
    yesBestAsk: 0.63,
    noBestBid: 0.37,
    noBestAsk: 0.39,
    maxSpread: 0.02,
    closesAt: "2026-10-01T00:00:00.000Z",
    ...overrides,
  };
}

class MemoryStore implements MarketHistoryStore {
  rows = new Map<string, MarketHistoryRow>();
  insertCalls = 0;
  cutoffs: string[] = [];
  snapshots: Array<{ observedAt: string; rows: CurrentMarketSnapshotRow[] }> = [];

  async insertBucket(rows: MarketHistoryRow[]) {
    const before = this.rows.size;
    this.insertCalls += 1;
    for (const row of rows) {
      const key = `${row.market_identity_key}:${row.bucket_at}`;
      if (!this.rows.has(key)) this.rows.set(key, row);
    }
    return this.rows.size - before;
  }

  async publishCurrentSnapshot(observedAt: string, rows: CurrentMarketSnapshotRow[]) {
    this.snapshots.push({ observedAt, rows });
  }

  async deleteBefore(cutoff: string) {
    this.cutoffs.push(cutoff);
    for (const [key, row] of this.rows) {
      if (row.bucket_at < cutoff) this.rows.delete(key);
    }
  }
}

const noRetry = { maxAttempts: 1, baseDelayMs: 0, maxDelayMs: 0, sleep: async () => {} };

describe("market history recorder", () => {
  it("writes one valid active YES midpoint into its five-minute bucket", async () => {
    const store = new MemoryStore();
    const recorder = new MarketHistoryRecorder(store, async () => [
      activeMarket(),
      activeMarket({ id: "closed", identityKey: `hip4:closed:${"c".repeat(64)}`, yesCoin: "#closed0", noCoin: "#closed1", closesAt: new Date(NOW).toISOString() }),
      activeMarket({ id: "missing", identityKey: `hip4:missing:${"d".repeat(64)}`, yesCoin: "#missing0", noCoin: "#missing1", yesPrice: null }),
    ], { now: () => NOW, retry: noRetry });

    await expect(recorder.record()).resolves.toEqual({ attempted: 1, conflicts: 0, inserted: 1, cleaned: true, publishedAt: "2026-09-30T12:02:00.000Z" });
    expect([...store.rows.values()]).toEqual([{
      market_id: "101",
      market_identity_key: `hip4:101:${"a".repeat(64)}`,
      bucket_at: "2026-09-30T12:00:00.000Z",
      observed_at: "2026-09-30T12:01:55.000Z",
      ingested_at: "2026-09-30T12:02:00.000Z",
      continuity_started_at: "2026-09-30T11:00:00.000Z",
      yes_probability: 0.62,
      quality_status: "qualified",
      provenance: "hyperliquid-bbo-dual",
      yes_best_bid: 0.61,
      yes_best_ask: 0.63,
      no_best_bid: 0.37,
      no_best_ask: 0.39,
      max_spread: 0.02,
    }]);
    expect(store.snapshots).toEqual([{
      observedAt: "2026-09-30T12:02:00.000Z",
      rows: [{
        market_id: "101",
        market_identity_key: `hip4:101:${"a".repeat(64)}`,
        market_name: "Active market",
        yes_coin: "#1010",
        no_coin: "#1011",
        category: null,
        venue: null,
        protocol_native: false,
        closes_at: "2026-10-01T00:00:00.000Z",
        yes_probability: 0.62,
        no_probability: 0.38,
        price_observed_at: "2026-09-30T12:01:55.000Z",
        continuity_started_at: "2026-09-30T11:00:00.000Z",
        quality_status: "qualified",
        provenance: "hyperliquid-bbo-dual",
        yes_best_bid: 0.61,
        yes_best_ask: 0.63,
        no_best_bid: 0.37,
        no_best_ask: 0.39,
        max_spread: 0.02,
      }, {
        market_id: "missing",
        market_identity_key: `hip4:missing:${"d".repeat(64)}`,
        market_name: "Active market",
        yes_coin: "#missing0",
        no_coin: "#missing1",
        category: null,
        venue: null,
        protocol_native: false,
        closes_at: "2026-10-01T00:00:00.000Z",
        yes_probability: null,
        no_probability: null,
        price_observed_at: null,
        continuity_started_at: null,
        quality_status: "unavailable",
        provenance: "legacy-unverified",
        yes_best_bid: null,
        yes_best_ask: null,
        no_best_bid: null,
        no_best_ask: null,
        max_spread: null,
      }],
    }]);
  });

  it("coalesces concurrent recorder calls", async () => {
    const store = new MemoryStore();
    const loadMarkets = vi.fn(async () => [activeMarket()]);
    const recorder = new MarketHistoryRecorder(store, loadMarkets, { now: () => NOW, retry: noRetry });

    await Promise.all([recorder.record(), recorder.record(), recorder.record()]);
    expect(loadMarkets).toHaveBeenCalledTimes(1);
    expect(store.insertCalls).toBe(1);
  });

  it("counts partial RPC conflicts as confirmed bucket coverage without attributing inserts", async () => {
    const cache = vi.fn();
    const rpc = vi.fn(async () => ({ data: 1, error: null }));
    const store = createSupabaseMarketHistoryStore({ rpc } as never, "holder", cache);
    const recorder = new MarketHistoryRecorder(store, async () => [
      activeMarket(),
      activeMarket({ id: "102", identityKey: `hip4:102:${"b".repeat(64)}`, yesCoin: "#1020", noCoin: "#1021" }),
    ], { now: () => NOW });
    expect(await recorder.record()).toMatchObject({ attempted: 2, inserted: 1, conflicts: 1 });
    expect(recorder.recordingMetrics()).toMatchObject({ coveredMarkets: 2, qualifiedMarkets: 2 });
    expect(cache).not.toHaveBeenCalled();
  });

  it("remains idempotent across worker restarts in the same bucket", async () => {
    const store = new MemoryStore();
    const first = new MarketHistoryRecorder(store, async () => [activeMarket()], {
      now: () => NOW,
      retry: noRetry,
    });
    const restarted = new MarketHistoryRecorder(store, async () => [activeMarket({
      yesPrice: 0.7,
      noPrice: 0.3,
      priceObservedAt: "2026-09-30T12:02:55.000Z",
      yesBestBid: 0.69,
      yesBestAsk: 0.71,
      noBestBid: 0.29,
      noBestAsk: 0.31,
    })], {
      now: () => NOW + 60_000,
      retry: noRetry,
    });

    await first.record();
    expect(await restarted.record()).toMatchObject({ attempted: 1, inserted: 0, conflicts: 1 });
    expect(restarted.recordingMetrics()).toMatchObject({ coveredMarkets: 1, qualifiedMarkets: 1 });
    expect(store.rows.size).toBe(1);
    expect([...store.rows.values()][0].yes_probability).toBe(0.62);
  });

  it("prunes at the retention boundary no more than hourly", async () => {
    let now = NOW;
    const store = new MemoryStore();
    const recorder = new MarketHistoryRecorder(store, async () => [activeMarket({
      priceObservedAt: new Date(now - 5_000).toISOString(),
    })], {
      now: () => now,
      retry: noRetry,
      retentionMs: 48 * 60 * 60_000,
    });

    await recorder.record();
    now += 5 * 60_000;
    await recorder.record();
    now += 60 * 60_000;
    await recorder.record();

    expect(store.cutoffs).toEqual([
      "2026-09-28T12:02:00.000Z",
      "2026-09-28T13:07:00.000Z",
    ]);
  });

  it("rejects delayed, future, malformed-continuity, and conflicting identity input", async () => {
    for (const overrides of [
      { priceObservedAt: new Date(NOW - 15_001).toISOString() },
      { priceObservedAt: new Date(NOW + 1).toISOString() },
      { priceContinuityStartedAt: new Date(NOW + 1).toISOString() },
    ]) {
      const store = new MemoryStore();
      const recorder = new MarketHistoryRecorder(store, async () => [activeMarket(overrides)], { now: () => NOW, retry: noRetry });
      await expect(recorder.record()).resolves.toEqual({ attempted: 0, conflicts: 0, inserted: 0, cleaned: true, publishedAt: "2026-09-30T12:02:00.000Z" });
      expect(store.snapshots[0].rows).toEqual([expect.objectContaining({ quality_status: "unavailable", yes_probability: null })]);
    }

    const malformed = new MarketHistoryRecorder(new MemoryStore(), async () => [
      activeMarket({ identityKey: `hip4:999:${"a".repeat(64)}` }),
    ], { now: () => NOW, retry: noRetry });
    await expect(malformed.record()).rejects.toThrow("history_identity_invalid");

    const store = new MemoryStore();
    const recorder = new MarketHistoryRecorder(store, async () => [activeMarket(), activeMarket()], { now: () => NOW, retry: noRetry });
    await expect(recorder.record()).rejects.toThrow("history_identity_collision");
    expect(store.rows.size).toBe(0);
  });

  it("routes all Supabase mutations through holder-fenced RPCs", async () => {
    const rpc = vi.fn(async () => ({ data: 1, error: null }));
    const store = createSupabaseMarketHistoryStore({ rpc } as never, "holder-a");
    const rows: MarketHistoryRow[] = [{
      market_id: "101",
      market_identity_key: `hip4:101:${"a".repeat(64)}`,
      bucket_at: "2026-09-30T12:00:00.000Z",
      observed_at: "2026-09-30T12:02:00.000Z",
      ingested_at: "2026-09-30T12:02:05.000Z",
      continuity_started_at: "2026-09-30T11:00:00.000Z",
      yes_probability: 0.62,
      quality_status: "qualified",
      provenance: "hyperliquid-bbo-dual",
      yes_best_bid: 0.61,
      yes_best_ask: 0.63,
      no_best_bid: 0.37,
      no_best_ask: 0.39,
      max_spread: 0.02,
    }];

    await store.insertBucket(rows);
    expect(rpc).toHaveBeenCalledWith("insert_history_with_worker_lease", {
      p_holder_id: "holder-a",
      p_rows: rows,
    });

    const snapshotRows: CurrentMarketSnapshotRow[] = [{
      market_id: "101",
      market_identity_key: `hip4:101:${"a".repeat(64)}`,
      market_name: "Active market",
      yes_coin: "#1010",
      no_coin: "#1011",
      category: "Sports",
      venue: "out",
      protocol_native: false,
      closes_at: "2026-10-01T00:00:00.000Z",
      yes_probability: 0.62,
      no_probability: 0.38,
      price_observed_at: "2026-09-30T12:01:55.000Z",
      continuity_started_at: "2026-09-30T11:00:00.000Z",
      quality_status: "qualified",
      provenance: "hyperliquid-bbo-dual",
      yes_best_bid: 0.61,
      yes_best_ask: 0.63,
      no_best_bid: 0.37,
      no_best_ask: 0.39,
      max_spread: 0.02,
    }];
    await store.publishCurrentSnapshot("2026-09-30T12:02:00.000Z", snapshotRows);
    expect(rpc).toHaveBeenCalledWith("publish_worker_market_snapshot_with_worker_lease", {
      p_holder_id: "holder-a",
      p_observed_at: "2026-09-30T12:02:00.000Z",
      p_markets: snapshotRows,
    });

    await store.deleteBefore("2026-09-28T12:00:00.000Z");
    expect(rpc).toHaveBeenCalledWith("prune_history_with_worker_lease", {
      p_holder_id: "holder-a",
      p_cutoff: "2026-09-28T12:00:00.000Z",
    });
  });
});

it("passes only confirmed complete inserts to the notification history cache", async () => {
  const rpc = vi.fn()
    .mockResolvedValueOnce({ data: 1, error: null })
    .mockResolvedValueOnce({ data: 0, error: null })
    .mockResolvedValueOnce({ data: null, error: new Error("lease expired") });
  const received = vi.fn();
  const store = createSupabaseMarketHistoryStore(
    { rpc } as unknown as Parameters<typeof createSupabaseMarketHistoryStore>[0], "holder", received,
  );
  const rows = [{} as MarketHistoryRow];
  await store.insertBucket(rows);
  await store.insertBucket(rows);
  await expect(store.insertBucket(rows)).rejects.toThrow("lease expired");
  expect(received).toHaveBeenCalledExactlyOnceWith(rows);
});
