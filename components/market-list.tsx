"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { MarketFilterControls, type MarketSort } from "@/components/market-filter-controls";
import { MarketSearchField } from "@/components/market-search-field";
import { formatProbability } from "@/lib/format";
import {
  availableMarketCategories,
  availableMarketVenues,
  DEFAULT_MARKET_FILTER_OPTIONS,
  filterMarketDiscovery,
  formatVenueLabel,
  MISSING_VENUE_FILTER,
  PROTOCOL_NATIVE_VENUE_FILTER,
} from "@/lib/market-discovery";
import type { Market, MarketCategory, MarketSource } from "@/lib/types";

const MARKET_FRESHNESS_WINDOW_MS = 60_000;
export { formatVenueLabel, MISSING_VENUE_FILTER, PROTOCOL_NATIVE_VENUE_FILTER };

export interface MarketDiscoveryOptions {
  query: string;
  category: "all" | MarketCategory;
  venue: "all" | string;
  sort: MarketSort;
}

export const DEFAULT_MARKET_DISCOVERY_OPTIONS: MarketDiscoveryOptions = {
  ...DEFAULT_MARKET_FILTER_OPTIONS,
  sort: "default",
};

export function filterMarkets(markets: Market[], query: string) {
  return filterMarketDiscovery(markets, {
    ...DEFAULT_MARKET_FILTER_OPTIONS,
    query,
  }, (market) => market);
}

export function filterAndSortMarkets(markets: Market[], options: MarketDiscoveryOptions) {
  const filtered = filterMarketDiscovery(markets, options, (market) => market);
  if (options.sort === "default") return filtered;

  const direction = options.sort === "yes-high" ? -1 : 1;
  return filtered
    .map((market, index) => ({ market, index }))
    .sort((a, b) => {
      const aPrice = a.market.yesPrice;
      const bPrice = b.market.yesPrice;
      if (aPrice == null && bPrice == null) return a.index - b.index;
      if (aPrice == null) return 1;
      if (bPrice == null) return -1;
      return (aPrice - bPrice) * direction || a.index - b.index;
    })
    .map(({ market }) => market);
}

export function displayedSource(source: MarketSource, fetchedAt: string, now = Date.now()): MarketSource {
  if (source !== "live") return source;
  const timestamp = Date.parse(fetchedAt);
  const age = now - timestamp;
  return Number.isFinite(timestamp) && age >= 0 && age <= MARKET_FRESHNESS_WINDOW_MS
    ? "live"
    : "stale";
}

