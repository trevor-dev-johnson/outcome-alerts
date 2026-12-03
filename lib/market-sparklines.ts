import { unstable_cache } from "next/cache";
import { hasSupabaseEnv } from "@/lib/env";
import type { MarketMovement24hByMarket } from "@/lib/market-movements";
import { createPublicClient } from "@/lib/supabase/public";
import type { MarketSnapshot } from "@/lib/types";

export const SPARKLINE_SAMPLE_COUNT = 25;
export const SPARKLINE_MIN_SAMPLE_COUNT = 18;
export const SPARKLINE_TOLERANCE_MS = 10 * 60_000;
export const SPARKLINE_CACHE_SECONDS = 60;
export const SPARKLINE_BATCH_SIZE = 300;
export const SPARKLINE_MAX_BATCHES = 3;
export const SPARKLINE_MAX_CONCURRENCY = 2;

export type MarketSparklineSample = readonly [observedAtMs: number, yesProbability: number] | null;
export type MarketSparklineSeries = readonly MarketSparklineSample[];
export type MarketSparkline24hByMarket = Record<string, MarketSparklineSeries>;

type SparklineRpcRow = { market_id: unknown; samples: unknown };

function splitIntoBatches<T>(values: readonly T[], size: number) {
  const batches: T[][] = [];
  for (let index = 0; index < values.length; index += size) batches.push(values.slice(index, index + size));
  return batches;
}

async function mapWithConcurrency<T, R>(
  values: readonly T[],
  concurrency: number,
  mapper: (value: T, index: number) => Promise<R>,
) {
  const results = new Array<R>(values.length);
  let nextIndex = 0;
  async function worker() {
    while (nextIndex < values.length) {
      const index = nextIndex++;
      results[index] = await mapper(values[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, values.length) }, worker));
  return results;
}

function normalizeEndAt(value: string) {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return null;
  return new Date(Math.floor(parsed / 300_000) * 300_000).toISOString();
}

function hasTrustworthyMovement(
  movement: MarketMovement24hByMarket[string],
  snapshotAt: string,
) {
  const snapshotAtMs = Date.parse(snapshotAt);
  const currentAtMs = Date.parse(movement.currentObservedAt);
  const historicalAtMs = Date.parse(movement.historicalObservedAt);
  const expectedHistoricalAtMs = currentAtMs - 24 * 60 * 60_000;
  return Number.isFinite(movement.deltaPoints) &&
    ((movement.deltaPoints > 0 && movement.direction === "up") ||
      (movement.deltaPoints < 0 && movement.direction === "down") ||
      (movement.deltaPoints === 0 && movement.direction === "flat")) &&
    Number.isFinite(snapshotAtMs) && Number.isFinite(currentAtMs) && Number.isFinite(historicalAtMs) &&
    Math.abs(currentAtMs - snapshotAtMs) <= SPARKLINE_TOLERANCE_MS &&
    Math.abs(historicalAtMs - expectedHistoricalAtMs) <= SPARKLINE_TOLERANCE_MS;
}

export function validateMarketSparklineSeries(
  raw: unknown,
  endAt: string,
): MarketSparklineSeries | null {
  if (!Array.isArray(raw) || raw.length !== SPARKLINE_SAMPLE_COUNT) return null;
  const endAtMs = Date.parse(endAt);
  if (!Number.isFinite(endAtMs)) return null;

  const samples: MarketSparklineSample[] = [];
  let populated = 0;
  let consecutiveMissing = 0;
  let maxConsecutiveMissing = 0;
  let previousObservedAt = -Infinity;

  for (let index = 0; index < SPARKLINE_SAMPLE_COUNT; index += 1) {
    const item = raw[index];
    if (item == null) {
      samples.push(null);
      consecutiveMissing += 1;
      maxConsecutiveMissing = Math.max(maxConsecutiveMissing, consecutiveMissing);
      continue;
    }
    if (!Array.isArray(item) || item.length !== 2) return null;
    const offsetSeconds = Number(item[0]);
    const probability = Number(item[1]);
    const targetAtMs = endAtMs - 24 * 60 * 60_000 + index * 60 * 60_000;
    const observedAtMs = endAtMs - 24 * 60 * 60_000 + offsetSeconds * 1_000;
    if (!Number.isInteger(offsetSeconds) || !Number.isFinite(probability) ||
        probability < 0 || probability > 1 || observedAtMs <= previousObservedAt ||
        Math.abs(observedAtMs - targetAtMs) > SPARKLINE_TOLERANCE_MS) return null;
    samples.push([observedAtMs, probability]);
    previousObservedAt = observedAtMs;
    populated += 1;
    consecutiveMissing = 0;
  }

  if (samples[0] == null || samples.at(-1) == null ||
      populated < SPARKLINE_MIN_SAMPLE_COUNT || maxConsecutiveMissing > 2) return null;
  return samples;
}

async function readSparklineBatch(marketIds: string[], endAt: string): Promise<SparklineRpcRow[]> {
  const supabase = createPublicClient();
  const { data, error } = await supabase.rpc("read_market_probability_sparklines_24h", {
    p_market_ids: marketIds,
    p_end_at: endAt,
  });
  if (error) {
    console.error("market_sparkline_read_failed", { code: error.code, batchSize: marketIds.length });
    throw new Error("Public market sparkline history is unavailable");
  }
  return (data ?? []) as SparklineRpcRow[];
}

const readCachedSparklineBatch = unstable_cache(
  readSparklineBatch,
  ["public-market-sparklines-24h-v1"],
  { revalidate: SPARKLINE_CACHE_SECONDS, tags: ["market-sparklines-24h"] },
);

export async function getMarketSparklines24h(
  snapshot: MarketSnapshot,
  movementByMarket: MarketMovement24hByMarket,
): Promise<MarketSparkline24hByMarket> {
  if (!hasSupabaseEnv() || snapshot.source !== "live") return {};
  const endAt = normalizeEndAt(snapshot.fetchedAt);
  if (!endAt) return {};

  const currentIds = new Set(snapshot.markets.map((market) => market.id));
  const marketIds = Object.keys(movementByMarket)
    .filter((marketId) => currentIds.has(marketId) && hasTrustworthyMovement(
      movementByMarket[marketId],
      snapshot.fetchedAt,
    ))
    .sort((a, b) => a.localeCompare(b));
  if (marketIds.length === 0) return {};

  const batches = splitIntoBatches(marketIds, SPARKLINE_BATCH_SIZE);
  if (batches.length > SPARKLINE_MAX_BATCHES) return {};

  try {
    const batchRows = await mapWithConcurrency(
      batches,
      SPARKLINE_MAX_CONCURRENCY,
      (batch) => readCachedSparklineBatch(batch, endAt),
    );
    const requestedIds = new Set(marketIds);
    const result: MarketSparkline24hByMarket = {};
    const duplicateIds = new Set<string>();

    for (const row of batchRows.flat()) {
      const marketId = typeof row.market_id === "string" ? row.market_id : "";
      if (!requestedIds.has(marketId) || duplicateIds.has(marketId)) continue;
      if (Object.hasOwn(result, marketId)) {
        delete result[marketId];
        duplicateIds.add(marketId);
        continue;
      }
      const series = validateMarketSparklineSeries(row.samples, endAt);
      if (series) result[marketId] = series;
    }
    return result;
  } catch {
    return {};
  }
}
