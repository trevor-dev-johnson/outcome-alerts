import type { Market } from "@/lib/types";
import { QUALIFIED_BOOK_MAX_AGE_MS } from "@/lib/freshness";

export const MAX_BOOK_AGE_MS = QUALIFIED_BOOK_MAX_AGE_MS;
export const MAX_ABSOLUTE_SPREAD = 0.10;
export const MAX_COMPLEMENT_DIVERGENCE = 0.05;
export const MAX_FUTURE_SKEW_MS = 2_000;

export type PriceQualityReason =
  | "qualified"
  | "missing"
  | "malformed"
  | "one-sided"
  | "crossed"
  | "wide-spread"
  | "stale"
  | "future"
  | "inconsistent-sides";

export type BookQuote = {
  coin: string;
  observedAt: number;
  bestBid: number | null;
  bestAsk: number | null;
};

type QualifiedSide = {
  midpoint: number;
  bestBid: number;
  bestAsk: number;
  spread: number;
  observedAt: number;
};

export type QualifiedMarketPrice = {
  quality: "qualified";
  reason: "qualified";
  provenance: "hyperliquid-bbo-yes" | "hyperliquid-bbo-no" | "hyperliquid-bbo-dual";
  yesProbability: number;
  noProbability: number;
  observedAt: number;
  yesBestBid: number | null;
  yesBestAsk: number | null;
  noBestBid: number | null;
  noBestAsk: number | null;
  maxSpread: number;
};

export type RejectedMarketPrice = {
  quality: "unqualified";
  reason: Exclude<PriceQualityReason, "qualified">;
};

export type MarketPriceQuality = QualifiedMarketPrice | RejectedMarketPrice;

function finiteProbability(value: number | null) {
  return value != null && Number.isFinite(value) && value >= 0 && value <= 1;
}

function qualifySide(
  quote: BookQuote | undefined,
  now: number,
  maxAgeMs: number,
): QualifiedSide | Exclude<PriceQualityReason, "qualified" | "inconsistent-sides"> {
  if (!quote) return "missing";
  if (!Number.isFinite(quote.observedAt)) return "malformed";
  const ageMs = now - quote.observedAt;
  if (ageMs < -MAX_FUTURE_SKEW_MS) return "future";
  if (ageMs > maxAgeMs) return "stale";
  if (quote.bestBid == null || quote.bestAsk == null) return "one-sided";
  if (!finiteProbability(quote.bestBid) || !finiteProbability(quote.bestAsk)) return "malformed";
  if (quote.bestBid > quote.bestAsk) return "crossed";
  const spread = quote.bestAsk - quote.bestBid;
  if (spread > MAX_ABSOLUTE_SPREAD) return "wide-spread";
  return {
    midpoint: (quote.bestBid + quote.bestAsk) / 2,
    bestBid: quote.bestBid,
    bestAsk: quote.bestAsk,
    spread,
    observedAt: quote.observedAt,
  };
}

function isQualifiedSide(value: ReturnType<typeof qualifySide>): value is QualifiedSide {
  return typeof value === "object";
}

const REASON_PRIORITY: Array<Exclude<PriceQualityReason, "qualified" | "inconsistent-sides">> = [
  "future",
  "stale",
  "malformed",
  "crossed",
  "wide-spread",
  "one-sided",
  "missing",
];

function strongestReason(...reasons: Array<Exclude<PriceQualityReason, "qualified" | "inconsistent-sides">>) {
  return REASON_PRIORITY.find((candidate) => reasons.includes(candidate)) ?? "missing";
}

export function qualifyMarketPrice(
  market: Pick<Market, "yesCoin" | "noCoin">,
  quotes: ReadonlyMap<string, BookQuote>,
  now = Date.now(),
  options: { maxAgeMs?: number } = {},
): MarketPriceQuality {
  if (!market.yesCoin || !market.noCoin || market.yesCoin === market.noCoin) {
    return { quality: "unqualified", reason: "malformed" };
  }

  const maxAgeMs = options.maxAgeMs ?? MAX_BOOK_AGE_MS;
  const yes = qualifySide(quotes.get(market.yesCoin), now, maxAgeMs);
  const no = qualifySide(quotes.get(market.noCoin), now, maxAgeMs);
  const qualifiedYes = isQualifiedSide(yes);
  const qualifiedNo = isQualifiedSide(no);

  if (!qualifiedYes && !qualifiedNo) {
    return { quality: "unqualified", reason: strongestReason(yes, no) };
  }

  // A missing companion differs from a received but invalid book.
  if (!qualifiedYes && yes !== "missing") {
    return { quality: "unqualified", reason: yes };
  }
  if (!qualifiedNo && no !== "missing") {
    return { quality: "unqualified", reason: no };
  }

  if (qualifiedYes && qualifiedNo) {
    const noImpliedYes = 1 - no.midpoint;
    if (Math.abs(yes.midpoint - noImpliedYes) > MAX_COMPLEMENT_DIVERGENCE) {
      return { quality: "unqualified", reason: "inconsistent-sides" };
    }
    const yesProbability = (yes.midpoint + noImpliedYes) / 2;
    return {
      quality: "qualified",
      reason: "qualified",
      provenance: "hyperliquid-bbo-dual",
      yesProbability,
      noProbability: 1 - yesProbability,
      observedAt: Math.min(yes.observedAt, no.observedAt),
      yesBestBid: yes.bestBid,
      yesBestAsk: yes.bestAsk,
      noBestBid: no.bestBid,
      noBestAsk: no.bestAsk,
      maxSpread: Math.max(yes.spread, no.spread),
    };
  }

  const side = qualifiedYes ? yes : no;
  if (!isQualifiedSide(side)) return { quality: "unqualified", reason: "malformed" };
  const yesProbability = qualifiedYes ? side.midpoint : 1 - side.midpoint;
  return {
    quality: "qualified",
    reason: "qualified",
    provenance: qualifiedYes ? "hyperliquid-bbo-yes" : "hyperliquid-bbo-no",
    yesProbability,
    noProbability: 1 - yesProbability,
    observedAt: side.observedAt,
    yesBestBid: qualifiedYes ? side.bestBid : null,
    yesBestAsk: qualifiedYes ? side.bestAsk : null,
    noBestBid: qualifiedNo ? side.bestBid : null,
    noBestAsk: qualifiedNo ? side.bestAsk : null,
    maxSpread: side.spread,
  };
}
