"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { ArrowDownRight, ArrowRight, ArrowUpRight, Bell, Info, TrendingDown, TrendingUp } from "lucide-react";
import { MarketSearchField } from "@/components/market-search-field";
import { ShareAction } from "@/components/share-action";
import { MarketSparkline } from "@/components/market-sparkline";
import { MoversFilterDialog, type MoverMinimum } from "@/components/movers-filter-dialog";
import { formatProbability } from "@/lib/format";
import {
  availableMarketCategories,
  availableMarketVenues,
  filterMarketDiscovery,
  formatVenueLabel,
  MARKET_CATEGORY_ORDER,
  MISSING_VENUE_FILTER,
  PROTOCOL_NATIVE_VENUE_FILTER,
} from "@/lib/market-discovery";
import { normalizeMarketSearchQuery } from "@/lib/market-search";
import type { MoversSnapshot } from "@/lib/movers-data";
import { MOVER_WINDOWS, type Mover, type MoverWindow } from "@/lib/movers";
import { moversStatePresentation } from "@/lib/movers-presentation";
import type { MarketSparklineSeries } from "@/lib/market-sparklines";
import type { MarketCategory } from "@/lib/types";

export type MoverDirectionFilter = "all" | "rising" | "falling";

type MoversFilters = {
  query: string;
  category: "all" | MarketCategory;
  venue: string;
  minimum: MoverMinimum;
  direction: MoverDirectionFilter;
};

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

function moversHref(window: MoverWindow, filters: MoversFilters) {
  const params = new URLSearchParams({ window });
  if (filters.query.trim()) params.set("q", filters.query);
  if (filters.category !== "all") params.set("category", filters.category);
  if (filters.venue !== "all") params.set("venue", filters.venue);
  if (filters.minimum !== 0) params.set("min", String(filters.minimum));
  if (filters.direction !== "all") params.set("direction", filters.direction);
  return `/movers?${params.toString()}`;
}

function showsMoverResults(state: MoversSnapshot["state"]): state is "live" | "updating" | "last-known" {
  return moversStatePresentation(state).results;
}

