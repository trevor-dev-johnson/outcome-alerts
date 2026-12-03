"use client";

import { useRef, useState } from "react";
import { SlidersHorizontal, X } from "lucide-react";
import {
  formatVenueLabel,
  MISSING_VENUE_FILTER,
  PROTOCOL_NATIVE_VENUE_FILTER,
} from "@/lib/market-discovery";

export const MOVER_MINIMUM_OPTIONS = [0, 1, 2, 5, 10] as const;
export type MoverMinimum = (typeof MOVER_MINIMUM_OPTIONS)[number];

export function MoversFilterDialog({
  venues,
  venue,
  minimum,
  onApply,
  hasProtocolNativeMarkets,
  hasUnknownVenueMarkets,
}: {
  venues: string[];
  venue: string;
  minimum: MoverMinimum;
  onApply: (filters: { venue: string; minimum: MoverMinimum }) => void;
  hasProtocolNativeMarkets: boolean;
  hasUnknownVenueMarkets: boolean;
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [draftVenue, setDraftVenue] = useState(venue);
  const [draftMinimum, setDraftMinimum] = useState<MoverMinimum>(minimum);
  const filtersActive = venue !== "all" || minimum !== 0;
  const dialogId = "movers-filters";

  function openFilters() {
    const dialog = dialogRef.current;
    const trigger = triggerRef.current;
    if (!dialog || !trigger) return;

    setDraftVenue(venue);
    setDraftMinimum(minimum);
    const bounds = trigger.getBoundingClientRect();
    dialog.style.setProperty("--market-filter-dialog-top", `${bounds.bottom + 8}px`);
    dialog.style.setProperty("--market-filter-dialog-right", `${Math.max(16, window.innerWidth - bounds.right)}px`);
    dialog.showModal();
    setDialogOpen(true);
    dialog.querySelector<HTMLSelectElement>("select")?.focus();
  }

  function closeFilters() {
    dialogRef.current?.close();
  }

  return <>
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
        <label htmlFor="movers-dialog-venue">
          <span>Venue</span>
          <select id="movers-dialog-venue" value={draftVenue} onChange={(event) => setDraftVenue(event.target.value)}>
            <option value="all">All venues</option>
            {venues.map((option) => <option value={option} key={option}>{formatVenueLabel(option)}</option>)}
            {hasProtocolNativeMarkets && <option value={PROTOCOL_NATIVE_VENUE_FILTER}>Protocol-native</option>}
            {hasUnknownVenueMarkets && <option value={MISSING_VENUE_FILTER}>Unknown venue</option>}
          </select>
        </label>
        <label htmlFor="movers-dialog-minimum">
          <span>Minimum movement</span>
          <select
            id="movers-dialog-minimum"
            value={draftMinimum}
            onChange={(event) => setDraftMinimum(Number(event.target.value) as MoverMinimum)}
          >
            <option value={0}>Any move</option>
            <option value={1}>At least 1 pp</option>
            <option value={2}>At least 2 pp</option>
            <option value={5}>At least 5 pp</option>
            <option value={10}>At least 10 pp</option>
          </select>
        </label>
      </div>
      <div className="market-filter-dialog-actions">
        <button type="button" className="market-filter-dialog-reset" onClick={() => {
          setDraftVenue("all");
          setDraftMinimum(0);
        }}>Reset</button>
        <button type="button" className="market-filter-dialog-apply" onClick={() => {
          onApply({ venue: draftVenue, minimum: draftMinimum });
          closeFilters();
        }}>Apply filters</button>
      </div>
    </dialog>
  </>;
}
