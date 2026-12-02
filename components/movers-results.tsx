"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { ArrowDown, ArrowRight, ArrowUp, BellRing, TrendingDown, TrendingUp } from "lucide-react";
import { MarketFilterControls } from "@/components/market-filter-controls";
import { MarketSearchField } from "@/components/market-search-field";
import { formatProbability } from "@/lib/format";
import {
  availableMarketCategories,
  availableMarketVenues,
  DEFAULT_MARKET_FILTER_OPTIONS,
  filterMarketDiscovery,
  MARKET_CATEGORY_ORDER,
  MISSING_VENUE_FILTER,
  PROTOCOL_NATIVE_VENUE_FILTER,
} from "@/lib/market-discovery";
import { normalizeMarketSearchQuery } from "@/lib/market-search";
import type { MoversSnapshot } from "@/lib/movers-data";
import { MOVER_WINDOWS, type MoverWindow } from "@/lib/movers";
import { moversStatePresentation } from "@/lib/movers-presentation";
import type { MarketCategory } from "@/lib/types";

function signedPoints(value: number) {
  if (value > 0) return `+${value.toFixed(1)}`;
  return value.toFixed(1);
}

function freshnessLabel(fetchedAt: string | null) {
  if (!fetchedAt) return null;
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
    timeZone: "UTC",
    timeZoneName: "short",
  }).format(new Date(fetchedAt));
}

function windowLabel(window: MoverWindow) {
  if (window === "5m") return "5-minute";
  if (window === "1h") return "1-hour";
  return "24-hour";
}

function alertConfigurationHref(marketId: string, authenticated: boolean) {
  const marketPath = `/markets/${encodeURIComponent(marketId)}#alert-configuration`;
  return authenticated ? marketPath : `/login?next=${encodeURIComponent(marketPath)}`;
}

function moversHref(
  window: MoverWindow,
  filters: { query: string; category: "all" | MarketCategory; venue: string },
) {
  const params = new URLSearchParams({ window });
  if (filters.query.trim()) params.set("q", filters.query);
  if (filters.category !== "all") params.set("category", filters.category);
  if (filters.venue !== "all") params.set("venue", filters.venue);
  return `/movers?${params.toString()}`;
}

function showsMoverResults(
  state: MoversSnapshot["state"],
): state is "live" | "updating" | "last-known" {
  return moversStatePresentation(state).results;
}

function moverDiscoveryRecord(mover: MoversSnapshot["movers"][number]) {
  return {
    id: mover.marketId,
    name: mover.marketName,
    searchTerms: mover.searchTerms,
    description: mover.description,
    category: mover.category,
    venue: mover.venue,
    protocolNative: mover.protocolNative,
  };
}

