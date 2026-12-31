import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getMoversSnapshot: vi.fn(),
  getViewer: vi.fn(),
  productShell: vi.fn(({ authenticated, current, marketDataStatus, children }: { authenticated?: boolean; current?: string; marketDataStatus?: { label?: string; fetchedAt?: string }; children?: unknown }) =>
    createElement("div", {
      "data-authenticated": String(Boolean(authenticated)),
      "data-current": current,
      "data-market-status": marketDataStatus?.label,
      "data-fetched-at": marketDataStatus?.fetchedAt,
    }, children as never),
  ),
}));

vi.mock("@/lib/movers-data", () => ({ getMoversSnapshot: mocks.getMoversSnapshot }));
vi.mock("@/lib/auth", () => ({ getViewer: mocks.getViewer }));
vi.mock("@/components/product-shell", () => ({ ProductShell: mocks.productShell }));
vi.mock("@/components/movers-refresh", () => ({ MoversRefresh: () => null }));

import MoversPage from "./page";
import { calculateMovers } from "@/lib/movers";

const snapshot = {
  state: "live",
  movers: [],
  window: "5m",
  fetchedAt: "2026-10-02T12:00:00.000Z",
  eligibleMarketCount: 1,
  insufficientHistoryCount: 1,
  sparkline24hByMarket: {},
};

const mover = {
  marketId: "42",
  marketName: "Will the test market resolve YES?",
  searchTerms: ["NBA", "basketball"],
  description: "competition:USA National Basketball Association (NBA)",
  category: "Sports" as const,
  venue: "out",
  closesAt: "2026-11-01T00:00:00.000Z",
  currentProbability: 0.62,
  historicalProbability: 0.51,
  deltaPoints: 11,
  direction: "up" as const,
  window: "5m" as const,
  currentObservedAt: "2026-10-02T12:00:00.000Z",
  historicalObservedAt: "2026-10-02T11:55:00.000Z",
};

