import type { Market, MarketCategory, MarketSnapshot } from "@/lib/types";
import { createPublicClient } from "@/lib/supabase/public";
import { classifyFreshness, CURRENT_PRICE_MAX_AGE_MS, oldestTimestamp } from "@/lib/freshness";
import { rpcWithTimeout } from "@/lib/supabase/rpc";
import { qualifyMarketPrice, type BookQuote } from "@/lib/price-quality";

const API_URL = process.env.HYPERLIQUID_API_URL ?? "https://api.hyperliquid.xyz";
export const MARKET_SNAPSHOT_MAX_AGE_MS = CURRENT_PRICE_MAX_AGE_MS;
export const MARKET_READ_COALESCE_MS = 1_000;
export const VOLUME_CACHE_MS = 60_000;
const VOLUME_TIMEOUT_MS = 1_500;

interface OutcomeMetaItem {
  outcome: number | string;
  name?: string;
  description?: string;
  venue?: string;
  status?: string;
  sideSpecs?: Array<{ name?: string }>;
  startTime?: number;
  endTime?: number;
  quoteToken?: string;
}

interface SpotAssetContext {
  coin?: string;
  dayNtlVlm?: string;
}

interface OutcomeQuestion {
  name?: string;
  description?: string;
  fallbackOutcome?: number;
  namedOutcomes?: number[];
}

function parseDescriptor(value = "") {
  return Object.fromEntries(value.split("|").map((part) => {
    const index = part.indexOf(":");
    return index < 0 ? [part, ""] : [part.slice(0, index), part.slice(index + 1).trim()];
  }));
}

function contestKey(descriptor: Record<string, string>) {
  const participants = [descriptor.participantA, descriptor.participantB]
    .filter(Boolean)
    .map((participant) => participant.toLowerCase())
    .sort();
  if (participants.length !== 2 || !descriptor.scheduledStart) return null;
  return `${participants.join("|")}|${descriptor.scheduledStart.toLowerCase()}`;
}

function contestCompetitionIndex(items: OutcomeMetaItem[]) {
  const competitions = new Map<string, string | null>();
  for (const item of items) {
    const descriptor = parseDescriptor(item.description);
    const key = contestKey(descriptor);
    if (!key || !descriptor.competition) continue;
    const existing = competitions.get(key);
    competitions.set(
      key,
      existing === undefined || existing === descriptor.competition ? descriptor.competition : null,
    );
  }
  return competitions;
}

function marketSearchTerms(
  item: OutcomeMetaItem,
  question: OutcomeQuestion | undefined,
  competitionByContest: Map<string, string | null>,
) {
  const own = parseDescriptor(item.description);
  const parent = parseDescriptor(question?.description);
  const key = contestKey(own);
  const inheritedCompetition = key ? competitionByContest.get(key) : undefined;
  return [...new Set([
    own.competition,
    own.league,
    parent.competition,
    parent.league,
    inheritedCompetition,
    own.sport,
    parent.sport,
  ].filter((value): value is string => Boolean(value)))];
}

export function classifyMarketCategory(item: Pick<OutcomeMetaItem, "name" | "description">): MarketCategory {
  const template = item.name?.startsWith("template:") ? item.name.slice("template:".length) : item.name;
  if (template?.startsWith("sports")) return "Sports";
  if (template?.startsWith("policyRate")) return "Economics";
  if (template?.startsWith("companyIpo")) return "Business";

  const descriptor = parseDescriptor(item.description);
  if (
    ["binaryPrice", "priceTouch", "scalarPrice"].includes(template ?? "") &&
    descriptor.perp &&
    !descriptor.perp.includes(":")
  ) return "Crypto";
  if (item.name === "Recurring" && descriptor.class === "priceBinary" && descriptor.underlying) {
    return descriptor.underlying.includes(":") ? "Other" : "Crypto";
  }
  return "Other";
}

export function isProtocolNativeOutcome(item: Pick<OutcomeMetaItem, "name" | "venue">) {
  return !item.venue && ["Recurring", "Recurring Fallback", "Recurring Named Outcome"].includes(item.name ?? "");
}

function formatTarget(value?: string) {
  const number = Number(value);
  return Number.isFinite(number) ? `$${number.toLocaleString("en-US")}` : value;
}

function formatCodeDate(value?: string) {
  if (!value || !/^\d{8}-\d{4}$/.test(value)) return "the deadline";
  const year = Number(value.slice(0,4)), month = Number(value.slice(4,6))-1, day = Number(value.slice(6,8));
  return new Intl.DateTimeFormat("en-US", { month:"short", day:"numeric", year:"numeric", timeZone:"UTC" }).format(new Date(Date.UTC(year,month,day)));
}

function isRawDescriptor(value?: string) {
  if (!value?.includes("|")) return false;
  return value.split("|").some((part) => /^[A-Za-z][A-Za-z0-9]*:/.test(part));
}

