import { createPublicClient } from "@/lib/supabase/public";
import { rpcWithTimeout } from "@/lib/supabase/rpc";
import type { MarketSparklineSeries } from "@/lib/market-sparklines";
import { OBSERVATION_BUCKET_MS, bucketStart } from "@/lib/movers";
import { QUALIFIED_BOOK_MAX_AGE_MS } from "@/lib/freshness";

const HISTORY_WINDOW_MS = 24 * 60 * 60_000;
const MAX_HISTORY_SAMPLES = HISTORY_WINDOW_MS / (5 * 60_000) + 1;

type HistoryRow = {
  market_id: unknown;
  market_identity_key: unknown;
  bucket_at: unknown;
  observed_at: unknown;
  ingested_at: unknown;
  continuity_started_at: unknown;
  yes_probability: number | string;
};

export async function getMarketHistorySeries(
  marketId: string,
  marketIdentityKey: string,
  currentObservedAt: string,
  currentContinuityStartedAt: string,
): Promise<MarketSparklineSeries | undefined> {
  const endAt = Date.parse(currentObservedAt);
  const expectedContinuityStartedAt = Date.parse(currentContinuityStartedAt);
  if (!marketId || marketId.length > 120 || !new RegExp(`^hip4:${marketId}:[0-9a-f]{64}$`).test(marketIdentityKey)
    || !Number.isFinite(endAt) || !Number.isFinite(expectedContinuityStartedAt)
    || expectedContinuityStartedAt > endAt) return undefined;
  const startAt = endAt - HISTORY_WINDOW_MS;
  try {
    const { data, error } = await rpcWithTimeout<HistoryRow[]>(
      createPublicClient(),
      "read_history_integrity_probability_series",
      {
        p_market_ids: [marketIdentityKey],
        p_start_at: new Date(startAt).toISOString(),
        p_end_at: new Date(endAt).toISOString(),
        p_continuity_started_at: new Date(expectedContinuityStartedAt).toISOString(),
      },
    );
    if (error) return undefined;
    const rows = data ?? [];
    if (rows.length < 2 || rows.length > MAX_HISTORY_SAMPLES) return undefined;
    let previous = Number.NEGATIVE_INFINITY;
    let previousBucket = Number.NEGATIVE_INFINITY;
    let continuityStartedAt: number | null = null;
    const series: Array<readonly [number, number]> = [];
    for (const row of rows) {
      const observedAt = Date.parse(String(row.observed_at ?? ""));
      const bucketAt = Date.parse(String(row.bucket_at ?? ""));
      const ingestedAt = Date.parse(String(row.ingested_at ?? ""));
      const rowContinuityStartedAt = Date.parse(String(row.continuity_started_at ?? ""));
      const probability = Number(row.yes_probability);
      if (
        String(row.market_id ?? "") !== marketId ||
        String(row.market_identity_key ?? "") !== marketIdentityKey ||
        !Number.isFinite(observedAt) || !Number.isFinite(bucketAt) || !Number.isFinite(ingestedAt) ||
        !Number.isFinite(rowContinuityStartedAt) || bucketAt !== bucketStart(observedAt) ||
        observedAt < startAt || observedAt > endAt || observedAt <= previous || observedAt > ingestedAt ||
        ingestedAt - observedAt > QUALIFIED_BOOK_MAX_AGE_MS || ingestedAt > endAt ||
        rowContinuityStartedAt !== expectedContinuityStartedAt || rowContinuityStartedAt > observedAt ||
        (continuityStartedAt !== null && rowContinuityStartedAt !== continuityStartedAt) ||
        (previousBucket !== Number.NEGATIVE_INFINITY && bucketAt - previousBucket !== OBSERVATION_BUCKET_MS) ||
        !Number.isFinite(probability) || probability < 0 || probability > 1
      ) return undefined;
      continuityStartedAt ??= rowContinuityStartedAt;
      series.push([observedAt, probability]);
      previous = observedAt;
      previousBucket = bucketAt;
    }
    return series;
  } catch {
    return undefined;
  }
}