describe("Movers public navigation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getMoversSnapshot.mockResolvedValue(snapshot);
  });

  it("keeps Movers public and shows anonymous navigation", async () => {
    mocks.getViewer.mockResolvedValue(null);

    const page = await MoversPage({ searchParams: Promise.resolve({ window: "5m" }) });
    const html = renderToStaticMarkup(page);

    expect(html).toContain('data-authenticated="false"');
    expect(html).toContain("Waiting for 5-minute history · 1 market");
    expect(html).not.toContain("collecting 5m history");
  });

  it("shows the interruption explanation only for the annotated one-hour movement", async () => {
    mocks.getViewer.mockResolvedValue(null);
    mocks.getMoversSnapshot.mockResolvedValue({
      ...snapshot, window: "1h", movers: [{ ...mover, window: "1h", interruptedMonitoring: true }],
    });
    const html = renderToStaticMarkup(await MoversPage({ searchParams: Promise.resolve({ window: "1h" }) }));
    expect(html.match(/aria-label="About this comparison across a monitoring interruption"/g)).toHaveLength(2);
    expect(html).toContain("Both prices were verified. Monitoring was briefly interrupted between them.");
  });

  it("explains short-window recovery without displaying a countdown or data failure", async () => {
    mocks.getViewer.mockResolvedValue(null);
    mocks.getMoversSnapshot.mockResolvedValue({
      ...snapshot, state: "rebuilding", movers: [], window: "1h",
    });
    const html = renderToStaticMarkup(await MoversPage({ searchParams: Promise.resolve({ window: "1h" }) }));
    expect(html).toContain("<h2>Rebuilding price history</h2>");
    expect(html).toContain("Monitoring was interrupted.");
    expect(html).not.toContain("<h2>Collecting history</h2>");
    expect(html).not.toContain("<h2>Movers unavailable</h2>");
  });

  it("passes only an authentication boolean to the navigation", async () => {
    mocks.getViewer.mockResolvedValue({ id: "user-1", email: "owner@example.com", preview: false });

    const page = await MoversPage({ searchParams: Promise.resolve({ window: "5m" }) });
    const html = renderToStaticMarkup(page);

    expect(html).toContain('data-authenticated="true"');
    expect(html).not.toContain("owner@example.com");
    expect(mocks.productShell).toHaveBeenCalledWith(
      expect.objectContaining({ authenticated: true, current: "movers" }),
      undefined,
    );
  });

  it("sends anonymous visitors to login with the selected market preserved", async () => {
    mocks.getViewer.mockResolvedValue(null);
    mocks.getMoversSnapshot.mockResolvedValue({
      ...snapshot,
      movers: [mover],
      insufficientHistoryCount: 0,
    });

    const page = await MoversPage({ searchParams: Promise.resolve({ window: "5m" }) });
    const html = renderToStaticMarkup(page);

    expect(html).toContain('href="/markets/42"');
    expect(html).toContain('href="/login?next=%2Fmarkets%2F42%23alert-configuration"');
    expect(html).toContain('aria-label="Set alert for Will the test market resolve YES?"');
    expect(html).toContain("Sports");
    expect(html).toContain("#1");
    expect(html).not.toContain("#01");
    expect(html).toContain("+11.0 pp");
    expect(html).toContain("5-minute YES probability change +11.0 percentage points");
    expect(html).toContain("51.0%");
    expect(html).toContain("62.0%");
    expect(html).toContain("Live");
  });

  it("displays a five-minute movement calculated from the actual five-minute baseline", async () => {
    const identityKey = `hip4:42:${"a".repeat(64)}`;
    const currentObservedAt = "2026-10-02T12:00:00.000Z";
    const continuityStartedAt = "2026-10-02T11:50:00.000Z";
    const calculated = calculateMovers({
      markets: [{
        id: "42", identityKey, name: mover.marketName, category: "Sports", venue: "out",
        yesCoin: "#420", noCoin: "#421", yesPrice: 0.62, noPrice: 0.38,
        priceContinuityStartedAt: continuityStartedAt,
      }],
      observations: [{
        market_id: "42", market_identity_key: identityKey,
        bucket_at: "2026-10-02T11:55:00.000Z",
        observed_at: "2026-10-02T11:55:00.000Z",
        ingested_at: "2026-10-02T11:55:05.000Z",
        continuity_started_at: continuityStartedAt,
        yes_probability: 0.51,
      }],
      currentObservedAt,
      window: "5m",
      now: Date.parse(currentObservedAt),
    });
    expect(Date.parse(calculated[0].currentObservedAt) - Date.parse(calculated[0].historicalObservedAt))
      .toBe(5 * 60_000);
    mocks.getViewer.mockResolvedValue(null);
    mocks.getMoversSnapshot.mockResolvedValue({
      ...snapshot,
      movers: calculated,
      insufficientHistoryCount: 0,
    });

    const html = renderToStaticMarkup(await MoversPage({ searchParams: Promise.resolve({ window: "5m" }) }));
    expect(html).toContain("51.0%");
    expect(html).toContain("62.0%");
    expect(html).toContain("+11.0 pp");
    expect(html).toContain("5-minute YES probability change +11.0 percentage points");
  });

  it("renders signed downward movement and an explicit UTC observation time", async () => {
    mocks.getViewer.mockResolvedValue(null);
    mocks.getMoversSnapshot.mockResolvedValue({
      ...snapshot,
      movers: [{ ...mover, currentProbability: 0.291, historicalProbability: 0.474, deltaPoints: -18.3, direction: "down" }],
      insufficientHistoryCount: 0,
    });

    const page = await MoversPage({ searchParams: Promise.resolve({ window: "1h" }) });
    const html = renderToStaticMarkup(page);

    expect(html).toContain("-18.3 pp");
    expect(html).toContain("1-hour YES probability change -18.3 percentage points");
    expect(html).toContain('data-fetched-at="2026-10-02T12:00:00.000Z"');
  });

  it("takes authenticated users directly to the existing alert form", async () => {
    mocks.getViewer.mockResolvedValue({ id: "user-1", email: "owner@example.com", preview: false });
    mocks.getMoversSnapshot.mockResolvedValue({
      ...snapshot,
      movers: [mover],
      insufficientHistoryCount: 0,
    });

    const page = await MoversPage({ searchParams: Promise.resolve({ window: "5m" }) });
    const html = renderToStaticMarkup(page);

    expect(html).toContain('href="/markets/42#alert-configuration"');
    expect(html).not.toContain('/login?next=');
  });

  it("filters ranked Movers using the shared authoritative market search", async () => {
    mocks.getViewer.mockResolvedValue(null);
    const nflMover = {
      ...mover,
      marketId: "43",
      marketName: "Will the Buffalo Bills beat the Houston Texans?",
      searchTerms: ["USA National Football League (NFL)", "football"],
      venue: "skew",
      deltaPoints: 7,
    };
    const netflixMover = {
      ...mover,
      marketId: "44",
      marketName: "Will xyz:NFLX be above $78?",
      searchTerms: [],
      category: "Business" as const,
      deltaPoints: 4,
    };
    mocks.getMoversSnapshot.mockResolvedValue({
      ...snapshot,
      movers: [mover, nflMover, netflixMover],
      insufficientHistoryCount: 0,
    });

    const page = await MoversPage({
      searchParams: Promise.resolve({ window: "5m", q: "NFL" }),
    });
    const html = renderToStaticMarkup(page);

    expect(html).toContain("1 market · 5m movement");
    expect(html).toContain("Buffalo Bills");
    expect(html).toContain("#2");
    expect(html).not.toContain("NFLX");
    expect(html).not.toContain("test market");
    expect(html).toContain("window=1h&amp;q=NFL");
  });

  it("combines authoritative search, category, and exact venue filters without renumbering", async () => {
    mocks.getViewer.mockResolvedValue(null);
    const nflMover = {
      ...mover,
      marketId: "43",
      marketName: "Will the Buffalo Bills beat the Houston Texans?",
      searchTerms: ["USA National Football League (NFL)", "football"],
      venue: "skew",
      deltaPoints: 7,
    };
    const cryptoMover = {
      ...mover,
      marketId: "44",
      marketName: "Will BTC be above $100,000?",
      searchTerms: ["BTC"],
      category: "Crypto" as const,
      venue: "out",
      deltaPoints: 4,
    };
    mocks.getMoversSnapshot.mockResolvedValue({
      ...snapshot,
      movers: [mover, nflMover, cryptoMover],
      insufficientHistoryCount: 0,
    });

    const page = await MoversPage({
      searchParams: Promise.resolve({
        window: "5m",
        q: "NFL",
        category: "Sports",
        venue: "skew",
      }),
    });
    const html = renderToStaticMarkup(page);

    expect(html).toContain("1 market · 5m movement");
    expect(html).toContain("Buffalo Bills");
    expect(html).toContain("#2");
    expect(html).not.toContain("test market");
    expect(html).not.toContain("BTC");
    expect(html).toContain("window=1h&amp;q=NFL&amp;category=Sports&amp;venue=skew");
    expect(html).toContain('aria-pressed="true">Sports');
    expect(html).toContain('<option value="skew" selected="">Skew</option>');
  });

  it("shows a clearable no-results state without changing freshness or alert rules", async () => {
    mocks.getViewer.mockResolvedValue(null);
    mocks.getMoversSnapshot.mockResolvedValue({
      ...snapshot,
      state: "last-known",
      movers: [mover],
      insufficientHistoryCount: 0,
    });

    const page = await MoversPage({
      searchParams: Promise.resolve({ window: "5m", q: "SP500" }),
    });
    const html = renderToStaticMarkup(page);

    expect(html).toContain("0 markets · 5m movement");
    expect(html).toContain("No markets match these filters");
    expect(html).toContain("Reset filters");
    expect(html).toContain("Last-known prices");
    expect(html).not.toContain("Set alert");
  });

  it("does not offer alert actions when the Movers snapshot is stale", async () => {
    mocks.getViewer.mockResolvedValue(null);
    mocks.getMoversSnapshot.mockResolvedValue({
      ...snapshot,
      state: "stale",
      movers: [mover],
    });

    const page = await MoversPage({ searchParams: Promise.resolve({ window: "5m" }) });
    const html = renderToStaticMarkup(page);

    expect(html).toContain("Movers unavailable");
    expect(html).not.toContain("Set alert");
    expect(html).not.toContain("alert-configuration");
  });

  it("keeps selected category and venue visible when a refresh has no rows", async () => {
    mocks.getViewer.mockResolvedValue(null);
    mocks.getMoversSnapshot.mockResolvedValue({
      ...snapshot,
      state: "unavailable",
      movers: [],
    });

    const page = await MoversPage({
      searchParams: Promise.resolve({ window: "5m", category: "Sports", venue: "out" }),
    });
    const html = renderToStaticMarkup(page);

    expect(html).toContain('aria-pressed="true">Sports');
    expect(html).toContain('<option value="out" selected="">Outcome</option>');
    expect(html).toContain("window=1h&amp;category=Sports&amp;venue=out");
    expect(html).toContain("Movers unavailable");
  });

  it("does not offer alert actions while a cached snapshot is updating", async () => {
    mocks.getViewer.mockResolvedValue(null);
    mocks.getMoversSnapshot.mockResolvedValue({
      ...snapshot,
      state: "updating",
      movers: [mover],
      insufficientHistoryCount: 0,
    });

    const page = await MoversPage({ searchParams: Promise.resolve({ window: "5m" }) });
    const html = renderToStaticMarkup(page);

    expect(html).toContain("Updating");
    expect(html).toContain("Updating · Last-known prices from");
    expect(html).not.toContain("Set alert");
    expect(html).not.toContain("alert-configuration");
  });

  it("labels bounded cached results as last known with their observation time", async () => {
    mocks.getViewer.mockResolvedValue(null);
    mocks.getMoversSnapshot.mockResolvedValue({
      ...snapshot,
      state: "last-known",
      movers: [mover],
      insufficientHistoryCount: 0,
    });

    const page = await MoversPage({ searchParams: Promise.resolve({ window: "5m" }) });
    const html = renderToStaticMarkup(page);

    expect(html).toContain("Last known");
    expect(html).toContain("Last-known prices");
    expect(html).toContain("12:00:00 PM UTC");
    expect(html).toContain("Will the test market resolve YES?");
    expect(html).not.toContain("Set alert");
    expect(html).not.toContain("alert-configuration");
  });

  it("combines minimum and direction filters while leaving both highlight directions available", async () => {
    mocks.getViewer.mockResolvedValue(null);
    const falling = {
      ...mover,
      marketId: "43",
      marketName: "Falling market",
      currentProbability: 0.35,
      historicalProbability: 0.45,
      deltaPoints: -10,
      direction: "down" as const,
    };
    const smallRise = { ...mover, marketId: "44", marketName: "Small rise", deltaPoints: 1 };
    mocks.getMoversSnapshot.mockResolvedValue({
      ...snapshot,
      movers: [mover, falling, smallRise],
      insufficientHistoryCount: 0,
    });

    const page = await MoversPage({
      searchParams: Promise.resolve({ window: "5m", min: "5", direction: "rising" }),
    });
    const html = renderToStaticMarkup(page);

    expect(html).toContain("1 market · 5m movement");
    expect(html).toContain("Will the test market resolve YES?");
    expect(html).toContain("Falling market");
    expect(html).not.toContain("Small rise");
    expect(html).toContain('aria-pressed="true">Rising');
    expect(html).toContain("window=1h&amp;min=5&amp;direction=rising");
  });

  it("distinguishes zero and unavailable 24-hour volume", async () => {
    mocks.getViewer.mockResolvedValue(null);
    mocks.getMoversSnapshot.mockResolvedValue({
      ...snapshot,
      movers: [
        { ...mover, volume24hUsd: 0 },
        { ...mover, marketId: "43", marketName: "No volume market", deltaPoints: 5, volume24hUsd: null },
      ],
      insufficientHistoryCount: 0,
    });

    const page = await MoversPage({ searchParams: Promise.resolve({ window: "5m" }) });
    const html = renderToStaticMarkup(page);

    expect(html).toContain("$0 24h vol");
    expect(html).toContain("24h volume unavailable");
  });

  it("renders trustworthy 24-hour series but never relabels them for shorter windows", async () => {
    mocks.getViewer.mockResolvedValue(null);
    const series = Array.from({ length: 25 }, (_, index) => [
      `2026-10-${String(index + 1).padStart(2, "0")}T00:00:00.000Z`,
      0.4 + index * 0.005,
    ] as const);
    mocks.getMoversSnapshot.mockResolvedValue({
      ...snapshot,
      window: "24h",
      movers: [{ ...mover, window: "24h" }],
      insufficientHistoryCount: 0,
      sparkline24hByMarket: { "42": series },
    });

    const dayPage = await MoversPage({ searchParams: Promise.resolve({ window: "24h" }) });
    const dayHtml = renderToStaticMarkup(dayPage);
    expect(dayHtml).toContain("market-sparkline");

    const hourPage = await MoversPage({ searchParams: Promise.resolve({ window: "1h" }) });
    const hourHtml = renderToStaticMarkup(hourPage);
    expect(hourHtml).not.toContain("market-sparkline");
    expect(hourHtml).toContain("Unavailable");
  });
});
