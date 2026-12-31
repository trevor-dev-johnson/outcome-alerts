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
const startAt = Date.parse("2026-12-02T18:00:00.000Z");
const history = {
  startAt, endAt: Date.parse(fetchedAt), partial: true, continuityInterrupted: false,
  segments: [[[startAt + 3_600_000, 0.516], [startAt + 3_900_000, 0.55]]],
};

function presentationSnapshot(overrides: Record<string, unknown> = {}) {
  return {
    markets: [market],
    source: "live",
    fetchedAt,
    volume24hUsd: 248_000,
    movement24hByMarket: { [market.id]: movement },
    sparkline24hByMarket: {},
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

  it("uses the market title and one market-specific preview for Open Graph and X", async () => {
    const metadata = await generateMetadata({ params: Promise.resolve({ id: market.id }) });

    expect(metadata.title).toEqual({ absolute: `${market.name} | OddsUp` });
    expect(metadata.description).toContain(market.name);
    expect(metadata.openGraph).toEqual(expect.objectContaining({
      title: `${market.name} | OddsUp`,
      url: "https://oddsup.xyz/markets/42",
      images: [expect.objectContaining({ url: "https://oddsup.xyz/markets/42/social-image" })],
    }));
    expect(metadata.twitter).toEqual(expect.objectContaining({
      card: "summary_large_image",
      title: `${market.name} | OddsUp`,
      images: [expect.objectContaining({ url: "https://oddsup.xyz/markets/42/social-image" })],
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
    expect(html).toContain("Live prices");
    expect(html).toContain('<div class="detail-volume"><span>24h volume</span><strong>$248K</strong></div>');
    expect(html).not.toContain("$248K 24h volume");
    expect(html).toContain("YES probability history");
    expect(html).toContain("Available YES probability observations within the previous 24 hours");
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

  it("renders partial qualified history when the market has no current price or 24h movement", async () => {
    mocks.getAuthContext.mockResolvedValue({ viewer: null, profile: null });
    mocks.getMarketsPresentationSnapshot.mockResolvedValue(presentationSnapshot({
      markets: [{ ...market, yesPrice: null, noPrice: null, priceContinuityStartedAt: null }],
      movement24hByMarket: {},
    }));
    const html = renderToStaticMarkup(await MarketDetailPage({ params: Promise.resolve({ id: market.id }) }));
    expect(mocks.getMarketHistorySeries).toHaveBeenCalledExactlyOnceWith(market.id, market.identityKey, fetchedAt);
    expect(html).toContain("Partial history");
    expect(html).toContain("market-history-svg");
    expect(html).toContain("Live prices are unavailable");
    expect(html).not.toContain("detail-movement");
  });

  it("explains interruptions accessibly without labeling complete coverage partial", async () => {
    mocks.getAuthContext.mockResolvedValue({ viewer: null, profile: null });
    mocks.getMarketHistorySeries.mockResolvedValue({
      ...history,
      partial: false,
      continuityInterrupted: true,
    });
    const html = renderToStaticMarkup(await MarketDetailPage({ params: Promise.resolve({ id: market.id }) }));
    expect(html).toContain('<summary aria-label="About interruptions in price history"');
    expect(html).toContain("Chart lines stay separate across each interruption.");
    expect(html).not.toContain(">Partial history<");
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

    expect(html).toContain("24h history unavailable");
    expect(mocks.getMarketHistorySeries).not.toHaveBeenCalled();
    expect(html).not.toContain("5m");
    expect(html).not.toContain("7d");
    expect(html).toContain("Last-known prices");
    expect(html).toContain('data-market-source="stale"');
  });
});
