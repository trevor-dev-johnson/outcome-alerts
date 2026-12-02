import type { Metadata } from "next";
import { MarketList } from "@/components/market-list";
import { ProductShell } from "@/components/product-shell";
import { getViewer } from "@/lib/auth";
import { getMarketsWithFallback } from "@/lib/hyperliquid/client";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Markets",
  robots: { index: false, follow: false, nocache: true },
};

export default async function MarketsPage() {
  const [{ markets, source, fetchedAt }, viewer] = await Promise.all([
    getMarketsWithFallback(),
    getViewer(),
  ]);

  return <ProductShell authenticated={Boolean(viewer)} current="markets">
    <main className="app-main markets-main" id="main"><div className="markets-shell">
      <MarketList initialMarkets={markets} initialSource={source} initialFetchedAt={fetchedAt} />
    </div></main>
  </ProductShell>;
}
