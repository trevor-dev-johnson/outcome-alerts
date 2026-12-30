import type { Alert, Market } from "@/lib/types";
import type { DailyAlertHistory } from "./daily-alert-history";
import { assembleCanonicalMarkets, parseDescriptor, type OutcomeMetadata } from "@/lib/market-identity";
import { bucketStart, calculateMovers, OBSERVATION_BUCKET_MS, MOVER_WINDOW_RULES, type MarketProbabilityObservation } from "@/lib/movers";

export type AlertContext = {
  market: Market;
  url?: string;
  moves: Partial<Record<"1h" | "24h", number>>;
};

const origin = "https://outcome.xyz";
const refreshMs = 10 * 60_000;
const retentionMs = 25 * 3_600_000;

// Use Outcome's published Hyperliquid metadata to verify the same canonical
// identity and question membership as the live catalog. A route alone cannot
// distinguish two versions of a recurring or replaced market.
function outcomeMetadata(html: string): OutcomeMetadata {
  const flight = Array.from(html.matchAll(/<script>self\.__next_f\.push\((\[1,.*?\])\)<\/script>/gs),
    ([, chunk]) => JSON.parse(chunk)[1] as string).join("");
  const queryKey = '"queryKey":["hyperliquid","outcomeMeta"]';
  const index = flight.indexOf(queryKey);
  if (index < 0 || flight.indexOf(queryKey, index + queryKey.length) >= 0) throw Error("outcome_metadata_missing");
  const start = flight.lastIndexOf('{"dehydratedAt":', index);
  const end = flight.indexOf('},{"dehydratedAt":', index);
  if (start < 0 || end < 0) throw Error("outcome_metadata_unreadable");
  return JSON.parse(flight.slice(start, end + 1)).state.data as OutcomeMetadata;
}