export function MoversResults({
  snapshot,
  selectedWindow,
  initialQuery,
  initialCategory,
  initialVenue,
  authenticated,
}: {
  snapshot: MoversSnapshot;
  selectedWindow: MoverWindow;
  initialQuery: string;
  initialCategory: "all" | MarketCategory;
  initialVenue: string;
  authenticated: boolean;
}) {
  const [query, setQuery] = useState(initialQuery);
  const [category, setCategory] = useState<"all" | MarketCategory>(initialCategory);
  const [venue, setVenue] = useState(initialVenue);

  const visibleMovers = useMemo(() => filterMarketDiscovery(
    snapshot.movers,
    { query, category, venue },
    moverDiscoveryRecord,
  ), [snapshot.movers, query, category, venue]);
  const categories = useMemo(
    () => {
      const available = availableMarketCategories(snapshot.movers, moverDiscoveryRecord);
      return category === "all" || available.includes(category)
        ? available
        : MARKET_CATEGORY_ORDER.filter((option) => option === category || available.includes(option));
    },
    [snapshot.movers, category],
  );
  const venues = useMemo(
    () => {
      const available = availableMarketVenues(snapshot.movers, moverDiscoveryRecord);
      return venue === "all" || venue === PROTOCOL_NATIVE_VENUE_FILTER || venue === MISSING_VENUE_FILTER || available.includes(venue)
        ? available
        : [...available, venue].sort();
    },
    [snapshot.movers, venue],
  );
  const hasProtocolNativeMarkets = useMemo(
    () => venue === PROTOCOL_NATIVE_VENUE_FILTER || snapshot.movers.some((mover) => mover.protocolNative === true),
    [snapshot.movers, venue],
  );
  const hasUnknownVenueMarkets = useMemo(
    () => venue === MISSING_VENUE_FILTER || snapshot.movers.some((mover) => !mover.venue && mover.protocolNative !== true),
    [snapshot.movers, venue],
  );
  const rankByMarketId = useMemo(
    () => new Map(snapshot.movers.map((mover, index) => [mover.marketId, index + 1])),
    [snapshot.movers],
  );
  const filtersActive = normalizeMarketSearchQuery(query).length > 0 || category !== "all" || venue !== "all";
  const snapshotState = snapshot.state;
  const presentation = moversStatePresentation(snapshotState);
  const biggestRise = visibleMovers.find((mover) => mover.deltaPoints > 0);
  const biggestFall = visibleMovers.find((mover) => mover.deltaPoints < 0);

  const updateUrl = (next: { query: string; category: "all" | MarketCategory; venue: string }) => {
    const url = new URL(window.location.href);
    if (next.query.trim()) url.searchParams.set("q", next.query);
    else url.searchParams.delete("q");
    if (next.category !== "all") url.searchParams.set("category", next.category);
    else url.searchParams.delete("category");
    if (next.venue !== "all") url.searchParams.set("venue", next.venue);
    else url.searchParams.delete("venue");
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
  };
  const updateQuery = (nextQuery: string) => {
    setQuery(nextQuery);
    updateUrl({ query: nextQuery, category, venue });
  };
  const updateCategory = (nextCategory: "all" | MarketCategory) => {
    setCategory(nextCategory);
    updateUrl({ query, category: nextCategory, venue });
  };
  const updateVenue = (nextVenue: string) => {
    setVenue(nextVenue);
    updateUrl({ query, category, venue: nextVenue });
  };
  const resetFilters = () => {
    setQuery(DEFAULT_MARKET_FILTER_OPTIONS.query);
    setCategory(DEFAULT_MARKET_FILTER_OPTIONS.category);
    setVenue(DEFAULT_MARKET_FILTER_OPTIONS.venue);
    updateUrl(DEFAULT_MARKET_FILTER_OPTIONS);
  };

  return (
    <>
      <header className="lab-page-heading movers-lab-heading">
        <div><h1>Movers</h1><p>Find the biggest shifts in market probability.</p></div>
        <nav className="mover-windows" aria-label="Movement timeframe">
          {MOVER_WINDOWS.map((value) => (
            <Link key={value} href={moversHref(value, { query, category, venue })} aria-current={selectedWindow === value ? "page" : undefined}>{value}</Link>
          ))}
        </nav>
      </header>
      <div className="movers-freshness" data-state={snapshot.state}>
        <span className={`status-dot ${snapshot.state === "live" ? "" : "status-dot-muted"}`} />
        <span className="movers-freshness-state">{presentation.label}</span>
        {freshnessLabel(snapshot.fetchedAt) && <time dateTime={snapshot.fetchedAt ?? undefined}>Observed {freshnessLabel(snapshot.fetchedAt)}</time>}
      </div>

      {showsMoverResults(snapshotState) && <>
        <div className="movers-highlights">
          {[
            { label: "Biggest rise", row: biggestRise, Icon: TrendingUp, direction: "up" as const },
            { label: "Biggest fall", row: biggestFall, Icon: TrendingDown, direction: "down" as const },
          ].map(({ label, row, Icon, direction }) => <section key={label} className={`movers-highlight movers-highlight-${direction}`}>
            <div className="movers-highlight-label"><span><Icon size={15} aria-hidden="true" /></span>{label}<small>{selectedWindow}</small></div>
            {row ? <><strong className={`mover-${row.direction}`}>{signedPoints(row.deltaPoints)} pp</strong><Link href={`/markets/${row.marketId}`}>{row.marketName}</Link><p>{formatProbability(row.historicalProbability)} → {formatProbability(row.currentProbability)} YES</p></> : <p>No matching {direction === "up" ? "rising" : "falling"} markets.</p>}
          </section>)}
        </div>
        <p className="movers-highlight-note">Highlights reflect the current search and filters; both directions remain visible.</p>
      </>}

      <section className="movers-controls" aria-label="Movers controls">
        <MarketSearchField id="movers-market-search" value={query} onChange={updateQuery} />
        <MarketFilterControls
          idPrefix="movers-market"
          categories={categories}
          venues={venues}
          category={category}
          venue={venue}
          onCategoryChange={updateCategory}
          onVenueChange={updateVenue}
          hasProtocolNativeMarkets={hasProtocolNativeMarkets}
          hasUnknownVenueMarkets={hasUnknownVenueMarkets}
        />
        <p className="movers-summary" aria-live="polite">
          {filtersActive ? (
            <>
              <span>{visibleMovers.length} matching {visibleMovers.length === 1 ? "market" : "markets"}</span>
              <span>{snapshot.movers.length} ranked for {selectedWindow}</span>
            </>
          ) : (
            <span>{snapshot.movers.length} ranked {snapshot.movers.length === 1 ? "market" : "markets"}</span>
          )}
          {snapshot.insufficientHistoryCount > 0 && (
            <span>{snapshot.insufficientHistoryCount} collecting {selectedWindow} history</span>
          )}
          {filtersActive && <button type="button" className="market-filter-reset" onClick={resetFilters}>Reset filters</button>}
        </p>
      </section>

      {!showsMoverResults(snapshotState) ? (
        <section className="movers-state" aria-live="polite">
          <p className="movers-state-window">{selectedWindow} window</p>
          <h2>{presentation.title}</h2>
          <p>{presentation.description}</p>
        </section>
      ) : (
        <>
          {snapshot.state === "updating" && (
            <p className="movers-note" role="status">
              Observations from {freshnessLabel(snapshot.fetchedAt)} are shown while the live snapshot refreshes. They are not current prices.
            </p>
          )}
          {snapshot.state === "last-known" && (
            <p className="movers-note" role="status">
              Last known results from {freshnessLabel(snapshot.fetchedAt)}. Live prices are temporarily unavailable, so these probabilities are not current.
            </p>
          )}
          {filtersActive && visibleMovers.length === 0 ? (
            <section className="movers-search-empty" aria-live="polite">
              <h2>No Movers match the selected filters</h2>
              <p>Try another search, category, or venue.</p>
              <button className="btn btn-quiet" type="button" onClick={resetFilters}>
                Reset filters
              </button>
            </section>
          ) : (
            <section className="movers-list" data-state={snapshot.state} aria-label={`${selectedWindow} market movers`}>
              <div className="movers-list-head" aria-hidden="true"><span>#</span><span>Market</span><span>YES probability</span><span>Change</span><span>Alert</span></div>
              {visibleMovers.map((mover) => {
                const DirectionIcon = mover.direction === "up" ? ArrowUp : mover.direction === "down" ? ArrowDown : ArrowRight;
                return (
                  <article className={`mover-card mover-card-${mover.direction}`} key={mover.marketId}>
                    <span className="mover-rank">#{rankByMarketId.get(mover.marketId)}</span>
                    <Link
                      className="mover-market-link"
                      href={`/markets/${mover.marketId}`}
                      aria-label={`View ${mover.marketName}`}
                    >
                      <span className="mover-context">
                        <span>{mover.category ?? "HIP-4"} · {mover.venue ?? `Market #${mover.marketId}`}</span>
                      </span>
                      <h2 className="mover-question">{mover.marketName}</h2>
                    </Link>
                    <div className="mover-probabilities" aria-label={`YES probability moved from ${formatProbability(mover.historicalProbability)} to ${formatProbability(mover.currentProbability)}`}>
                      <strong>{formatProbability(mover.currentProbability)}</strong>
                      <span>from {formatProbability(mover.historicalProbability)} YES</span>
                    </div>
                    <div className={`mover-change mover-${mover.direction}`}>
                      <span className="mover-change-value mono">
                        <DirectionIcon size={17} strokeWidth={2.25} aria-hidden="true" />
                        <strong>{signedPoints(mover.deltaPoints)} pp</strong>
                      </span>
                      <span>{windowLabel(selectedWindow)} change</span>
                    </div>
                    {snapshot.state === "live" && (
                      <Link
                        className="btn btn-quiet mover-alert-action"
                        href={alertConfigurationHref(mover.marketId, authenticated)}
                        aria-label={`Set alert for ${mover.marketName}`}
                      >
                        <BellRing size={15} aria-hidden="true" />
                        Set alert
                      </Link>
                    )}
                  </article>
                );
              })}
            </section>
          )}
        </>
      )}
    </>
  );
}
