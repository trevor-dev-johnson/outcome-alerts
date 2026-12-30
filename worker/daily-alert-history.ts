import type { SupabaseClient } from "@supabase/supabase-js";
import { MAX_MOVER_TOTAL_MARKET_IDS, MOVER_WINDOW_RULES, type MarketProbabilityObservation } from "@/lib/movers";

const REFRESH_MS = 5 * 60_000;
const COVERAGE_MS = REFRESH_MS + 60_000;
const MIN_RETRY_MS = 30_000;
// Keep PostgREST URLs and result sets below their normal request limits.
const BATCH_SIZE = 75;
const CANONICAL_KEY = /^hip4:[0-9]+:[0-9a-f]{64}$/;

type DailyHistoryReader = (
  keys: string[], from: string, through: string,
) => Promise<MarketProbabilityObservation[]>;

export function createDailyAlertHistoryReader(client: SupabaseClient): DailyHistoryReader {
  return async (keys, from, through) => {
    const { data, error } = await client.from("market_probability_observations")
      .select("market_id,market_identity_key,bucket_at,observed_at,ingested_at,continuity_started_at,yes_probability")
      .in("market_identity_key", keys)
      .eq("quality_status", "qualified")
      .not("ingested_at", "is", null)
      .not("continuity_started_at", "is", null)
      .gte("observed_at", from)
      .lte("observed_at", through)
      .abortSignal(AbortSignal.timeout(2_500));
    if (error || !data) throw new Error("daily_alert_history_read_failed");
    return data;
  };
}

export class DailyAlertHistory {
  private byIdentity = new Map<string, MarketProbabilityObservation[]>();
  private inFlight: Promise<void> | null = null;
  private loadedAt = Number.NEGATIVE_INFINITY;
  private nextAttemptAt = 0;

  constructor(private readonly read: DailyHistoryReader) {}

  warm(identities: Iterable<string>, now: number): Promise<void> | undefined {
    const keys = [...new Set(identities)].filter(key => CANONICAL_KEY.test(key));
    if (!keys.length || keys.length > MAX_MOVER_TOTAL_MARKET_IDS || now < this.nextAttemptAt) return;
    if (this.inFlight) return this.inFlight;
    if (now >= this.loadedAt && now - this.loadedAt < REFRESH_MS && keys.every(key => this.byIdentity.has(key))) return;

    this.nextAttemptAt = now + MIN_RETRY_MS;
    this.inFlight = this.load(keys, now).catch(() => {
      console.warn("daily_alert_history_unavailable");
    }).finally(() => { this.inFlight = null; });
    return this.inFlight;
  }

  rows(identity: string, at: number): readonly MarketProbabilityObservation[] {
    return at >= this.loadedAt && at - this.loadedAt <= COVERAGE_MS
      ? this.byIdentity.get(identity) ?? []
      : [];
  }

  private async load(keys: string[], now: number) {
    const { durationMs, toleranceMs } = MOVER_WINDOW_RULES["24h"];
    const from = new Date(now - durationMs - toleranceMs).toISOString();
    const through = new Date(now + COVERAGE_MS - durationMs + toleranceMs).toISOString();
    const byIdentity = new Map(keys.map(key => [key, [] as MarketProbabilityObservation[]]));
    for (let start = 0; start < keys.length; start += BATCH_SIZE) {
      const rows = await this.read(keys.slice(start, start + BATCH_SIZE), from, through);
      for (const row of rows) byIdentity.get(row.market_identity_key)?.push(row);
    }
    this.byIdentity = byIdentity;
    this.loadedAt = now;
    console.info("daily_alert_history_warmed", {
      watched: keys.length,
      withHistory: [...byIdentity.values()].filter(rows => rows.length > 0).length,
    });
  }
}
