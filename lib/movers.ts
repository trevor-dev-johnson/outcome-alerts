import type { Market } from "@/lib/types";
import { CURRENT_PRICE_MAX_AGE_MS, QUALIFIED_BOOK_MAX_AGE_MS } from "@/lib/freshness";

export const MOVER_WINDOWS = ["5m", "1h", "24h"] as const;
export type MoverWindow = (typeof MOVER_WINDOWS)[number];

export const OBSERVATION_BUCKET_MS = 5 * 60_000;
export const OBSERVATION_RETENTION_MS = 48 * 60 * 60_000;
export const CURRENT_OBSERVATION_MAX_AGE_MS = CURRENT_PRICE_MAX_AGE_MS;
export const MAX_MOVER_MARKET_IDS = 300;
export const MAX_MOVER_TOTAL_MARKET_IDS = 900;

export const MOVER_WINDOW_RULES: Record<MoverWindow, {
  durationMs: number;
  toleranceMs: number;
  label: string;
}> = {
  "5m": { durationMs: 5 * 60_000, toleranceMs: 2.5 * 60_000, label: "5m" },
  "1h": { durationMs: 60 * 60_000, toleranceMs: 5 * 60_000, label: "1h" },
  "24h": { durationMs: 24 * 60 * 60_000, toleranceMs: 10 * 60_000, label: "24h" },
};

export type MarketProbabilityObservation = {
  market_id: string;
  market_identity_key: string;
  bucket_at: string;
  observed_at: string;
  ingested_at: string;
  continuity_started_at: string;
  yes_probability: number | string;
  guarded_hour_endpoint?: boolean;
};

export type Mover = {
  marketId: string;
  marketName: string;
  searchTerms?: string[];
  description?: string;
  category?: Market["category"];
  venue?: string;
  protocolNative?: boolean;
  volume24hUsd?: number | null;
  closesAt: string | null;
  currentProbability: number;
  historicalProbability: number;
  deltaPoints: number;
  direction: "up" | "down" | "flat";
  window: MoverWindow;
  currentObservedAt: string;
  historicalObservedAt: string;
  interruptedMonitoring?: true;
  marketIdentityKey?: string;
};

export function parseMoverWindow(value: string | string[] | undefined): MoverWindow {
  const candidate = Array.isArray(value) ? value[0] : value;
  return MOVER_WINDOWS.includes(candidate as MoverWindow) ? candidate as MoverWindow : "1h";
}

export function bucketStart(timestampMs: number) {
  return Math.floor(timestampMs / OBSERVATION_BUCKET_MS) * OBSERVATION_BUCKET_MS;
}

function finiteProbability(value: number | string | null | undefined) {
  if (value == null || (typeof value === "string" && value.trim() === "")) return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric >= 0 && numeric <= 1 ? numeric : null;
}