export function MarketList({
  initialMarkets,
  initialSource,
  initialFetchedAt,
}: {
  initialMarkets: Market[];
  initialSource: MarketSource;
  initialFetchedAt: string;
}) {
  const [markets, setMarkets] = useState(initialMarkets);
  const [fetchedAt, setFetchedAt] = useState(initialFetchedAt);
  const [source, setSource] = useState<MarketSource>(() => displayedSource(initialSource, initialFetchedAt));
  const [query, setQuery] = useState(DEFAULT_MARKET_DISCOVERY_OPTIONS.query);
  const [category, setCategory] = useState<"all" | MarketCategory>(DEFAULT_MARKET_DISCOVERY_OPTIONS.category);
  const [venue, setVenue] = useState(DEFAULT_MARKET_DISCOVERY_OPTIONS.venue);
  const [sort, setSort] = useState<MarketSort>(DEFAULT_MARKET_DISCOVERY_OPTIONS.sort);
  useEffect(() => {
    const refresh = async () => {
      try {
        const response = await fetch("/api/markets");
        if (!response.ok) throw new Error("Market refresh failed");
        const data = await response.json();
        setMarkets(data.markets);
        setFetchedAt(data.fetchedAt);
        setSource(displayedSource(data.source, data.fetchedAt));
      } catch {
        setSource((current) => current === "live" ? "stale" : current);
      }
    };
    const id = window.setInterval(refresh, 8_000);
    const freshnessId = window.setInterval(() => {
      setSource((current) => displayedSource(current, fetchedAt));
    }, 5_000);
    return () => {
      window.clearInterval(id);
      window.clearInterval(freshnessId);
    };
  }, [fetchedAt]);
  const categories = useMemo(() => availableMarketCategories(markets, (market) => market), [markets]);
  const venues = useMemo(() => availableMarketVenues(markets, (market) => market), [markets]);
  const hasProtocolNativeMarkets = useMemo(() => markets.some((market) => market.protocolNative === true), [markets]);
  const hasUnknownVenueMarkets = useMemo(() => markets.some(
    (market) => !market.venue && market.protocolNative !== true,
  ), [markets]);
  const visible = useMemo(() => filterAndSortMarkets(markets, {
    query,
    category,
    venue,
    sort,
  }), [markets, query, category, venue, sort]);
  const filtersActive = Boolean(query.trim()) || category !== "all" || venue !== "all" || sort !== "default";
  const resetFilters = () => {
    setQuery(DEFAULT_MARKET_DISCOVERY_OPTIONS.query);
    setCategory(DEFAULT_MARKET_DISCOVERY_OPTIONS.category);
    setVenue(DEFAULT_MARKET_DISCOVERY_OPTIONS.venue);
    setSort(DEFAULT_MARKET_DISCOVERY_OPTIONS.sort);
  };

  return <>
    <header className="tide-page-head"><div><h1>Markets</h1><p>Discover and monitor active Hyperliquid HIP-4 outcome markets.</p></div><div className="source-label"><span className="status-dot" />{source === "live" ? "Live data" : source === "stale" ? "Last known data" : "Preview data"}</div></header>
    <section className="market-discovery" aria-label="Market discovery filters">
      <MarketSearchField value={query} onChange={setQuery} />
      <MarketFilterControls
        idPrefix="market"
        categories={categories}
        venues={venues}
        category={category}
        venue={venue}
        onCategoryChange={setCategory}
        onVenueChange={setVenue}
        hasProtocolNativeMarkets={hasProtocolNativeMarkets}
        hasUnknownVenueMarkets={hasUnknownVenueMarkets}
        sort={sort}
        onSortChange={setSort}
      />
      <div className="market-filter-summary"><span role="status" aria-live="polite">{visible.length} matching {visible.length === 1 ? "market" : "markets"}</span>{filtersActive && <button type="button" className="market-filter-reset" onClick={resetFilters}>Reset filters</button>}</div>
    </section>
    {source === "preview" && <div className="notice">Preview data is shown while live Hyperliquid outcome metadata is unavailable.</div>}
    {source === "stale" && <div className="notice">Last known prices are shown while live Hyperliquid data refreshes.</div>}
    <div className="market-list">
      {visible.map((market) => <article className="market-card" key={market.id}>
        <div className="market-card-copy"><div className="market-meta"><span>{market.category ?? "HIP-4"}</span><span>Market #{market.id}</span></div><Link href={`/markets/${market.id}`} className="market-title">{market.name}</Link></div>
        <div className="market-card-probabilities" aria-label={`Current probabilities for ${market.name}`}>
          <div className="prob prob-yes"><span className="prob-label">YES</span><span className="prob-value live-pulse">{formatProbability(market.yesPrice)}</span></div>
          <div className="prob prob-no"><span className="prob-label">NO</span><span className="prob-value">{formatProbability(market.noPrice)}</span></div>
        </div>
        <Link href={`/markets/${market.id}`} className="btn btn-quiet market-card-action" aria-label={`Set alert for ${market.name}`}>Set alert <ArrowUpRight size={14} aria-hidden="true" /></Link>
      </article>)}
      {!visible.length && <div className="empty"><p>No markets match the selected filters.</p><button className="btn btn-quiet" type="button" onClick={resetFilters}>Reset filters</button></div>}
    </div>
  </>;
}
