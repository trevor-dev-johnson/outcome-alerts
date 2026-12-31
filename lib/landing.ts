import type { MoversSnapshot } from "@/lib/movers-data";
import type { Market, MarketSnapshot } from "@/lib/types";

export const LANDING_DATA_TIMEOUT_MS = 1_500;

export async function settleForPresentation<T>(
  value: Promise<T>,
  timeoutMs = LANDING_DATA_TIMEOUT_MS,
): Promise<T | null> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      value,
      new Promise<null>((resolve) => {
        timeout = setTimeout(() => resolve(null), timeoutMs);
      }),
    ]);
  } catch {
    return null;
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

export function isIntelligibleLandingMarket(market: Market) {
  const name = market.name.trim();
  if (market.yesPrice == null || name.length < 8) return false;
  if (/^outcome market\s*#?\d*$/i.test(name) || /^the match\??$/i.test(name)) return false;
  return true;
}

export function selectLandingMarkets(snapshot: MarketSnapshot | null, limit = 5) {
  if (!snapshot || snapshot.source === "preview") return [];
  return snapshot.markets.filter(isIntelligibleLandingMarket).slice(0, limit);
}

export function landingMarketContext(market: Market) {
  const extra = market.searchTerms?.find((term) => term.trim() && !market.name.toLowerCase().includes(term.toLowerCase()));
  return [market.category ?? "HIP-4", extra].filter(Boolean).join(" · ");
}

export function formatObservedAt(value: string | null | undefined) {
  if (!value) return null;
  const date = new Date(value);
  if (!Number.isFinite(date.valueOf())) return null;
  return new Intl.DateTimeFormat("en-US", {
    month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
    timeZone: "UTC", timeZoneName: "short",
  }).format(date);
}

export const MOVER_STATE_LABELS: Record<MoversSnapshot["state"], string> = {
  live: "Live",
  updating: "Updating",
  "last-known": "Last known",
  collecting: "Collecting 24h history",
  rebuilding: "Rebuilding price history",
  stale: "Prices out of date",
  "upstream-error": "Market feed unavailable",
  unavailable: "History unavailable",
  empty: "No markets with price history",
};

export function canPresentMovers(snapshot: MoversSnapshot | null) {
  return Boolean(snapshot && ["live", "updating", "last-known"].includes(snapshot.state) && snapshot.movers.length);
}

export function formatDeltaPoints(value: number) {
  return `${value > 0 ? "+" : ""}${value.toFixed(1)} pp`;
}
