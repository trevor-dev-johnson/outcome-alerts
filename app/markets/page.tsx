import type { Metadata } from "next";
import { MarketList } from "@/components/market-list";
import { ProductShell } from "@/components/product-shell";
import { getViewer } from "@/lib/auth";
import { getMarketsPresentationSnapshot } from "@/lib/markets-data";
import { AnalyticsView } from "@/components/analytics-view";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Markets",
  robots: { index: false, follow: false, nocache: true },
};

export default async function MarketsPage() {
  const [{ markets, source, fetchedAt, volume24hUsd, movement24hByMarket, sparkline24hByMarket }, viewer] = await Promise.all([
    getMarketsPresentationSnapshot(),
    getViewer(),
  ]);

  return <ProductShell authenticated={Boolean(viewer)} current="markets" marketDataStatus={{ source, fetchedAt }}>
    <AnalyticsView event="markets_viewed" />
    <main className="app-main markets-main" id="main"><div className="markets-shell">
      <MarketList initialMarkets={markets} initialSource={source} initialFetchedAt={fetchedAt} initialVolume24hUsd={volume24hUsd} initialMovement24hByMarket={movement24hByMarket} initialSparkline24hByMarket={sparkline24hByMarket} />
    </div></main>
  </ProductShell>;
}
