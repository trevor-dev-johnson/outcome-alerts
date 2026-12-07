import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getAuthContext: vi.fn(),
  getMarketsWithFallback: vi.fn(),
  getMarketsPresentationSnapshot: vi.fn(),
  getMarketHistorySeries: vi.fn(),
  alertForm: vi.fn(({ telegramConnected }: { telegramConnected: boolean }) =>
    createElement("div", {
      "data-testid": "alert-form",
      "data-telegram-connected": String(telegramConnected),
    }),
  ),
  productShell: vi.fn(({ authenticated, current, marketDataStatus, children }: { authenticated?: boolean; current?: string; marketDataStatus?: { source: string; fetchedAt: string }; children?: unknown }) =>
    createElement("div", {
      "data-authenticated": String(Boolean(authenticated)),
      "data-current": current,
      "data-market-source": marketDataStatus?.source,
    }, children as never),
  ),
}));

vi.mock("@/lib/auth", () => ({ getAuthContext: mocks.getAuthContext }));
vi.mock("@/lib/hyperliquid/client", () => ({
  getMarketsWithFallback: mocks.getMarketsWithFallback,
}));
vi.mock("@/lib/markets-data", () => ({
  getMarketsPresentationSnapshot: mocks.getMarketsPresentationSnapshot,
}));
vi.mock("@/lib/market-history-data", () => ({
  getMarketHistorySeries: mocks.getMarketHistorySeries,
}));
vi.mock("@/components/alert-form", () => ({ AlertForm: mocks.alertForm }));
vi.mock("@/components/product-shell", () => ({
  ProductShell: mocks.productShell,
}));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("not found"); } }));

import MarketDetailPage, { generateMetadata } from "./page";

const market = {
  id: "42",
  identityKey: `hip4:42:${"a".repeat(64)}`,
  priceContinuityStartedAt: "2026-12-02T18:00:00.000Z",
  name: "Will this market resolve YES?",
  description: "Test market",
  yesCoin: "#420",
  noCoin: "#421",
  yesPrice: 0.6,
  noPrice: 0.4,
  closesAt: null,
  category: "Crypto" as const,
  venue: "out",
  protocolNative: false,
  volume24hUsd: 248_000,
};

const fetchedAt = "2026-12-03T18:00:00.000Z";
const movement = {
  deltaPoints: 8.4,
  direction: "up" as const,
  currentObservedAt: fetchedAt,
  historicalObservedAt: "2026-12-02T18:00:00.000Z",
};
const history = Array.from({ length: 25 }, (_, index) => [Date.parse("2026-12-02T18:00:00.000Z") + index * 3_600_000, 0.516 + index * 0.0035] as const);

function presentationSnapshot(overrides: Record<string, unknown> = {}) {
  return {
    markets: [market],
    source: "live",
    fetchedAt,
    volume24hUsd: 248_000,
    movement24hByMarket: { [market.id]: movement },
    sparkline24hByMarket: { [market.id]: history },
    ...overrides,
  };
}

