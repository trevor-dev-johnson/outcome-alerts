import { hasSupabaseEnv } from "@/lib/env";
import { getMarketsForMovers } from "@/lib/hyperliquid/client";
import { LAST_KNOWN_MOVEMENT_MAX_AGE_MS } from "@/lib/freshness";
import {
  CURRENT_OBSERVATION_MAX_AGE_MS,
  MAX_MOVER_MARKET_IDS,
  MAX_MOVER_TOTAL_MARKET_IDS,
  MOVER_WINDOW_RULES,
  analyzeMovers,
  calculateMovers,
  type MarketProbabilityObservation,
  type Mover,
  type MoverWindow,
} from "@/lib/movers";
import { createPublicClient } from "@/lib/supabase/public";
import { rpcWithTimeout } from "@/lib/supabase/rpc";
import type { MarketSparkline24hByMarket } from "@/lib/market-sparklines";
import type { Market, MarketCategory } from "@/lib/types";

export const MOVERS_HISTORY_MAX_CONCURRENCY = 2;
export const MOVERS_LAST_KNOWN_MAX_AGE_MS = LAST_KNOWN_MOVEMENT_MAX_AGE_MS;

export type MoversSnapshot = {
  state: "live" | "updating" | "last-known" | "collecting" | "rebuilding" | "stale" | "upstream-error" | "unavailable" | "empty";
  movers: Mover[];
  window: MoverWindow;
  fetchedAt: string | null;
  eligibleMarketCount: number;
  insufficientHistoryCount: number;
  sparkline24hByMarket?: MarketSparkline24hByMarket;
};

function getEligibleMarkets(
  snapshot: Awaited<ReturnType<typeof getMarketsForMovers>>,
  currentAt: number,
) {
  const eligible = snapshot.markets.filter((market) => {
    if (!market.identityKey || !market.priceContinuityStartedAt || market.yesPrice == null) return false;
    const probability = Number(market.yesPrice);
    const closesAt = market.closesAt ? Date.parse(market.closesAt) : Number.NaN;
    return Number.isFinite(probability) && probability >= 0 && probability <= 1 &&
      (!Number.isFinite(closesAt) || closesAt > currentAt);
  });

  const byId = new Map(eligible.map((market) => [market.id, market]));
  return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
}

function splitIntoBatches<T>(values: T[], batchSize: number) {
  const batches: T[][] = [];
  for (let index = 0; index < values.length; index += batchSize) {
    batches.push(values.slice(index, index + batchSize));
  }
  return batches;
}

async function mapWithConcurrency<T, R>(
  values: T[],
  concurrency: number,
  mapper: (value: T, index: number) => Promise<R>,
) {
  const results = new Array<R>(values.length);
  let nextIndex = 0;

  async function worker() {
    while (nextIndex < values.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await mapper(values[index], index);
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(concurrency, values.length) }, () => worker()),
  );
  return results;
}