export function outcomeLinks(html: string) {
  const metadata = outcomeMetadata(html);
  const outcomes = metadata.outcomes?.map(item => {
    // Outcome expands the two template labels in its published catalog.
    // Accept only the exact descriptor abbreviations in their original order.
    if (item.name !== "template:sportsContestWinner" || item.sideSpecs?.length !== 2) return item;
    try {
      const { shortNameA, shortNameB } = parseDescriptor(item.description);
      if (!shortNameA || !shortNameB || shortNameA === shortNameB
        || item.sideSpecs[0].name !== shortNameA || item.sideSpecs[1].name !== shortNameB) return item;
      return { ...item, sideSpecs: [{ name: "template:{shortNameA}" }, { name: "template:{shortNameB}" }] };
    } catch { return item; }
  });
  const markets = new Map(assembleCanonicalMarkets({ ...metadata, outcomes })
    .filter(market => market.venue === "out" && !market.protocolNative)
    .map(market => [market.id, market.identityKey!]));
  const groups = new Map(metadata.questions?.flatMap(question =>
    (question.namedOutcomes ?? []).map(id => [String(id), String(question.question)] as const),
  ));
  const links = new Map<string, string | null>();
  const markup = html.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>|<!--[\s\S]*?-->/gi, "");
  for (const [, attributes] of markup.matchAll(/<a\s+((?:"[^"]*"|'[^']*'|[^"'<>])+)>/gi)) {
    const hrefs = [...attributes.matchAll(/(?:^|\s)href\s*=\s*["']([^"']{1,350})["']|(?:"[^"]*"|'[^']*')/gi)];
    const href = hrefs.find(([, value]) => value)?.[1];
    if (!href || hrefs.filter(([, value]) => value).length !== 1) continue;
    const path = href.startsWith(origin + "/") ? href.slice(origin.length) : href;
    const match = /^\/markets\/[a-z0-9-]+\/(?:o([1-9]\d*)-[a-z0-9-]+|q([1-9]\d*)-[a-z0-9-]+\?outcome=([1-9]\d*))$/.exec(path);
    if (!match) continue;
    const [, single, group, child] = match;
    const id = single ?? child;
    const key = markets.get(id);
    if (!key || group !== groups.get(id)) continue;
    const url = origin + path;
    links.set(key, links.has(key) && links.get(key) !== url ? null : url);
  }
  return links;
}

async function directory() {
  const response = await fetch(origin + "/", { redirect: "error", signal: AbortSignal.timeout(10_000) });
  if (!response.ok || !response.body || !response.headers.get("content-type")?.startsWith("text/html")) {
    throw Error("outcome_directory_unavailable");
  }
  const chunks: Buffer[] = [];
  let bytes = 0;
  const reader = response.body.getReader();
  while (true) {
    const { done, value: chunk } = await reader.read();
    if (done) break;
    bytes += chunk.length;
    if (bytes > 3_000_000) { await reader.cancel(); throw Error("outcome_directory_too_large"); }
    chunks.push(Buffer.from(chunk));
  }
  return outcomeLinks(Buffer.concat(chunks).toString("utf8"));
}

export class AlertContextCache {
  private readonly samples = new Map<number, Map<string, MarketProbabilityObservation>>();
  private links = new Map<string, string | null>();
  private refreshAt = 0;
  private expiresAt = 0;

  constructor(private readonly dailyHistory?: DailyAlertHistory) {}

  record(rows: MarketProbabilityObservation[]) {
    for (const row of rows) {
      const bucket = Date.parse(row.bucket_at);
      let samples = this.samples.get(bucket);
      if (!samples) this.samples.set(bucket, samples = new Map());
      if (!samples.has(row.market_identity_key)) samples.set(row.market_identity_key, row);
    }
  }

  refresh(markets: Market[], now = Date.now()) {
    for (const key of this.samples.keys()) {
      if (key < now - retentionMs) this.samples.delete(key);
    }
    const eligible = markets.filter(market => market.venue === "out" && !market.protocolNative && market.identityKey);
    if (now < this.refreshAt || !eligible.length) return;
    this.refreshAt = now + refreshMs;
    void directory().then(links => {
      this.links = links;
      this.expiresAt = now + refreshMs;
      const linked = (market: Market) => Boolean(links.get(market.identityKey!));
      console.info("outcome_directory_loaded", {
        eligibleMarkets: eligible.length,
        linkedMarkets: eligible.filter(linked).length,
        qualifiedEligible: eligible.filter(market => market.priceQuality === "qualified").length,
        qualifiedLinked: eligible.filter(market => market.priceQuality === "qualified" && linked(market)).length,
        ambiguousMarkets: eligible.filter(market => links.get(market.identityKey!) === null).length,
      });
    }).catch(() => {
      this.links.clear();
      console.warn("outcome_directory_unavailable", { eligibleMarkets: eligible.length });
    });
  }

  lookup(alert: Alert, market: Market, price: number, at: number): AlertContext | undefined {
    const key = market.identityKey;
    if (!key || key !== alert.market_identity_key || market.id !== alert.market_id) return;
    const moves: AlertContext["moves"] = {};
    const yesPrice = alert.outcome === "YES" ? price : 1 - price;
    for (const window of ["1h", "24h"] as const) {
      const { durationMs, toleranceMs } = MOVER_WINDOW_RULES[window];
      const referenceAt = window === "24h" ? Date.parse(market.priceObservedAt ?? "") : at;
      if (window === "24h" && (market.priceQuality !== "qualified" || !Number.isFinite(referenceAt))) continue;
      const target = referenceAt - durationMs;
      const candidates = new Map<number, MarketProbabilityObservation>();
      for (let bucket = bucketStart(target - toleranceMs); bucket <= target + toleranceMs; bucket += OBSERVATION_BUCKET_MS) {
        const row = this.samples.get(bucket)?.get(key);
        if (row) candidates.set(bucket, row);
      }
      if (window === "24h") {
        for (const row of this.dailyHistory?.rows(key, referenceAt) ?? []) {
          candidates.set(Date.parse(row.bucket_at), row);
        }
      }
      const distance = (row: MarketProbabilityObservation) => Math.abs(Date.parse(row.observed_at) - target);
      const nearest = [...candidates.values()].sort(
        (a, b) => distance(a) - distance(b) || (window === "1h"
          ? b.observed_at.localeCompare(a.observed_at)
          : Date.parse(b.observed_at) - Date.parse(a.observed_at)),
      );
      const currentObservedAt = new Date(referenceAt).toISOString();
      // For 24h use the same nearest candidate as the website's history RPC.
      for (const row of window === "24h" ? nearest.slice(0, 1) : nearest) {
        const [move] = calculateMovers({ markets: [{ ...market, yesPrice }], observations: [row],
          currentObservedAt, window, now: at });
        if (!move) continue;
        moves[window] = alert.outcome === "NO" && move.deltaPoints !== 0 ? -move.deltaPoints : move.deltaPoints;
        break;
      }
    }
    const url = market.venue === "out" && !market.protocolNative && Date.now() < this.expiresAt
      ? this.links.get(key) ?? undefined : undefined;
    return { market, moves, url };
  }
}
