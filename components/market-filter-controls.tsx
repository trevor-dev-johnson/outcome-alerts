"use client";

import {
  formatVenueLabel,
  MISSING_VENUE_FILTER,
  PROTOCOL_NATIVE_VENUE_FILTER,
} from "@/lib/market-discovery";
import type { MarketCategory } from "@/lib/types";

export type MarketSort = "default" | "yes-high" | "yes-low";

export function MarketFilterControls({
  idPrefix,
  categories,
  venues,
  category,
  venue,
  onCategoryChange,
  onVenueChange,
  hasProtocolNativeMarkets,
  hasUnknownVenueMarkets,
  sort,
  onSortChange,
}: {
  idPrefix: string;
  categories: MarketCategory[];
  venues: string[];
  category: "all" | MarketCategory;
  venue: string;
  onCategoryChange: (category: "all" | MarketCategory) => void;
  onVenueChange: (venue: string) => void;
  hasProtocolNativeMarkets: boolean;
  hasUnknownVenueMarkets: boolean;
  sort?: MarketSort;
  onSortChange?: (sort: MarketSort) => void;
}) {
  return (
    <div className="market-filter-row">
      <div className="market-category-filters" role="group" aria-label="Filter by category">
        <button type="button" className="market-filter-chip" aria-pressed={category === "all"} onClick={() => onCategoryChange("all")}>All</button>
        {categories.map((option) => (
          <button key={option} type="button" className="market-filter-chip" aria-pressed={category === option} onClick={() => onCategoryChange(option)}>
            {option}
          </button>
        ))}
      </div>
      <div className={`market-select-filters${sort === undefined ? " market-select-filters-single" : ""}`}>
        <label className="market-filter-select" htmlFor={`${idPrefix}-venue`}>
          <span>Venue</span>
          <select id={`${idPrefix}-venue`} value={venue} onChange={(event) => onVenueChange(event.target.value)}>
            <option value="all">All venues</option>
            {venues.map((option) => <option value={option} key={option}>{formatVenueLabel(option)}</option>)}
            {hasProtocolNativeMarkets && <option value={PROTOCOL_NATIVE_VENUE_FILTER}>Protocol-native</option>}
            {hasUnknownVenueMarkets && <option value={MISSING_VENUE_FILTER}>Unknown venue</option>}
          </select>
        </label>
        {sort !== undefined && onSortChange && (
          <label className="market-filter-select" htmlFor={`${idPrefix}-sort`}>
            <span>Sort</span>
            <select id={`${idPrefix}-sort`} value={sort} onChange={(event) => onSortChange(event.target.value as MarketSort)}>
              <option value="default">Market order</option>
              <option value="yes-high">YES: high to low</option>
              <option value="yes-low">YES: low to high</option>
            </select>
          </label>
        )}
      </div>
    </div>
  );
}
