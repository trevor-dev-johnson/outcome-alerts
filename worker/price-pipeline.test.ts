import { describe, expect, it, vi } from "vitest";
import type { Market } from "@/lib/types";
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

describe("qualified market pipeline", () => {
  it("maps a qualified market update to both outcome probabilities", async () => {
    const pipeline = new QualifiedMarketPipeline(async () => catalog, () => NOW);
    await expect(pipeline.refreshCatalog()).resolves.toEqual(new Set(["#530530", "#530531"]));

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

  it("marks a recovered observation discontinuous so it can only seed a baseline", async () => {
    let now = NOW;
    const pipeline = new QualifiedMarketPipeline(async () => catalog, () => now);
    await pipeline.refreshCatalog();
    expect(pipeline.updateQuote({ coin: "#530530", observedAt: now, bestBid: 0.20, bestAsk: 0.22 })?.continuous).toBe(false);
    now += 1_000;
    expect(pipeline.updateQuote({ coin: "#530530", observedAt: now, bestBid: 0.21, bestAsk: 0.23 })?.continuous).toBe(true);
    now += 16_000;
    expect(pipeline.updateQuote({ coin: "#530530", observedAt: now, bestBid: 0.50, bestAsk: 0.52 })?.continuous).toBe(false);
  });

  it("starts a new continuity segment after a worker restart", async () => {
    const first = new QualifiedMarketPipeline(async () => catalog, () => NOW);
    await first.refreshCatalog();
    first.updateQuote({ coin: "#530530", observedAt: NOW, bestBid: 0.20, bestAsk: 0.22 });

    const restartedAt = NOW + 1_000;
    const restarted = new QualifiedMarketPipeline(async () => catalog, () => restartedAt);
    await restarted.refreshCatalog();
    const update = restarted.updateQuote({ coin: "#530530", observedAt: restartedAt, bestBid: 0.21, bestAsk: 0.23 });

    expect(update?.continuous).toBe(false);
    expect(restarted.qualifiedMarkets()[0].priceContinuityStartedAt)
      .toBe(new Date(restartedAt).toISOString());
  });

  it("does not emit a wide-book or stale update", async () => {
    const pipeline = new QualifiedMarketPipeline(async () => catalog, () => NOW);
    await pipeline.refreshCatalog();
    expect(pipeline.updateQuote({ coin: "#530530", observedAt: NOW, bestBid: 0.0077, bestAsk: 0.99 })).toBeNull();
    expect(pipeline.updateQuote({ coin: "#530530", observedAt: NOW - 20_000, bestBid: 0.007, bestAsk: 0.009 })).toBeNull();
    expect(pipeline.qualifiedMarkets()).toEqual([]);
  });

  it("drops quotes for markets removed from the authoritative catalog", async () => {
    let current = catalog;
    let now = NOW;
    const pipeline = new QualifiedMarketPipeline(async () => current, () => now);
    await pipeline.refreshCatalog();
    pipeline.updateQuote({ coin: "#530530", observedAt: NOW, bestBid: 0.007, bestAsk: 0.009 });
    current = [];
    now += MARKET_CATALOG_REFRESH_MS + 1;
    await pipeline.refreshCatalog();
    expect(pipeline.coins()).toEqual(new Set());
    expect(pipeline.qualifiedMarkets()).toEqual([]);
  });

  it("treats a reused outcome id with a new identity as a discontinuous replacement", async () => {
    let current = catalog;
    let now = NOW;
    const pipeline = new QualifiedMarketPipeline(async () => current, () => now);
    await pipeline.refreshCatalog();
    expect(pipeline.updateQuote({ coin: "#530530", observedAt: now, bestBid: 0.20, bestAsk: 0.22 })?.continuous).toBe(false);
    now += 1_000;
    expect(pipeline.updateQuote({ coin: "#530530", observedAt: now, bestBid: 0.21, bestAsk: 0.23 })?.continuous).toBe(true);

    current = [{ ...catalog[0], identityKey: `hip4:53053:${"b".repeat(64)}` }];
    now += MARKET_CATALOG_REFRESH_MS + 1;
    await pipeline.refreshCatalog();

    expect(pipeline.qualifiedMarkets()).toEqual([]);
    const replacement = pipeline.updateQuote({ coin: "#530530", observedAt: now, bestBid: 0.70, bestAsk: 0.72 });
    expect(replacement?.market.identityKey).toBe(`hip4:53053:${"b".repeat(64)}`);
    expect(replacement?.continuous).toBe(false);
  });

  it("clears the entire catalog when authoritative identities conflict", async () => {
    let current = catalog;
    let now = NOW;
    const pipeline = new QualifiedMarketPipeline(async () => current, () => now);
    await pipeline.refreshCatalog();
    pipeline.updateQuote({ coin: "#530530", observedAt: now, bestBid: 0.20, bestAsk: 0.22 });
    current = [catalog[0], { ...catalog[0], identityKey: `hip4:53053:${"b".repeat(64)}` }];
    now += MARKET_CATALOG_REFRESH_MS + 1;

    await expect(pipeline.refreshCatalog()).rejects.toThrow("unresolved or conflicting identity");
    expect(pipeline.coins()).toEqual(new Set());
    expect(pipeline.qualifiedMarkets()).toEqual([]);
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
});
