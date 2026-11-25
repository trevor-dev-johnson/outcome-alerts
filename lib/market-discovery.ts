import { filterMarketSearch, type MarketSearchRecord } from "@/lib/market-search";
import type { MarketCategory } from "@/lib/types";

export const MARKET_CATEGORY_ORDER: MarketCategory[] = [
  "Sports",
  "Crypto",
  "Economics",
  "Business",
  "Other",
];
export const MISSING_VENUE_FILTER = "__missing__";
export const PROTOCOL_NATIVE_VENUE_FILTER = "__protocol_native__";

export type MarketDiscoveryRecord = MarketSearchRecord & {
  protocolNative?: boolean;
};

export type MarketFilterOptions = {
  query: string;
  category: "all" | MarketCategory;
  venue: "all" | string;
};

export const DEFAULT_MARKET_FILTER_OPTIONS: MarketFilterOptions = {
  query: "",
  category: "all",
  venue: "all",
};

const VERIFIED_VENUE_LABELS: Record<string, string> = {
  fox: "FOX (fox)",
  out: "Outcome (out)",
  skew: "Skew (skew)",
  txyz: "trade[XYZ] (txyz)",
};

export function formatVenueLabel(venue: string) {
  return VERIFIED_VENUE_LABELS[venue] ?? venue;
}

export function availableMarketCategories<T>(
  values: T[],
  recordFor: (value: T) => MarketDiscoveryRecord,
) {
  const available = new Set(values.map((value) => recordFor(value).category).filter(Boolean));
  return MARKET_CATEGORY_ORDER.filter((category) => available.has(category));
}

export function availableMarketVenues<T>(
  values: T[],
  recordFor: (value: T) => MarketDiscoveryRecord,
) {
  return [...new Set(
    values.map((value) => recordFor(value).venue).filter((venue): venue is string => Boolean(venue)),
  )].sort();
}

export function filterMarketDiscovery<T>(
  values: T[],
  options: MarketFilterOptions,
  recordFor: (value: T) => MarketDiscoveryRecord,
) {
  const scoped = values.filter((value) => {
    const record = recordFor(value);
    const categoryMatches = options.category === "all" || record.category === options.category;
    const venueMatches = options.venue === "all" || (
      options.venue === PROTOCOL_NATIVE_VENUE_FILTER
        ? record.protocolNative === true
        : options.venue === MISSING_VENUE_FILTER
          ? !record.venue && record.protocolNative !== true
          : record.venue === options.venue
    );
    return categoryMatches && venueMatches;
  });

  return filterMarketSearch(scoped, options.query, recordFor);
}

export function isMarketCategory(value: string): value is MarketCategory {
  return MARKET_CATEGORY_ORDER.includes(value as MarketCategory);
}
