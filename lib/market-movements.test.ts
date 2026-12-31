import { describe, expect, it } from "vitest";
import {
  deriveMarketMovements24h,
  describeMarketMovement24h,
  formatMarketMovement24h,
  type MarketMovement24h,
} from "@/lib/market-movements";
import type { MoversSnapshot } from "@/lib/movers-data";
import type { Mover } from "@/lib/movers";
import type { MarketSnapshot } from "@/lib/types";

const CURRENT_AT = "2026-10-02T12:00:00.000Z";
const HISTORICAL_AT = "2026-10-01T12:00:00.000Z";
const identity = (marketId: string) => "hip4:" + marketId + ":" + "a".repeat(64);
const latestByMarket: Record<string, number> = { up: .6, down: .495, flat: .516 };

function marketSnapshot(overrides: Partial<MarketSnapshot> = {}): MarketSnapshot {
  return {
    source: "live",
    fetchedAt: CURRENT_AT,
    volume24hUsd: 100,
    markets: [
      { id: "up", name: "Up", yesCoin: "#10", noCoin: "#11", yesPrice: 0.6, noPrice: 0.4 },
      { id: "down", name: "Down", yesCoin: "#20", noCoin: "#21", yesPrice: 0.495, noPrice: 0.505 },
      { id: "flat", name: "Flat", yesCoin: "#30", noCoin: "#31", yesPrice: 0.516, noPrice: 0.484 },
      { id: "missing", name: "Missing", yesCoin: "#40", noCoin: "#41", yesPrice: 0.7, noPrice: 0.3 },
    ].map(market => ({ ...market, identityKey: identity(market.id), priceQuality: "qualified" as const, priceObservedAt: CURRENT_AT })),
    ...overrides,
  };
}

function mover(marketId: string, overrides: Partial<Mover> = {}): Mover {
  return {
    marketId,
    marketIdentityKey: identity(marketId),
    marketName: marketId,
    category: "Crypto",
    closesAt: null,
    currentProbability: latestByMarket[marketId],
    historicalProbability: 0.516,
    deltaPoints: 8.4,
    direction: "up",
    window: "24h",
    currentObservedAt: CURRENT_AT,
    historicalObservedAt: HISTORICAL_AT,
    ...overrides,
  };
}

function moversSnapshot(overrides: Partial<MoversSnapshot> = {}): MoversSnapshot {
  return {
    state: "live",
    window: "24h",
    fetchedAt: CURRENT_AT,
    eligibleMarketCount: 4,
    insufficientHistoryCount: 1,
    movers: [mover("up"), mover("down"), mover("flat")],
    ...overrides,
  };
}

describe("24-hour market movement derivation", () => {
  it("recalculates signed YES probability-point changes against the current market snapshot", () => {
    const movements = deriveMarketMovements24h(marketSnapshot(), moversSnapshot());

    expect(movements.up).toMatchObject({ deltaPoints: 8.4, direction: "up" });
    expect(movements.down).toMatchObject({ deltaPoints: -2.1, direction: "down" });
    expect(movements.flat).toMatchObject({ deltaPoints: 0, direction: "flat" });
    expect(movements.missing).toBeUndefined();
  });

  it("accepts the existing 24-hour tolerance boundary and rejects observations beyond it", () => {
    const atBoundary = mover("up", { historicalObservedAt: "2026-10-01T12:10:00.000Z" });
    const outsideBoundary = mover("down", { historicalObservedAt: "2026-10-01T12:10:00.001Z" });
    const movements = deriveMarketMovements24h(
      marketSnapshot(),
      moversSnapshot({ movers: [atBoundary, outsideBoundary] }),
    );

    expect(movements.up).toBeDefined();
    expect(movements.down).toBeUndefined();
  });

  it.each([
    { marketSource: "stale" as const, moverState: "live" as const },
    { marketSource: "live" as const, moverState: "last-known" as const },
    { marketSource: "live" as const, moverState: "collecting" as const },
    { marketSource: "live" as const, moverState: "unavailable" as const },
  ])("fails closed for unreliable current or historical state", ({ marketSource, moverState }) => {
    expect(deriveMarketMovements24h(
      marketSnapshot({ source: marketSource }),
      moversSnapshot({ state: moverState }),
    )).toEqual({});
  });

  it("fails duplicate or invalid history closed instead of presenting it as zero", () => {
    const movements = deriveMarketMovements24h(
      marketSnapshot(),
      moversSnapshot({
        movers: [
          mover("up"),
          mover("up"),
          mover("down", { historicalProbability: Number.NaN }),
        ],
      }),
    );

    expect(movements.up).toBeUndefined();
    expect(movements.down).toBeUndefined();
  });

  it("keeps batch binding while returning the individual quote instant", () => {
    const markets = marketSnapshot();
    const quote = "2026-10-02T12:00:07.000Z";
    markets.markets[0].priceObservedAt = quote;
    const movements = deriveMarketMovements24h(markets, moversSnapshot());
    expect(movements.up).toMatchObject({ deltaPoints: 8.4, currentObservedAt: quote });

    for (const invalidQuote of ["invalid", "2026-10-02T11:59:59.000Z", "2026-10-02T12:01:00.001Z"]) {
      markets.markets[0].priceObservedAt = invalidQuote;
      expect(deriveMarketMovements24h(markets, moversSnapshot()).up).toBeUndefined();
    }
  });

  it("rejects a different canonical identity or a different endpoint probability", () => {
    for (const row of [mover("up", { marketIdentityKey: identity("other") }), mover("up", { currentProbability: .75 })]) {
      expect(deriveMarketMovements24h(marketSnapshot(), moversSnapshot({ movers: [row] }))).toEqual({});
    }
  });

  it("does not combine current prices and movement history from different snapshots", () => {
    const markets = marketSnapshot();
    const movers = moversSnapshot();
    expect(deriveMarketMovements24h(markets, {
      ...movers,
      fetchedAt: new Date(Date.parse(CURRENT_AT) + 1).toISOString(),
    })).toEqual({});
    expect(deriveMarketMovements24h(markets, {
      ...movers,
      movers: movers.movers.map((mover) => ({
        ...mover,
        currentObservedAt: new Date(Date.parse(CURRENT_AT) + 1).toISOString(),
      })),
    })).toEqual({});
  });
});

describe("24-hour market movement presentation", () => {
  const movement = (deltaPoints: number): MarketMovement24h => ({
    deltaPoints,
    direction: deltaPoints > 0 ? "up" : deltaPoints < 0 ? "down" : "flat",
    currentObservedAt: CURRENT_AT,
    historicalObservedAt: HISTORICAL_AT,
  });

  it("formats positive, negative, zero, and unavailable movement distinctly", () => {
    expect(formatMarketMovement24h(movement(8.4))).toBe("24h +8.4 pp");
    expect(formatMarketMovement24h(movement(-2.1))).toBe("24h −2.1 pp");
    expect(formatMarketMovement24h(movement(0))).toBe("24h 0.0 pp");
    expect(formatMarketMovement24h(undefined)).toBe("24h unavailable");
  });

  it("provides a non-color accessible description", () => {
    expect(describeMarketMovement24h(movement(-2.1))).toBe("24-hour YES probability change: down 2.1 percentage points");
    expect(describeMarketMovement24h(undefined)).toBe("24-hour YES probability change unavailable");
  });
});
