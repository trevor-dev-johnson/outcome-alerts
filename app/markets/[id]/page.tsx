import type { Metadata } from "next";
import { cache } from "react";
import Link from "next/link";
import { ArrowDownRight, ArrowLeft, ArrowRight, ArrowUpRight, BellRing } from "lucide-react";
import { notFound } from "next/navigation";
import { AlertForm } from "@/components/alert-form";
import { MarketHistoryChart } from "@/components/market-history-chart";
import { ProductShell } from "@/components/product-shell";
import { formatProbability } from "@/lib/format";
import { getAuthContext } from "@/lib/auth";
import { getMarketsWithFallback } from "@/lib/hyperliquid/client";
import { formatVenueLabel } from "@/lib/market-discovery";
import { describeMarketMovement24h, formatMarketMovement24h } from "@/lib/market-movements";
import { getMarketsPresentationSnapshot } from "@/lib/markets-data";
import { getMarketHistorySeries } from "@/lib/market-history-data";
import { DEFAULT_SOCIAL_IMAGE, SITE_NAME, SITE_URL } from "@/lib/site";
import { ALERT_DELIVERY_SUSPENDED_MESSAGE } from "@/lib/alert-delivery-status";

export const dynamic = "force-dynamic";

const getMarket = cache(async (id: string) => {
  const { markets } = await getMarketsWithFallback();
  return markets.find((item) => item.id === id) ?? null;
});

const getPresentationSnapshot = cache(getMarketsPresentationSnapshot);

function formatVolume24hUsd(value: number | null | undefined) {
  if (value == null || !Number.isFinite(value) || value < 0) return "Unavailable";
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(value);
}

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
  const [snapshot, { viewer, profile }] = await Promise.all([
    getPresentationSnapshot(),
    getAuthContext(),
  ]);
  const market = snapshot.markets.find((item) => item.id === id) ?? null;
  if (!market) notFound();
  const alertConfigurationPath = `/markets/${market.id}#alert-configuration`;
  const loginHref = `/login?next=${encodeURIComponent(alertConfigurationPath)}`;
  const movement = snapshot.source === "live" ? snapshot.movement24hByMarket[market.id] : undefined;
  const series = movement
    && market.identityKey && market.priceContinuityStartedAt
      ? await getMarketHistorySeries(market.id, market.identityKey, snapshot.fetchedAt, market.priceContinuityStartedAt)
      ?? snapshot.sparkline24hByMarket[market.id]
    : undefined;
  const MovementIcon = movement?.direction === "up"
    ? ArrowUpRight
    : movement?.direction === "down"
      ? ArrowDownRight
      : ArrowRight;
  const marketType = market.protocolNative
    ? "Protocol native"
    : market.venue
      ? formatVenueLabel(market.venue)
      : "Venue unavailable";
  const probabilityLabel = snapshot.source === "live" ? "YES probability" : "Last known YES probability";

  return <ProductShell
    authenticated={Boolean(viewer)}
    current="markets"
    marketDataStatus={{ source: snapshot.source, fetchedAt: snapshot.fetchedAt }}
  >
    <main className="app-main detail-main" id="main"><div className="detail-shell">
      <Link href="/markets" className="detail-back"><ArrowLeft size={15} /> Back to markets</Link>
      <header className="lab-detail-title">
        <p>{market.category ?? "HIP-4"} · {marketType}</p>
        <h1>{market.name}</h1>
      </header>
      <div className="lab-detail-grid"><div className="lab-detail-main">
        <section className="lab-detail-overview">
          <div className="detail-probability-summary">
            <div><p>{probabilityLabel}</p><div className="detail-probability-value"><strong>{formatProbability(market.yesPrice)}</strong>{movement && <span className={`detail-movement detail-movement-${movement.direction}`} aria-label={describeMarketMovement24h(movement)}><MovementIcon size={16} aria-hidden="true" />{formatMarketMovement24h(movement).replace(/^24h /, "")}</span>}</div></div>
            <div className="detail-volume"><span>24h volume</span><strong>{formatVolume24hUsd(market.volume24hUsd)}</strong></div>
          </div>
          {series && movement ? <div className="detail-history">
            <div className="detail-history-head"><div><h2>Probability history</h2><p>Actual YES observations</p></div><span>24h</span></div>
            <MarketHistoryChart series={series} movement={movement} />
          </div> : <div className="history-unavailable" role="status"><p>24h probability history</p><h2>Historical data unavailable</h2><p>Trustworthy 24-hour observations are not available for this market, so no chart is shown.</p></div>}
        </section>
        <div className="lab-outcome-prices" aria-label={`Current probabilities for ${market.name}`}><div><span>YES</span><strong>{formatProbability(market.yesPrice)}</strong></div><div><span>NO</span><strong>{formatProbability(market.noPrice)}</strong></div></div>
        {market.yesPrice != null && market.noPrice != null
          ? <p className="detail-meta">{snapshot.source === "live" ? "Live" : "Last known"} midpoint prices from Hyperliquid. These probabilities passed the qualification checks.</p>
          : <p className="notice" role="status">This market is present in the live catalog, but its probability is unavailable because the current observed order books have not passed every qualification check.</p>}
      </div>{viewer
        ? <AlertForm market={market} telegramConnected={Boolean(profile?.telegram_chat_id)} />
        : <aside className="form-panel alert-form-panel" id="alert-configuration">
            <div className="alert-panel-title"><BellRing size={18} aria-hidden="true" /><h2>Monitor this market</h2></div>
            <p className="alert-panel-copy">Sign in to save a probability crossing.</p>
            <div className="notice" role="status">{ALERT_DELIVERY_SUSPENDED_MESSAGE}</div>
            <Link className="btn btn-primary" href={loginHref}>Sign in to create alert</Link>
          </aside>}
      </div>
    </div></main>
  </ProductShell>;
}
