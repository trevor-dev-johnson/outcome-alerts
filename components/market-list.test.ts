import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_MARKET_DISCOVERY_OPTIONS,
  displayedSource,
  filterAndSortMarkets,
  filterMarkets,
  formatMarketVolume24hUsd,
  formatVolume24hUsd,
  formatVenueLabel,
  MarketHybridList,
  MarketList,
  MarketTerminalTable,
  MISSING_VENUE_FILTER,
  PROTOCOL_NATIVE_VENUE_FILTER,
} from "./market-list";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Market } from "@/lib/types";
import { MarketDataStatusProvider } from "./market-data-status";

it.each([["live", 1], ["stale", 0]] as const)("shows the compact price availability for a %s snapshot", (source, livePrices) => {
  const html = renderToStaticMarkup(createElement(MarketDataStatusProvider, null,
    createElement(MarketList, {
      initialMarkets: [
        market({ priceQuality: "qualified" }),
        market({ id: "2", yesPrice: null, noPrice: null }),
      ],
      initialSource: source,
      initialFetchedAt: new Date().toISOString(),
      initialVolume24hUsd: null,
      initialMovement24hByMarket: {},
      initialSparkline24hByMarket: {},
    }),
  ));
  expect(html).toContain(`2 markets · ${livePrices} live prices`);
  expect(html).toContain('aria-label="About live prices" aria-expanded="false"');
  expect(html).toMatch(/role="tooltip"[^>]* hidden="">Live prices come from/);
  expect(html).not.toContain("Live catalog:");
});

describe("market snapshot freshness display", () => {
  afterEach(() => vi.useRealTimers());

  it("keeps a ten-to-thirty-second API or CDN snapshot usable", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-24T12:00:30.000Z"));

    expect(displayedSource("live", "2026-09-24T12:00:00.000Z")).toBe("live");
  });

  it("marks a snapshot stale after the sixty-second usability window", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-24T12:01:00.001Z"));

    expect(displayedSource("live", "2026-09-24T12:00:00.000Z")).toBe("stale");
  });

  it("fails closed for invalid or future live timestamps and preserves preview", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-24T12:00:00.000Z"));

    expect(displayedSource("live", "not-a-date")).toBe("stale");
    expect(displayedSource("live", "2026-09-24T12:00:00.001Z")).toBe("stale");
    expect(displayedSource("preview", "not-a-date")).toBe("preview");
  });
});

describe("market volume display", () => {
  it("formats authoritative USD notional compactly and fails closed", () => {
    expect(formatVolume24hUsd(1_934_200)).toBe("$1.9M");
    expect(formatVolume24hUsd(0)).toBe("$0");
    expect(formatVolume24hUsd(null)).toBe("Unavailable");
    expect(formatVolume24hUsd(Number.NaN)).toBe("Unavailable");
    expect(formatVolume24hUsd(-1)).toBe("Unavailable");
  });

  it("distinguishes zero card volume from unavailable data", () => {
    expect(formatMarketVolume24hUsd(24_800)).toBe("$24.8K vol");
    expect(formatMarketVolume24hUsd(1_200_000)).toBe("$1.2M vol");
    expect(formatMarketVolume24hUsd(0)).toBe("$0 vol");
    expect(formatMarketVolume24hUsd(null)).toBe("Volume unavailable");
    expect(formatMarketVolume24hUsd(undefined)).toBe("Volume unavailable");
  });
});

