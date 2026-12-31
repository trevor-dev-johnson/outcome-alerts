import type { MoversSnapshot } from "@/lib/movers-data";

export const MOVERS_STATE_PRESENTATION: Record<MoversSnapshot["state"], {
  label: string;
  title: string;
  description: string;
  results: boolean;
}> = {
  live: { label: "Live", title: "Observed movers", description: "Current observed comparisons.", results: true },
  updating: { label: "Updating", title: "Movers are updating", description: "Showing last-known moves.", results: true },
  "last-known": { label: "Last known", title: "Last-known movers", description: "Live prices are unavailable.", results: true },
  collecting: { label: "Collecting history", title: "Collecting history", description: "Movers will appear once there’s enough history for this window.", results: false },
  rebuilding: {
    label: "Rebuilding price history",
    title: "Rebuilding price history",
    description: "Monitoring was interrupted. This window needs fresh observations before it can show movement.",
    results: false,
  },
  stale: { label: "Stale", title: "Movers unavailable", description: "Prices are out of date.", results: false },
  "upstream-error": { label: "Market feed unavailable", title: "Movers unavailable", description: "Live market data is unavailable.", results: false },
  unavailable: { label: "History unavailable", title: "Movers unavailable", description: "Market history is unavailable.", results: false },
  empty: { label: "No eligible markets", title: "No markets with live prices and history", description: "Check again when prices and history are available.", results: false },
};

export function moversStatePresentation(state: MoversSnapshot["state"]) {
  return MOVERS_STATE_PRESENTATION[state];
}
