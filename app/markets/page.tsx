import type { Metadata } from "next";
import { MarketList } from "@/components/market-list";
import { PublicNav } from "@/components/public-nav";
import { getViewer } from "@/lib/auth";
import { getMarketsWithFallback } from "@/lib/hyperliquid/client";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Markets",
  robots: { index: false, follow: false, nocache: true },
};

export default async function MarketsPage() {
  const [{ markets, source }, viewer] = await Promise.all([
    getMarketsWithFallback(),
    getViewer(),
  ]);

  return <>
    <PublicNav authenticated={Boolean(viewer)} current="markets" />
    <main className="app-main"><div className="shell">
      <header className="tide-page-head"><div><h1>Markets</h1><p>Discover and monitor active Hyperliquid HIP-4 outcome markets.</p></div><div className="source-label"><span className="status-dot" />{source === "live" ? "Live data" : source === "stale" ? "Last known data" : "Fallback data"}</div></header>
      <MarketList initialMarkets={markets} initialSource={source} />
    </div></main>
  </>;
}