async function loadPublicHistory(
  window: MoverWindow,
  eligibleMarkets: ReturnType<typeof getEligibleMarkets>,
  currentAt: number,
): Promise<MarketProbabilityObservation[]> {
  if (eligibleMarkets.length === 0) return [];
  if (eligibleMarkets.length > MAX_MOVER_TOTAL_MARKET_IDS) {
    throw new Error("HIP-4 market universe exceeds the bounded Movers total");
  }

  const { durationMs, toleranceMs } = MOVER_WINDOW_RULES[window];
  const supabase = createPublicClient();
  const marketBatches = splitIntoBatches(eligibleMarkets, MAX_MOVER_MARKET_IDS);
  const targetAt = new Date(currentAt - durationMs).toISOString();
  const toleranceSeconds = Math.round(toleranceMs / 1_000);
  const batchRows = await mapWithConcurrency(
    marketBatches,
    MOVERS_HISTORY_MAX_CONCURRENCY,
    async (markets, batchIndex) => {
      const marketIds = markets.map((market) => market.identityKey!);
      const guardedHour = window === "1h";
      const { data, error } = await rpcWithTimeout<Array<{
        market_id: unknown;
        market_identity_key: unknown;
        bucket_at: unknown;
        observed_at: unknown;
        ingested_at: unknown;
        continuity_started_at: unknown;
        yes_probability: number | string;
        comparison_kind?: unknown;
      }>>(supabase, guardedHour ? "read_guarded_hour_mover_baselines" : "closest_history_integrity_observations", {
        p_market_ids: marketIds,
        p_target_at: targetAt,
        p_tolerance_seconds: toleranceSeconds,
        ...(guardedHour ? { p_continuity_started_at: markets.map((market) => market.priceContinuityStartedAt) } : {}),
      });

      if (error) {
        console.error("movers_history_read_failed", {
          code: error.code,
          batchIndex,
          batchSize: marketIds.length,
        });
        throw new Error("Public Movers history is unavailable");
      }

      const rows = data ?? [];
      return rows.map((row) => ({
        market_id: String(row.market_id),
        market_identity_key: String(row.market_identity_key),
        bucket_at: String(row.bucket_at),
        observed_at: String(row.observed_at),
        ingested_at: String(row.ingested_at),
        continuity_started_at: String(row.continuity_started_at),
        yes_probability: row.yes_probability,
        ...(guardedHour && row.comparison_kind === "guarded" ? { guarded_hour_endpoint: true } : {}),
      }));
    },
  );
  return batchRows.flat();
}

class MoversLoadError extends Error {
  constructor(readonly snapshot: MoversSnapshot) {
    super(`Movers data unavailable: ${snapshot.state}`);
  }
}

const MARKET_CATEGORIES = new Set<MarketCategory>([
  "Sports",
  "Crypto",
  "Economics",
  "Business",
  "Other",
]);

type DurableMoverRow = {
  snapshot_observed_at: unknown;
  snapshot_market_count: number | string;
  market_id: unknown;
  market_identity_key: unknown;
  market_name: unknown;
  category: unknown;
  venue: unknown;
  protocol_native: unknown;
  closes_at: unknown;
  yes_probability: number | string;
  no_probability: number | string;
  continuity_started_at: unknown;
  historical_bucket_at: unknown;
  historical_observed_at: unknown;
  historical_ingested_at: unknown;
  historical_continuity_started_at: unknown;
  historical_yes_probability: number | string | null;
  comparison_kind?: unknown;
};

function finiteProbability(value: number | string | null) {
  if (value == null) return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric >= 0 && numeric <= 1 ? numeric : null;
}

function optionalCategory(value: unknown): MarketCategory | undefined {
  return typeof value === "string" && MARKET_CATEGORIES.has(value as MarketCategory)
    ? value as MarketCategory
    : undefined;
}

