import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ getMarketsPresentationSnapshot: vi.fn() }));

vi.mock("@/lib/markets-data", () => ({
  getMarketsPresentationSnapshot: mocks.getMarketsPresentationSnapshot,
}));

import { GET } from "./route";

describe("Markets API", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getMarketsPresentationSnapshot.mockResolvedValue({
      markets: [],
      source: "live",
      fetchedAt: "2026-10-02T12:00:00.000Z",
      volume24hUsd: 0,
      movement24hByMarket: {},
      sparkline24hByMarket: {},
    });
  });

  it("returns movement and sparkline maps within the existing polling response", async () => {
    const response = await GET();

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ movement24hByMarket: {}, sparkline24hByMarket: {} });
    expect(response.headers.get("cache-control")).toBe("public, s-maxage=5, stale-while-revalidate=15");
    expect(mocks.getMarketsPresentationSnapshot).toHaveBeenCalledTimes(1);
  });
});
