import { describe, expect, it } from "vitest";
import {
  MAX_ABSOLUTE_SPREAD,
  MAX_BOOK_AGE_MS,
  qualifyMarketPrice,
  type BookQuote,
} from "./price-quality";

const market = { yesCoin: "#10", noCoin: "#11" };
const NOW = Date.parse("2026-12-06T14:26:00.000Z");

function quote(coin: string, bestBid: number | null, bestAsk: number | null, observedAt = NOW): BookQuote {
  return { coin, bestBid, bestAsk, observedAt };
}

function qualify(...quotes: BookQuote[]) {
  return qualifyMarketPrice(market, new Map(quotes.map((value) => [value.coin, value])), NOW);
}

describe("unified market price qualification", () => {
  it("derives a probability from one fresh, two-sided, tight book", () => {
    const result = qualify(quote("#10", 0.74, 0.80));
    expect(result).toEqual(expect.objectContaining({
      quality: "qualified",
      provenance: "hyperliquid-bbo-yes",
      yesProbability: 0.77,
    }));
    if (result.quality === "qualified") {
      expect(result.noProbability).toBeCloseTo(0.23);
      expect(result.maxSpread).toBeCloseTo(0.06);
    }
  });

  it("uses both complementary books when they agree", () => {
    expect(qualify(quote("#10", 0.74, 0.78), quote("#11", 0.22, 0.26))).toEqual(expect.objectContaining({
      quality: "qualified",
      provenance: "hyperliquid-bbo-dual",
      yesProbability: 0.76,
      noProbability: 0.24,
    }));
  });

  it("rejects the wide book that can manufacture a near-50% midpoint", () => {
    expect(qualify(quote("#10", 0.0077, 0.99))).toEqual({
      quality: "unqualified",
      reason: "wide-spread",
    });
  });

  it("rejects missing, one-sided, crossed, malformed, stale, and future books", () => {
    expect(qualify()).toEqual({ quality: "unqualified", reason: "missing" });
    expect(qualify(quote("#10", 0.4, null))).toEqual({ quality: "unqualified", reason: "one-sided" });
    expect(qualify(quote("#10", 0.6, 0.5))).toEqual({ quality: "unqualified", reason: "crossed" });
    expect(qualify(quote("#10", Number.NaN, 0.5))).toEqual({ quality: "unqualified", reason: "malformed" });
    expect(qualify(quote("#10", 0.4, 0.5, NOW - MAX_BOOK_AGE_MS - 1))).toEqual({ quality: "unqualified", reason: "stale" });
    expect(qualify(quote("#10", 0.4, 0.5, NOW + 2_001))).toEqual({ quality: "unqualified", reason: "future" });
  });

  it("allows a valid NO book when the YES book is genuinely missing", () => {
    expect(qualify(quote("#11", 0.22, 0.26))).toEqual(expect.objectContaining({
      quality: "qualified",
      provenance: "hyperliquid-bbo-no",
      yesProbability: 0.76,
    }));
  });

  it.each([
    ["crossed", 0.70, 0.60, NOW],
    ["malformed", Number.NaN, 0.50, NOW],
    ["one-sided", 0.40, null, NOW],
    ["wide-spread", 0.10, 0.90, NOW],
    ["stale", 0.49, 0.51, NOW - MAX_BOOK_AGE_MS - 1],
    ["future", 0.49, 0.51, NOW + 2_001],
  ] as const)("rejects a present %s companion book in either orientation", (reason, bid, ask, observedAt) => {
    expect(qualify(quote("#10", 0.49, 0.51), quote("#11", bid, ask, observedAt)))
      .toEqual({ quality: "unqualified", reason });
    expect(qualify(quote("#10", bid, ask, observedAt), quote("#11", 0.49, 0.51)))
      .toEqual({ quality: "unqualified", reason });
  });

  it("accepts the spread boundary and rejects anything wider", () => {
    expect(qualify(quote("#10", 0.4, 0.4 + MAX_ABSOLUTE_SPREAD)).quality).toBe("qualified");
    expect(qualify(quote("#10", 0.4, 0.4 + MAX_ABSOLUTE_SPREAD + 0.000001)))
      .toEqual({ quality: "unqualified", reason: "wide-spread" });
  });

  it("rejects individually valid books when their implied probabilities disagree", () => {
    expect(qualify(quote("#10", 0.7, 0.74), quote("#11", 0.4, 0.44))).toEqual({
      quality: "unqualified",
      reason: "inconsistent-sides",
    });
  });

  it("never substitutes a missing value with 50%", () => {
    expect(qualify(quote("#10", null, null))).toEqual({ quality: "unqualified", reason: "one-sided" });
  });
});
