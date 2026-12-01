import type { MoversSnapshot } from "@/lib/movers-data";

export const MOVERS_STATE_PRESENTATION: Record<MoversSnapshot["state"], {
  label: string;
  title: string;
  description: string;
  results: boolean;
}> = {
  live: { label: "Live", title: "Observed movers", description: "Current observed comparisons.", results: true },
  updating: { label: "Updating", title: "Observed movers are updating", description: "The latest trustworthy observations are shown while the live snapshot refreshes.", results: true },
  "last-known": { label: "Last known", title: "Last-known movers", description: "Last-known trustworthy comparisons are shown while live data is unavailable.", results: true },
  collecting: { label: "Collecting history", title: "Building a reliable baseline", description: "History is still being collected for this window. Movers appear only when an exact comparison is available.", results: false },
  stale: { label: "Stale", title: "Movers unavailable", description: "Current market data is too old to present probability changes.", results: false },
  "upstream-error": { label: "Market feed unavailable", title: "Movers unavailable", description: "Live Hyperliquid market data is temporarily unavailable. Preview prices are never used for Movers.", results: false },
  unavailable: { label: "History unavailable", title: "Movers unavailable", description: "Shared market history is temporarily unavailable. Try again shortly.", results: false },
  empty: { label: "No eligible markets", title: "No qualifying markets", description: "No active markets currently qualify for Movers.", results: false },
};

export function moversStatePresentation(state: MoversSnapshot["state"]) {
  return MOVERS_STATE_PRESENTATION[state];
}
