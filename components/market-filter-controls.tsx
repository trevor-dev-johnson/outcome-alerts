"use client";

import { useRef, useState, type ReactNode } from "react";
import { SlidersHorizontal, X } from "lucide-react";
import {
  formatVenueLabel,
  MISSING_VENUE_FILTER,
  PROTOCOL_NATIVE_VENUE_FILTER,
} from "@/lib/market-discovery";
import type { MarketCategory } from "@/lib/types";

export const DEFAULT_MARKET_SORT = "live-first";

export type MarketSort = "live-first" | "volume" | "default" | "yes-high" | "yes-low";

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
  searchControl,
  visuallyHideSelectLabels = false,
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
  searchControl?: ReactNode;
  visuallyHideSelectLabels?: boolean;
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [draftVenue, setDraftVenue] = useState(venue);
  const [draftSort, setDraftSort] = useState<MarketSort>(sort ?? DEFAULT_MARKET_SORT);
  const filtersActive = venue !== "all" || (sort !== undefined && sort !== "volume");
  const dialogId = `${idPrefix}-filters`;

  function openFilters() {
    const dialog = dialogRef.current;
    const trigger = triggerRef.current;
    if (!dialog || !trigger) return;

    setDraftVenue(venue);
    setDraftSort(sort ?? DEFAULT_MARKET_SORT);
    const triggerBounds = trigger.getBoundingClientRect();
    dialog.style.setProperty("--market-filter-dialog-top", `${triggerBounds.bottom + 8}px`);
    dialog.style.setProperty("--market-filter-dialog-right", `${Math.max(16, window.innerWidth - triggerBounds.right)}px`);
    dialog.showModal();
    setDialogOpen(true);
    dialog.querySelector<HTMLSelectElement>("select")?.focus();
  }

  function closeFilters() {
    dialogRef.current?.close();
  }

  function applyFilters() {
    onVenueChange(draftVenue);
    onSortChange?.(draftSort);
    closeFilters();
  }

  const categoryControls = (
    <div className="market-category-filters" role="group" aria-label="Filter by category">
      <button type="button" className="market-filter-chip" aria-pressed={category === "all"} onClick={() => onCategoryChange("all")}>All</button>
      {categories.map((option) => (
        <button key={option} type="button" className="market-filter-chip" aria-pressed={category === option} onClick={() => onCategoryChange(option)}>
          {option}
        </button>
      ))}
    </div>
  );

  const venueControl = (
    <label className="market-filter-select" htmlFor={`${idPrefix}-venue`}>
      <span className={visuallyHideSelectLabels ? "sr-only" : undefined}>Venue</span>
      <select id={`${idPrefix}-venue`} value={venue} onChange={(event) => onVenueChange(event.target.value)}>
        <option value="all">All venues</option>
        {venues.map((option) => <option value={option} key={option}>{formatVenueLabel(option)}</option>)}
        {hasProtocolNativeMarkets && <option value={PROTOCOL_NATIVE_VENUE_FILTER}>Hyperliquid</option>}
        {hasUnknownVenueMarkets && <option value={MISSING_VENUE_FILTER}>Unknown venue</option>}
      </select>
    </label>
  );

  const sortControl = sort !== undefined && onSortChange ? (
    <label className="market-filter-select" htmlFor={`${idPrefix}-sort`}>
      <span className={visuallyHideSelectLabels ? "sr-only" : undefined}>Sort</span>
      <select id={`${idPrefix}-sort`} value={sort} onChange={(event) => onSortChange(event.target.value as MarketSort)}>
        <option value="live-first">Live prices first</option>
        <option value="volume">Highest volume</option>
        <option value="default">Market order</option>
        <option value="yes-high">YES: high to low</option>
        <option value="yes-low">YES: low to high</option>
      </select>
    </label>
  ) : null;

  if (searchControl) {
    return (
      <div className="market-filter-row">
        <div className="market-filter-top-row">
          {searchControl}
          <button
            ref={triggerRef}
            type="button"
            className="market-filter-trigger"
            aria-label={filtersActive ? "Open filters, filters applied" : "Open filters"}
            aria-haspopup="dialog"
            aria-expanded={dialogOpen}
            aria-controls={dialogId}
            data-active={filtersActive ? "true" : undefined}
            onClick={openFilters}
          >
            <SlidersHorizontal aria-hidden="true" size={18} strokeWidth={1.8} />
            {filtersActive && <span className="market-filter-trigger-indicator" aria-hidden="true" />}
          </button>
          <dialog
            ref={dialogRef}
            id={dialogId}
            className="market-filter-dialog"
            aria-labelledby={`${dialogId}-title`}
            onCancel={(event) => {
              event.preventDefault();
              closeFilters();
            }}
            onClose={() => {
              setDialogOpen(false);
              triggerRef.current?.focus();
            }}
          >
            <div className="market-filter-dialog-header">
              <h2 id={`${dialogId}-title`}>Filters</h2>
              <button type="button" aria-label="Close filters" onClick={closeFilters}>
                <X aria-hidden="true" size={18} strokeWidth={1.8} />
              </button>
            </div>
            <div className="market-filter-dialog-fields">
              <label htmlFor={`${idPrefix}-dialog-venue`}>
                <span>Venue</span>
                <select id={`${idPrefix}-dialog-venue`} value={draftVenue} onChange={(event) => setDraftVenue(event.target.value)}>
                  <option value="all">All venues</option>
                  {venues.map((option) => <option value={option} key={option}>{formatVenueLabel(option)}</option>)}
                  {hasProtocolNativeMarkets && <option value={PROTOCOL_NATIVE_VENUE_FILTER}>Hyperliquid</option>}
                  {hasUnknownVenueMarkets && <option value={MISSING_VENUE_FILTER}>Unknown venue</option>}
                </select>
              </label>
              {sort !== undefined && onSortChange && (
                <label htmlFor={`${idPrefix}-dialog-sort`}>
                  <span>Sort by</span>
                  <select id={`${idPrefix}-dialog-sort`} value={draftSort} onChange={(event) => setDraftSort(event.target.value as MarketSort)}>
                    <option value="live-first">Live prices first</option>
                    <option value="volume">Highest volume</option>
                    <option value="default">Market order</option>
                    <option value="yes-high">YES: high to low</option>
                    <option value="yes-low">YES: low to high</option>
                  </select>
                </label>
              )}
            </div>
            <div className="market-filter-dialog-actions">
              <button type="button" className="market-filter-dialog-reset" onClick={() => {
                setDraftVenue("all");
                setDraftSort(DEFAULT_MARKET_SORT);
              }}>
                Reset
              </button>
              <button type="button" className="market-filter-dialog-apply" onClick={applyFilters}>Apply filters</button>
            </div>
          </dialog>
        </div>
        {categoryControls}
      </div>
    );
  }

  return (
    <div className="market-filter-row">
      {categoryControls}
      <div className={`market-select-filters${sort === undefined ? " market-select-filters-single" : ""}`}>
        {venueControl}
        {sortControl}
      </div>
    </div>
  );
}
