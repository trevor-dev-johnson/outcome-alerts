import { unstable_cache } from "next/cache";
import type { Market, MarketCategory, MarketSnapshot } from "@/lib/types";

const API_URL = process.env.HYPERLIQUID_API_URL ?? "https://api.hyperliquid.xyz";
export const MARKET_CACHE_SECONDS = 5;
const MARKET_REFRESH_INTERVAL_MS = MARKET_CACHE_SECONDS * 1_000;
export const MARKET_SNAPSHOT_MAX_AGE_MS = 60_000;
const MARKET_REVALIDATION_COOLDOWN_MS = 10_000;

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

async function info<T>(requestType: string, body: Record<string, unknown>): Promise<T> {
  const startedAt = performance.now();
  let status = 0;
  try {
    const response = await fetch(`${API_URL}/info`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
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
  mids: Record<string, string>,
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
      const yes = mids[yesCoin] ? Number(mids[yesCoin]) : null;
      const no = mids[noCoin] ? Number(mids[noCoin]) : yes == null ? null : 1 - yes;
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
        yesPrice: Number.isFinite(yes) ? yes : null,
        noPrice: Number.isFinite(no) ? no : null,
        closesAt: item.endTime ? new Date(item.endTime).toISOString() : null,
      } satisfies Market;
    });
  console.info("hyperliquid_market_assembly_timing", {
    durationMs: Math.round(performance.now() - startedAt),
    marketCount: markets.length,
  });
  return markets;
}