export function analyzeMovers({
  markets,
  observations,
  currentObservedAt,
  window,
  now = Date.now(),
  maxCurrentAgeMs = CURRENT_OBSERVATION_MAX_AGE_MS,
  allowGuardedHour = false,
}: {
  markets: Market[];
  observations: MarketProbabilityObservation[];
  currentObservedAt: string;
  window: MoverWindow;
  now?: number;
  maxCurrentAgeMs?: number;
  allowGuardedHour?: boolean;
}): { movers: Mover[]; continuityBlocked: number } {
  const currentAt = Date.parse(currentObservedAt);
  const currentAgeMs = now - currentAt;
  if (
    !Number.isFinite(currentAt) ||
    currentAgeMs < 0 ||
    currentAgeMs > maxCurrentAgeMs
  ) return { movers: [], continuityBlocked: 0 };

  const { durationMs, toleranceMs } = MOVER_WINDOW_RULES[window];
  const targetAt = currentAt - durationMs;
  const byMarket = new Map<string, MarketProbabilityObservation>();
  const duplicateIdentities = new Set<string>();
  for (const observation of observations) {
    if (byMarket.has(observation.market_identity_key)) {
      byMarket.delete(observation.market_identity_key);
      duplicateIdentities.add(observation.market_identity_key);
    } else if (!duplicateIdentities.has(observation.market_identity_key)) {
      byMarket.set(observation.market_identity_key, observation);
    }
  }

  const movers: Mover[] = [];
  let continuityBlocked = 0;
  for (const market of markets) {
    const currentProbability = finiteProbability(market.yesPrice);
    if (currentProbability == null || market.priceQuality === "unverified") continue;

    const closesAt = market.closesAt ? Date.parse(market.closesAt) : Number.NaN;
    if (Number.isFinite(closesAt) && closesAt <= currentAt) continue;

    if (!market.identityKey) continue;
    const historical = byMarket.get(market.identityKey);
    const continuityStartedAt = Date.parse(market.priceContinuityStartedAt ?? "");
    if (!historical || !Number.isFinite(continuityStartedAt) || continuityStartedAt > currentAt) continue;
    const historicalAt = Date.parse(historical.observed_at);
    const historicalIngestedAt = Date.parse(historical.ingested_at);
    const historicalContinuityStartedAt = Date.parse(historical.continuity_started_at);
    const historicalBucketAt = Date.parse(historical.bucket_at);
    const closestDistance = Math.abs(historicalAt - targetAt);
    if (
      historical.market_id !== market.id || historical.market_identity_key !== market.identityKey ||
      !new RegExp(`^hip4:${market.id}:[0-9a-f]{64}$`).test(market.identityKey) ||
      !Number.isFinite(historicalAt) || !Number.isFinite(historicalIngestedAt) ||
      !Number.isFinite(historicalContinuityStartedAt) || historicalBucketAt !== bucketStart(historicalAt) ||
      historicalAt < historicalContinuityStartedAt ||
      historicalAt > historicalIngestedAt || historicalIngestedAt - historicalAt > QUALIFIED_BOOK_MAX_AGE_MS ||
      historicalIngestedAt > currentAt ||
      historicalAt >= currentAt || closestDistance > toleranceMs
    ) continue;
    const historicalProbability = finiteProbability(historical.yes_probability);
    if (historicalProbability == null) continue;
    const interrupted = historicalContinuityStartedAt !== continuityStartedAt;
    if (interrupted) {
      if (historicalAt >= continuityStartedAt) continue;
      const guardedHour = window === "1h" && allowGuardedHour &&
        historical.guarded_hour_endpoint === true && currentAt - continuityStartedAt >= 60_000;
      if (window !== "24h" && !guardedHour) {
        if (market.priceQuality === "qualified") continuityBlocked += 1;
        continue;
      }
      const liveAt = Date.parse(market.priceObservedAt ?? "");
      if (market.priceQuality !== "qualified" || !Number.isFinite(liveAt) ||
        liveAt < currentAt || liveAt > now || now - liveAt > maxCurrentAgeMs) continue;
    }
    const deltaPoints = Math.round((currentProbability - historicalProbability) * 100_000_000) / 1_000_000;
    movers.push({
      marketId: market.id,
      marketIdentityKey: market.identityKey,
      marketName: market.name,
      ...(market.searchTerms?.length ? { searchTerms: [...market.searchTerms] } : {}),
      ...(market.description ? { description: market.description } : {}),
      category: market.category,
      venue: market.venue,
      ...(market.protocolNative === true ? { protocolNative: true } : {}),
      volume24hUsd: typeof market.volume24hUsd === "number" && Number.isFinite(market.volume24hUsd) && market.volume24hUsd >= 0
        ? market.volume24hUsd
        : null,
      closesAt: market.closesAt ?? null,
      currentProbability,
      historicalProbability,
      deltaPoints,
      direction: deltaPoints > 0 ? "up" : deltaPoints < 0 ? "down" : "flat",
      window,
      currentObservedAt,
      historicalObservedAt: historical.observed_at,
      ...(window === "1h" && interrupted ? { interruptedMonitoring: true as const } : {}),
    });
  }

  movers.sort((a, b) =>
    Math.abs(b.deltaPoints) - Math.abs(a.deltaPoints) ||
    a.marketName.localeCompare(b.marketName),
  );
  return { movers, continuityBlocked };
}

export function calculateMovers(input: Parameters<typeof analyzeMovers>[0]): Mover[] {
  return analyzeMovers(input).movers;
}