async function loadDurableMoversFallback(
  window: MoverWindow,
  now: number,
): Promise<MoversSnapshot | null> {
  if (!hasSupabaseEnv()) return null;

  const supabase = createPublicClient();
  let response: Awaited<ReturnType<typeof rpcWithTimeout<DurableMoverRow[]>>>;
  try {
    response = await rpcWithTimeout<DurableMoverRow[]>(supabase, window === "1h"
      ? "read_guarded_hour_movers_fallback" : "read_history_integrity_movers_fallback", {
      ...(window === "1h" ? {} : { p_window: window }),
      p_max_age_seconds: MOVERS_LAST_KNOWN_MAX_AGE_MS / 1_000,
    });
  } catch (error) {
    console.error("movers_fallback_read_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
  const { data, error } = response;
  if (error) {
    console.error("movers_fallback_read_failed", { code: error.code });
    return null;
  }

  const rows = (data ?? []) as DurableMoverRow[];
  if (rows.length === 0) return null;

  const fetchedAt = String(rows[0].snapshot_observed_at ?? "");
  const observedAt = Date.parse(fetchedAt);
  const ageMs = now - observedAt;
  const expectedCount = Number(rows[0].snapshot_market_count);
  if (
    !Number.isFinite(observedAt) ||
    ageMs < 0 ||
    ageMs > MOVERS_LAST_KNOWN_MAX_AGE_MS ||
    !Number.isInteger(expectedCount) ||
    expectedCount < 1 ||
    expectedCount > MAX_MOVER_TOTAL_MARKET_IDS ||
    rows.length !== expectedCount ||
    rows.some((row) => String(row.snapshot_observed_at ?? "") !== fetchedAt)
  ) return null;

  const markets: Market[] = [];
  const observations: MarketProbabilityObservation[] = [];
  const marketIds = new Set<string>();
  for (const row of rows) {
    const marketId = String(row.market_id ?? "");
    const identityKey = String(row.market_identity_key ?? "");
    const marketName = typeof row.market_name === "string" ? row.market_name : "";
    const yesPrice = finiteProbability(row.yes_probability);
    const noPrice = finiteProbability(row.no_probability);
    const continuityStartedAt = String(row.continuity_started_at ?? "");
    const continuityStartedAtMs = Date.parse(continuityStartedAt);
    const closesAt = row.closes_at == null ? null : String(row.closes_at);
    const closesAtMs = closesAt ? Date.parse(closesAt) : Number.NaN;
    if (
      marketId.length < 1 ||
      !new RegExp(`^hip4:${marketId}:[0-9a-f]{64}$`).test(identityKey) ||
      marketId.length > 120 ||
      marketIds.has(marketId) ||
      marketName.length < 1 ||
      marketName.length > 500 ||
      yesPrice == null ||
      noPrice == null ||
      (window !== "5m" && Math.abs(yesPrice + noPrice - 1) > 0.000001) ||
      !Number.isFinite(continuityStartedAtMs) || continuityStartedAtMs > observedAt ||
      (closesAt != null && !Number.isFinite(closesAtMs)) ||
      (Number.isFinite(closesAtMs) && closesAtMs <= observedAt)
    ) return null;
    marketIds.add(marketId);

    markets.push({
      id: marketId,
      identityKey,
      name: marketName,
      category: optionalCategory(row.category),
      venue: typeof row.venue === "string" && row.venue.length > 0 ? row.venue : undefined,
      protocolNative: row.protocol_native === true,
      yesCoin: "",
      noCoin: "",
      yesPrice,
      noPrice,
      ...(window !== "5m" ? { priceQuality: "qualified" as const, priceObservedAt: fetchedAt } : {}),
      priceContinuityStartedAt: continuityStartedAt,
      closesAt,
    });

    if (
      row.historical_bucket_at != null &&
      row.historical_observed_at != null &&
      row.historical_ingested_at != null &&
      row.historical_continuity_started_at != null &&
      row.historical_yes_probability != null
    ) {
      observations.push({
        market_id: marketId,
        market_identity_key: identityKey,
        bucket_at: String(row.historical_bucket_at),
        observed_at: String(row.historical_observed_at),
        ingested_at: String(row.historical_ingested_at),
        continuity_started_at: String(row.historical_continuity_started_at),
        yes_probability: row.historical_yes_probability,
        ...(window === "1h" && row.comparison_kind === "guarded" ? { guarded_hour_endpoint: true } : {}),
      });
    }
  }

  const movers = calculateMovers({
    markets,
    observations,
    currentObservedAt: fetchedAt,
    window,
    now,
    maxCurrentAgeMs: MOVERS_LAST_KNOWN_MAX_AGE_MS,
    allowGuardedHour: window === "1h",
  });
  if (window !== "24h" && movers.length === 0) return null;
  return {
    state: movers.length > 0 ? "last-known" : "collecting",
    movers,
    window,
    fetchedAt,
    eligibleMarketCount: markets.length,
    insufficientHistoryCount: Math.max(0, markets.length - movers.length),
    sparkline24hByMarket: {},
  };
}

async function calculateMoversSnapshot(
  window: MoverWindow,
  now: number,
  suppliedMarketSnapshot?: Awaited<ReturnType<typeof getMarketsForMovers>>,
): Promise<MoversSnapshot> {
  const marketSnapshot = suppliedMarketSnapshot ?? await getMarketsForMovers();
  const empty: Omit<MoversSnapshot, "state"> = {
    movers: [],
    window,
    fetchedAt: marketSnapshot.fetchedAt,
    eligibleMarketCount: 0,
    insufficientHistoryCount: 0,
    sparkline24hByMarket: {},
  };

  if (marketSnapshot.source === "preview") {
    throw new MoversLoadError({ ...empty, state: "upstream-error" });
  }
  if (marketSnapshot.source !== "live") {
    throw new MoversLoadError({ ...empty, state: "stale" });
  }
  if (!hasSupabaseEnv()) {
    throw new MoversLoadError({ ...empty, state: "unavailable" });
  }

  const currentAt = Date.parse(marketSnapshot.fetchedAt);
  const currentAgeMs = now - currentAt;
  if (
    !Number.isFinite(currentAt) ||
    currentAgeMs < 0 ||
    currentAgeMs > CURRENT_OBSERVATION_MAX_AGE_MS
  ) {
    throw new MoversLoadError({ ...empty, state: "stale" });
  }

  const eligibleMarkets = getEligibleMarkets(marketSnapshot, currentAt);
  if (eligibleMarkets.length === 0) return { ...empty, state: "empty" };
  if (eligibleMarkets.length > MAX_MOVER_TOTAL_MARKET_IDS) {
    console.error("movers_market_limit_exceeded", { marketCount: eligibleMarkets.length });
    throw new MoversLoadError({
      ...empty,
      state: "unavailable",
      eligibleMarketCount: eligibleMarkets.length,
      insufficientHistoryCount: eligibleMarkets.length,
    });
  }
  let observations: MarketProbabilityObservation[];
  try {
    observations = await loadPublicHistory(window, eligibleMarkets, currentAt);
  } catch {
    throw new MoversLoadError({
      ...empty,
      state: "unavailable",
      eligibleMarketCount: eligibleMarkets.length,
      insufficientHistoryCount: eligibleMarkets.length,
    });
  }

  const { movers, continuityBlocked } = analyzeMovers({
    markets: eligibleMarkets,
    observations,
    currentObservedAt: marketSnapshot.fetchedAt,
    window,
    now,
    allowGuardedHour: window === "1h",
  });
  const waitingState = continuityBlocked > 0 ? "rebuilding" : "collecting";
  return {
    state: movers.length > 0 ? "live" : waitingState,
    movers,
    window,
    fetchedAt: marketSnapshot.fetchedAt,
    eligibleMarketCount: eligibleMarkets.length,
    insufficientHistoryCount: Math.max(0, eligibleMarkets.length - movers.length),
    sparkline24hByMarket: {},
  };
}

const moversInFlight = new Map<MoverWindow, Promise<MoversSnapshot>>();

function loadMoversCoalesced(window: MoverWindow, now: number) {
  const existing = moversInFlight.get(window);
  if (existing) return existing;
  const request = calculateMoversSnapshot(window, now)
    .finally(() => moversInFlight.delete(window));
  moversInFlight.set(window, request);
  return request;
}

export async function getMoversSnapshot(
  window: MoverWindow,
  now = Date.now(),
  marketSnapshot?: Awaited<ReturnType<typeof getMarketsForMovers>>,
): Promise<MoversSnapshot> {
  try {
    return marketSnapshot
      ? await calculateMoversSnapshot(window, now, marketSnapshot)
      : await loadMoversCoalesced(window, now);
  } catch (error) {
    const fallback = await loadDurableMoversFallback(window, now);
    if (fallback) return fallback;
    if (error instanceof MoversLoadError) return error.snapshot;
    console.error("movers_snapshot_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    return {
      state: "unavailable",
      movers: [],
      window,
      fetchedAt: null,
      eligibleMarketCount: 0,
      insufficientHistoryCount: 0,
      sparkline24hByMarket: {},
    };
  }
}