function sportsTotalName(descriptor: Record<string, string>) {
  const { participantA, participantB, line, measure } = descriptor;
  if (!participantA || !participantB || !line || !measure) return null;
  return `Will ${participantA} vs ${participantB} go over ${line} total ${measure.toLowerCase()}?`;
}

function sportsSpreadName(descriptor: Record<string, string>) {
  const { participantA, participantB, spread, measure } = descriptor;
  if (!participantA || !participantB || !spread) return null;
  const unit = measure?.toLowerCase().replace(/s$/, "") || "point";
  return `Will ${participantA} cover a ${spread}-${unit} spread vs ${participantB}?`;
}

function firstDayMarketCapName(descriptor: Record<string, string>) {
  const { company, marketCapThresholdB } = descriptor;
  const threshold = Number(marketCapThresholdB);
  if (!company || !Number.isFinite(threshold)) return null;
  return `Will ${company}'s first-day market cap be above $${threshold.toLocaleString("en-US")}B?`;
}

export function normalizeMarketName(item: OutcomeMetaItem, question?: OutcomeQuestion) {
  const own = parseDescriptor(item.description); const parent = parseDescriptor(question?.description);
  switch (item.name) {
    case "template:priceTouch": return `Will ${own.perp} touch ${formatTarget(own.target)} by ${formatCodeDate(own.time)}?`;
    case "template:binaryPrice": return `Will ${own.perp} be above ${formatTarget(own.threshold)} on ${formatCodeDate(own.time)}?`;
    case "template:companyIpoConfirmed": return `Will ${own.company} confirm an IPO by ${formatCodeDate(own.dateTime)}?`;
    case "template:policyRateDecrease": return `Will ${parent.institution ?? "the central bank"} decrease rates at its ${parent.decisionLabel ?? "next"} decision?`;
    case "template:policyRateIncrease": return `Will ${parent.institution ?? "the central bank"} increase rates at its ${parent.decisionLabel ?? "next"} decision?`;
    case "template:policyRateNoChange": return `Will ${parent.institution ?? "the central bank"} leave rates unchanged at its ${parent.decisionLabel ?? "next"} decision?`;
    case "template:sportsTournamentParticipant": return `Will ${own.participant} win the ${parent.competition ?? "tournament"}?`;
    case "template:sportsContestWinner": return `Will ${own.participantA} beat ${own.participantB}?`;
    case "template:sportsContestParticipant2": return `Will ${own.participant} win ${parent.event ?? "the match"}?`;
    case "template:sportsContestDraw2": return `Will ${parent.event ?? "the match"} end in a draw?`;
    case "template:sportsOverUnderMarket": return sportsTotalName(own) ?? (own.measure && own.line ? `Will ${own.measure} be over ${own.line}?` : `Outcome market #${item.outcome}`);
    case "template:sportsTotal": return sportsTotalName(own) ?? `Outcome market #${item.outcome}`;
    case "template:sportsSpread": return sportsSpreadName(own) ?? `Outcome market #${item.outcome}`;
    case "template:companyIpoFirstDayMarketCap": return firstDayMarketCapName(own) ?? `Outcome market #${item.outcome}`;
    case "Recurring": if (own.class === "priceBinary") return `Will ${own.underlying} be above ${formatTarget(own.targetPrice)} on ${formatCodeDate(own.expiry)}?`; break;
  }
  if (item.name && !item.name.startsWith("template:") && item.name !== "Recurring" && !isRawDescriptor(item.name)) return item.name;
  if (item.description && !isRawDescriptor(item.description)) return item.description;
  return `Outcome market #${item.outcome}`;
}