describe("public market alert handoff", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getMarketsWithFallback.mockResolvedValue({ markets: [market] });
    mocks.getMarketsPresentationSnapshot.mockResolvedValue(presentationSnapshot());
    mocks.getMarketHistorySeries.mockResolvedValue(history);
  });

  it("uses the market title and default social image in share metadata", async () => {
    const metadata = await generateMetadata({ params: Promise.resolve({ id: market.id }) });

    expect(metadata.title).toEqual({ absolute: `${market.name} | OddsUp` });
    expect(metadata.description).toContain(market.name);
    expect(metadata.openGraph).toEqual(expect.objectContaining({
      title: `${market.name} | OddsUp`,
      url: "https://oddsup.xyz/markets/42",
      images: [expect.objectContaining({ url: "https://oddsup.xyz/brand/opengraph-image.png" })],
    }));
    expect(metadata.twitter).toEqual(expect.objectContaining({
      card: "summary_large_image",
      title: `${market.name} | OddsUp`,
      images: [expect.objectContaining({ url: "https://oddsup.xyz/brand/opengraph-image.png" })],
    }));
  });

  it("renders a safe login link instead of an alert form for an anonymous visitor", async () => {
    mocks.getAuthContext.mockResolvedValue({ viewer: null, profile: null });

    const page = await MarketDetailPage({ params: Promise.resolve({ id: market.id }) });
    const html = renderToStaticMarkup(page);

    expect(html).toContain("Sign in to create alert");
    expect(html).toContain('id="alert-configuration"');
    expect(html).toContain('href="/login?next=%2Fmarkets%2F42%23alert-configuration"');
    expect(html).not.toContain('data-testid="alert-form"');
    expect(html).toContain('data-authenticated="false"');
    expect(html).toContain('data-current="markets"');
    expect(html).toContain('data-market-source="live"');
    expect(html).not.toContain("Trade on Hyperliquid");
    expect(html).not.toContain("app.hyperliquid.xyz/trade");
    expect(html).toContain("Live midpoint prices from Hyperliquid");
    expect(html).toContain('<div class="detail-volume"><span>24h volume</span><strong>$248K</strong></div>');
    expect(html).not.toContain("$248K 24h volume");
    expect(html).toContain("Probability history");
    expect(html).toContain("Actual YES probability observations over the previous 24 hours");
    expect(mocks.alertForm).not.toHaveBeenCalled();
  });

  it("does not render a trade action for partially mapped markets", async () => {
    const unsupportedMarket = { ...market, id: "43", yesCoin: "#430", noCoin: "#999" };
    mocks.getMarketsWithFallback.mockResolvedValue({ markets: [unsupportedMarket] });
    mocks.getMarketsPresentationSnapshot.mockResolvedValue(presentationSnapshot({ markets: [unsupportedMarket], movement24hByMarket: {}, sparkline24hByMarket: {} }));
    mocks.getAuthContext.mockResolvedValue({ viewer: null, profile: null });

    const page = await MarketDetailPage({ params: Promise.resolve({ id: unsupportedMarket.id }) });
    const html = renderToStaticMarkup(page);

    expect(html).not.toContain("Trade on Hyperliquid");
    expect(html).not.toContain("app.hyperliquid.xyz/trade");
    expect(html).toContain("Sign in to create alert");
  });

  it("does not render a trade control when neither side is valid", async () => {
    const unsupportedMarket = { ...market, id: "44", yesCoin: "#999", noCoin: "#998" };
    mocks.getMarketsWithFallback.mockResolvedValue({ markets: [unsupportedMarket] });
    mocks.getMarketsPresentationSnapshot.mockResolvedValue(presentationSnapshot({ markets: [unsupportedMarket], movement24hByMarket: {}, sparkline24hByMarket: {} }));
    mocks.getAuthContext.mockResolvedValue({ viewer: null, profile: null });

    const page = await MarketDetailPage({ params: Promise.resolve({ id: unsupportedMarket.id }) });
    const html = renderToStaticMarkup(page);

    expect(html).not.toContain("Trade on Hyperliquid");
    expect(html).not.toContain("market-trade-chooser");
    expect(html).toContain("Sign in to create alert");
  });

  it.each([
    [null, false],
    ["telegram-chat", true],
  ])("preserves the authenticated form when Telegram chat is %s", async (telegramChatId, connected) => {
    mocks.getAuthContext.mockResolvedValue({
      viewer: { id: "user-1", email: "owner@example.com", preview: false },
      profile: { telegram_chat_id: telegramChatId },
    });

    const page = await MarketDetailPage({ params: Promise.resolve({ id: market.id }) });
    const html = renderToStaticMarkup(page);

    expect(html).toContain('data-testid="alert-form"');
    expect(html).toContain(`data-telegram-connected="${String(connected)}"`);
    expect(html).not.toContain('href="/login?next=%2Fmarkets%2F42%23alert-configuration"');
    expect(html).toContain('data-authenticated="true"');
    expect(html).toContain('data-current="markets"');
    expect(html).not.toContain("Trade on Hyperliquid");
    expect(html).not.toContain("app.hyperliquid.xyz/trade");
  });

  it("shows an honest unavailable state instead of unsupported history controls", async () => {
    mocks.getAuthContext.mockResolvedValue({ viewer: null, profile: null });
    mocks.getMarketsPresentationSnapshot.mockResolvedValue(presentationSnapshot({
      source: "stale",
      movement24hByMarket: {},
      sparkline24hByMarket: {},
    }));

    const page = await MarketDetailPage({ params: Promise.resolve({ id: market.id }) });
    const html = renderToStaticMarkup(page);

    expect(html).toContain("Historical data unavailable");
    expect(html).toContain("Trustworthy 24-hour observations are not available");
    expect(html).not.toContain("5m");
    expect(html).not.toContain("7d");
    expect(html).toContain("Last known midpoint prices from Hyperliquid");
    expect(html).toContain('data-market-source="stale"');
  });
});
