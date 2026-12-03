import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getMarketsPresentationSnapshot: vi.fn(),
  getViewer: vi.fn(),
  marketList: vi.fn(({ initialMarkets, initialSource, initialVolume24hUsd, initialMovement24hByMarket, initialSparkline24hByMarket }) => createElement(
    "div",
    { "data-market-count": initialMarkets.length, "data-source": initialSource, "data-volume": initialVolume24hUsd, "data-movement-count": Object.keys(initialMovement24hByMarket).length, "data-sparkline-count": Object.keys(initialSparkline24hByMarket).length },
  )),
  productShell: vi.fn(({ authenticated, current, children }) => createElement(
    "div",
    { "data-authenticated": String(Boolean(authenticated)), "data-current": current },
    children,
  )),
}));

vi.mock("@/lib/markets-data", () => ({
  getMarketsPresentationSnapshot: mocks.getMarketsPresentationSnapshot,
}));
vi.mock("@/lib/auth", () => ({ getViewer: mocks.getViewer }));
vi.mock("@/components/market-list", () => ({ MarketList: mocks.marketList }));
vi.mock("@/components/product-shell", () => ({ ProductShell: mocks.productShell }));

import MarketsPage, { metadata } from "./page";

const markets = [{
  id: "42",
  name: "Will Boston beat New York?",
  searchTerms: ["NBA", "basketball"],
  yesCoin: "#420",
  noCoin: "#421",
  yesPrice: 0.6,
  noPrice: 0.4,
}];
const fetchedAt = "2026-10-02T12:00:00.000Z";
const movement24hByMarket = {
  "42": { deltaPoints: 8.4, direction: "up", currentObservedAt: fetchedAt, historicalObservedAt: "2026-10-01T12:00:00.000Z" },
};
const sparkline24hByMarket = { "42": [[Date.parse(fetchedAt) - 86_400_000, 0.5], [Date.parse(fetchedAt), 0.6]] };

describe("public Markets page", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getMarketsPresentationSnapshot.mockResolvedValue({ markets, source: "live", fetchedAt, volume24hUsd: 1_900_000, movement24hByMarket, sparkline24hByMarket });
  });

  it("renders public market data for an anonymous visitor", async () => {
    mocks.getViewer.mockResolvedValue(null);

    const html = renderToStaticMarkup(await MarketsPage());

    expect(html).toContain('data-authenticated="false"');
    expect(html).toContain('data-current="markets"');
    expect(html).toContain('data-market-count="1"');
    expect(html).toContain('data-source="live"');
    expect(html).toContain('data-volume="1900000"');
    expect(html).toContain('data-movement-count="1"');
    expect(html).toContain('data-sparkline-count="1"');
    expect(mocks.marketList).toHaveBeenCalledWith({ initialMarkets: markets, initialSource: "live", initialFetchedAt: fetchedAt, initialVolume24hUsd: 1_900_000, initialMovement24hByMarket: movement24hByMarket, initialSparkline24hByMarket: sparkline24hByMarket }, undefined);
    expect(mocks.productShell).toHaveBeenCalledWith(expect.objectContaining({ marketDataStatus: { source: "live", fetchedAt } }), undefined);
  });

  it("keeps authenticated navigation without adding user data to the market list", async () => {
    mocks.getViewer.mockResolvedValue({ id: "user-1", email: "owner@example.com", preview: false });

    const html = renderToStaticMarkup(await MarketsPage());

    expect(html).toContain('data-authenticated="true"');
    expect(html).not.toContain("owner@example.com");
    expect(mocks.marketList).toHaveBeenCalledWith({ initialMarkets: markets, initialSource: "live", initialFetchedAt: fetchedAt, initialVolume24hUsd: 1_900_000, initialMovement24hByMarket: movement24hByMarket, initialSparkline24hByMarket: sparkline24hByMarket }, undefined);
  });

  it("preserves the existing noindex policy", () => {
    expect(metadata.robots).toEqual({ index: false, follow: false, nocache: true });
  });
});
