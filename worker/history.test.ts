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
    this.insertCalls += 1;
    for (const row of rows) {
      const key = `${row.market_identity_key}:${row.bucket_at}`;
      if (!this.rows.has(key)) this.rows.set(key, row);
    }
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
      activeMarket({ id: "closed", closesAt: new Date(NOW).toISOString() }),
      activeMarket({ id: "missing", yesPrice: null }),
    ], { now: () => NOW, retry: noRetry });

    await expect(recorder.record()).resolves.toEqual({ inserted: 1, cleaned: true });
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
    await restarted.record();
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
      { identityKey: `hip4:999:${"a".repeat(64)}` },
    ]) {
      const store = new MemoryStore();
      const recorder = new MarketHistoryRecorder(store, async () => [activeMarket(overrides)], { now: () => NOW, retry: noRetry });
      await expect(recorder.record()).resolves.toEqual({ inserted: 0, cleaned: false });
      expect(store.snapshots).toEqual([]);
    }

    const store = new MemoryStore();
    const recorder = new MarketHistoryRecorder(store, async () => [activeMarket(), activeMarket()], { now: () => NOW, retry: noRetry });
    await expect(recorder.record()).rejects.toThrow("history_identity_collision");
    expect(store.rows.size).toBe(0);
  });

  it("configures Supabase inserts as duplicate-safe upserts", async () => {
    const upsert = vi.fn(async () => ({ error: null }));
    const rpc = vi.fn(async () => ({ error: null }));
    const from = vi.fn(() => ({ upsert }));
    const store = createSupabaseMarketHistoryStore({ from, rpc } as never);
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
    expect(from).toHaveBeenCalledWith("market_probability_observations");
    expect(upsert).toHaveBeenCalledWith(rows, {
      onConflict: "market_identity_key,bucket_at",
      ignoreDuplicates: true,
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
    expect(rpc).toHaveBeenCalledWith("publish_history_integrity_market_snapshot", {
      p_observed_at: "2026-09-30T12:02:00.000Z",
      p_markets: snapshotRows,
    });
  });

  it("prunes retained qualified history without deleting preserved legacy rows", async () => {
    const lt = vi.fn(async () => ({ error: null }));
    const eq = vi.fn(() => ({ lt }));
    const remove = vi.fn(() => ({ eq }));
    const store = createSupabaseMarketHistoryStore({
      from: vi.fn(() => ({ delete: remove })),
    } as never);

    await store.deleteBefore("2026-09-28T12:00:00.000Z");

    expect(remove).toHaveBeenCalledTimes(1);
    expect(eq).toHaveBeenCalledWith("quality_status", "qualified");
    expect(lt).toHaveBeenCalledWith("observed_at", "2026-09-28T12:00:00.000Z");
  });
});
