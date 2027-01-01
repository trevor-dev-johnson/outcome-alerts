import { describe, expect, it, vi } from "vitest";
import type { Market } from "@/lib/types";
import { didCrossThreshold } from "@/lib/alerts/evaluate";
import { calculateMovers } from "@/lib/movers";
import { MarketHistoryRecorder, type CurrentMarketSnapshotRow, type MarketHistoryRow } from "./history";
import { MARKET_CATALOG_REFRESH_MS, QualifiedMarketPipeline } from "./price-pipeline";

const NOW = Date.parse("2026-12-06T14:26:00.000Z");
const catalog: Market[] = [{
  id: "53053",
  identityKey: `hip4:53053:${"a".repeat(64)}`,
  name: "Incident market",
  yesCoin: "#530530",
  noCoin: "#530531",
  yesPrice: null,
  noPrice: null,
}];

async function refreshAndMonitor(pipeline: QualifiedMarketPipeline) {
  const coins = await pipeline.refreshCatalog();
  pipeline.setMonitoredCoins(coins);
  return coins;
}

describe("qualified market pipeline", () => {
  it("maps a qualified market update to both outcome probabilities", async () => {
    const pipeline = new QualifiedMarketPipeline(async () => catalog, () => NOW);
    await expect(refreshAndMonitor(pipeline)).resolves.toEqual(new Set(["#530530", "#530531"]));

    const update = pipeline.updateQuote({
      coin: "#530530",
      observedAt: NOW,
      bestBid: 0.007,
      bestAsk: 0.009,
    });

    expect(update?.price).toEqual(expect.objectContaining({
      quality: "qualified",
      yesProbability: 0.008,
      noProbability: 0.992,
    }));
    expect(update?.market).toMatchObject({ priceQuality: "qualified", priceObservedAt: new Date(NOW).toISOString() });
    expect(update?.continuous).toBe(false);
    expect(pipeline.qualifiedMarkets()).toEqual([
      expect.objectContaining({
        id: "53053",
        yesPrice: 0.008,
        noPrice: 0.992,
        priceQuality: "qualified",
        priceProvenance: "hyperliquid-bbo-yes",
        priceObservedAt: "2026-12-06T14:26:00.000Z",
      }),
    ]);
  });

  it("seeds only from post-arm, qualified observations on the current subscription", async () => {
    let now = NOW;
    const pipeline = new QualifiedMarketPipeline(async () => catalog, () => now);
    await refreshAndMonitor(pipeline);
    const [market] = catalog;
    pipeline.updateQuote({ coin: market.yesCoin, observedAt: now, bestBid: .39, bestAsk: .41 });
    expect(pipeline.activationBaseline(market.yesCoin, market.identityKey!, NOW + 1)).toEqual({ probability: null });
    now += 10;
    pipeline.updateQuote({ coin: market.noCoin, observedAt: now, bestBid: .59, bestAsk: .61 });
    expect(pipeline.activationBaseline(market.yesCoin, market.identityKey!, NOW + 1)).toEqual({ probability: .4 });
    expect(pipeline.activationBaseline(market.yesCoin, "wrong-identity", NOW)).toBeNull();
    now += 1;
    pipeline.updateQuote({ coin: market.noCoin, observedAt: now, bestBid: .69, bestAsk: .60 });
    expect(pipeline.activationBaseline(market.yesCoin, market.identityKey!, NOW)).toEqual({ probability: null });
    pipeline.setMonitoredCoins([]);
    expect(pipeline.activationBaseline(market.yesCoin, market.identityKey!, NOW)).toEqual({ probability: null });
  });

  it("keeps a quiet market continuous on a still-acknowledged subscription", async () => {
    let now = NOW;
    const pipeline = new QualifiedMarketPipeline(async () => catalog, () => now);
    await refreshAndMonitor(pipeline);
    expect(pipeline.updateQuote({ coin: "#530530", observedAt: now, bestBid: 0.20, bestAsk: 0.22 })?.continuous).toBe(false);
    now += 1_000;
    expect(pipeline.updateQuote({ coin: "#530530", observedAt: now, bestBid: 0.21, bestAsk: 0.23 })?.continuous).toBe(true);
    now += 80_000;
    expect(pipeline.updateQuote({
      coin: "#530530", observedAt: now - 16_000, bestBid: 0.80, bestAsk: 0.82,
    })).toBeNull();
    expect(pipeline.updateQuote({ coin: "#530530", observedAt: now, bestBid: 0.50, bestAsk: 0.52 }))
      .toEqual(expect.objectContaining({ continuous: true, alertContinuityBreak: null }));
  });

  it("starts a new continuity segment after a worker restart", async () => {
    const first = new QualifiedMarketPipeline(async () => catalog, () => NOW);
    await refreshAndMonitor(first);
    first.updateQuote({ coin: "#530530", observedAt: NOW, bestBid: 0.20, bestAsk: 0.22 });

    const restartedAt = NOW + 1_000;
    const restarted = new QualifiedMarketPipeline(async () => catalog, () => restartedAt);
    await refreshAndMonitor(restarted);
    const update = restarted.updateQuote({ coin: "#530530", observedAt: restartedAt, bestBid: 0.21, bestAsk: 0.23 });

    expect(update?.market).toMatchObject({ priceQuality: "qualified", priceObservedAt: new Date(restartedAt).toISOString() });
    expect(update?.continuous).toBe(false);
    expect(restarted.qualifiedMarkets()[0].priceContinuityStartedAt)
      .toBe(new Date(restartedAt).toISOString());
  });

  it("does not emit a wide-book or stale update", async () => {
    const pipeline = new QualifiedMarketPipeline(async () => catalog, () => NOW);
    await refreshAndMonitor(pipeline);
    expect(pipeline.updateQuote({ coin: "#530530", observedAt: NOW, bestBid: 0.0077, bestAsk: 0.99 })).toBeNull();
    expect(pipeline.updateQuote({ coin: "#530530", observedAt: NOW - 20_000, bestBid: 0.007, bestAsk: 0.009 })).toBeNull();
    expect(pipeline.qualifiedMarkets()).toEqual([]);
  });

  it("retains an unchanged qualified BBO while its live subscription remains acknowledged", async () => {
    let now = NOW;
    const pipeline = new QualifiedMarketPipeline(async () => catalog, () => now);
    await refreshAndMonitor(pipeline);
    pipeline.updateQuote({ coin: "#530530", observedAt: now, bestBid: 0.39, bestAsk: 0.41 });
    pipeline.updateQuote({ coin: "#530531", observedAt: now, bestBid: 0.59, bestAsk: 0.61 });

    now += 60_000;
    expect(pipeline.qualifiedMarkets()).toEqual([expect.objectContaining({
      yesPrice: 0.4,
      noPrice: 0.6,
      priceObservedAt: new Date(now).toISOString(),
      priceProvenance: "hyperliquid-bbo-dual",
    })]);

    pipeline.setMonitoredCoins([]);
    expect(pipeline.qualifiedMarkets()).toEqual([]);
    pipeline.setMonitoredCoins([catalog[0].yesCoin, catalog[0].noCoin]);
    const resumed = pipeline.updateQuote({ coin: "#530530", observedAt: now, bestBid: 0.39, bestAsk: 0.41 });
    expect(resumed).toEqual(expect.objectContaining({
      continuous: false, alertContinuityBreak: "new-qualified-segment",
    }));
    expect(resumed?.market.priceContinuityStartedAt).toBe(new Date(now).toISOString());
  });

  it("publishes a five-minute mover after sparse qualified updates and harmless metadata refreshes", async () => {
    let now = NOW;
    let current = catalog;
    const pipeline = new QualifiedMarketPipeline(async () => current, () => now);
    await refreshAndMonitor(pipeline);
    const history = new Map<string, MarketHistoryRow>();
    let published: CurrentMarketSnapshotRow[] = [];
    const recorder = new MarketHistoryRecorder({
      async insertBucket(rows) {
        const before = history.size;
        for (const row of rows) {
          const key = `${row.market_id}:${row.bucket_at}`;
          if (!history.has(key)) history.set(key, row);
        }
        return history.size - before;
      },
      async publishCurrentSnapshot(_time, rows) { published = rows; },
      async deleteBefore() {},
    }, async () => pipeline.snapshotMarkets(), { now: () => now });
    const yes = (bestBid: number, bestAsk: number) =>
      pipeline.updateQuote({ coin: "#530530", observedAt: now, bestBid, bestAsk });
    const no = (bestBid: number, bestAsk: number) =>
      pipeline.updateQuote({ coin: "#530531", observedAt: now, bestBid, bestAsk });

    yes(0.39, 0.41);
    no(0.59, 0.61);
    await recorder.record();
    const baseline = [...history.values()][0];

    for (let seconds = 30; seconds <= 300; seconds += 30) {
      now = NOW + seconds * 1_000;
      current = [{ ...catalog[0], name: "Renamed market" }];
      await refreshAndMonitor(pipeline);
      const midpoint = 0.4 + seconds / 10_000;
      const first = yes(midpoint - 0.01, midpoint + 0.01);
      const paired = no(1 - midpoint - 0.01, 1 - midpoint + 0.01);
      expect(first?.alertContinuityBreak).toBeNull();
      expect(paired?.alertContinuityBreak).toBeNull();
      expect(paired?.historyContinuityStarted).toBe(false);
      await recorder.record();
      expect(published[0].continuity_started_at).toBe(baseline.continuity_started_at);
    }
    const currentObservedAt = new Date(now).toISOString();
    expect(calculateMovers({
      markets: pipeline.qualifiedMarkets(), observations: [baseline],
      currentObservedAt, window: "5m", now,
    })).toEqual([expect.objectContaining({
      marketName: "Renamed market",
      historicalObservedAt: new Date(NOW).toISOString(),
      currentObservedAt,
      deltaPoints: 3,
    })]);
  });

  it("breaks history continuity when an observed companion book becomes unqualified", async () => {
    let now = NOW;
    const pipeline = new QualifiedMarketPipeline(async () => catalog, () => now);
    await refreshAndMonitor(pipeline);
    pipeline.updateQuote({ coin: "#530530", observedAt: now, bestBid: 0.39, bestAsk: 0.41 });
    pipeline.updateQuote({ coin: "#530531", observedAt: now, bestBid: 0.59, bestAsk: 0.61 });
    now += 1_000;
    expect(pipeline.updateQuote({ coin: "#530531", observedAt: now, bestBid: 0.59, bestAsk: null })).toBeNull();
    expect(pipeline.qualifiedMarkets()).toEqual([]);
    now += 1_000;
    const recovered = pipeline.updateQuote({ coin: "#530531", observedAt: now, bestBid: 0.58, bestAsk: 0.61 });
    expect(recovered?.continuous).toBe(false);
    expect(recovered?.historyContinuityStarted).toBe(true);
    expect(pipeline.qualifiedMarkets()[0].priceContinuityStartedAt).toBe(new Date(now).toISOString());
  });

  it("drops quotes for markets removed from the authoritative catalog", async () => {
    let current = catalog;
    let now = NOW;
    const pipeline = new QualifiedMarketPipeline(async () => current, () => now);
    await refreshAndMonitor(pipeline);
    pipeline.updateQuote({ coin: "#530530", observedAt: NOW, bestBid: 0.007, bestAsk: 0.009 });
    current = [];
    now += MARKET_CATALOG_REFRESH_MS + 1;
    await refreshAndMonitor(pipeline);
    expect(pipeline.coins()).toEqual(new Set());
    expect(pipeline.qualifiedMarkets()).toEqual([]);
  });

  it("excludes expired markets from subscriptions and alert observations even before the catalog refreshes", async () => {
    let now = NOW;
    const pipeline = new QualifiedMarketPipeline(async () => [
      { ...catalog[0], closesAt: new Date(NOW + 1_000).toISOString() },
      { ...catalog[0], id: "42", identityKey: `hip4:42:${"b".repeat(64)}`, yesCoin: "#420", noCoin: "#421" },
    ], () => now);
    await refreshAndMonitor(pipeline);
    const yes = () => pipeline.updateQuote({
      coin: "#530530", observedAt: now, bestBid: 0.70, bestAsk: 0.72,
    });
    expect(yes()).not.toBeNull();

    now += 1_000;
    expect(pipeline.coins()).toEqual(new Set(["#420", "#421"]));
    expect(pipeline.coinPairs()).toEqual([["#420", "#421"]]);
    expect(yes()).toBeNull();
  });

  it("treats a reused outcome id with a new identity as a discontinuous replacement", async () => {
    let current = catalog;
    let now = NOW;
    const pipeline = new QualifiedMarketPipeline(async () => current, () => now);
    await refreshAndMonitor(pipeline);
    expect(pipeline.updateQuote({ coin: "#530530", observedAt: now, bestBid: 0.20, bestAsk: 0.22 })?.continuous).toBe(false);
    now += 1_000;
    expect(pipeline.updateQuote({ coin: "#530530", observedAt: now, bestBid: 0.21, bestAsk: 0.23 })?.continuous).toBe(true);

    current = [{ ...catalog[0], identityKey: `hip4:53053:${"b".repeat(64)}` }];
    now += MARKET_CATALOG_REFRESH_MS + 1;
    await refreshAndMonitor(pipeline);

    expect(pipeline.qualifiedMarkets()).toEqual([]);
    const replacement = pipeline.updateQuote({ coin: "#530530", observedAt: now, bestBid: 0.70, bestAsk: 0.72 });
    expect(replacement?.market.identityKey).toBe(`hip4:53053:${"b".repeat(64)}`);
    expect(replacement?.continuous).toBe(false);
  });

  it("clears the entire catalog when authoritative identities conflict", async () => {
    let current = catalog;
    let now = NOW;
    const pipeline = new QualifiedMarketPipeline(async () => current, () => now);
    await refreshAndMonitor(pipeline);
    pipeline.updateQuote({ coin: "#530530", observedAt: now, bestBid: 0.20, bestAsk: 0.22 });
    current = [catalog[0], { ...catalog[0], identityKey: `hip4:53053:${"b".repeat(64)}` }];
    now += MARKET_CATALOG_REFRESH_MS + 1;

    await expect(pipeline.refreshCatalog()).rejects.toThrow("unresolved or conflicting identity");
    expect(pipeline.coins()).toEqual(new Set());
    expect(pipeline.qualifiedMarkets()).toEqual([]);
  });

  it("fails closed when a catalog identity does not match its market ID", async () => {
    const pipeline = new QualifiedMarketPipeline(async () => [{
      ...catalog[0], identityKey: `hip4:42:${"a".repeat(64)}`,
    }], () => NOW);

    await expect(pipeline.refreshCatalog()).rejects.toThrow("unresolved or conflicting identity");
    expect(pipeline.coins().size).toBe(0);
    expect(pipeline.coinPairs()).toEqual([]);
  });

  it("coalesces catalog refreshes, reuses fresh metadata, and retries after failure", async () => {
    let now = NOW;
    let fail = false;
    const load = vi.fn(async () => {
      if (fail) throw new Error("metadata unavailable");
      return catalog;
    });
    const pipeline = new QualifiedMarketPipeline(load, () => now);

    await Promise.all([pipeline.refreshCatalog(), pipeline.refreshCatalog(), pipeline.refreshCatalog()]);
    expect(load).toHaveBeenCalledTimes(1);
    await pipeline.refreshCatalog();
    expect(load).toHaveBeenCalledTimes(1);

    now += MARKET_CATALOG_REFRESH_MS + 1;
    fail = true;
    await expect(pipeline.refreshCatalog()).rejects.toThrow("metadata unavailable");
    expect(pipeline.coins()).toEqual(new Set(["#530530", "#530531"]));
    fail = false;
    await expect(pipeline.refreshCatalog()).resolves.toEqual(new Set(["#530530", "#530531"]));
    expect(load).toHaveBeenCalledTimes(3);
  });

  it("rejects the 0, 2, 1, 3 second sequence before it can alter crossing or history state", async () => {
    let now = NOW;
    const pipeline = new QualifiedMarketPipeline(async () => catalog, () => now);
    await refreshAndMonitor(pipeline);
    const accepted: number[] = [];
    const crossings: number[] = [];
    const historicalProbabilities: number[] = [];
    let baseline: number | null = null;
    for (const [offset, midpoint] of [[0, 0.60], [2, 0.72], [1, 0.61], [3, 0.73]] as const) {
      now = NOW + offset * 1_000;
      const update = pipeline.updateQuote({
        coin: "#530530",
        observedAt: now,
        bestBid: midpoint - 0.01,
        bestAsk: midpoint + 0.01,
      });
      if (!update) continue;
      const crossing = didCrossThreshold({
        operator: "above",
        previousPrice: baseline,
        currentPrice: update.price.yesProbability,
        threshold: 0.70,
      });
      accepted.push(offset);
      historicalProbabilities.push(update.price.yesProbability);
      if (crossing) crossings.push(offset);
      baseline = update.price.yesProbability;
    }
    expect(accepted).toEqual([0, 2, 3]);
    expect(crossings).toEqual([2]);
    expect(historicalProbabilities).toEqual([0.60, 0.72, 0.73]);
    expect(historicalProbabilities.at(-1)! - historicalProbabilities[0]).toBeCloseTo(0.13);
    expect(pipeline.qualifiedMarkets()[0]).toEqual(expect.objectContaining({
      yesPrice: 0.73,
      priceObservedAt: new Date(NOW + 3_000).toISOString(),
      priceContinuityStartedAt: new Date(NOW).toISOString(),
    }));
  });

  it("does not let a delayed bootstrap response overwrite a newer stream quote", async () => {
    let now = NOW + 2_000;
    const pipeline = new QualifiedMarketPipeline(async () => catalog, () => now);
    await refreshAndMonitor(pipeline);
    expect(pipeline.updateQuote({
      coin: "#530530", observedAt: NOW + 2_000, bestBid: 0.69, bestAsk: 0.71,
    })?.price.yesProbability).toBeCloseTo(0.70);

    now += 1_000;
    expect(pipeline.updateQuote({
      coin: "#530530", observedAt: NOW + 1_000, bestBid: 0.39, bestAsk: 0.41,
    })).toBeNull();
    expect(pipeline.qualifiedMarkets()[0].yesPrice).toBeCloseTo(0.70);
    expect(pipeline.qualifiedMarkets()[0].noPrice).toBeCloseTo(0.30);
  });

  it("ignores exact duplicates and treats equal-timestamp conflicts as a continuity break", async () => {
    let now = NOW;
    const pipeline = new QualifiedMarketPipeline(async () => catalog, () => now);
    await refreshAndMonitor(pipeline);
    expect(pipeline.updateQuote({ coin: "#530530", observedAt: now, bestBid: 0.59, bestAsk: 0.61 }))
      .toEqual(expect.objectContaining({ continuous: false }));
    expect(pipeline.updateQuote({ coin: "#530530", observedAt: now, bestBid: 0.59, bestAsk: 0.61 })).toBeNull();
    expect(pipeline.updateQuote({ coin: "#530530", observedAt: now, bestBid: 0.70, bestAsk: 0.72 })).toBeNull();
    expect(pipeline.qualifiedMarkets()).toEqual([]);
    now += 1_000;
    expect(pipeline.updateQuote({ coin: "#530530", observedAt: now, bestBid: 0.71, bestAsk: 0.73 })?.continuous).toBe(false);
  });

  it("publishes unavailable coverage for unacknowledged markets and supports exactly 900 catalog entries", async () => {
    const largeCatalog = Array.from({ length: 900 }, (_, index): Market => ({
      id: String(index),
      identityKey: `hip4:${index}:${index.toString(16).padStart(64, "0")}`,
      name: `Market ${index}`,
      yesCoin: `#${index}0`,
      noCoin: `#${index}1`,
      yesPrice: null,
      noPrice: null,
    }));
    const pipeline = new QualifiedMarketPipeline(async () => largeCatalog, () => NOW);
    await pipeline.refreshCatalog();
    pipeline.setMonitoredCoins(["#00"]);
    expect(pipeline.monitoringCoverage()).toEqual({
      catalogMarkets: 900,
      monitoredMarkets: 1,
      unmonitoredMarkets: 899,
      monitoredCoins: 1,
    });
    expect(pipeline.snapshotMarkets()).toHaveLength(900);
    expect(pipeline.snapshotMarkets()[899]).toEqual(expect.objectContaining({ yesPrice: null, priceQuality: "unverified" }));

    const oversized = new QualifiedMarketPipeline(async () => [...largeCatalog, {
      ...largeCatalog[0], id: "900", identityKey: `hip4:900:${"f".repeat(64)}`, yesCoin: "#9000", noCoin: "#9001",
    }], () => NOW);
    await expect(oversized.refreshCatalog()).rejects.toThrow("supported market limit");
  });
});
