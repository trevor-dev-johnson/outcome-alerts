"use client";

import { useEffect, useId, useMemo, useState } from "react";
import Link from "next/link";
import { Bell, Info, LayoutGrid, Rows3, Table2 } from "lucide-react";
import { DEFAULT_MARKET_SORT, MarketFilterControls, type MarketSort } from "@/components/market-filter-controls";
import { MarketSearchField } from "@/components/market-search-field";
import { ShareAction } from "@/components/share-action";
import { marketShare } from "@/lib/share-card";
import { MarketSparkline } from "@/components/market-sparkline";
import { useMarketDataStatus } from "@/components/market-data-status";
import { formatProbability } from "@/lib/format";
import {
  describeMarketMovement24h,
  formatMarketMovement24h,
  type MarketMovement24h,
  type MarketMovement24hByMarket,
} from "@/lib/market-movements";
import type { MarketSparkline24hByMarket } from "@/lib/market-sparklines";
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
const MARKET_FILTER_CATEGORY_ORDER: MarketCategory[] = ["Crypto", "Sports", "Economics", "Business", "Other"];
export { formatVenueLabel, MISSING_VENUE_FILTER, PROTOCOL_NATIVE_VENUE_FILTER };

export interface MarketDiscoveryOptions {
  query: string;
  category: "all" | MarketCategory;
  venue: "all" | string;
  sort: MarketSort;
}

export const DEFAULT_MARKET_DISCOVERY_OPTIONS: MarketDiscoveryOptions = {
  ...DEFAULT_MARKET_FILTER_OPTIONS,
  sort: DEFAULT_MARKET_SORT,
};

export function filterMarkets(markets: Market[], query: string) {
  return filterMarketDiscovery(markets, {
    ...DEFAULT_MARKET_FILTER_OPTIONS,
    query,
  }, (market) => market);
}

function hasQualifiedPrice(market: Market) {
  return market.priceQuality === "qualified"
    && market.yesPrice != null && Number.isFinite(market.yesPrice)
    && market.noPrice != null && Number.isFinite(market.noPrice);
}

function MarketPriceStatus({ market }: { market: Market }) {
  return <span className="market-price-unavailable">
    {market.priceUnavailableReason === "stale" ? "Price outdated" : "Price unavailable"}
  </span>;
}