function sideCoin(outcomeId: string, sideIndex: number) {
  return `#${Number(outcomeId) * 10 + sideIndex}`;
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

function supportedOutcomeItems(items: OutcomeMetaItem[]) {
  return items.filter((item) => item.status?.toLowerCase() !== "resolved" && !item.name?.toLowerCase().includes("fallback") && item.name !== "Recurring Named Outcome");
}

function assembleMarkets(
  metadata: { outcomes?: OutcomeMetaItem[]; questions?: OutcomeQuestion[] },
) {
  const startedAt = performance.now();
  const questionByOutcome = new Map<number, OutcomeQuestion>();
  for (const question of metadata.questions ?? []) for (const id of question.namedOutcomes ?? []) questionByOutcome.set(id, question);
  const competitionByContest = contestCompetitionIndex(metadata.outcomes ?? []);
  const markets = supportedOutcomeItems(metadata.outcomes ?? [])
    .map((item) => {
      const id = String(item.outcome);
      const yesIndex = Math.max(0, item.sideSpecs?.findIndex((side) => side.name?.toUpperCase() === "YES") ?? 0);
      const noIndex = Math.max(1, item.sideSpecs?.findIndex((side) => side.name?.toUpperCase() === "NO") ?? 1);
      const yesCoin = sideCoin(id, yesIndex);
      const noCoin = sideCoin(id, noIndex);
      return {
        id,
        name: normalizeMarketName(item, questionByOutcome.get(Number(id))),
        searchTerms: marketSearchTerms(item, questionByOutcome.get(Number(id)), competitionByContest),
        description: item.description,
        category: classifyMarketCategory(item),
        venue: item.venue,
        protocolNative: isProtocolNativeOutcome(item),
        yesCoin,
        noCoin,
        yesPrice: null,
        noPrice: null,
        closesAt: item.endTime ? new Date(item.endTime).toISOString() : null,
      } satisfies Market;
    });
  console.info("hyperliquid_market_assembly_timing", {
    durationMs: Math.round(performance.now() - startedAt),
    marketCount: markets.length,
  });
  return markets;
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
  const supported = supportedOutcomeItems(outcomes);
  if (supported.length !== markets.length || supported.some((outcome) => outcome.quoteToken !== "USDC")) return null;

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
  const metadata = await info<{ outcomes?: OutcomeMetaItem[]; questions?: OutcomeQuestion[] }>(
    "outcomeMeta",
    { type: "outcomeMeta" },
  );
  return assembleMarkets(metadata).map((market) => ({
    ...market,
    yesPrice: null,
    noPrice: null,
    priceQuality: "unverified",
    priceProvenance: "legacy-unverified",
    priceObservedAt: null,
  }));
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
    market_name: string;
    yes_coin: string;
    no_coin: string;
    category: MarketCategory | null;
    venue: string | null;
    protocol_native: boolean;
    closes_at: string | null;
    yes_probability: number | string;
    no_probability: number | string;
    price_observed_at: string;
    provenance: Market["priceProvenance"];
    yes_best_bid: number | string | null;
    yes_best_ask: number | string | null;
    no_best_bid: number | string | null;
    no_best_ask: number | string | null;
    max_spread: number | string;
  };
  const now = Date.now();
  const volumePromise = loadVolumes(now);
  const { data, error } = await rpcWithTimeout<Row[]>(createPublicClient(), "read_qualified_market_snapshot", {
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
  const fetchedAt = oldestTimestamp(rows.map((row) => row.price_observed_at));
  if (!fetchedAt || classifyFreshness(fetchedAt, now, MARKET_SNAPSHOT_MAX_AGE_MS) !== "current") {
    throw new Error("Qualified market snapshot is expired");
  }
  const marketIds = new Set<string>();
  const outcomeCoins = new Set<string>();
  const markets: Market[] = rows.map((row) => {
    const yesPrice = Number(row.yes_probability);
    const noPrice = Number(row.no_probability);
    const maxSpread = Number(row.max_spread);
    const observedAt = Date.parse(row.price_observed_at);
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
      !row.market_id || !row.market_name || !row.yes_coin || !row.no_coin || row.yes_coin === row.no_coin ||
      marketIds.has(row.market_id) || outcomeCoins.has(row.yes_coin) || outcomeCoins.has(row.no_coin) ||
      !Number.isFinite(yesPrice) || yesPrice < 0 || yesPrice > 1 ||
      !Number.isFinite(noPrice) || noPrice < 0 || noPrice > 1 ||
      Math.abs(yesPrice + noPrice - 1) > 0.000001 ||
      !Number.isFinite(maxSpread) || maxSpread < 0 || maxSpread > 0.1 ||
      classifyFreshness(row.price_observed_at, now, MARKET_SNAPSHOT_MAX_AGE_MS) !== "current" ||
      requalified.quality !== "qualified" ||
      requalified.provenance !== row.provenance ||
      Math.abs(requalified.yesProbability - yesPrice) > 0.000001 ||
      Math.abs(requalified.noProbability - noPrice) > 0.000001 ||
      Math.abs(requalified.maxSpread - maxSpread) > 0.000001
    ) throw new Error("Qualified market snapshot contains an invalid row");
    marketIds.add(row.market_id);
    outcomeCoins.add(row.yes_coin);
    outcomeCoins.add(row.no_coin);
    return {
      id: row.market_id,
      name: row.market_name,
      category: row.category ?? undefined,
      venue: row.venue ?? undefined,
      protocolNative: row.protocol_native,
      yesCoin: row.yes_coin,
      noCoin: row.no_coin,
      yesPrice,
      noPrice,
      priceQuality: "qualified",
      priceProvenance: row.provenance,
      priceObservedAt: row.price_observed_at,
      yesBestBid: row.yes_best_bid == null ? null : Number(row.yes_best_bid),
      yesBestAsk: row.yes_best_ask == null ? null : Number(row.yes_best_ask),
      noBestBid: row.no_best_bid == null ? null : Number(row.no_best_bid),
      noBestAsk: row.no_best_ask == null ? null : Number(row.no_best_ask),
      maxSpread,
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
