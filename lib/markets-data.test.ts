import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getMarketsWithFallback: vi.fn(),
  getMoversSnapshot: vi.fn(),
  getMarketSparklines24h: vi.fn(),
}));

vi.mock("@/lib/hyperliquid/client", () => ({ getMarketsWithFallback: mocks.getMarketsWithFallback }));
vi.mock("@/lib/movers-data", () => ({ getMoversSnapshot: mocks.getMoversSnapshot }));
vi.mock("@/lib/market-sparklines", () => ({ getMarketSparklines24h: mocks.getMarketSparklines24h }));

import { getMarketsPresentationSnapshot } from "@/lib/markets-data";

const fetchedAt = "2026-10-02T12:00:00.000Z";

describe("Markets presentation data", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getMarketsWithFallback.mockResolvedValue({
      source: "live",
      fetchedAt,
      volume24hUsd: 100,
      markets: [{ id: "42", name: "Market", yesCoin: "#420", noCoin: "#421", yesPrice: 0.6, noPrice: 0.4 }],
    });
    mocks.getMoversSnapshot.mockResolvedValue({
      state: "live",
      window: "24h",
      fetchedAt,
      eligibleMarketCount: 1,
      insufficientHistoryCount: 0,
      movers: [{
        marketId: "42",
        marketName: "Market",
        closesAt: null,
        currentProbability: 0.6,
        historicalProbability: 0.5,
        deltaPoints: 10,
        direction: "up",
        window: "24h",
        currentObservedAt: fetchedAt,
        historicalObservedAt: "2026-10-01T12:00:00.000Z",
      }],
    });
    mocks.getMarketSparklines24h.mockResolvedValue({ "42": [[Date.parse(fetchedAt), 0.6]] });
  });

  it("reuses one cached 24-hour Movers snapshot for the complete market response", async () => {
    const result = await getMarketsPresentationSnapshot();

    expect(mocks.getMarketsWithFallback).toHaveBeenCalledTimes(1);
    expect(mocks.getMoversSnapshot).toHaveBeenCalledTimes(1);
    expect(mocks.getMoversSnapshot).toHaveBeenCalledWith("24h");
    expect(result.movement24hByMarket["42"]).toMatchObject({ deltaPoints: 10, direction: "up" });
    expect(mocks.getMarketSparklines24h).toHaveBeenCalledWith(
      expect.objectContaining({ source: "live", fetchedAt }),
      result.movement24hByMarket,
    );
    expect(result.sparkline24hByMarket).toEqual({ "42": [[Date.parse(fetchedAt), 0.6]] });
  });
});
