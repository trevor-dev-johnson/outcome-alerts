import { describe, expect, it, vi } from "vitest";
import { canPresentMovers, formatDeltaPoints, MOVER_STATE_LABELS, selectLandingMarkets, settleForPresentation } from "./landing";
import type { MoversSnapshot } from "./movers-data";
import type { MarketSnapshot } from "./types";

const market = { id: "42", name: "Boston Celtics vs New York Knicks", category: "Sports" as const, searchTerms: ["NBA"], yesCoin: "#1", noCoin: "#2", yesPrice: .62, noPrice: .38 };
const snapshot: MarketSnapshot = { markets: [market], source: "live", fetchedAt: "2026-10-02T12:00:00.000Z", volume24hUsd: 10_000 };

describe("landing presentation accuracy", () => {
  it("presents intelligible live and stale markets but never preview fallback values", () => {
    expect(selectLandingMarkets(snapshot)).toEqual([market]);
    expect(selectLandingMarkets({ ...snapshot, source: "stale" })).toEqual([market]);
    expect(selectLandingMarkets({ ...snapshot, source: "preview" })).toEqual([]);
    expect(selectLandingMarkets(null)).toEqual([]);
  });

  it("rejects generic or unpriced markets", () => {
    expect(selectLandingMarkets({ ...snapshot, markets: [{ ...market, name: "Outcome market #4" }, { ...market, id: "43", yesPrice: null }] })).toEqual([]);
  });

  it("formats actual percentage-point deltas without converting current probabilities", () => {
    expect(formatDeltaPoints(9.44)).toBe("+9.4 pp");
    expect(formatDeltaPoints(-6.21)).toBe("-6.2 pp");
  });

  it("bounds slow, failed, and successful service responses", async () => {
    vi.useFakeTimers();
    const slow = settleForPresentation(new Promise<string>(() => {}), 25);
    await vi.advanceTimersByTimeAsync(25);
    await expect(slow).resolves.toBeNull();
    await expect(settleForPresentation(Promise.resolve("ok"), 25)).resolves.toBe("ok");
    await expect(settleForPresentation(Promise.reject(new Error("offline")), 25)).resolves.toBeNull();
    vi.useRealTimers();
  });
});

describe("landing Movers states", () => {
  it("maps all snapshot states and only presents trustworthy results", () => {
    const states = ["live", "updating", "last-known", "collecting", "rebuilding", "stale", "upstream-error", "unavailable", "empty"] as const;
    expect(Object.keys(MOVER_STATE_LABELS).sort()).toEqual([...states].sort());
    for (const state of states) {
      const value = { state, movers: state === "live" ? [{}] : [], window: "24h", fetchedAt: null, eligibleMarketCount: 0, insufficientHistoryCount: 0 } as MoversSnapshot;
      expect(canPresentMovers(value)).toBe(state === "live");
    }
  });
});