describe("Markets Terminal table", () => {
  it("matches the Lab column order and row hierarchy without exposing the market ID", () => {
    const html = renderToStaticMarkup(createElement(MarketTerminalTable, {
      markets: [market({
        id: "42",
        name: "Will Detroit Pistons beat Boston Celtics?",
        category: "Sports",
        venue: "out",
        yesPrice: 0.45,
        noPrice: 0.55,
        volume24hUsd: 24_800,
      })],
      movement24hByMarket: {
        "42": movement(8.4),
      },
    }));

    expect(html).toContain("<table");
    expect(html).toMatch(/Market<\/th><th[^>]*>YES<\/th><th[^>]*>NO<\/th><th[^>]*>24h change<\/th><th[^>]*>24h volume<\/th><th[^>]*>Alert<\/th>/);
    expect(html).toContain("Will Detroit Pistons beat Boston Celtics?");
    expect(html).toContain("Sports · Outcome");
    expect(html).toContain('href="/markets/42"');
    expect(html).toContain('href="/markets/42#alert-configuration"');
    expect(html).toContain('aria-label="Set alert for Will Detroit Pistons beat Boston Celtics?"');
    expect(html).toContain('aria-label="24-hour YES probability change: up 8.4 percentage points"');
    expect(html).toContain("45.0%");
    expect(html).toContain("55.0%");
    expect(html).toContain("+8.4 pp");
    expect(html).toContain("$24.8K");
    expect(html).not.toContain("Market #42");
  });

  it("distinguishes positive, negative, zero, and unavailable movement and volume", () => {
    const html = renderToStaticMarkup(createElement(MarketTerminalTable, {
      markets: [
        market({ id: "1", volume24hUsd: 100 }),
        market({ id: "2", volume24hUsd: 0 }),
        market({ id: "3", volume24hUsd: null }),
        market({ id: "4", volume24hUsd: Number.NaN }),
      ],
      movement24hByMarket: {
        "1": movement(2.1),
        "2": movement(-1.4),
        "3": movement(0),
      },
    }));

    expect(html).toContain("+2.1 pp");
    expect(html).toContain("−1.4 pp");
    expect(html).toContain("0.0 pp");
    expect(html).toContain("$0");
    expect(html.match(/>Unavailable</g)).toHaveLength(2);
    expect(html).toContain('aria-label="24-hour YES probability change unavailable">—</span>');
    expect(html).not.toContain('role="tooltip"');
    expect(html).toContain("market-terminal-movement-up");
    expect(html).toContain("market-terminal-movement-down");
    expect(html).toContain("market-terminal-movement-flat");
    expect(html).toContain("market-terminal-movement-unavailable");
    expect(html).toContain("market-terminal-volume-unavailable");
  });
});

