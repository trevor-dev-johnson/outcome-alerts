import { createPublicClient } from "@/lib/supabase/public";
import { rpcWithTimeout } from "@/lib/supabase/rpc";
import type { MarketSparklineSeries } from "@/lib/market-sparklines";

const HISTORY_WINDOW_MS = 24 * 60 * 60_000;
const MAX_HISTORY_SAMPLES = HISTORY_WINDOW_MS / (5 * 60_000) + 1;

type HistoryRow = {
  market_id: unknown;
  market_identity_key: unknown;
  observed_at: unknown;
  yes_probability: number | string;
};

export async function getMarketHistorySeries(
  marketId: string,
  marketIdentityKey: string,
  currentObservedAt: string,
): Promise<MarketSparklineSeries | undefined> {
  const endAt = Date.parse(currentObservedAt);
  if (!marketId || marketId.length > 120 || !new RegExp(`^hip4:${marketId}:[0-9a-f]{64}$`).test(marketIdentityKey) || !Number.isFinite(endAt)) return undefined;
  const startAt = endAt - HISTORY_WINDOW_MS;
  try {
    const { data, error } = await rpcWithTimeout<HistoryRow[]>(
      createPublicClient(),
      "read_identity_market_probability_series",
      {
        p_market_ids: [marketIdentityKey],
        p_start_at: new Date(startAt).toISOString(),
        p_end_at: new Date(endAt).toISOString(),
      },
    );
    if (error) return undefined;
    const rows = data ?? [];
    if (rows.length < 2 || rows.length > MAX_HISTORY_SAMPLES) return undefined;
    let previous = Number.NEGATIVE_INFINITY;
    const series: Array<readonly [number, number]> = [];
    for (const row of rows) {
      const observedAt = Date.parse(String(row.observed_at ?? ""));
      const probability = Number(row.yes_probability);
      if (
        String(row.market_id ?? "") !== marketId ||
        String(row.market_identity_key ?? "") !== marketIdentityKey ||
        !Number.isFinite(observedAt) || observedAt < startAt || observedAt > endAt || observedAt <= previous ||
        !Number.isFinite(probability) || probability < 0 || probability > 1
      ) return undefined;
      series.push([observedAt, probability]);
      previous = observedAt;
    }
    return series;
  } catch {
    return undefined;
  }
}
