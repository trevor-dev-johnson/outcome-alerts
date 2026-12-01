import type { Metadata } from "next";
import { cache } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { notFound } from "next/navigation";
import { AlertForm } from "@/components/alert-form";
import { PublicNav } from "@/components/public-nav";
import { formatProbability } from "@/lib/format";
import { getAuthContext } from "@/lib/auth";
import { getMarketsWithFallback } from "@/lib/hyperliquid/client";
import { DEFAULT_SOCIAL_IMAGE, SITE_NAME, SITE_URL } from "@/lib/site";

export const dynamic = "force-dynamic";

const getMarket = cache(async (id: string) => {
  const { markets } = await getMarketsWithFallback();
  return markets.find((item) => item.id === id) ?? null;
});

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const market = await getMarket(id);
  const title = market ? `${market.name} | OddsUp` : "HIP-4 outcome market | OddsUp";
  const description = market
    ? `Follow “${market.name}” with live YES and NO probabilities, and create a Telegram threshold alert with oddsUp.`
    : "Track a Hyperliquid HIP-4 outcome market and create a Telegram probability threshold alert with oddsUp.";
  const url = `${SITE_URL}/markets/${encodeURIComponent(id)}`;

  return {
    title: { absolute: title },
    description,
    alternates: { canonical: url },
    robots: { index: false, follow: false, nocache: true },
    openGraph: {
      title,
      description,
      url,
      siteName: SITE_NAME,
      type: "website",
      locale: "en_US",
      images: [DEFAULT_SOCIAL_IMAGE],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: [DEFAULT_SOCIAL_IMAGE],
    },
  };
}

export default async function MarketDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [market, { viewer, profile }] = await Promise.all([
    getMarket(id),
    getAuthContext(),
  ]);
  if (!market) notFound();
  const alertConfigurationPath = `/markets/${market.id}#alert-configuration`;
  const loginHref = `/login?next=${encodeURIComponent(alertConfigurationPath)}`;

  return <>
    <PublicNav authenticated={Boolean(viewer)} current="markets" />
    <main className="app-main" id="main"><div className="shell">
      <Link href="/markets" className="detail-back"><ArrowLeft size={15} /> Back to markets</Link>
      <div className="detail-grid"><section className="market-overview"><p className="eyebrow">HIP-4 outcome · #{market.id}</p><h1 className="detail-question">{market.name}</h1>
        <div className="prob-pair"><div className="prob-hero"><span className="eyebrow">YES probability</span><strong>{formatProbability(market.yesPrice)}</strong></div><div className="prob-hero"><span className="eyebrow">NO probability</span><strong>{formatProbability(market.noPrice)}</strong></div></div>
        <p className="detail-meta">Live midpoint prices from Hyperliquid. Outcome prices are displayed as implied probabilities.</p>
        <div className="history-unavailable" role="status"><p className="eyebrow">Price history</p><h2>Historical data unavailable</h2><p>Historical probability data is not available from the production market feed. Current production prices are shown above without a synthetic chart.</p></div>
      </section>{viewer
        ? <AlertForm market={market} telegramConnected={Boolean(profile?.telegram_chat_id)} />
        : <aside className="form-panel" id="alert-configuration">
            <p className="eyebrow">New probability alert</p>
            <h2>Sign in to create alert</h2>
            <p className="muted">Sign in to choose a probability crossing and receive the alert through Telegram.</p>
            <Link className="btn btn-primary" href={loginHref}>Sign in to create alert</Link>
          </aside>}
      </div>
    </div></main>
  </>;
}
