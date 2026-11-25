import { describe, expect, it } from "vitest";
import {
  DEFAULT_MARKET_FILTER_OPTIONS,
  filterMarketDiscovery,
  MISSING_VENUE_FILTER,
  PROTOCOL_NATIVE_VENUE_FILTER,
  type MarketDiscoveryRecord,
} from "./market-discovery";
import type { MarketCategory } from "./types";

const record = (id: string, category: MarketCategory, venue?: string): MarketDiscoveryRecord => ({
  id,
  name: `${category} market ${id}`,
  category,
  venue,
});

const filter = (values: MarketDiscoveryRecord[], options: Partial<typeof DEFAULT_MARKET_FILTER_OPTIONS>) =>
  filterMarketDiscovery(values, { ...DEFAULT_MARKET_FILTER_OPTIONS, ...options }, (value) => value);

describe("shared market discovery filters", () => {
  const values = [
    { ...record("1", "Sports", "out"), searchTerms: ["NBA"] },
    record("2", "Crypto", "skew"),
    record("3", "Economics", "out"),
    record("4", "Business", "txyz"),
    record("5", "Other"),
  ];

  it.each<MarketCategory>(["Sports", "Crypto", "Economics", "Business", "Other"])(
    "filters the authoritative %s category without changing source order",
    (category) => {
      expect(filter(values, { category })).toEqual(values.filter((value) => value.category === category));
    },
  );

  it("combines authoritative search, category, and exact HIP-4 venue codes", () => {
    expect(filter(values, { query: "NBA", category: "Sports", venue: "out" })).toEqual([values[0]]);
    expect(filter(values, { query: "NBA", category: "Sports", venue: "skew" })).toEqual([]);
  });

  it("distinguishes protocol-native markets from unknown missing venues", () => {
    const protocolNative = { ...record("6", "Crypto"), protocolNative: true };
    expect(filter([...values, protocolNative], { venue: PROTOCOL_NATIVE_VENUE_FILTER })).toEqual([protocolNative]);
    expect(filter([...values, protocolNative], { venue: MISSING_VENUE_FILTER })).toEqual([values[4]]);
  });
});