async function fetchMarketInputs() {
  const [metadata, mids] = await Promise.all([
    info<{ outcomes?: OutcomeMetaItem[]; questions?: OutcomeQuestion[] }>("outcomeMeta", { type: "outcomeMeta" }),
    info<Record<string, string>>("allMids", { type: "allMids" }),
  ]);
  return { metadata, markets: assembleMarkets(metadata, mids) };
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

export async function fetchMarkets(): Promise<Market[]> {
  return (await fetchMarketInputs()).markets;
}

export const previewMarkets: Market[] = [
  { id: "1042", name: "Will BTC trade above $150,000 by December 31?", category: "Crypto", yesCoin: "#10420", noCoin: "#10421", yesPrice: 0.714, noPrice: 0.286, closesAt: "2026-12-31T23:59:59Z" },
  { id: "1048", name: "Will ETH outperform BTC this quarter?", category: "Crypto", yesCoin: "#10480", noCoin: "#10481", yesPrice: 0.438, noPrice: 0.562, closesAt: "2026-09-30T23:59:59Z" },
  { id: "1051", name: "Will the Fed cut rates at its next meeting?", category: "Economics", yesCoin: "#10510", noCoin: "#10511", yesPrice: 0.623, noPrice: 0.377, closesAt: "2026-11-04T18:00:00Z" },
  { id: "1059", name: "Will SOL close the month above $250?", category: "Crypto", yesCoin: "#10590", noCoin: "#10591", yesPrice: 0.291, noPrice: 0.709, closesAt: "2026-09-30T23:59:59Z" },
];

type LiveMarketSnapshot = Omit<MarketSnapshot, "source"> & { source: "live" };

async function loadLiveMarketSnapshot(): Promise<LiveMarketSnapshot> {
  const { metadata, markets: normalizedMarkets } = await fetchMarketInputs();
  let markets = normalizedMarkets;
  if (!markets.length) throw new Error("Hyperliquid returned no active outcome markets");
  let volume24hUsd: number | null = null;
  try {
    const [, contexts] = await info<[unknown, SpotAssetContext[]]>("spotMetaAndAssetCtxs", { type: "spotMetaAndAssetCtxs" });
    const volumes = outcomeVolume24hUsdByMarket(markets, metadata.outcomes ?? [], contexts);
    if (volumes) {
      markets = markets.map((market) => ({ ...market, volume24hUsd: volumes.get(market.id) ?? null }));
      volume24hUsd = [...volumes.values()].reduce((total, volume) => total + volume, 0);
    }
  } catch (error) {
    console.error("hip4_volume_fetch_failed", { error: error instanceof Error ? error.message : String(error) });
  }
  return { markets, source: "live", fetchedAt: new Date().toISOString(), volume24hUsd };
}

const loadCachedLiveMarketSnapshot = unstable_cache(
  loadLiveMarketSnapshot,
  ["public-hip4-market-snapshot-v5"],
  { revalidate: MARKET_CACHE_SECONDS, tags: ["public-hip4-markets"] },
);

let recentSnapshot: LiveMarketSnapshot | null = null;
let snapshotReadInFlight: Promise<LiveMarketSnapshot> | null = null;
let moversRefreshInFlight: Promise<LiveMarketSnapshot> | null = null;
let staleRevalidationCooldownUntil = 0;

function snapshotAgeMs(snapshot: Pick<MarketSnapshot, "fetchedAt">, now = Date.now()) {
  const fetchedAt = Date.parse(snapshot.fetchedAt);
  const ageMs = now - fetchedAt;
  return Number.isFinite(fetchedAt) && ageMs >= 0 ? ageMs : Number.POSITIVE_INFINITY;
}

export function isMarketSnapshotUsable(
  snapshot: Pick<MarketSnapshot, "source" | "fetchedAt">,
  now = Date.now(),
) {
  return snapshot.source !== "preview" && snapshotAgeMs(snapshot, now) <= MARKET_SNAPSHOT_MAX_AGE_MS;
}

async function readSharedSnapshot() {
  if (recentSnapshot) {
    const now = Date.now();
    if (
      snapshotAgeMs(recentSnapshot, now) <= MARKET_REFRESH_INTERVAL_MS ||
      now < staleRevalidationCooldownUntil
    ) {
      return recentSnapshot;
    }
  }
  if (!snapshotReadInFlight) {
    snapshotReadInFlight = loadCachedLiveMarketSnapshot()
      .then((snapshot) => {
        const resolvedSnapshot = recentSnapshot &&
          Date.parse(recentSnapshot.fetchedAt) > Date.parse(snapshot.fetchedAt)
          ? recentSnapshot
          : snapshot;
        recentSnapshot = resolvedSnapshot;
        staleRevalidationCooldownUntil = snapshotAgeMs(resolvedSnapshot) > MARKET_REFRESH_INTERVAL_MS
          ? Date.now() + MARKET_REVALIDATION_COOLDOWN_MS
          : 0;
        return resolvedSnapshot;
      })
      .finally(() => { snapshotReadInFlight = null; });
  }
  return snapshotReadInFlight;
}

async function refreshMoversSnapshot() {
  if (!moversRefreshInFlight) {
    moversRefreshInFlight = loadLiveMarketSnapshot()
      .then((snapshot) => {
        recentSnapshot = snapshot;
        staleRevalidationCooldownUntil = 0;
        return snapshot;
      })
      .finally(() => { moversRefreshInFlight = null; });
  }
  return moversRefreshInFlight;
}

export async function getMarketsWithFallback(): Promise<MarketSnapshot> {
  const startedAt = performance.now();
  try {
    const snapshot = await readSharedSnapshot();
    const ageMs = snapshotAgeMs(snapshot);
    // Next can return the previous value while it performs one coalesced
    // background revalidation. Keep that behavior fast, but never call the
    // expired snapshot live.
    const source = ageMs > MARKET_SNAPSHOT_MAX_AGE_MS ? "stale" : "live";
    console.info("public_market_snapshot_timing", {
      durationMs: Math.round(performance.now() - startedAt),
      snapshotAgeMs: ageMs,
      source,
      marketCount: snapshot.markets.length,
    });
    return { ...snapshot, source };
  } catch (error) {
    console.error("market_fetch_failed", { error: error instanceof Error ? error.message : String(error) });
    console.info("public_market_snapshot_timing", {
      durationMs: Math.round(performance.now() - startedAt),
      snapshotAgeMs: 0,
      source: "preview",
      marketCount: previewMarkets.length,
    });
    return { markets: previewMarkets, source: "preview", fetchedAt: new Date().toISOString(), volume24hUsd: null };
  }
}

export async function getMarketsForMovers(): Promise<MarketSnapshot> {
  const cached = await getMarketsWithFallback();
  if (cached.source === "live" && isMarketSnapshotUsable(cached)) return cached;

  try {
    return await refreshMoversSnapshot();
  } catch (error) {
    console.error("movers_market_refresh_failed", {
      error: error instanceof Error ? error.message : String(error),
      fallbackSource: cached.source,
    });
    return cached;
  }
}
