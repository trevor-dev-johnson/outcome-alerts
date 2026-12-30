import { afterEach, describe, expect, it, vi } from "vitest";
import type { Alert } from "@/lib/types";
import { assembleCanonicalMarkets, type OutcomeMetadata } from "@/lib/market-identity";
import { bucketStart, type MarketProbabilityObservation } from "@/lib/movers";
import { AlertContextCache, outcomeLinks } from "./alert-context";
import { DailyAlertHistory } from "./daily-alert-history";
import { renderAlert } from "./telegram";

const now = Date.parse("2026-12-29T15:00:00Z");
const hour = 3_600_000;
const sides = [{ name: "Yes" }, { name: "No" }];
const participant = {
  outcome: 89442, name: "template:sportsContestParticipant2", description: "participant:Ipswich Town",
  quoteToken: "USDC", venue: "out", sideSpecs: sides,
};
const metadata: OutcomeMetadata = {
  outcomes: [participant, { outcome: 89441, name: "Fallback" }, {
    outcome: 81143, name: "template:sportsContestWinner", quoteToken: "USDC", venue: "out",
    sideSpecs: [{ name: "template:{shortNameA}" }, { name: "template:{shortNameB}" }],
    description: "competition:NFL|sport:Football|shortNameA:DET|shortNameB:NYG|participantA:Detroit Lions|participantB:New York Giants|scheduledStart:20261230-2015|resolutionDeadline:20270330-2015",
  }],
  questions: [{
    question: 911, name: "template:sportsContestResult",
    description: "competition:English Premier League|participantA:Ipswich Town|participantB:Chelsea|scheduledStart:20261230-2015|resolutionDeadline:20270330-2015",
    fallbackOutcome: 89441, namedOutcomes: [89442],
  }],
};
const catalog = assembleCanonicalMarkets(metadata);
const key = catalog.find(m => m.id === "89442")!.identityKey!;
const standalone = catalog.find(m => m.id === "81143")!.identityKey!;
const market = {
  ...catalog.find(m => m.id === "89442")!,
  name: "Will Ipswich Town beat Chelsea in EPL on Dec 30, 2026?",
  yesPrice: 0.4, noPrice: 0.6, priceQuality: "qualified" as const,
  priceObservedAt: new Date(now).toISOString(),
  priceContinuityStartedAt: new Date(now - 25 * hour).toISOString(),
};
const alert = {
  market_id: market.id, market_identity_key: key, market_name: market.name,
  outcome: "NO", operator: "above", threshold: 0.55,
} as Alert;
const path = "/markets/sports/q911-epl-ipswich-town-vs-chelsea?outcome=89442";
function page(markup: string, data = metadata) {
  const query = { dehydratedAt: now, state: { data }, queryKey: ["hyperliquid", "outcomeMeta"] };
  const flight = JSON.stringify([query, { dehydratedAt: now, state: {} }]);
  return markup + '<script>self.__next_f.push(' + JSON.stringify([1, flight]) + ')</script>';
}
const anchor = '<a href="' + path + '">Game</a>';
function row(at: number, probability: number): MarketProbabilityObservation {
  return {
    market_id: market.id, market_identity_key: key, observed_at: new Date(at).toISOString(),
    bucket_at: new Date(bucketStart(at)).toISOString(), ingested_at: new Date(at).toISOString(),
    continuity_started_at: market.priceContinuityStartedAt, yes_probability: probability,
  };
}
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("Telegram context", () => {
  it("requires the verified outcome and parent IDs and omits ambiguous and foreign routes", () => {
    const single = "/markets/sports/o81143-nfl-detroit-lions-vs-new-york-giants";
    const links = outcomeLinks(page(anchor + '<a href="' + single + '">NFL</a>'));
    expect(links.get(standalone)).toBe("https://outcome.xyz" + single);
    expect(links.get(key)).toBe("https://outcome.xyz" + path);
    expect(outcomeLinks(page(anchor + anchor.replace("-ipswich", "-other"))).get(key)).toBeNull();
    for (const invalid of ["https://example.org" + path, path + "&next=bad", path.replace("q911", "q912"),
      "/markets/sports/q911", "/markets/sports/o89442-wrong-route", "/markets/sports/unknown?outcome=89442"]) {
      expect(outcomeLinks(page(anchor.replace(path, invalid))).size).toBe(0);
    }
    expect(outcomeLinks(page(anchor.replace("href", "data-href"))).size).toBe(0);
    expect(outcomeLinks(page("<!--" + anchor + "-->")).size).toBe(0);
    expect(() => outcomeLinks(anchor)).toThrow("outcome_metadata_missing");
  });

  it("recognizes the venue’s exact expanded team labels without allowing a side swap", () => {
    const single = '<a href="/markets/sports/o81143-nfl-detroit-lions-vs-new-york-giants">NFL</a>';
    function override(names: string[]) {
      return { ...metadata, outcomes: metadata.outcomes!.map(item => item.outcome === 81143
        ? { ...item, sideSpecs: names.map(name => ({ name })) } : item) };
    }
    expect(outcomeLinks(page(single, override(["DET", "NYG"]))).has(standalone)).toBe(true);
    expect(outcomeLinks(page(single, override(["NYG", "DET"]))).size).toBe(0);
    expect(outcomeLinks(page(single, override(["DET", "NYJ"]))).size).toBe(0);
  });

  it("binds routes to canonical identity and rejects a replaced market reusing the same ID", () => {
    const replacement = { ...metadata, questions: metadata.questions!.map(question => ({
      ...question, description: question.description!.replace("20261230", "20261231"),
    })) };
    const links = outcomeLinks(page(anchor, replacement));
    expect(links.size).toBe(1);
    expect(links.has(key)).toBe(false);
  });

  it("uses the first durable observation per bucket, keeps movement side-specific and checks continuity", () => {
    const cache = new AlertContextCache();
    cache.record([row(now - 24 * hour, 0.65), row(now - hour, 0.5), row(now - hour + 1, 0.1)]);
    expect(cache.lookup(alert, market, 0.6, now)?.moves).toEqual({ "1h": 10, "24h": 25 });
    expect(cache.lookup({ ...alert, outcome: "YES" }, market, 0.4, now)?.moves).toEqual({ "1h": -10, "24h": -25 });
    expect(cache.lookup(alert, { ...market, priceContinuityStartedAt: new Date(now).toISOString() }, 0.6, now)?.moves).toEqual({ "24h": 25 });
    expect(cache.lookup(alert, { ...market, identityKey: "different" }, 0.6, now)).toBeUndefined();
  });

  it("loads durable 24h history after a cold restart without reading on the crossing path", async () => {
    let completeRead!: (rows: ReturnType<typeof row>[]) => void;
    const read = vi.fn(() => new Promise<ReturnType<typeof row>[]>(resolve => { completeRead = resolve; }));
    const history = new DailyAlertHistory(read);
    const cache = new AlertContextCache(history);
    const current = { ...market, priceContinuityStartedAt: new Date(now - 30_000).toISOString() };
    const warming = history.warm([key, key], now);
    expect(cache.lookup(alert, current, 0.6, now)?.moves).toEqual({});
    expect(read).toHaveBeenCalledOnce();
    completeRead([row(now - 24 * hour, 0.52)]);
    await warming;
    expect(cache.lookup(alert, current, 0.6, now)?.moves).toEqual({ "24h": 12 });
    expect(cache.lookup({ ...alert, outcome: "YES" }, current, 0.4, now)?.moves).toEqual({ "24h": -12 });
    expect(cache.lookup(alert, { ...current, priceQuality: "unverified" }, 0.6, now)?.moves).toEqual({});
    expect(cache.lookup(alert, { ...current, priceObservedAt: new Date(now - 60_001).toISOString() }, 0.6, now)?.moves).toEqual({});
    expect(read).toHaveBeenCalledOnce();
  });

  it("checks the entire history window and omits samples ingested too late", () => {
    const cache = new AlertContextCache();
    cache.record([{ ...row(now - hour, 0.9), ingested_at: new Date(now + 1).toISOString() },
      row(now - 24 * hour + 9 * 60_000, 0.4), row(now - hour + 6 * 60_000, 0.6)]);
    expect(cache.lookup(alert, market, 0.6, now)?.moves).toEqual({ "24h": 0 });
  });

  it("shows oddsUp alone until the directory resolves, then expires links on failure", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    const fetcher = vi.fn().mockResolvedValueOnce(new Response(page(anchor), { headers: { "content-type": "text/html" } }))
      .mockRejectedValueOnce(new Error("offline"));
    vi.stubGlobal("fetch", fetcher);
    const cache = new AlertContextCache();
    const message = () => renderAlert(alert, 0.6, cache.lookup(alert, market, 0.6, Date.now()));
    cache.refresh([market]);
    expect(message().buttons).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(5);
    expect(message().buttons[0][0]).toMatchObject({ url: "https://outcome.xyz" + path });
    expect(message().text).toContain("Ipswich Town not to win · 60.0% at crossing");
    expect(message().text).not.toContain("24h");
    expect(cache.lookup(alert, { ...market, venue: "other" }, 0.6, now)?.url).toBeUndefined();
    await vi.advanceTimersByTimeAsync(600_000);
    cache.refresh([market]);
    await vi.advanceTimersByTimeAsync(1);
    expect(message().buttons).toHaveLength(1);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("escapes Telegram markup and preserves zero movement", () => {
    const result = renderAlert(alert, 0.6, { market: { ...market, name: "A & B < C" }, moves: { "1h": 0 } });
    expect(result.text).toContain("A &amp; B &lt; C");
    expect(result.text).toContain("1h 0.0 pp");
    expect(result.text).toContain("Crossed above 55.0%");
  });
});
