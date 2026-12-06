import { deriveMarketMovements24h, type MarketMovement24hByMarket } from "@/lib/market-movements";
import type { MarketSparkline24hByMarket } from "@/lib/market-sparklines";
import { getMoversSnapshot } from "@/lib/movers-data";
import { getMarketsWithFallback } from "@/lib/hyperliquid/client";
import type { MarketSnapshot } from "@/lib/types";

export type MarketsPresentationSnapshot = MarketSnapshot & {
  movement24hByMarket: MarketMovement24hByMarket;
  sparkline24hByMarket: MarketSparkline24hByMarket;
};

export async function getMarketsPresentationSnapshot(): Promise<MarketsPresentationSnapshot> {
  const marketSnapshot = await getMarketsWithFallback();
  const moversSnapshot = await getMoversSnapshot("24h", Date.now(), marketSnapshot);

  const movement24hByMarket = deriveMarketMovements24h(marketSnapshot, moversSnapshot);

  return {
    ...marketSnapshot,
    movement24hByMarket,
    sparkline24hByMarket: {},
  };
}
