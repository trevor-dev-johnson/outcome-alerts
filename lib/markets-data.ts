import { deriveMarketMovements24h, type MarketMovement24hByMarket } from "@/lib/market-movements";
import { getMarketSparklines24h, type MarketSparkline24hByMarket } from "@/lib/market-sparklines";
import { getMoversSnapshot } from "@/lib/movers-data";
import { getMarketsWithFallback } from "@/lib/hyperliquid/client";
import type { MarketSnapshot } from "@/lib/types";

export type MarketsPresentationSnapshot = MarketSnapshot & {
  movement24hByMarket: MarketMovement24hByMarket;
  sparkline24hByMarket: MarketSparkline24hByMarket;
};

export async function getMarketsPresentationSnapshot(): Promise<MarketsPresentationSnapshot> {
  const [marketSnapshot, moversSnapshot] = await Promise.all([
    getMarketsWithFallback(),
    getMoversSnapshot("24h"),
  ]);

  const movement24hByMarket = deriveMarketMovements24h(marketSnapshot, moversSnapshot);
  const sparkline24hByMarket = await getMarketSparklines24h(marketSnapshot, movement24hByMarket);

  return {
    ...marketSnapshot,
    movement24hByMarket,
    sparkline24hByMarket,
  };
}