describe("Markets Hybrid list", () => {
  it("matches the Lab hierarchy, omits visible IDs and NO columns, and retains accessible outcomes", () => {
    const html = renderToStaticMarkup(createElement(MarketHybridList, {
      markets: [market({
        id: "42",
        name: "Will Detroit Pistons beat Boston Celtics?",
        category: "Sports",
        venue: "out",
        yesPrice: 0.45,
        noPrice: 0.55,
        volume24hUsd: 24_800,
      })],
      movement24hByMarket: { "42": movement(8.4) },
      sparkline24hByMarket: {
        "42": Array.from({ length: 25 }, (_, index) => [Date.UTC(2026, 11, 2, 12 + index), 0.35 + index * 0.004] as const),
      },
    }));

    expect(html).toContain("Sports · Outcome");
    expect(html).toContain("Will Detroit Pistons beat Boston Celtics?");
    expect(html).toContain("$24.8K vol");
    expect(html).toContain('href="/markets/42"');
    expect(html).toContain('href="/markets/42#alert-configuration"');
    expect(html).toContain('aria-label="Current probabilities for Will Detroit Pistons beat Boston Celtics?: YES 45.0%, NO 55.0%"');
    expect(html).toContain('aria-label="24-hour YES probability change: up 8.4 percentage points"');
    expect(html).toContain("market-sparkline market-sparkline-up");
    expect(html).toContain("24h +8.4 pp");
    expect(html).not.toContain("Market #42");
    expect(html).not.toContain("prob-no");
  });

  it("distinguishes positive, negative, neutral, and unavailable history without fabricating sparklines", () => {
    const series = Array.from({ length: 25 }, (_, index) => [Date.UTC(2026, 11, 2, 12 + index), 0.5] as const);
    const html = renderToStaticMarkup(createElement(MarketHybridList, {
      markets: [
        market({ id: "1", volume24hUsd: 100 }),
        market({ id: "2", volume24hUsd: 0 }),
        market({ id: "3", volume24hUsd: 300 }),
        market({ id: "4", volume24hUsd: null }),
      ],
      movement24hByMarket: {
        "1": movement(8.4),
        "2": movement(-2.1),
        "3": movement(0),
      },
      sparkline24hByMarket: {
        "1": series,
        "2": series,
        "3": series,
        "4": series,
      },
    }));

    expect(html).toContain("24h +8.4 pp");
    expect(html).toContain("24h −2.1 pp");
    expect(html).toContain("24h 0.0 pp");
    expect(html.match(/class="market-grid-movement /g)).toHaveLength(3);
    expect(html).not.toContain("24-hour YES probability change unavailable");
    expect(html).not.toContain('role="tooltip"');
    expect(html).toContain("$0 vol");
    expect(html).toContain("Volume unavailable");
    expect(html.match(/class="market-sparkline/g)).toHaveLength(3);
    expect(html).not.toMatch(/market-sparkline[^>]*market-sparkline-unavailable/);
  });
});

function movement(deltaPoints: number) {
  return {
    deltaPoints,
    direction: deltaPoints > 0 ? "up" as const : deltaPoints < 0 ? "down" as const : "flat" as const,
    currentObservedAt: "2026-12-03T12:00:00.000Z",
    historicalObservedAt: "2026-12-02T12:00:00.000Z",
  };
}

function market(overrides: Partial<Market>): Market {
  return {
    id: "1",
    name: "Will Detroit Pistons beat Boston Celtics?",
    priceQuality: "qualified",
    yesCoin: "#10",
    noCoin: "#11",
    yesPrice: 0.45,
    noPrice: 0.55,
    ...overrides,
  };
}

describe("market search", () => {
  it("matches authoritative league metadata when team-name titles omit the league", () => {
    const nbaGame = market({ searchTerms: ["NBA", "basketball"] });
    const nflGame = market({
      id: "2",
      name: "Will Baltimore Ravens beat Cleveland Browns?",
      searchTerms: ["NFL", "football"],
    });

    expect(filterMarkets([nbaGame, nflGame], "NBA")).toEqual([nbaGame]);
    expect(filterMarkets([nbaGame, nflGame], "nfl")).toEqual([nflGame]);
  });

  it("does not guess a league from team names without authoritative search metadata", () => {
    expect(filterMarkets([market({ searchTerms: ["basketball"] })], "NBA")).toEqual([]);
  });

  it("preserves title search and ignores surrounding query whitespace", () => {
    const pistons = market({ searchTerms: ["NBA"] });
    expect(filterMarkets([pistons], "  pistons  ")).toEqual([pistons]);
  });

  it("does not mix stock tickers into authoritative league searches", () => {
    const nflGame = market({ searchTerms: ["USA National Football League (NFL)"] });
    const netflix = market({
      id: "2",
      name: "Will xyz:NFLX be above $78?",
      searchTerms: [],
    });

    expect(filterMarkets([nflGame, netflix], "NFL")).toEqual([nflGame]);
  });
});

describe("unpriced market presentation", () => {
  const unavailable = market({ yesPrice: null, noPrice: null, priceQuality: "unverified" });

  it.each([MarketHybridList, MarketTerminalTable])("suppresses charts and movement for unpriced markets in %p", (View) => {
    const html = renderToStaticMarkup(createElement(View, {
      markets: [unavailable, { ...unavailable, id: "2", priceUnavailableReason: "stale" }],
      movement24hByMarket: { "1": movement(8.4), "2": movement(0) },
    }));
    expect(html).toContain("Price unavailable");
    expect(html).toContain("Price outdated");
    expect(html).not.toMatch(/8\.4 pp|0\.0 pp|market-probability-bar|market-sparkline/);
    expect(html).toContain('href="/markets/1"');
  });

  it.each([
    ["live-first", ["2", "3", "1"]],
    ["volume", ["1", "2", "3"]],
    ["default", ["3", "1", "2"]],
    ["yes-high", ["3", "2", "1"]],
    ["yes-low", ["2", "3", "1"]],
  ] as const)("composes %s with search, category and venue filters", (sort, expected) => {
    const match = { name: "NBA game", category: "Sports", venue: "out" } as const;
    const high = market({ ...match, id: "1", volume24hUsd: 900, yesPrice: 0.99, noPrice: null });
    const low = market({ ...match, id: "2", volume24hUsd: 100 });
    const higher = market({ ...match, id: "3", volume24hUsd: 100, yesPrice: 0.7, noPrice: 0.3 });
    const options = { query: "NBA", category: "Sports", venue: "out", sort } as const;
    const input = [higher, high, low,
      market({ ...match, name: "Other game" }),
      market({ ...match, category: "Crypto" }),
      market({ ...match, venue: "fox" }),
    ];
    expect(filterAndSortMarkets(input, options).map(({ id }) => id)).toEqual(expected);
    if (sort === "live-first") {
      const refreshed = input.map((entry) => entry === high ? { ...entry, noPrice: 0.01 } : entry);
      expect(filterAndSortMarkets(refreshed, options).map(({ id }) => id)).toEqual(["1", "2", "3"]);
      expect(filterAndSortMarkets(input, options).map(({ id }) => id)).toEqual(expected);
    }
  });
});

describe("market discovery filters", () => {
  const sports = market({ category: "Sports", venue: "out", searchTerms: ["NBA"] });
  const crypto = market({
    id: "2",
    name: "Will BTC be above $100,000?",
    category: "Crypto",
    venue: "skew",
    yesPrice: 0.75,
    noPrice: 0.25,
  });
  const economics = market({
    id: "3",
    name: "Will the Fed decrease rates?",
    category: "Economics",
    venue: "out",
    yesPrice: 0.2,
    noPrice: 0.8,
  });
  const unpriced = market({
    id: "4",
    name: "Legacy market",
    category: "Other",
    venue: undefined,
    yesPrice: null,
    noPrice: null,
  });
  const protocolNative = market({
    id: "9",
    name: "Will BTC be above its daily threshold?",
    category: "Crypto",
    venue: undefined,
    protocolNative: true,
  });

  it("defaults to the complete market universe with live prices first", () => {
    expect(DEFAULT_MARKET_DISCOVERY_OPTIONS).toEqual({
      query: "",
      category: "all",
      venue: "all",
      sort: "live-first",
    });
    expect(filterAndSortMarkets(
      [sports, crypto, economics, unpriced],
      DEFAULT_MARKET_DISCOVERY_OPTIONS,
    )).toEqual([sports, crypto, economics, unpriced]);
  });

  it("combines search, authoritative category, and venue filters", () => {
    expect(filterAndSortMarkets([sports, crypto, economics], {
      query: "NBA",
      category: "Sports",
      venue: "out",
      sort: "default",
    })).toEqual([sports]);

    expect(filterAndSortMarkets([sports, crypto, economics], {
      query: "",
      category: "Economics",
      venue: "skew",
      sort: "default",
    })).toEqual([]);
  });

  it("composes category, exact venue, search, and sorting without changing identifiers", () => {
    const sportsOnSkew = market({
      id: "5",
      name: "Will Team A win?",
      category: "Sports",
      venue: "skew",
      searchTerms: ["NFL"],
      yesPrice: 0.6,
      noPrice: 0.4,
    });
    const lowerSportsOnOut = market({
      id: "6",
      name: "Will Team B win?",
      category: "Sports",
      venue: "out",
      searchTerms: ["NBA"],
      yesPrice: 0.3,
      noPrice: 0.7,
    });
    const cryptoOnOut = market({
      id: "7",
      name: "Will ETH touch $5,000?",
      category: "Crypto",
      venue: "out",
      yesPrice: 0.1,
      noPrice: 0.9,
    });

    expect(filterAndSortMarkets([sports, crypto, economics, sportsOnSkew], {
      query: "",
      category: "Sports",
      venue: "skew",
      sort: "default",
    })).toEqual([sportsOnSkew]);
    expect(filterAndSortMarkets([sports, crypto, cryptoOnOut], {
      query: "",
      category: "Crypto",
      venue: "out",
      sort: "default",
    })).toEqual([cryptoOnOut]);
    expect(filterAndSortMarkets([sports, lowerSportsOnOut, sportsOnSkew], {
      query: "NBA",
      category: "Sports",
      venue: "out",
      sort: "yes-high",
    })).toEqual([sports, lowerSportsOnOut]);
    expect(filterAndSortMarkets([sports, crypto, economics], {
      query: "BTC",
      category: "all",
      venue: "skew",
      sort: "default",
    })).toEqual([crypto]);
    expect(filterAndSortMarkets([sports, crypto, cryptoOnOut], {
      query: "",
      category: "all",
      venue: "OUT",
      sort: "default",
    })).toEqual([]);
  });

  it("separates positively identified protocol-native markets from unknown missing venues", () => {
    expect(filterAndSortMarkets([sports, unpriced, protocolNative], {
      query: "",
      category: "all",
      venue: MISSING_VENUE_FILTER,
      sort: "default",
    })).toEqual([unpriced]);
    expect(filterAndSortMarkets([sports, unpriced, protocolNative], {
      query: "",
      category: "all",
      venue: PROTOCOL_NATIVE_VENUE_FILTER,
      sort: "default",
    })).toEqual([protocolNative]);
  });

  it("uses the HIP-4 txyz venue code and never aliases it to HIP-3 xyz", () => {
    const tradeXyz = market({ id: "8", venue: "txyz", category: "Other" });

    expect(filterAndSortMarkets([tradeXyz], {
      ...DEFAULT_MARKET_DISCOVERY_OPTIONS,
      venue: "txyz",
    })).toEqual([tradeXyz]);
    expect(filterAndSortMarkets([tradeXyz], {
      ...DEFAULT_MARKET_DISCOVERY_OPTIONS,
      venue: "xyz",
    })).toEqual([]);
  });

  it("sorts valid YES probabilities and keeps missing prices last", () => {
    expect(filterAndSortMarkets([economics, unpriced, crypto], {
      query: "",
      category: "all",
      venue: "all",
      sort: "yes-high",
    })).toEqual([crypto, economics, unpriced]);

    expect(filterAndSortMarkets([crypto, unpriced, economics], {
      query: "",
      category: "all",
      venue: "all",
      sort: "yes-low",
    })).toEqual([economics, crypto, unpriced]);
  });

  it("sorts volume descending, preserves zero, and places missing or invalid values last", () => {
    const highest = market({ id: "20", volume24hUsd: 1_200_000 });
    const lower = market({ id: "10", volume24hUsd: 24_800 });
    const zero = market({ id: "30", volume24hUsd: 0 });
    const missing = market({ id: "40", volume24hUsd: null });
    const invalid = market({ id: "50", volume24hUsd: Number.NaN });
    const negative = market({ id: "60", volume24hUsd: -1 });

    expect(filterAndSortMarkets([missing, zero, invalid, lower, negative, highest], {
      ...DEFAULT_MARKET_DISCOVERY_OPTIONS,
      sort: "volume",
    })).toEqual([highest, lower, zero, missing, invalid, negative]);
  });

  it("uses market ID as a deterministic volume tie-break across refresh order changes", () => {
    const first = market({ id: "2", volume24hUsd: 100 });
    const second = market({ id: "10", volume24hUsd: 100 });
    const selectedSort = { ...DEFAULT_MARKET_DISCOVERY_OPTIONS, sort: "volume" as const };

    expect(filterAndSortMarkets([second, first], selectedSort)).toEqual([first, second]);
    expect(filterAndSortMarkets([first, second], selectedSort)).toEqual([first, second]);
  });

  it("applies highest-volume sorting after search, category, and venue filters", () => {
    const lowerMatch = market({
      id: "70",
      name: "Will Boston win the NBA game?",
      searchTerms: ["NBA"],
      category: "Sports",
      venue: "out",
      volume24hUsd: 10,
    });
    const higherMatch = market({
      id: "71",
      name: "Will New York win the NBA game?",
      searchTerms: ["NBA"],
      category: "Sports",
      venue: "out",
      volume24hUsd: 200,
    });
    const wrongVenue = market({
      id: "72",
      name: "Will Chicago win the NBA game?",
      searchTerms: ["NBA"],
      category: "Sports",
      venue: "skew",
      volume24hUsd: 500,
    });
    const wrongCategory = market({
      id: "73",
      name: "Will NBA token rise?",
      searchTerms: ["NBA"],
      category: "Crypto",
      venue: "out",
      volume24hUsd: 1_000,
    });

    expect(filterAndSortMarkets([lowerMatch, wrongVenue, wrongCategory, higherMatch], {
      query: "NBA",
      category: "Sports",
      venue: "out",
      sort: "volume",
    })).toEqual([higherMatch, lowerMatch]);
  });
});

describe("HIP-4 venue labels", () => {
  it("labels only verified venue codes and preserves unknown codes", () => {
    expect(formatVenueLabel("out")).toBe("Outcome");
    expect(formatVenueLabel("skew")).toBe("Skew");
    expect(formatVenueLabel("txyz")).toBe("trade[XYZ]");
    expect(formatVenueLabel("fox")).toBe("FOX");
    expect(formatVenueLabel("fix")).toBe("fix");
    expect(formatVenueLabel("future-venue")).toBe("future-venue");
  });
});
