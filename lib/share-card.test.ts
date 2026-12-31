import { describe, expect, it } from "vitest";
import { alertShare, cardHistory, crossingLabels, marketShare, socialShareLinks, shareObservationStamp, suggestedPost } from "./share-card";
import type { Alert, Market } from "./types";

const market: Market = { id:"42", identityKey:"hip4:42:"+"a".repeat(64), name:"Test market", yesCoin:"#420", noCoin:"#421", yesPrice:.4, noPrice:.6, priceQuality:"qualified", priceObservedAt:"2026-12-31T00:10:00Z" };
const alert: Alert = { id:"private-alert", user_id:"private-user", market_id:"42", market_identity_key:market.identityKey, market_name:market.name, outcome:"NO", operator:"above", threshold:.55, status:"triggered", arm_generation:1,last_observed_price:.6,triggered_at:"2026-12-31T00:10:00Z",created_at:"",updated_at:"" };
describe("share data", () => {
  it("withholds stale or unqualified prices", () => {
    expect(marketShare(market,"stale")).toMatchObject({kind:"snapshot",probability:null});
    expect(marketShare({...market,priceQuality:"unverified"},"live")).not.toHaveProperty("identity");
  });
  it("excludes private identifiers and verifies the alert identity and direction", () => {
    const card = alertShare(alert,market.identityKey)!;
    expect(card).toMatchObject({ kind:"triggered", side:"NO", probability:.6 });
    expect(JSON.stringify(card)+suggestedPost(card)).not.toMatch(/private-alert|private-user|hip4:/);
    expect(alertShare({...alert,operator:"below"},market.identityKey)).toBeUndefined();
    expect(alertShare(alert,"replacement")).toBeUndefined();
    expect(new Set(crossingLabels(.5500001,.55)).size).toBe(2);
  });
  it("flips NO history while retaining times, gaps and actual values", () => {
    const card=alertShare({...alert,status:"active"},market.identityKey,.6,market.priceObservedAt!)!;
    expect(cardHistory(card,{startAt:0,endAt:Date.parse(market.priceObservedAt!),partial:true,continuityInterrupted:true,segments:[[[1,.25]],[[5,.5]]]})).toEqual([[[1,.75]],[[5,.5]]]);
    expect(cardHistory(card)).toEqual([]);
  });
  it("reuses only movement bound to the quote instant, including genuine zero", () => {
    const movement = { deltaPoints: 0, direction: "flat" as const, currentObservedAt: "2026-12-31T00:10:00.000Z", historicalObservedAt: "2026-12-30T00:10:00.000Z" };
    expect(marketShare(market, "live", movement)).toMatchObject({ delta: 0 });
    expect(marketShare(market, "live", { ...movement, currentObservedAt: "2026-12-31T00:09:59Z" })).not.toHaveProperty("delta");
    expect(marketShare({ ...market, priceObservedAt: "invalid" }, "live", movement)).toMatchObject({ probability: null });
    expect(shareObservationStamp("invalid")).toBe("");
  });

  it("passes only the canonical market URL to external share providers", () => {
    const card = alertShare(alert, market.identityKey)!;
    const links = socialShareLinks(card.marketId)!;
    for (const [link, origin] of [[links.x, "https://x.com"], [links.telegram, "https://t.me"]]) {
      const parsed = new URL(link);
      expect(parsed.origin).toBe(origin);
      expect([...parsed.searchParams]).toEqual([["url", "https://oddsup.xyz/markets/42"]]);
    }
    expect(socialShareLinks("42#private-alert")).toBeUndefined();
  });

  it("preserves zero and negative movement in suggested posts", () => {
    const card = { kind:"mover", marketId:"42", question:market.name, previous:.4, probability:.4, window:"5m", from:"" } as const;
    expect(suggestedPost(card)).toContain("0.0 pp · 5m");
    expect(suggestedPost({...card,probability:.35})).toContain("−5.0 pp");
  });
});
