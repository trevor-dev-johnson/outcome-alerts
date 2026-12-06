export const QUALIFIED_BOOK_MAX_AGE_MS = 15_000;
export const CURRENT_PRICE_MAX_AGE_MS = 60_000;
export const LAST_KNOWN_MOVEMENT_MAX_AGE_MS = 10 * 60_000;

export type Freshness = "current" | "expired" | "future" | "invalid";

export function classifyFreshness(
  value: string | number | Date,
  now: number,
  maxAgeMs: number,
): Freshness {
  const observedAt = value instanceof Date
    ? value.valueOf()
    : typeof value === "number"
      ? value
      : Date.parse(value);
  if (!Number.isFinite(observedAt)) return "invalid";
  const ageMs = now - observedAt;
  if (ageMs < 0) return "future";
  return ageMs <= maxAgeMs ? "current" : "expired";
}

export function oldestTimestamp(values: Iterable<string>) {
  let oldest = Number.POSITIVE_INFINITY;
  for (const value of values) {
    const timestamp = Date.parse(value);
    if (!Number.isFinite(timestamp)) return null;
    oldest = Math.min(oldest, timestamp);
  }
  return Number.isFinite(oldest) ? new Date(oldest).toISOString() : null;
}
