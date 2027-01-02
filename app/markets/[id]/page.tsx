import type { Metadata } from "next";
import { cache } from "react";
import Link from "next/link";
import { AnalyticsView } from "@/components/analytics-view";
import { ArrowDownRight, ArrowLeft, ArrowRight, ArrowUpRight, BellRing, Info } from "lucide-react";
import { notFound } from "next/navigation";
import { AlertForm } from "@/components/alert-form";
import { ShareAction } from "@/components/share-action";
import { marketShare, publicMarketLink } from "@/lib/share-card";
import { MarketHistoryChart } from "@/components/market-history-chart";
import { ProductShell } from "@/components/product-shell";
import { formatProbability } from "@/lib/format";
import { getAuthContext } from "@/lib/auth";
import { getMarketsWithFallback } from "@/lib/hyperliquid/client";
import { formatVenueLabel } from "@/lib/market-discovery";
import { describeMarketMovement24h, formatMarketMovement24h } from "@/lib/market-movements";
import { getMarketsPresentationSnapshot } from "@/lib/markets-data";
import { getMarketHistorySeries } from "@/lib/market-history-data";
import { DEFAULT_SOCIAL_IMAGE, SITE_NAME } from "@/lib/site";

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
  const url = publicMarketLink(id);
  const image = market ? {
    url: url + "/social-image", width: 1200, height: 675, type: "image/png", alt: market.name,
  } : DEFAULT_SOCIAL_IMAGE;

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
      images: [image],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: [image],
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
  const history = snapshot.source === "live" && market.identityKey
    ? await getMarketHistorySeries(market.id, market.identityKey, snapshot.fetchedAt)
    : undefined;
  const MovementIcon = movement?.direction === "up"
    ? ArrowUpRight
    : movement?.direction === "down"
      ? ArrowDownRight
      : ArrowRight;
  const marketType = market.protocolNative
    ? "Hyperliquid"
    : market.venue
      ? formatVenueLabel(market.venue)
      : null;
  const probabilityLabel = snapshot.source === "live" ? "YES probability" : "Last known YES probability";

  return <ProductShell
    authenticated={Boolean(viewer)}
    current="markets"
    marketDataStatus={{ source: snapshot.source, fetchedAt: snapshot.fetchedAt }}
  >
    <AnalyticsView key={market.id} event="market_detail_viewed" />
    <main className="app-main detail-main" id="main"><div className="detail-shell">
      <Link href="/markets" className="detail-back"><ArrowLeft size={15} /> Back to markets</Link>
      <header className="lab-detail-title">
        <p>{market.category ?? "Outcome market"}{marketType && ` · ${marketType}`}</p>
        <div className="share-detail-heading"><h1>{market.name}</h1><ShareAction card={marketShare(market, snapshot.source, movement)} history={history} /></div>
      </header>
      <div className="lab-detail-grid"><div className="lab-detail-main">
        <section className="lab-detail-overview">
          <div className="detail-probability-summary">
            <div><p>{probabilityLabel}</p><div className="detail-probability-value"><strong>{formatProbability(market.yesPrice)}</strong>{movement && <span className={`detail-movement detail-movement-${movement.direction}`} aria-label={describeMarketMovement24h(movement)}><MovementIcon size={16} aria-hidden="true" />{formatMarketMovement24h(movement).replace(/^24h /, "")}</span>}</div></div>
            <div className="detail-volume"><span>24h volume</span><strong>{formatVolume24hUsd(market.volume24hUsd)}</strong></div>
          </div>
          {history ? <div className="detail-history">
            <div className="detail-history-head">
              <div>
                <div className="detail-history-heading">
                  <h2>YES probability history</h2>
                  {history.continuityInterrupted && <details className="detail-history-help">
                    <summary aria-label="About interruptions in price history">
                      <Info size={15} aria-hidden="true" />
                    </summary>
                    <p>Monitoring was interrupted. Chart lines stay separate across each interruption.</p>
                  </details>}
                </div>
                {history.partial && <p>Partial history</p>}
              </div>
              <span>24h</span>
            </div>
            <MarketHistoryChart history={history} movement={movement} />
          </div> : <div className="history-unavailable" role="status"><h2>24h history unavailable</h2></div>}
        </section>
        <div className="lab-outcome-prices" aria-label={`Current probabilities for ${market.name}`}><div><span>YES</span><strong>{formatProbability(market.yesPrice)}</strong></div><div><span>NO</span><strong>{formatProbability(market.noPrice)}</strong></div></div>
        {market.yesPrice != null && market.noPrice != null
          ? <p className="detail-meta">{snapshot.source === "live" ? "Live prices" : "Last-known prices"}</p>
          : <p className="notice" role="status">Live prices are unavailable for this market.</p>}
      </div>{viewer
        ? <AlertForm market={market} telegramConnected={Boolean(profile?.telegram_chat_id)} />
        : <aside className="form-panel alert-form-panel" id="alert-configuration">
            <div className="alert-panel-title"><BellRing size={18} aria-hidden="true" /><h2>Create an alert</h2></div>
            <Link className="btn btn-primary" href={loginHref}>Sign in to create alert</Link>
          </aside>}
      </div>
    </div></main>
  </ProductShell>;
}
