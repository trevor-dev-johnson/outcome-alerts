import { MOVER_WINDOW_RULES, type Mover } from "@/lib/movers";
import type { MoversSnapshot } from "@/lib/movers-data";
import type { MarketSnapshot } from "@/lib/types";
import { CURRENT_PRICE_MAX_AGE_MS } from "@/lib/freshness";

export type MarketMovement24h = {
  deltaPoints: number;
  direction: "up" | "down" | "flat";
  currentObservedAt: string;
  historicalObservedAt: string;
};

export type MarketMovement24hByMarket = Record<string, MarketMovement24h>;

function finiteProbability(value: number | string | null | undefined) {
  if (value == null) return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric >= 0 && numeric <= 1 ? numeric : null;
}

function movementFromMover(
  mover: Mover,
  currentProbability: number,
  currentObservedAt: string,
): MarketMovement24h | null {
  if (mover.window !== "24h") return null;

  const currentAt = Date.parse(currentObservedAt);
  const historicalAt = Date.parse(mover.historicalObservedAt);
  const historicalProbability = finiteProbability(mover.historicalProbability);
  if (!Number.isFinite(currentAt) || !Number.isFinite(historicalAt) || historicalProbability == null) return null;

  const { durationMs, toleranceMs } = MOVER_WINDOW_RULES["24h"];
  const targetAt = currentAt - durationMs;
  if (Math.abs(historicalAt - targetAt) > toleranceMs) return null;

  const deltaPoints = Math.round((currentProbability - historicalProbability) * 100_000_000) / 1_000_000;
  return {
    deltaPoints,
    direction: deltaPoints > 0 ? "up" : deltaPoints < 0 ? "down" : "flat",
    currentObservedAt,
    historicalObservedAt: mover.historicalObservedAt,
  };
}

export function deriveMarketMovements24h(
  marketSnapshot: MarketSnapshot,
  moversSnapshot: MoversSnapshot,
): MarketMovement24hByMarket {
  const batchAt = Date.parse(marketSnapshot.fetchedAt);
  if (
    !Number.isFinite(batchAt) ||
    marketSnapshot.source !== "live" ||
    moversSnapshot.state !== "live" ||
    moversSnapshot.window !== "24h" ||
    Date.parse(moversSnapshot.fetchedAt ?? "") !== batchAt
  ) {
    return {};
  }

  const marketsById = new Map(marketSnapshot.markets.map((market) => [market.id, market]));
  const movements: MarketMovement24hByMarket = {};
  const duplicateIds = new Set<string>();

  for (const mover of moversSnapshot.movers) {
    if (duplicateIds.has(mover.marketId)) continue;
    if (Object.hasOwn(movements, mover.marketId)) {
      delete movements[mover.marketId];
      duplicateIds.add(mover.marketId);
      continue;
    }

    const market = marketsById.get(mover.marketId);
    if (market?.priceQuality !== "qualified" || !market.identityKey ||
      mover.marketIdentityKey !== market.identityKey || !market.priceObservedAt ||
      Date.parse(mover.currentObservedAt) !== batchAt) continue;

    const currentProbability = finiteProbability(market.yesPrice);
    const quoteAt = Date.parse(market.priceObservedAt);
    // The batch is timestamped with its oldest qualified quote.
    if (currentProbability == null || currentProbability !== mover.currentProbability ||
      !Number.isFinite(quoteAt) || quoteAt < batchAt || quoteAt - batchAt > CURRENT_PRICE_MAX_AGE_MS) continue;

    const movement = movementFromMover(mover, currentProbability, market.priceObservedAt);
    if (movement) movements[mover.marketId] = movement;
  }

  return movements;
}

export function formatMarketMovement24h(movement: MarketMovement24h | null | undefined) {
  if (!movement || !Number.isFinite(movement.deltaPoints)) return "24h unavailable";
  if (movement.deltaPoints > 0) return `24h +${movement.deltaPoints.toFixed(1)} pp`;
  if (movement.deltaPoints < 0) return `24h −${Math.abs(movement.deltaPoints).toFixed(1)} pp`;
  return "24h 0.0 pp";
}

export function describeMarketMovement24h(movement: MarketMovement24h | null | undefined) {
  if (!movement || !Number.isFinite(movement.deltaPoints)) return "24-hour YES probability change unavailable";
  const amount = Math.abs(movement.deltaPoints).toFixed(1);
  const direction = movement.deltaPoints > 0 ? "up" : movement.deltaPoints < 0 ? "down" : "unchanged at";
  return `24-hour YES probability change: ${direction} ${amount} percentage points`;
}
