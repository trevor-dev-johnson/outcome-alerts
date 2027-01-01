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
  yes_probability: number | null;
  no_probability: number | null;
  price_observed_at: string | null;
  continuity_started_at: string | null;
  quality_status: "qualified" | "unavailable";
  provenance: Market["priceProvenance"];
  yes_best_bid: number | null;
  yes_best_ask: number | null;
  no_best_bid: number | null;
  no_best_ask: number | null;
  max_spread: number | null;
};

export interface MarketHistoryStore {
  insertBucket(rows: MarketHistoryRow[]): Promise<number>;
  publishCurrentSnapshot(observedAt: string, rows: CurrentMarketSnapshotRow[]): Promise<void>;
  deleteBefore(cutoff: string): Promise<void>;
}

export function createSupabaseMarketHistoryStore(
  supabase: SupabaseClient,
  workerLeaseHolderId: string,
  onInserted?: (rows: MarketHistoryRow[]) => void,
): MarketHistoryStore {
  return {
    async insertBucket(rows) {
      const { data, error } = await supabase.rpc("insert_history_with_worker_lease", {
        p_holder_id: workerLeaseHolderId,
        p_rows: rows,
      });
      if (error) throw error;
      // The RPC returns a count. With a partial insert we cannot identify the
      // rows that conflicted with existing buckets, so omit that batch.
      if (!Number.isInteger(data) || data < 0 || data > rows.length) throw new Error("invalid_history_count");
      if (data === rows.length) onInserted?.(rows);
      return data as number;
    },
    async publishCurrentSnapshot(observedAt, rows) {
      const { error } = await supabase.rpc("publish_worker_market_snapshot_with_worker_lease", {
        p_holder_id: workerLeaseHolderId,
        p_observed_at: observedAt,
        p_markets: rows,
      });
      if (error) throw error;
    },
    async deleteBefore(cutoff) {
      const { error } = await supabase.rpc("prune_history_with_worker_lease", {
        p_holder_id: workerLeaseHolderId,
        p_cutoff: cutoff,
      });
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
  private covered = new Set<string>();
  private currentBucket = "";
  private latest: { bucketAt: string; recordedAt: string; coveredMarkets: number; catalogMarkets: number;
    qualifiedMarkets: number; attempted: number; inserted: number; conflicts: number } | null = null;

  recordingMetrics() { return this.latest; }

  private inFlight: ReturnType<MarketHistoryRecorder["recordOnce"]> | null = null;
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
      const identityIsCanonical = Boolean(market.identityKey)
        && new RegExp(`^hip4:${market.id}:[0-9a-f]{64}$`).test(market.identityKey!);
      const closesAt = market.closesAt ? Date.parse(market.closesAt) : Number.NaN;
      if (
        !identityIsCanonical || !market.id || !market.identityKey || !market.yesCoin || !market.noCoin
        || market.yesCoin === market.noCoin || (market.closesAt != null && !Number.isFinite(closesAt))
      ) throw new Error("history_identity_invalid");
      if (Number.isFinite(closesAt) && closesAt <= ingestedAtMs) continue;
      if (marketIds.has(market.id) || identities.has(market.identityKey)
        || coins.has(market.yesCoin) || coins.has(market.noCoin)) {
        throw new Error("history_identity_collision");
      }
      marketIds.add(market.id);
      identities.add(market.identityKey);
      coins.add(market.yesCoin);
      coins.add(market.noCoin);

      const unavailable: CurrentMarketSnapshotRow = {
        market_id: market.id,
        market_identity_key: market.identityKey,
        market_name: market.name,
        yes_coin: market.yesCoin,
        no_coin: market.noCoin,
        category: market.category ?? null,
        venue: market.venue ?? null,
        protocol_native: market.protocolNative ?? false,
        closes_at: Number.isFinite(closesAt) ? new Date(closesAt).toISOString() : null,
        yes_probability: null,
        no_probability: null,
        price_observed_at: null,
        continuity_started_at: null,
        quality_status: "unavailable",
        provenance: "legacy-unverified",
        yes_best_bid: null,
        yes_best_ask: null,
        no_best_bid: null,
        no_best_ask: null,
        max_spread: null,
      };
      if (
        market.priceQuality !== "qualified" ||
        !market.priceProvenance || market.priceProvenance === "legacy-unverified" ||
        !market.priceObservedAt || !market.priceContinuityStartedAt || market.maxSpread == null ||
        market.yesPrice == null || market.noPrice == null
      ) {
        snapshotRows.push(unavailable);
        continue;
      }
      const probability = Number(market.yesPrice);
      const noProbability = Number(market.noPrice);
      const priceObservedAtMs = Date.parse(market.priceObservedAt);
      const continuityStartedAtMs = Date.parse(market.priceContinuityStartedAt);
      if (
        !Number.isFinite(probability) || probability < 0 || probability > 1 ||
        !Number.isFinite(noProbability) || noProbability < 0 || noProbability > 1 ||
        Math.abs(probability + noProbability - 1) > 0.000001 ||
        !Number.isFinite(priceObservedAtMs) || priceObservedAtMs > ingestedAtMs ||
        ingestedAtMs - priceObservedAtMs > QUALIFIED_BOOK_MAX_AGE_MS ||
        !Number.isFinite(continuityStartedAtMs) || continuityStartedAtMs > priceObservedAtMs ||
        !Number.isFinite(market.maxSpread)
      ) {
        snapshotRows.push(unavailable);
        continue;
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
        || Math.abs(requalified.maxSpread - market.maxSpread) > 0.000001) {
        snapshotRows.push(unavailable);
        continue;
      }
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

    const inserted = rows.length ? await withRetry(() => this.store.insertBucket(rows), this.retry) : 0;
    const bucketAt = new Date(bucketStart(ingestedAtMs)).toISOString();
    if (bucketAt !== this.currentBucket) {
      this.currentBucket = bucketAt;
      this.covered.clear();
    }
    // A successful ON CONFLICT DO NOTHING also proves that key exists.
    for (const row of rows) if (row.bucket_at === bucketAt) this.covered.add(row.market_identity_key);
    const counts = { attempted: rows.length, inserted, conflicts: rows.length - inserted };
    this.latest = {
      ...counts, bucketAt, recordedAt: ingestedAt, catalogMarkets: snapshotRows.length,
      qualifiedMarkets: rows.length, coveredMarkets: this.covered.size,
    };
    if (!snapshotRows.length) return { ...counts, cleaned: false, publishedAt: null };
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

    return { ...counts, cleaned, publishedAt: ingestedAt };
  }
}