function moverDiscoveryRecord(mover: Mover) {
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

export function filterMoversForView(movers: Mover[], filters: MoversFilters) {
  const base = filterMarketDiscovery(
    movers,
    { query: filters.query, category: filters.category, venue: filters.venue },
    moverDiscoveryRecord,
  ).filter((mover) => Math.abs(mover.deltaPoints) >= filters.minimum);

  if (filters.direction === "rising") return base.filter((mover) => mover.deltaPoints > 0);
  if (filters.direction === "falling") return base.filter((mover) => mover.deltaPoints < 0);
  return base;
}

export function formatMoverVolume24hUsd(value: number | null | undefined) {
  if (value == null || !Number.isFinite(value) || value < 0) return "24h volume unavailable";
  const formatted = new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(value);
  return `${formatted} 24h vol`;
}

function Movement({ mover, timeframe = mover.window, showWindow = false }: { mover: Mover; timeframe?: MoverWindow; showWindow?: boolean }) {
  const Icon = mover.direction === "up" ? ArrowUpRight : mover.direction === "down" ? ArrowDownRight : ArrowRight;
  return <span className={`mover-movement mover-${mover.direction}`} aria-label={`${windowLabel(timeframe)} YES probability change ${signedPoints(mover.deltaPoints)} percentage points`}>
    <Icon size={15} aria-hidden="true" />
    <strong>{signedPoints(mover.deltaPoints)} pp</strong>
    {showWindow && <span>{timeframe}</span>}
  </span>;
}

function MonitoringInterruption() {
  return <details className="mover-interruption">
    <summary aria-label="About this comparison across a monitoring interruption">
      <Info size={14} aria-hidden="true" />
    </summary>
    <p>Both prices were verified. Monitoring was briefly interrupted between them.</p>
  </details>;
}

function MoverTrend({
  mover,
  series,
  available,
  hideUnavailable = false,
}: {
  mover: Mover;
  series?: MarketSparklineSeries;
  available: boolean;
  hideUnavailable?: boolean;
}) {
  if (!available || !series) {
    return hideUnavailable ? null : <span className="mover-trend-unavailable">Unavailable</span>;
  }
  return <MarketSparkline series={series} movement={{
    deltaPoints: mover.deltaPoints,
    direction: mover.direction,
    currentObservedAt: mover.currentObservedAt,
    historicalObservedAt: mover.historicalObservedAt,
  }} />;
}

function marketType(mover: Mover) {
  if (mover.protocolNative) return "Hyperliquid";
  return mover.venue ? formatVenueLabel(mover.venue) : "Venue unavailable";
}

export function MoversResults({
  snapshot,
  selectedWindow,
  initialQuery,
  initialCategory,
  initialVenue,
  initialMinimum,
  initialDirection,
  authenticated,
}: {
  snapshot: MoversSnapshot;
  selectedWindow: MoverWindow;
  initialQuery: string;
  initialCategory: "all" | MarketCategory;
  initialVenue: string;
  initialMinimum: MoverMinimum;
  initialDirection: MoverDirectionFilter;
  authenticated: boolean;
}) {
  const [query, setQuery] = useState(initialQuery);
  const [category, setCategory] = useState<"all" | MarketCategory>(initialCategory);
  const [venue, setVenue] = useState(initialVenue);
  const [minimum, setMinimum] = useState<MoverMinimum>(initialMinimum);
  const [direction, setDirection] = useState<MoverDirectionFilter>(initialDirection);

  const baseMovers = useMemo(() => filterMoversForView(snapshot.movers, {
    query,
    category,
    venue,
    minimum,
    direction: "all",
  }), [snapshot.movers, query, category, venue, minimum]);
  const visibleMovers = useMemo(() => direction === "all"
    ? baseMovers
    : baseMovers.filter((mover) => direction === "rising" ? mover.deltaPoints > 0 : mover.deltaPoints < 0),
  [baseMovers, direction]);
  const categories = useMemo(() => {
    const available = availableMarketCategories(snapshot.movers, moverDiscoveryRecord);
    return category === "all" || available.includes(category)
      ? available
      : MARKET_CATEGORY_ORDER.filter((option) => option === category || available.includes(option));
  }, [snapshot.movers, category]);
  const venues = useMemo(() => {
    const available = availableMarketVenues(snapshot.movers, moverDiscoveryRecord);
    return venue === "all" || venue === PROTOCOL_NATIVE_VENUE_FILTER || venue === MISSING_VENUE_FILTER || available.includes(venue)
      ? available
      : [...available, venue].sort();
  }, [snapshot.movers, venue]);
  const hasProtocolNativeMarkets = venue === PROTOCOL_NATIVE_VENUE_FILTER || snapshot.movers.some((mover) => mover.protocolNative === true);
  const hasUnknownVenueMarkets = venue === MISSING_VENUE_FILTER || snapshot.movers.some((mover) => !mover.venue && mover.protocolNative !== true);
  const rankByMarketId = useMemo(() => new Map(snapshot.movers.map((mover, index) => [mover.marketId, index + 1])), [snapshot.movers]);
  const filtersActive = normalizeMarketSearchQuery(query).length > 0 || category !== "all" || venue !== "all" || minimum !== 0 || direction !== "all";
  const presentation = moversStatePresentation(snapshot.state);
  const biggestRise = baseMovers.find((mover) => mover.deltaPoints > 0);
  const biggestFall = baseMovers.find((mover) => mover.deltaPoints < 0);
  const trendAvailable = snapshot.state === "live" && selectedWindow === "24h";
  const sparkline24hByMarket = snapshot.sparkline24hByMarket ?? {};
  const filters: MoversFilters = { query, category, venue, minimum, direction };

  const updateUrl = (next: MoversFilters) => {
    const url = new URL(window.location.href);
    if (next.query.trim()) url.searchParams.set("q", next.query); else url.searchParams.delete("q");
    if (next.category !== "all") url.searchParams.set("category", next.category); else url.searchParams.delete("category");
    if (next.venue !== "all") url.searchParams.set("venue", next.venue); else url.searchParams.delete("venue");
    if (next.minimum !== 0) url.searchParams.set("min", String(next.minimum)); else url.searchParams.delete("min");
    if (next.direction !== "all") url.searchParams.set("direction", next.direction); else url.searchParams.delete("direction");
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
  };
  const updateFilters = (next: Partial<MoversFilters>) => {
    const merged = { ...filters, ...next };
    if (next.query !== undefined) setQuery(next.query);
    if (next.category !== undefined) setCategory(next.category);
    if (next.venue !== undefined) setVenue(next.venue);
    if (next.minimum !== undefined) setMinimum(next.minimum);
    if (next.direction !== undefined) setDirection(next.direction);
    updateUrl(merged);
  };
  const resetFilters = () => updateFilters({ query: "", category: "all", venue: "all", minimum: 0, direction: "all" });

  return <>
    <header className="lab-page-heading movers-lab-heading">
      <div><h1>Movers</h1></div>
      <nav className="mover-windows" aria-label="Movement timeframe">
        {MOVER_WINDOWS.map((value) => <Link key={value} href={moversHref(value, filters)} aria-current={selectedWindow === value ? "page" : undefined}>{value}</Link>)}
      </nav>
    </header>

    {showsMoverResults(snapshot.state) && <>
      <div className="movers-highlights">
        {[
          { label: "Biggest rise", row: biggestRise, Icon: TrendingUp, direction: "up" as const },
          { label: "Biggest fall", row: biggestFall, Icon: TrendingDown, direction: "down" as const },
        ].map(({ label, row, Icon, direction: highlightDirection }) => <section key={label} className={`movers-highlight movers-highlight-${highlightDirection}`}>
          <div className="movers-highlight-label">
            <span><Icon size={15} aria-hidden="true" /></span>{label}
            {row?.interruptedMonitoring && <MonitoringInterruption />}
            <small>{selectedWindow}</small>
          </div>
          {row ? <>
            <div className="movers-highlight-data">
              <Movement mover={row} timeframe={selectedWindow} />
              <MoverTrend mover={row} series={sparkline24hByMarket[row.marketId]} available={trendAvailable} hideUnavailable />
            </div>
            <Link href={`/markets/${encodeURIComponent(row.marketId)}`}>{row.marketName}</Link>
            <p>{formatProbability(row.historicalProbability)} → {formatProbability(row.currentProbability)} YES</p>
          </> : <p className="movers-highlight-empty">No matching {highlightDirection === "up" ? "rising" : "falling"} markets.</p>}
        </section>)}
      </div>
    </>}

    <section className="movers-controls" aria-label="Mover filters">
      <div className="market-filter-top-row">
        <MarketSearchField id="movers-market-search" value={query} onChange={(value) => updateFilters({ query: value })} />
        <MoversFilterDialog
          venues={venues}
          venue={venue}
          minimum={minimum}
          onApply={(next) => updateFilters(next)}
          hasProtocolNativeMarkets={hasProtocolNativeMarkets}
          hasUnknownVenueMarkets={hasUnknownVenueMarkets}
        />
      </div>
      <div className="market-category-filters" role="group" aria-label="Filter by category">
        <button type="button" className="market-filter-chip" aria-pressed={category === "all"} onClick={() => updateFilters({ category: "all" })}>All</button>
        {categories.map((option) => <button key={option} type="button" className="market-filter-chip" aria-pressed={category === option} onClick={() => updateFilters({ category: option })}>{option}</button>)}
      </div>
      <div className="movers-direction-row">
        <div className="movers-direction" role="group" aria-label="Movement direction">
          {([
            ["all", "All movers"],
            ["rising", "Rising"],
            ["falling", "Falling"],
          ] as const).map(([value, label]) => <button type="button" key={value} aria-pressed={direction === value} onClick={() => updateFilters({ direction: value })}>{label}</button>)}
        </div>
        {filtersActive && <button type="button" className="market-filter-reset" onClick={resetFilters}>Reset filters</button>}
      </div>
    </section>

    {!showsMoverResults(snapshot.state) ? <section className="movers-state" aria-live="polite">
      <p className="movers-state-window">{selectedWindow} window</p>
      <h2>{presentation.title}</h2>
      <p>{presentation.description}</p>
    </section> : <>
      {snapshot.state === "updating" && <p className="movers-note" role="status">Updating · Last-known prices from {freshnessLabel(snapshot.fetchedAt)}</p>}
      {snapshot.state === "last-known" && <p className="movers-note" role="status">Last-known prices · {freshnessLabel(snapshot.fetchedAt)}</p>}

      <div className="movers-results-summary">
        <span aria-live="polite">{visibleMovers.length} {visibleMovers.length === 1 ? "market" : "markets"} · {selectedWindow} movement</span>
        <span>Largest moves first · pp</span>
      </div>
      {snapshot.insufficientHistoryCount > 0 && <p className="movers-collecting-note">Waiting for {windowLabel(selectedWindow)} history · {snapshot.insufficientHistoryCount} {snapshot.insufficientHistoryCount === 1 ? "market" : "markets"}</p>}

      {filtersActive && visibleMovers.length === 0 ? <section className="movers-search-empty" aria-live="polite">
        <h2>No markets match these filters</h2>
        <button className="btn btn-quiet" type="button" onClick={resetFilters}>Reset filters</button>
      </section> : <section className="movers-list" data-state={snapshot.state} aria-label={`${selectedWindow} market movers`}>
        <div className="movers-list-head" aria-hidden="true"><span>Rank</span><span>Market</span><span>YES probability</span><span>Trend ({selectedWindow})</span><span>Change</span><span>Alert</span></div>
        {visibleMovers.map((mover) => <article className={`mover-card mover-card-${mover.direction}`} key={mover.marketId}>
          <span className="mover-rank">#{rankByMarketId.get(mover.marketId)}</span>
          <div className="mover-market-copy">
            <div className="mover-context">
              <span className="mover-rank-mobile">#{rankByMarketId.get(mover.marketId)} · </span>
              <span>{mover.category ?? "Outcome market"} · {marketType(mover)}</span>
              {mover.interruptedMonitoring && <MonitoringInterruption />}
            </div>
            <Link className="mover-market-link" href={`/markets/${encodeURIComponent(mover.marketId)}`}>{mover.marketName}</Link>
            <p className={`mover-volume ${mover.volume24hUsd == null ? "mover-volume-unavailable" : ""}`}>{formatMoverVolume24hUsd(mover.volume24hUsd)}</p>
          </div>
          <div className="mover-probabilities" aria-label={`YES probability moved from ${formatProbability(mover.historicalProbability)} to ${formatProbability(mover.currentProbability)}`}>
            <strong>{formatProbability(mover.currentProbability)}</strong>
            <span>from {formatProbability(mover.historicalProbability)} YES</span>
          </div>
          <div className="mover-trend">
            <MoverTrend mover={mover} series={sparkline24hByMarket[mover.marketId]} available={trendAvailable} />
          </div>
          <div className="mover-change"><Movement mover={mover} timeframe={selectedWindow} showWindow /></div>
          <div className="mover-alert-cell"><div className="share-inline"><ShareAction card={{ kind: "mover", marketId: mover.marketId, question: mover.marketName, category: mover.category, identity: mover.marketIdentityKey, observedAt: mover.currentObservedAt, from: mover.historicalObservedAt, window: mover.window, probability: mover.currentProbability, previous: mover.historicalProbability }} />
            {snapshot.state === "live" ? <Link className="market-alert-button mover-alert-action" href={alertConfigurationHref(mover.marketId, authenticated)} aria-label={`Set alert for ${mover.marketName}`} title="Set alert"><Bell size={16} aria-hidden="true" /></Link> : <span className="mover-alert-unavailable" aria-label="Alert creation unavailable for non-live data">—</span>}
          </div></div>
        </article>)}
      </section>}
      <p className="movers-method-note">pp = percentage points.</p>
    </>}
  </>;
}
