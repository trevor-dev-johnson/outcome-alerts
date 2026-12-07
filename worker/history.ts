import type { SupabaseClient } from "@supabase/supabase-js";
import {
  OBSERVATION_RETENTION_MS,
  bucketStart,
} from "@/lib/movers";
import type { Market } from "@/lib/types";
import { QUALIFIED_BOOK_MAX_AGE_MS } from "@/lib/freshness";
import { defaultSupabaseRetryOptions, type RetryOptions, withRetry } from "./retry";

const CLEANUP_INTERVAL_MS = 60 * 60_000;

export type MarketHistoryRow = {
  market_id: string;
  market_identity_key: string;
  bucket_at: string;
  observed_at: string;
  yes_probability: number;
  quality_status: "qualified";
  provenance: Exclude<Market["priceProvenance"], "legacy-unverified" | undefined>;
  yes_best_bid: number | null;
  yes_best_ask: number | null;
  no_best_bid: number | null;
  no_best_ask: number | null;
  max_spread: number;
};

export type CurrentMarketSnapshotRow = {
  market_id: string;
  market_identity_key: string;
  market_name: string;
  yes_coin: string;
  no_coin: string;
  category: string | null;
  venue: string | null;
  protocol_native: boolean;
  closes_at: string | null;
  yes_probability: number;
  no_probability: number;
  price_observed_at: string;
  quality_status: "qualified";
  provenance: Exclude<Market["priceProvenance"], "legacy-unverified" | undefined>;
  yes_best_bid: number | null;
  yes_best_ask: number | null;
  no_best_bid: number | null;
  no_best_ask: number | null;
  max_spread: number;
};

export interface MarketHistoryStore {
  insertBucket(rows: MarketHistoryRow[]): Promise<void>;
  publishCurrentSnapshot(observedAt: string, rows: CurrentMarketSnapshotRow[]): Promise<void>;
  deleteBefore(cutoff: string): Promise<void>;
}

export function createSupabaseMarketHistoryStore(supabase: SupabaseClient): MarketHistoryStore {
  return {
    async insertBucket(rows) {
      const { error } = await supabase
        .from("market_probability_observations")
        .upsert(rows, {
          onConflict: "market_identity_key,bucket_at",
          ignoreDuplicates: true,
        });
      if (error) throw error;
    },
    async publishCurrentSnapshot(observedAt, rows) {
      const { error } = await supabase.rpc("publish_market_current_snapshot_with_identity", {
        p_observed_at: observedAt,
        p_markets: rows,
      });
      if (error) throw error;
    },
    async deleteBefore(cutoff) {
      const { error } = await supabase
        .from("market_probability_observations")
        .delete()
        .lt("observed_at", cutoff);
      if (error) throw error;
    },
  };
}

type MarketHistoryRecorderOptions = {
  now?: () => number;
  retry?: Partial<RetryOptions>;
  retentionMs?: number;
  cleanupIntervalMs?: number;
};

export class MarketHistoryRecorder {
  private inFlight: Promise<{ inserted: number; cleaned: boolean }> | null = null;
  private lastCleanupAt = 0;
  private readonly now: () => number;
  private readonly retry: RetryOptions;
  private readonly retentionMs: number;
  private readonly cleanupIntervalMs: number;

  constructor(
    private readonly store: MarketHistoryStore,
    private readonly loadMarkets: () => Promise<Market[]>,
    options: MarketHistoryRecorderOptions = {},
  ) {
    this.now = options.now ?? Date.now;
    this.retry = { ...defaultSupabaseRetryOptions, ...options.retry };
    this.retentionMs = options.retentionMs ?? OBSERVATION_RETENTION_MS;
    this.cleanupIntervalMs = options.cleanupIntervalMs ?? CLEANUP_INTERVAL_MS;
  }

  record() {
    if (!this.inFlight) {
      this.inFlight = this.recordOnce().finally(() => {
        this.inFlight = null;
      });
    }
    return this.inFlight;
  }

  private async recordOnce() {
    const markets = await this.loadMarkets();
    const observedAtMs = this.now();
    const observedAt = new Date(observedAtMs).toISOString();
    const rows: MarketHistoryRow[] = [];
    const snapshotRows: CurrentMarketSnapshotRow[] = [];

    for (const market of markets) {
      if (
        market.priceQuality !== "qualified" ||
        !market.priceProvenance || market.priceProvenance === "legacy-unverified" ||
        !market.identityKey || !market.priceObservedAt || market.maxSpread == null ||
        market.yesPrice == null || market.noPrice == null
      ) continue;
      const probability = Number(market.yesPrice);
      const noProbability = Number(market.noPrice);
      const priceObservedAtMs = Date.parse(market.priceObservedAt);
      if (
        !Number.isFinite(probability) || probability < 0 || probability > 1 ||
        !Number.isFinite(noProbability) || noProbability < 0 || noProbability > 1 ||
        !Number.isFinite(priceObservedAtMs) || priceObservedAtMs > observedAtMs ||
        observedAtMs - priceObservedAtMs > QUALIFIED_BOOK_MAX_AGE_MS ||
        !Number.isFinite(market.maxSpread)
      ) continue;
      const closesAt = market.closesAt ? Date.parse(market.closesAt) : Number.NaN;
      if (Number.isFinite(closesAt) && closesAt <= observedAtMs) continue;
      rows.push({
        market_id: market.id,
        market_identity_key: market.identityKey,
        bucket_at: new Date(bucketStart(priceObservedAtMs)).toISOString(),
        observed_at: market.priceObservedAt,
        yes_probability: probability,
        quality_status: "qualified",
        provenance: market.priceProvenance,
        yes_best_bid: market.yesBestBid ?? null,
        yes_best_ask: market.yesBestAsk ?? null,
        no_best_bid: market.noBestBid ?? null,
        no_best_ask: market.noBestAsk ?? null,
        max_spread: market.maxSpread,
      });
      snapshotRows.push({
        market_id: market.id,
        market_identity_key: market.identityKey,
        market_name: market.name,
        yes_coin: market.yesCoin,
        no_coin: market.noCoin,
        category: market.category ?? null,
        venue: market.venue ?? null,
        protocol_native: market.protocolNative ?? false,
        closes_at: Number.isFinite(closesAt) ? new Date(closesAt).toISOString() : null,
        yes_probability: probability,
        no_probability: noProbability,
        price_observed_at: market.priceObservedAt,
        quality_status: "qualified",
        provenance: market.priceProvenance,
        yes_best_bid: market.yesBestBid ?? null,
        yes_best_ask: market.yesBestAsk ?? null,
        no_best_bid: market.noBestBid ?? null,
        no_best_ask: market.noBestAsk ?? null,
        max_spread: market.maxSpread,
      });
    }

    if (rows.length === 0) return { inserted: 0, cleaned: false };

    await withRetry(() => this.store.insertBucket(rows), this.retry);
    await withRetry(
      () => this.store.publishCurrentSnapshot(observedAt, snapshotRows),
      this.retry,
    );

    let cleaned = false;
    if (observedAtMs - this.lastCleanupAt >= this.cleanupIntervalMs) {
      const cutoff = new Date(observedAtMs - this.retentionMs).toISOString();
      await withRetry(() => this.store.deleteBefore(cutoff), this.retry);
      this.lastCleanupAt = observedAtMs;
      cleaned = true;
    }

    return { inserted: rows.length, cleaned };
  }
}