export function filterAndSortMarkets(markets: Market[], options: MarketDiscoveryOptions) {
  const filtered = filterMarketDiscovery(markets, options, (market) => market);
  if (options.sort === "default") return filtered;

  if (options.sort === "volume" || options.sort === "live-first") {
    return filtered
      .map((market, index) => ({ market, index }))
      .sort((a, b) => {
        if (options.sort === "live-first") {
          const availability = Number(hasQualifiedPrice(b.market)) - Number(hasQualifiedPrice(a.market));
          if (availability) return availability;
        }
        const aVolume = a.market.volume24hUsd;
        const bVolume = b.market.volume24hUsd;
        const aAvailable = typeof aVolume === "number" && Number.isFinite(aVolume) && aVolume >= 0;
        const bAvailable = typeof bVolume === "number" && Number.isFinite(bVolume) && bVolume >= 0;
        if (!aAvailable && !bAvailable) return a.market.id.localeCompare(b.market.id, undefined, { numeric: true }) || a.index - b.index;
        if (!aAvailable) return 1;
        if (!bAvailable) return -1;
        return bVolume - aVolume || a.market.id.localeCompare(b.market.id, undefined, { numeric: true }) || a.index - b.index;
      })
      .map(({ market }) => market);
  }

  const direction = options.sort === "yes-high" ? -1 : 1;
  return filtered
    .map((market, index) => ({ market, index }))
    .sort((a, b) => {
      const aPrice = hasQualifiedPrice(a.market) ? a.market.yesPrice : null;
      const bPrice = hasQualifiedPrice(b.market) ? b.market.yesPrice : null;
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

export function formatVolume24hUsd(value: number | null) {
  if (value == null || !Number.isFinite(value) || value < 0) return "Unavailable";
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(value);
}

export function formatMarketVolume24hUsd(value: number | null | undefined) {
  const formatted = formatVolume24hUsd(value ?? null);
  return formatted === "Unavailable" ? "Volume unavailable" : `${formatted} vol`;
}

function marketProbabilityWidth(market: Market) {
  return market.yesPrice == null ? 0 : Math.max(0, Math.min(100, market.yesPrice * 100));
}

function MarketMovementIndicator({ movement, terminal = false }: { movement?: MarketMovement24h; terminal?: boolean }) {
  const className = terminal ? "market-terminal-movement" : "market-grid-movement";
  if (!movement || !Number.isFinite(movement.deltaPoints)) {
    return terminal
      ? <span className="market-terminal-movement market-terminal-movement-unavailable"
          aria-label={describeMarketMovement24h(undefined)}>—</span>
      : null;
  }

  const label = formatMarketMovement24h(movement);
  return <span className={`${className} ${className}-${movement.direction}`}
    aria-label={describeMarketMovement24h(movement)}
  >
    {terminal ? label.replace(/^24h /, "") : label}
  </span>;
}

export function MarketTerminalTable({
  markets,
  source = "preview",
  movement24hByMarket = {},
}: {
  markets: Market[];
  source?: MarketSource;
  movement24hByMarket?: MarketMovement24hByMarket;
}) {
  return <div className="market-terminal-scroll">
    <table className="market-terminal-table">
      <thead>
        <tr>
          <th scope="col">Market</th>
          <th scope="col">YES</th>
          <th scope="col">NO</th>
          <th scope="col">24h change</th>
          <th scope="col">24h volume</th>
          <th scope="col">Alert</th>
        </tr>
      </thead>
      <tbody>
        {markets.map((market) => <tr key={market.id}>
          <td>
            <div className="market-terminal-copy">
              <Link href={`/markets/${market.id}`} className="market-terminal-title">{market.name}</Link>
              <span className="market-terminal-meta">
                {market.category ?? "Outcome market"}{market.protocolNative ? " · Hyperliquid" : market.venue ? ` · ${formatVenueLabel(market.venue)}` : ""}
              </span>
            </div>
          </td>
          {hasQualifiedPrice(market) ? <>
            <td className="market-terminal-probability market-terminal-probability-yes">{formatProbability(market.yesPrice)}</td>
            <td className="market-terminal-probability market-terminal-probability-no">{formatProbability(market.noPrice)}</td>
          </> : <td className="market-terminal-probability" colSpan={2}><MarketPriceStatus market={market} /></td>}
          <td className="market-terminal-change">
            <MarketMovementIndicator movement={hasQualifiedPrice(market) ? movement24hByMarket[market.id] : undefined} terminal />
          </td>
          <td className={`market-terminal-volume ${
            typeof market.volume24hUsd === "number" && Number.isFinite(market.volume24hUsd) && market.volume24hUsd >= 0
              ? ""
              : "market-terminal-volume-unavailable"
          }`}>{formatVolume24hUsd(market.volume24hUsd ?? null)}</td>
          <td className="market-terminal-alert-cell"><div className="share-inline"><ShareAction card={marketShare(market, source, movement24hByMarket[market.id])} />
            <Link href={`/markets/${market.id}#alert-configuration`} className="market-alert-button market-terminal-alert" aria-label={`Set alert for ${market.name}`} title="Set alert">
              <Bell size={15} aria-hidden="true" />
            </Link></div>
          </td>
        </tr>)}
      </tbody>
    </table>
  </div>;
}

export function MarketHybridList({
  markets,
  source = "preview",
  movement24hByMarket = {},
  sparkline24hByMarket = {},
}: {
  markets: Market[];
  source?: MarketSource;
  movement24hByMarket?: MarketMovement24hByMarket;
  sparkline24hByMarket?: MarketSparkline24hByMarket;
}) {
  return <>
    {markets.map((market) => <article className="market-hybrid-row" key={market.id}>
      <div className="market-hybrid-copy">
        <p className="market-hybrid-meta">
          {market.category ?? "Outcome market"}{market.protocolNative ? " · Hyperliquid" : market.venue ? ` · ${formatVenueLabel(market.venue)}` : ""}
        </p>
        <h2 className="market-hybrid-title">
          <Link href={`/markets/${market.id}`}>{market.name}</Link>
        </h2>
        <p className={`market-hybrid-volume ${
          typeof market.volume24hUsd === "number" && Number.isFinite(market.volume24hUsd) && market.volume24hUsd >= 0
            ? ""
            : "market-hybrid-volume-unavailable"
        }`}>{formatMarketVolume24hUsd(market.volume24hUsd)}</p>
      </div>

      <div className="market-hybrid-sparkline">
        {hasQualifiedPrice(market) && <MarketSparkline
          series={sparkline24hByMarket[market.id]}
          movement={movement24hByMarket[market.id]}
        />}
      </div>

      {hasQualifiedPrice(market) ? <div
        className="market-hybrid-probability"
        role="group"
        aria-label={`Current probabilities for ${market.name}: YES ${formatProbability(market.yesPrice)}, NO ${formatProbability(market.noPrice)}`}
      >
        <p aria-hidden="true">{formatProbability(market.yesPrice)}</p>
        <MarketMovementIndicator movement={movement24hByMarket[market.id]} />
        <div className="market-probability-bar" aria-hidden="true"><span style={{ width: `${marketProbabilityWidth(market)}%` }} /></div>
      </div> : <div className="market-hybrid-probability market-hybrid-price-unavailable"><MarketPriceStatus market={market} /></div>}

      <div className="share-inline"><ShareAction card={marketShare(market, source, movement24hByMarket[market.id])} /><Link href={`/markets/${market.id}#alert-configuration`} className="market-alert-button market-hybrid-alert" aria-label={`Set alert for ${market.name}`} title="Set alert">
        <Bell size={15} aria-hidden="true" />
      </Link></div>
    </article>)}
  </>;
}

export function MarketList({
  initialMarkets,
  initialSource,
  initialFetchedAt,
  initialVolume24hUsd,
  initialMovement24hByMarket,
  initialSparkline24hByMarket,
}: {
  initialMarkets: Market[];
  initialSource: MarketSource;
  initialFetchedAt: string;
  initialVolume24hUsd: number | null;
  initialMovement24hByMarket: MarketMovement24hByMarket;
  initialSparkline24hByMarket: MarketSparkline24hByMarket;
}) {
  const [markets, setMarkets] = useState(initialMarkets);
  const [fetchedAt, setFetchedAt] = useState(initialFetchedAt);
  const [source, setSource] = useState<MarketSource>(() => displayedSource(initialSource, initialFetchedAt));
  const [volume24hUsd, setVolume24hUsd] = useState(initialVolume24hUsd);
  const [movement24hByMarket, setMovement24hByMarket] = useState(initialMovement24hByMarket);
  const [sparkline24hByMarket, setSparkline24hByMarket] = useState(initialSparkline24hByMarket);
  const { setStatus: setMarketDataStatus } = useMarketDataStatus();
  const [query, setQuery] = useState(DEFAULT_MARKET_DISCOVERY_OPTIONS.query);
  const [category, setCategory] = useState<"all" | MarketCategory>(DEFAULT_MARKET_DISCOVERY_OPTIONS.category);
  const [venue, setVenue] = useState(DEFAULT_MARKET_DISCOVERY_OPTIONS.venue);
  const [sort, setSort] = useState<MarketSort>(DEFAULT_MARKET_DISCOVERY_OPTIONS.sort);
  const [view, setView] = useState<"grid" | "table" | "hybrid">("hybrid");
  const priceHelpId = useId();
  const [priceHelpPinned, setPriceHelpPinned] = useState(false);
  const [priceHelpHovered, setPriceHelpHovered] = useState(false);
  useEffect(() => {
    const refresh = async () => {
      try {
        const response = await fetch("/api/markets", { cache: "no-store" });
        if (!response.ok) throw new Error("Market refresh failed");
        const data = await response.json();
        setMarkets(data.markets);
        setFetchedAt(data.fetchedAt);
        setSource(displayedSource(data.source, data.fetchedAt));
        setVolume24hUsd(typeof data.volume24hUsd === "number" ? data.volume24hUsd : null);
        setMovement24hByMarket(
          data.movement24hByMarket && typeof data.movement24hByMarket === "object"
            ? data.movement24hByMarket
            : {},
        );
        setSparkline24hByMarket(
          data.sparkline24hByMarket && typeof data.sparkline24hByMarket === "object"
            ? data.sparkline24hByMarket
            : {},
        );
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
  useEffect(() => {
    setMarketDataStatus({ source, fetchedAt });
  }, [fetchedAt, setMarketDataStatus, source]);
  const categories = useMemo(() => {
    const available = new Set(availableMarketCategories(markets, (market) => market));
    return MARKET_FILTER_CATEGORY_ORDER.filter((option) => available.has(option));
  }, [markets]);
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
  const filtersActive = Boolean(query.trim()) || category !== "all" || venue !== "all" || sort !== DEFAULT_MARKET_DISCOVERY_OPTIONS.sort;
  const resetFilters = () => {
    setQuery(DEFAULT_MARKET_DISCOVERY_OPTIONS.query);
    setCategory(DEFAULT_MARKET_DISCOVERY_OPTIONS.category);
    setVenue(DEFAULT_MARKET_DISCOVERY_OPTIONS.venue);
    setSort(DEFAULT_MARKET_DISCOVERY_OPTIONS.sort);
  };

  const priceHelpVisible = priceHelpPinned || priceHelpHovered;
  const closePriceHelp = () => {
    setPriceHelpPinned(false);
    setPriceHelpHovered(false);
  };
  const qualifiedPriceCount = markets.filter(hasQualifiedPrice).length;
  const views = [
    ["grid", "Grid", LayoutGrid],
    ["table", "Terminal", Table2],
    ["hybrid", "Hybrid", Rows3],
  ] as const;
  return <>
    <header className="lab-page-heading markets-heading">
      <h1>Markets</h1>
      <div className="markets-heading-volume">
        <span>24h volume</span>
        <strong>{formatVolume24hUsd(volume24hUsd)}</strong>
      </div>
    </header>
    <div className="markets-toolbar">
      <div className="market-price-summary">
        <span role="status">{markets.length} markets · {source === "live" ? qualifiedPriceCount : 0} live prices</span>
        <div onPointerEnter={(event) => { if (event.pointerType === "mouse") setPriceHelpHovered(true); }}
          onPointerLeave={() => setPriceHelpHovered(false)}>
          <button type="button" className="market-price-help" aria-label="About live prices"
            aria-expanded={priceHelpVisible} aria-controls={priceHelpId}
            aria-describedby={priceHelpVisible ? priceHelpId : undefined}
            onClick={() => { if (priceHelpPinned) closePriceHelp(); else setPriceHelpPinned(true); }}
            onBlur={closePriceHelp} onKeyDown={(event) => { if (event.key === "Escape") closePriceHelp(); }}>
            <Info size={15} aria-hidden="true" />
          </button>
          <p id={priceHelpId} role="tooltip" className="market-price-tooltip" hidden={!priceHelpVisible}>
            Live prices come from order books that pass price checks.
            When there isn’t enough price history yet, 24h movement is hidden in Grid and Hybrid and shown as a dash in Terminal.
          </p>
        </div>
      </div>
      <div className="lab-view-switcher" role="group" aria-label="Market layout">
        {views.map(([id, label, Icon]) => <button type="button" key={id} aria-pressed={view === id} aria-label={`${label} layout`} title={label} onClick={() => setView(id)}><Icon size={15} aria-hidden="true" /><span>{label}</span></button>)}
      </div>
    </div>
    <section className="market-discovery" aria-label="Market discovery filters">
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
        searchControl={<MarketSearchField value={query} onChange={setQuery} />}
        visuallyHideSelectLabels
      />
      <div className="market-filter-summary"><span role="status" aria-live="polite">{visible.length} matching {visible.length === 1 ? "market" : "markets"}</span>{filtersActive && <button type="button" className="market-filter-reset" onClick={resetFilters}>Reset filters</button>}</div>
    </section>
    {source === "preview" && <div className="notice">Showing preview data. Live prices are unavailable.</div>}
    {source === "stale" && <div className="notice">Showing last-known prices.</div>}
    <div className={`market-list market-list-${view}`}>
      {view === "table" && visible.length > 0 && <MarketTerminalTable
        markets={visible}
        source={source}
        movement24hByMarket={source === "live" ? movement24hByMarket : {}}
      />}
      {view === "hybrid" && visible.length > 0 && <MarketHybridList
        markets={visible}
        source={source}
        movement24hByMarket={source === "live" ? movement24hByMarket : {}}
        sparkline24hByMarket={source === "live" ? sparkline24hByMarket : {}}
      />}
      {view === "grid" && visible.map((market) => <article className="market-card market-card-grid" key={market.id}>
        <div className="market-grid-meta"><span>{market.category ?? "Outcome market"}</span>{market.protocolNative ? <span>Hyperliquid</span> : market.venue ? <span>{formatVenueLabel(market.venue)}</span> : null}</div>
        <h2 className="market-grid-title"><Link href={`/markets/${market.id}`}>{market.name}</Link></h2>
        {hasQualifiedPrice(market) ? <>
        <div className="market-grid-primary-row">
          <div className="market-grid-yes" aria-label={`Current YES probability for ${market.name}`}><span>YES</span><strong>{formatProbability(market.yesPrice)}</strong></div>
          {source === "live" ? <MarketSparkline series={sparkline24hByMarket[market.id]} movement={movement24hByMarket[market.id]} /> : null}
        </div>
        <div className="market-grid-probabilities" aria-label={`Current probabilities for ${market.name}`}>
          <div className="market-probability-bar" aria-hidden="true"><span style={{ width: `${marketProbabilityWidth(market)}%` }} /></div>
          <div className="market-grid-probability-row">
            <span>NO <strong>{formatProbability(market.noPrice)}</strong></span>
            <MarketMovementIndicator movement={source === "live" ? movement24hByMarket[market.id] : undefined} />
          </div>
        </div>
        </> : <div className="market-grid-primary-row"><MarketPriceStatus market={market} /></div>}
        <div className="market-grid-footer-space">
          <div className="market-grid-footer">
            <span className="market-grid-volume">{formatMarketVolume24hUsd(market.volume24hUsd)}</span>
            <div className="share-inline"><ShareAction card={marketShare(market, source, movement24hByMarket[market.id])} /><Link href={`/markets/${market.id}#alert-configuration`} className="market-alert-button" aria-label={`Set alert for ${market.name}`} title="Set alert"><Bell size={15} aria-hidden="true" /><span>Set alert</span></Link></div>
          </div>
        </div>
      </article>)}
      {!visible.length && <div className="empty"><p>No markets match the selected filters.</p><button className="btn btn-quiet" type="button" onClick={resetFilters}>Reset filters</button></div>}
    </div>
  </>;
}
