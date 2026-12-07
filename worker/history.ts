import type { SupabaseClient } from "@supabase/supabase-js";
import {
  OBSERVATION_RETENTION_MS,
  bucketStart,
} from "@/lib/movers";
import type { Market } from "@/lib/types";
import { QUALIFIED_BOOK_MAX_AGE_MS } from "@/lib/freshness";
import { qualifyMarketPrice, type BookQuote } from "@/lib/price-quality";
import { defaultSupabaseRetryOptions, type RetryOptions, withRetry } from "./retry";

const CLEANUP_INTERVAL_MS = 60 * 60_000;

export type MarketHistoryRow = {
  market_id: string;
  market_identity_key: string;
  bucket_at: string;
  observed_at: string;
  ingested_at: string;
  continuity_started_at: string;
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
  continuity_started_at: string;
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
      const { error } = await supabase.rpc("publish_history_integrity_market_snapshot", {
        p_observed_at: observedAt,
        p_markets: rows,
      });
      if (error) throw error;
    },
    async deleteBefore(cutoff) {
      const { error } = await supabase
        .from("market_probability_observations")
        .delete()
        .eq("quality_status", "qualified")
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
    const ingestedAtMs = this.now();
    const ingestedAt = new Date(ingestedAtMs).toISOString();
    const rows: MarketHistoryRow[] = [];
    const snapshotRows: CurrentMarketSnapshotRow[] = [];
    const marketIds = new Set<string>();
    const identities = new Set<string>();
    const coins = new Set<string>();

    for (const market of markets) {
      if (
        market.priceQuality !== "qualified" ||
        !market.priceProvenance || market.priceProvenance === "legacy-unverified" ||
        !market.identityKey || !market.priceObservedAt || !market.priceContinuityStartedAt || market.maxSpread == null ||
        market.yesPrice == null || market.noPrice == null
      ) continue;
      const probability = Number(market.yesPrice);
      const noProbability = Number(market.noPrice);
      const priceObservedAtMs = Date.parse(market.priceObservedAt);
      const continuityStartedAtMs = Date.parse(market.priceContinuityStartedAt);
      const identityIsCanonical = new RegExp(`^hip4:${market.id}:[0-9a-f]{64}$`).test(market.identityKey);
      if (
        !identityIsCanonical || !market.id || !market.yesCoin || !market.noCoin || market.yesCoin === market.noCoin ||
        !Number.isFinite(probability) || probability < 0 || probability > 1 ||
        !Number.isFinite(noProbability) || noProbability < 0 || noProbability > 1 ||
        Math.abs(probability + noProbability - 1) > 0.000001 ||
        !Number.isFinite(priceObservedAtMs) || priceObservedAtMs > ingestedAtMs ||
        ingestedAtMs - priceObservedAtMs > QUALIFIED_BOOK_MAX_AGE_MS ||
        !Number.isFinite(continuityStartedAtMs) || continuityStartedAtMs > priceObservedAtMs ||
        !Number.isFinite(market.maxSpread)
      ) continue;
      if (marketIds.has(market.id) || identities.has(market.identityKey)
        || coins.has(market.yesCoin) || coins.has(market.noCoin)) {
        throw new Error("history_identity_collision");
      }
      const quotes = new Map<string, BookQuote>([
        [market.yesCoin, { coin: market.yesCoin, observedAt: priceObservedAtMs,
          bestBid: market.yesBestBid ?? null, bestAsk: market.yesBestAsk ?? null }],
        [market.noCoin, { coin: market.noCoin, observedAt: priceObservedAtMs,
          bestBid: market.noBestBid ?? null, bestAsk: market.noBestAsk ?? null }],
      ]);
      const requalified = qualifyMarketPrice(market, quotes, ingestedAtMs);
      if (requalified.quality !== "qualified" || requalified.provenance !== market.priceProvenance
        || Math.abs(requalified.yesProbability - probability) > 0.000001
        || Math.abs(requalified.noProbability - noProbability) > 0.000001
        || Math.abs(requalified.maxSpread - market.maxSpread) > 0.000001) continue;
      const closesAt = market.closesAt ? Date.parse(market.closesAt) : Number.NaN;
      if (Number.isFinite(closesAt) && closesAt <= ingestedAtMs) continue;
      marketIds.add(market.id);
      identities.add(market.identityKey);
      coins.add(market.yesCoin);
      coins.add(market.noCoin);
      rows.push({
        market_id: market.id,
        market_identity_key: market.identityKey,
        bucket_at: new Date(bucketStart(priceObservedAtMs)).toISOString(),
        observed_at: market.priceObservedAt,
        ingested_at: ingestedAt,
        continuity_started_at: market.priceContinuityStartedAt,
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
        continuity_started_at: market.priceContinuityStartedAt,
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
      () => this.store.publishCurrentSnapshot(ingestedAt, snapshotRows),
      this.retry,
    );

    let cleaned = false;
    if (ingestedAtMs - this.lastCleanupAt >= this.cleanupIntervalMs) {
      const cutoff = new Date(ingestedAtMs - this.retentionMs).toISOString();
      await withRetry(() => this.store.deleteBefore(cutoff), this.retry);
      this.lastCleanupAt = ingestedAtMs;
      cleaned = true;
    }

    return { inserted: rows.length, cleaned };
  }
}
