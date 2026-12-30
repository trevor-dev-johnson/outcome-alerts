import type { Market, MarketCategory, MarketSnapshot } from "@/lib/types";
import { createPublicClient } from "@/lib/supabase/public";
import { classifyFreshness, CURRENT_PRICE_MAX_AGE_MS, oldestTimestamp } from "@/lib/freshness";
import { rpcWithTimeout } from "@/lib/supabase/rpc";
import { qualifyMarketPrice, type BookQuote } from "@/lib/price-quality";
import {
  assembleCanonicalMarkets,
  type OutcomeMetaItem,
  type OutcomeMetadata,
} from "@/lib/market-identity";

export { classifyMarketCategory, isProtocolNativeOutcome, normalizeMarketName } from "@/lib/market-identity";

const API_URL = process.env.HYPERLIQUID_API_URL ?? "https://api.hyperliquid.xyz";
export const MARKET_SNAPSHOT_MAX_AGE_MS = CURRENT_PRICE_MAX_AGE_MS;
export const MARKET_READ_COALESCE_MS = 1_000;
export const VOLUME_CACHE_MS = 60_000;
const VOLUME_TIMEOUT_MS = 1_500;

interface SpotAssetContext {
  coin?: string;
  dayNtlVlm?: string;
}

async function info<T>(requestType: string, body: Record<string, unknown>, timeoutMs = 10_000): Promise<T> {
  const startedAt = performance.now();
  let status = 0;
  try {
    const response = await fetch(`${API_URL}/info`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
    status = response.status;
    if (!response.ok) throw new Error(`Hyperliquid returned ${response.status}`);
    return response.json() as Promise<T>;
  } finally {
    console.info("hyperliquid_request_timing", {
      requestType,
      durationMs: Math.round(performance.now() - startedAt),
      status,
    });
  }
}

export function aggregateOutcomeVolume24hUsd(
  markets: Market[],
  outcomes: OutcomeMetaItem[],
  contexts: SpotAssetContext[],
) {
  const volumes = outcomeVolume24hUsdByMarket(markets, outcomes, contexts);
  if (!volumes) return null;

  return [...volumes.values()].reduce((total, volume) => total + volume, 0);
}

export function outcomeVolume24hUsdByMarket(
  markets: Market[],
  outcomes: OutcomeMetaItem[],
  contexts: SpotAssetContext[],
) {
  if (!markets.length) return null;
  const outcomeById = new Map(outcomes.map((outcome) => [String(outcome.outcome), outcome]));
  if (markets.some((market) => outcomeById.get(market.id)?.quoteToken !== "USDC")) return null;

  const contextByCoin = new Map(contexts.map((context) => [context.coin, context]));
  const volumes = new Map<string, number>();
  const coinOwner = new Map<string, string>();
  for (const market of markets) {
    if (market.yesCoin === market.noCoin) return null;
    let marketVolume = 0;
    for (const coin of [market.yesCoin, market.noCoin]) {
      const owner = coinOwner.get(coin);
      if (owner && owner !== market.id) return null;
      coinOwner.set(coin, market.id);
      const value = Number(contextByCoin.get(coin)?.dayNtlVlm);
      if (!Number.isFinite(value) || value < 0) return null;
      marketVolume += value;
    }
    volumes.set(market.id, marketVolume);
  }
  return volumes;
}

export async function fetchMarketCatalog(): Promise<Market[]> {
  const metadata = await info<OutcomeMetadata>(
    "outcomeMeta",
    { type: "outcomeMeta" },
  );
  const startedAt = performance.now();
  const markets: Market[] = assembleCanonicalMarkets(metadata).map((market) => ({
    ...market,
    yesPrice: null,
    noPrice: null,
    priceQuality: "unverified" as const,
    priceProvenance: "legacy-unverified" as const,
    priceObservedAt: null,
  }));
  console.info("hyperliquid_market_assembly_timing", {
    durationMs: Math.round(performance.now() - startedAt),
    marketCount: markets.length,
  });
  return markets;
}

export const previewMarkets: Market[] = [
  { id: "1042", name: "Will BTC trade above $150,000 by December 31?", category: "Crypto", yesCoin: "#10420", noCoin: "#10421", yesPrice: null, noPrice: null, priceQuality: "unverified", priceProvenance: "legacy-unverified", closesAt: "2026-12-31T23:59:59Z" },
  { id: "1048", name: "Will ETH outperform BTC this quarter?", category: "Crypto", yesCoin: "#10480", noCoin: "#10481", yesPrice: null, noPrice: null, priceQuality: "unverified", priceProvenance: "legacy-unverified", closesAt: "2026-09-30T23:59:59Z" },
  { id: "1051", name: "Will the Fed cut rates at its next meeting?", category: "Economics", yesCoin: "#10510", noCoin: "#10511", yesPrice: null, noPrice: null, priceQuality: "unverified", priceProvenance: "legacy-unverified", closesAt: "2026-11-04T18:00:00Z" },
  { id: "1059", name: "Will SOL close the month above $250?", category: "Crypto", yesCoin: "#10590", noCoin: "#10591", yesPrice: null, noPrice: null, priceQuality: "unverified", priceProvenance: "legacy-unverified", closesAt: "2026-09-30T23:59:59Z" },
];

type LiveMarketSnapshot = Omit<MarketSnapshot, "source"> & { source: "live" };

type VolumeSnapshot = {
  expiresAt: number;
  byCoin: Map<string, number>;
};

let volumeSnapshot: VolumeSnapshot | null = null;
let volumeReadInFlight: Promise<VolumeSnapshot | null> | null = null;

async function loadVolumes(now: number) {
  if (volumeSnapshot && now <= volumeSnapshot.expiresAt) return volumeSnapshot;
  if (!volumeReadInFlight) {
    volumeReadInFlight = info<[unknown, SpotAssetContext[]]>(
      "spotMetaAndAssetCtxs",
      { type: "spotMetaAndAssetCtxs" },
      VOLUME_TIMEOUT_MS,
    ).then(([, contexts]) => {
      const byCoin = new Map<string, number>();
      for (const context of contexts) {
        const volume = Number(context.dayNtlVlm);
        if (context.coin && Number.isFinite(volume) && volume >= 0) byCoin.set(context.coin, volume);
      }
      const result = { expiresAt: Date.now() + VOLUME_CACHE_MS, byCoin };
      volumeSnapshot = result;
      return result;
    }).catch((error) => {
      console.error("hip4_volume_fetch_failed", { error: error instanceof Error ? error.message : String(error) });
      return null;
    }).finally(() => { volumeReadInFlight = null; });
  }
  return volumeReadInFlight;
}

async function loadLiveMarketSnapshot(): Promise<LiveMarketSnapshot> {
  type Row = {
    snapshot_observed_at: string;
    snapshot_market_count: number | string;
    market_id: string;
    market_identity_key: string;
    market_name: string;
    yes_coin: string;
    no_coin: string;
    category: MarketCategory | null;
    venue: string | null;
    protocol_native: boolean;
    closes_at: string | null;
    price_available: boolean;
    yes_probability: number | string | null;
    no_probability: number | string | null;
    price_observed_at: string | null;
    continuity_started_at: string | null;
    provenance: Market["priceProvenance"];
    yes_best_bid: number | string | null;
    yes_best_ask: number | string | null;
    no_best_bid: number | string | null;
    no_best_ask: number | string | null;
    max_spread: number | string | null;
  };
  const now = Date.now();
  const volumePromise = loadVolumes(now);
  const { data, error } = await rpcWithTimeout<Row[]>(createPublicClient(), "read_worker_market_snapshot", {
    p_max_age_seconds: Math.floor(MARKET_SNAPSHOT_MAX_AGE_MS / 1_000),
  });
  if (error) throw error;
  const rows = (data ?? []) as Row[];
  if (!rows.length) throw new Error("No fresh qualified market snapshot is available");
  const batchObservedAt = rows[0].snapshot_observed_at;
  const expectedCount = Number(rows[0].snapshot_market_count);
  if (
    !Number.isInteger(expectedCount) || expectedCount < 1 || rows.length !== expectedCount ||
    classifyFreshness(batchObservedAt, now, MARKET_SNAPSHOT_MAX_AGE_MS) !== "current" ||
    rows.some((row) => row.snapshot_observed_at !== batchObservedAt || Number(row.snapshot_market_count) !== expectedCount)
  ) {
    throw new Error("Qualified market snapshot is incomplete or contains mixed batches");
  }
  const fetchedAt = oldestTimestamp(rows.flatMap((row) => row.price_observed_at ? [row.price_observed_at] : []))
    ?? batchObservedAt;
  const marketIds = new Set<string>();
  const outcomeCoins = new Set<string>();
  const markets: Market[] = rows.map((row) => {
    const yesPrice = row.yes_probability == null ? null : Number(row.yes_probability);
    const noPrice = row.no_probability == null ? null : Number(row.no_probability);
    const maxSpread = row.max_spread == null ? null : Number(row.max_spread);
    const observedAt = Date.parse(row.price_observed_at ?? "");
    const continuityStartedAt = Date.parse(row.continuity_started_at ?? "");
    const level = (value: number | string | null) => value == null ? null : Number(value);
    const quotes = new Map<string, BookQuote>([
      [row.yes_coin, {
        coin: row.yes_coin,
        observedAt,
        bestBid: level(row.yes_best_bid),
        bestAsk: level(row.yes_best_ask),
      }],
      [row.no_coin, {
        coin: row.no_coin,
        observedAt,
        bestBid: level(row.no_best_bid),
        bestAsk: level(row.no_best_ask),
      }],
    ]);
    const requalified = qualifyMarketPrice({ yesCoin: row.yes_coin, noCoin: row.no_coin }, quotes, observedAt);
    if (
      !row.market_id || !row.market_identity_key || !row.market_name || !row.yes_coin || !row.no_coin || row.yes_coin === row.no_coin ||
      !new RegExp(`^hip4:${row.market_id}:[0-9a-f]{64}$`).test(row.market_identity_key) ||
      marketIds.has(row.market_id) || outcomeCoins.has(row.yes_coin) || outcomeCoins.has(row.no_coin) ||
      (row.price_available && (
        yesPrice == null || !Number.isFinite(yesPrice) || yesPrice < 0 || yesPrice > 1 ||
        noPrice == null || !Number.isFinite(noPrice) || noPrice < 0 || noPrice > 1 ||
        Math.abs(yesPrice + noPrice - 1) > 0.000001 ||
        maxSpread == null || !Number.isFinite(maxSpread) || maxSpread < 0 || maxSpread > 0.1 ||
        !row.price_observed_at || classifyFreshness(row.price_observed_at, now, MARKET_SNAPSHOT_MAX_AGE_MS) !== "current" ||
        !Number.isFinite(continuityStartedAt) || continuityStartedAt > observedAt || continuityStartedAt > now ||
        requalified.quality !== "qualified" || requalified.provenance !== row.provenance ||
        Math.abs(requalified.yesProbability - yesPrice) > 0.000001 ||
        Math.abs(requalified.noProbability - noPrice) > 0.000001 ||
        Math.abs(requalified.maxSpread - maxSpread) > 0.000001
      )) ||
      (!row.price_available && (yesPrice != null || noPrice != null || row.price_observed_at != null
        || row.continuity_started_at != null || maxSpread != null))
    ) throw new Error("Qualified market snapshot contains an invalid row");
    marketIds.add(row.market_id);
    outcomeCoins.add(row.yes_coin);
    outcomeCoins.add(row.no_coin);
    if (!row.price_available) return {
      id: row.market_id,
      identityKey: row.market_identity_key,
      name: row.market_name,
      category: row.category ?? undefined,
      venue: row.venue ?? undefined,
      protocolNative: row.protocol_native,
      yesCoin: row.yes_coin,
      noCoin: row.no_coin,
      yesPrice: null,
      noPrice: null,
      priceQuality: "unverified",
      priceProvenance: "legacy-unverified",
      priceObservedAt: null,
      priceContinuityStartedAt: null,
      yesBestBid: null,
      yesBestAsk: null,
      noBestBid: null,
      noBestAsk: null,
      maxSpread: null,
      closesAt: row.closes_at,
    } satisfies Market;
    return {
      id: row.market_id,
      identityKey: row.market_identity_key,
      name: row.market_name,
      category: row.category ?? undefined,
      venue: row.venue ?? undefined,
      protocolNative: row.protocol_native,
      yesCoin: row.yes_coin,
      noCoin: row.no_coin,
      yesPrice: yesPrice!,
      noPrice: noPrice!,
      priceQuality: "qualified",
      priceProvenance: row.provenance,
      priceObservedAt: row.price_observed_at!,
      priceContinuityStartedAt: row.continuity_started_at!,
      yesBestBid: row.yes_best_bid == null ? null : Number(row.yes_best_bid),
      yesBestAsk: row.yes_best_ask == null ? null : Number(row.yes_best_ask),
      noBestBid: row.no_best_bid == null ? null : Number(row.no_best_bid),
      noBestAsk: row.no_best_ask == null ? null : Number(row.no_best_ask),
      maxSpread: maxSpread!,
      closesAt: row.closes_at,
    } satisfies Market;
  });
  let volume24hUsd: number | null = null;
  const volumes = await volumePromise;
  if (volumes) {
    const known: number[] = [];
    for (const market of markets) {
      const yes = volumes.byCoin.get(market.yesCoin);
      const no = volumes.byCoin.get(market.noCoin);
      market.volume24hUsd = yes == null || no == null ? null : yes + no;
      if (market.volume24hUsd != null) known.push(market.volume24hUsd);
    }
    if (known.length === markets.length) volume24hUsd = known.reduce((total, volume) => total + volume, 0);
  }
  return { markets, source: "live", fetchedAt, volume24hUsd };
}

let recentSnapshot: LiveMarketSnapshot | null = null;
let snapshotReadInFlight: Promise<LiveMarketSnapshot> | null = null;
let recentSnapshotReadAt = 0;

function snapshotAgeMs(snapshot: Pick<MarketSnapshot, "fetchedAt">, now = Date.now()) {
  const fetchedAt = Date.parse(snapshot.fetchedAt);
  const ageMs = now - fetchedAt;
  return Number.isFinite(fetchedAt) && ageMs >= 0 ? ageMs : Number.POSITIVE_INFINITY;
}

export function isMarketSnapshotUsable(
  snapshot: Pick<MarketSnapshot, "source" | "fetchedAt">,
  now = Date.now(),
) {
  return snapshot.source === "live" && snapshotAgeMs(snapshot, now) <= MARKET_SNAPSHOT_MAX_AGE_MS;
}

async function readSharedSnapshot() {
  const now = Date.now();
  if (recentSnapshot && now - recentSnapshotReadAt <= MARKET_READ_COALESCE_MS) return recentSnapshot;
  if (!snapshotReadInFlight) {
    snapshotReadInFlight = loadLiveMarketSnapshot()
      .then((snapshot) => {
        recentSnapshot = snapshot;
        recentSnapshotReadAt = Date.now();
        return snapshot;
      })
      .finally(() => { snapshotReadInFlight = null; });
  }
  return snapshotReadInFlight;
}

export async function getMarketsWithFallback(): Promise<MarketSnapshot> {
  const startedAt = performance.now();
  try {
    const snapshot = await readSharedSnapshot();
    const ageMs = snapshotAgeMs(snapshot);
    // Coalescing never changes source time. Re-check it on every caller so a
    // snapshot that expires during the one-second window is never called live.
    const source = ageMs > MARKET_SNAPSHOT_MAX_AGE_MS ? "stale" : "live";
    console.info("public_market_snapshot_timing", {
      durationMs: Math.round(performance.now() - startedAt),
      snapshotAgeMs: ageMs,
      source,
      marketCount: snapshot.markets.length,
    });
    return source === "live"
      ? { ...snapshot, source }
      : {
          ...snapshot,
          source,
          markets: snapshot.markets.map((market) => ({
            ...market,
            yesPrice: null,
            noPrice: null,
            priceQuality: "unverified",
            priceUnavailableReason: market.priceQuality === "qualified" ? "stale" : undefined,
          })),
        };
  } catch (error) {
    console.error("market_fetch_failed", { error: error instanceof Error ? error.message : String(error) });
    console.info("public_market_snapshot_timing", {
      durationMs: Math.round(performance.now() - startedAt),
      snapshotAgeMs: recentSnapshot ? snapshotAgeMs(recentSnapshot) : 0,
      source: recentSnapshot ? "stale" : "preview",
      marketCount: recentSnapshot?.markets.length ?? previewMarkets.length,
    });
    if (recentSnapshot) return {
      ...recentSnapshot,
      source: "stale",
      markets: recentSnapshot.markets.map((market) => ({
        ...market,
        yesPrice: null,
        noPrice: null,
        priceQuality: "unverified",
      })),
    };
    return { markets: previewMarkets, source: "preview", fetchedAt: new Date().toISOString(), volume24hUsd: null };
  }
}

export async function getMarketsForMovers(): Promise<MarketSnapshot> {
  return getMarketsWithFallback();
}
