import { createPublicClient } from "@/lib/supabase/public";
import { rpcWithTimeout } from "@/lib/supabase/rpc";
import { OBSERVATION_BUCKET_MS, bucketStart } from "@/lib/movers";
import { QUALIFIED_BOOK_MAX_AGE_MS } from "@/lib/freshness";

const HISTORY_WINDOW_MS = 24 * 60 * 60_000;
const MAX_HISTORY_SAMPLES = HISTORY_WINDOW_MS / OBSERVATION_BUCKET_MS + 1;

export type MarketHistoryPoint = readonly [observedAt: number, probability: number];

export type MarketHistory = {
  startAt: number;
  endAt: number;
  segments: MarketHistoryPoint[][];
  partial: boolean;
  continuityInterrupted: boolean;
};

type HistoryRow = {
  market_id: unknown;
  market_identity_key: unknown;
  bucket_at: unknown;
  observed_at: unknown;
  ingested_at: unknown;
  continuity_started_at: unknown;
  yes_probability: unknown;
};

export function validateMarketHistory(
  rows: HistoryRow[],
  marketId: string,
  identity: string,
  endAt: number,
): MarketHistory | undefined {
  if (!Array.isArray(rows) || rows.length < 2 || rows.length > MAX_HISTORY_SAMPLES) return undefined;
  const startAt = endAt - HISTORY_WINDOW_MS;
  const segments: MarketHistoryPoint[][] = [];
  let previousBucket = Number.NEGATIVE_INFINITY;
  let previousContinuity: number | undefined;
  let missingBuckets = false;
  let continuityInterrupted = false;
  let firstObservedAt = endAt;
  let lastObservedAt = startAt;
  for (const row of rows) {
    const observedAt = Date.parse(String(row.observed_at ?? ""));
    const bucketAt = Date.parse(String(row.bucket_at ?? ""));
    const ingestedAt = Date.parse(String(row.ingested_at ?? ""));
    const continuity = Date.parse(String(row.continuity_started_at ?? ""));
    const rawProbability = row.yes_probability;
    const probability = typeof rawProbability === "number" ||
      (typeof rawProbability === "string" && rawProbability.trim() !== "")
      ? Number(rawProbability)
      : Number.NaN;
    if (
      row.market_id !== marketId || row.market_identity_key !== identity ||
      !Number.isFinite(observedAt) || !Number.isFinite(bucketAt) || !Number.isFinite(ingestedAt) ||
      !Number.isFinite(continuity) || bucketAt !== bucketStart(observedAt) || bucketAt <= previousBucket ||
      observedAt < startAt || observedAt > endAt || observedAt > ingestedAt ||
      ingestedAt - observedAt > QUALIFIED_BOOK_MAX_AGE_MS || ingestedAt > endAt ||
      continuity > observedAt || !Number.isFinite(probability) || probability < 0 || probability > 1
    ) return undefined;

    const gap = previousContinuity !== undefined && bucketAt - previousBucket !== OBSERVATION_BUCKET_MS;
    const interrupted = previousContinuity !== undefined && continuity !== previousContinuity;
    missingBuckets ||= gap;
    continuityInterrupted ||= interrupted;
    if (previousContinuity === undefined || gap || interrupted) segments.push([]);
    segments[segments.length - 1].push([observedAt, probability]);
    firstObservedAt = Math.min(firstObservedAt, observedAt);
    lastObservedAt = observedAt;
    previousBucket = bucketAt;
    previousContinuity = continuity;
  }
  return {
    startAt,
    endAt,
    segments,
    continuityInterrupted,
    partial: missingBuckets
      || firstObservedAt - startAt >= OBSERVATION_BUCKET_MS
      || endAt - lastObservedAt >= OBSERVATION_BUCKET_MS,
  };
}

export async function getMarketHistorySeries(
  marketId: string,
  marketIdentityKey: string,
  snapshotAt: string,
): Promise<MarketHistory | undefined> {
  const endAt = Date.parse(snapshotAt);
  if (!/^\d{1,120}$/.test(marketId) || !new RegExp(`^hip4:${marketId}:[0-9a-f]{64}$`).test(marketIdentityKey)
    || !Number.isFinite(endAt)) return undefined;
  try {
    const { data, error } = await rpcWithTimeout<HistoryRow[]>(
      createPublicClient(),
      "read_market_detail_probability_history",
      {
        p_market_identity_key: marketIdentityKey,
        p_start_at: new Date(endAt - HISTORY_WINDOW_MS).toISOString(),
        p_end_at: new Date(endAt).toISOString(),
      },
    );
    return error || !data ? undefined : validateMarketHistory(data, marketId, marketIdentityKey, endAt);
  } catch {
    return undefined;
  }
}
