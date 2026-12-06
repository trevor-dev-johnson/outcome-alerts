import { describe, expect, it } from "vitest";
import type { Market } from "@/lib/types";
import { QualifiedMarketPipeline } from "./price-pipeline";

const NOW = Date.parse("2026-12-06T14:26:00.000Z");
const catalog: Market[] = [{
  id: "53053",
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

  it("does not emit a wide-book or stale update", async () => {
    const pipeline = new QualifiedMarketPipeline(async () => catalog, () => NOW);
    await pipeline.refreshCatalog();
    expect(pipeline.updateQuote({ coin: "#530530", observedAt: NOW, bestBid: 0.0077, bestAsk: 0.99 })).toBeNull();
    expect(pipeline.updateQuote({ coin: "#530530", observedAt: NOW - 20_000, bestBid: 0.007, bestAsk: 0.009 })).toBeNull();
    expect(pipeline.qualifiedMarkets()).toEqual([]);
  });

  it("drops quotes for markets removed from the authoritative catalog", async () => {
    let current = catalog;
    const pipeline = new QualifiedMarketPipeline(async () => current, () => NOW);
    await pipeline.refreshCatalog();
    pipeline.updateQuote({ coin: "#530530", observedAt: NOW, bestBid: 0.007, bestAsk: 0.009 });
    current = [];
    await pipeline.refreshCatalog();
    expect(pipeline.coins()).toEqual(new Set());
    expect(pipeline.qualifiedMarkets()).toEqual([]);
  });
});
