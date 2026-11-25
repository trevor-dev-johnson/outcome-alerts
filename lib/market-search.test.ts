import { describe, expect, it } from "vitest";
import { filterMarketSearch, type MarketSearchRecord } from "./market-search";

const record = (overrides: Partial<MarketSearchRecord>): MarketSearchRecord => ({
  id: "1",
  name: "Will BTC be above $100,000?",
  ...overrides,
});

const filter = (values: MarketSearchRecord[], query: string) =>
  filterMarketSearch(values, query, (value) => value);

describe("shared market search", () => {
  const nba = record({
    id: "101",
    name: "Will the Los Angeles Lakers beat the Golden State Warriors?",
    searchTerms: ["NBA", "basketball"],
    category: "Sports",
  });
  const nfl = record({
    id: "102",
    name: "Will the Buffalo Bills beat the Houston Texans?",
    searchTerms: ["USA National Football League (NFL)", "football"],
    category: "Sports",
  });
  const netflix = record({
    id: "103",
    name: "Will xyz:NFLX be above $78?",
    searchTerms: [],
    category: "Business",
  });
  const crypto = record({
    id: "104",
    name: "Will ETH outperform BTC while SOL stays above $200?",
    category: "Crypto",
  });
  const sp500 = record({
    id: "34367",
    name: "Will the index be above 7,243?",
    description: "class:priceBinary|underlying:xyz:SP500|targetPrice:7243",
    category: "Economics",
  });

  it("matches market IDs, tickers, team names, and normalized descriptor metadata", () => {
    expect(filter([nba, nfl, crypto, sp500], "34367")).toEqual([sp500]);
    expect(filter([nba, nfl, crypto, sp500], "btc")).toEqual([crypto]);
    expect(filter([nba, nfl, crypto, sp500], "ETH")).toEqual([crypto]);
    expect(filter([nba, nfl, crypto, sp500], "sol")).toEqual([crypto]);
    expect(filter([nba, nfl, crypto, sp500], "Lak")).toEqual([nba]);
    expect(filter([nba, nfl, crypto, sp500], "sp500")).toEqual([sp500]);
  });

  it("uses authoritative league metadata without matching NFLX", () => {
    expect(filter([nba, nfl, netflix], "NBA")).toEqual([nba]);
    expect(filter([nba, nfl, netflix], "nfl")).toEqual([nfl]);
    expect(filter([netflix], "NFL")).toEqual([]);
  });

  it("supports case-insensitive partial metadata matching and preserves source ranking", () => {
    expect(filter([nfl, nba, crypto], "BASKET")).toEqual([nba]);
    expect(filter([crypto, nba, nfl], "will")).toEqual([crypto, nba, nfl]);
  });

  it("returns the original list for an empty query", () => {
    const values = [nba, nfl, crypto];
    expect(filter(values, "  ")).toBe(values);
  });
});
