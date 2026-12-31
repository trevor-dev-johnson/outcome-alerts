import type { Alert, Market, MarketSource } from "@/lib/types";
import type { MarketHistory } from "@/lib/market-history-data";
import type { MarketMovement24h } from "@/lib/market-movements";
import { SITE_URL } from "@/lib/site";

type Base = { marketId: string; question: string; category?: string; observedAt?: string; identity?: string; sample?: true };
export type ShareCard = Base & (
  | { kind: "snapshot"; probability: number | null; delta?: number }
  | { kind: "mover"; probability: number; previous: number; window: "5m" | "1h" | "24h"; from: string }
  | { kind: "alert-set" | "triggered"; probability: number | null; side: "YES" | "NO"; direction: "above" | "below"; threshold: number }
);

export const validProbability = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
export const validTimestamp = (value: string | null | undefined): value is string =>
  Boolean(value && Number.isFinite(Date.parse(value)));
export const publicMarketLink = (marketId: string) => SITE_URL + "/markets/" + encodeURIComponent(marketId);

export function socialShareLinks(marketId: string) {
  if (!/^\d{1,120}$/.test(marketId)) return undefined;
  const query = new URLSearchParams({ url: publicMarketLink(marketId) });
  return {
    x: "https://x.com/intent/tweet?" + query,
    telegram: "https://t.me/share/url?" + query,
  };
}

export function marketShare(market: Market, source: MarketSource, movement?: MarketMovement24h): Extract<ShareCard, { kind: "snapshot" }> {
  const qualified = source === "live" && market.priceQuality === "qualified" &&
    validProbability(market.yesPrice) && validTimestamp(market.priceObservedAt);
  return {
    kind: "snapshot", marketId: market.id, question: market.name, category: market.category,
    probability: qualified ? market.yesPrice : null,
    ...(qualified ? { observedAt: market.priceObservedAt!, identity: market.identityKey } : {}),
    ...(qualified && movement && Date.parse(movement.currentObservedAt) === Date.parse(market.priceObservedAt!) && Number.isFinite(movement.deltaPoints)
      ? { delta: movement.deltaPoints } : {}),
  };
}

export function alertShare(alert: Alert, listedIdentity: string | undefined, current?: number | null, observedAt?: string): ShareCard | undefined {
  if (!listedIdentity || listedIdentity !== alert.market_identity_key || !validProbability(alert.threshold) ||
    !["YES", "NO"].includes(alert.outcome) || !["above", "below"].includes(alert.operator)) return;
  const base = { marketId: alert.market_id, question: alert.market_name, side: alert.outcome, direction: alert.operator, threshold: alert.threshold };
  if (alert.status === "active") return {
    ...base, kind: "alert-set", probability: validProbability(current) && validTimestamp(observedAt) ? current : null,
    ...(validProbability(current) && validTimestamp(observedAt) ? { observedAt, identity: listedIdentity } : {}),
  };
  const price = alert.last_observed_price;
  if (alert.status !== "triggered" || !validTimestamp(alert.triggered_at) || !validProbability(price) ||
    !(alert.operator === "above" ? price > alert.threshold : price < alert.threshold)) return;
  return { ...base, kind: "triggered", probability: price, observedAt: alert.triggered_at };
}

export function cardHistory(card: ShareCard, history?: MarketHistory) {
  if (!history || card.kind === "triggered") return [];
  const from = card.kind === "mover" ? Date.parse(card.from) : history.startAt;
  const end = Math.min(history.endAt, Date.parse(card.observedAt ?? ""));
  if (!Number.isFinite(from) || !Number.isFinite(end) || from >= end) return [];
  return history.segments.map(segment => segment.filter(([at, price]) =>
    at >= from && at <= end && validProbability(price)).map(([at, price]) =>
    [at, card.kind === "alert-set" && card.side === "NO" ? 1 - price : price] as const)).filter(segment => segment.length);
}

export const pct = (value: number) => (value * 100).toFixed(1) + "%";
export const snapshotProbability = (value: number | null) => value == null ? "Price unavailable" : pct(value);
export const sharePalette = { dark: "#0b1418", neutral: "#142329", up: "#75e8d0", down: "#f87171", text: "#edf6f6", muted: "#b9cdd0" };

export function shareObservationStamp(observedAt?: string) {
  if (!validTimestamp(observedAt)) return "";
  return new Intl.DateTimeFormat("en-US", {
    month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/New_York",
  }).format(new Date(observedAt)) + " ET";
}
export function crossingLabels(price: number, threshold: number) {
  for (let places = 1; places <= 15; places++) {
    const labels = [price, threshold].map(value => (value * 100).toFixed(places) + "%");
    if (labels[0] !== labels[1]) return labels;
  }
  return [price, threshold].map(value => String(value * 100) + "%");
}
export function signedPoints(n: number) {
  return (n > 0 ? "+" : n < 0 ? "−" : "") + Math.abs(n).toFixed(1);
}
export function suggestedPost(card: ShareCard) {
  const data = card.kind === "mover" ? `YES ${pct(card.previous)} → ${pct(card.probability)} (${signedPoints((card.probability - card.previous) * 100)} pp · ${card.window})`
    : card.kind === "triggered" ? `${card.side} crossed ${card.direction} ${crossingLabels(card.probability!, card.threshold)[1]}`
      : card.kind === "alert-set" ? `Watching ${card.side} cross ${card.direction} ${pct(card.threshold)}`
        : card.probability == null ? snapshotProbability(null) : `YES ${snapshotProbability(card.probability)}`;
  const asOf = validTimestamp(card.observedAt) ? " · " + new Date(card.observedAt).toISOString().slice(0, 16).replace("T", " ") + " UTC" : "";
  return `${card.sample ? "Sample · " : ""}${card.question}\n${data}${asOf}\n${publicMarketLink(card.marketId)}`;
}
