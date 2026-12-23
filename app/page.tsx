import type { Metadata } from "next";
import { cache, Suspense } from "react";
import Image from "next/image";
import Link from "next/link";
import { ArrowDown, ArrowRight, ArrowUp, BellRing, Check, Search, Send, SlidersHorizontal, TrendingUp } from "lucide-react";
import { PublicNav } from "@/components/public-nav";
import { getViewer } from "@/lib/auth";
import { formatProbability } from "@/lib/format";
import { getMarketsWithFallback } from "@/lib/hyperliquid/client";
import { canPresentMovers, formatDeltaPoints, formatObservedAt, landingMarketContext, MOVER_STATE_LABELS, selectLandingMarkets, settleForPresentation } from "@/lib/landing";
import { getMoversSnapshot } from "@/lib/movers-data";
import { DEFAULT_SOCIAL_IMAGE, homeJsonLd, SITE_DESCRIPTION, SITE_NAME, SITE_TITLE, SITE_URL } from "@/lib/site";
import styles from "./landing.module.css";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: { absolute: SITE_TITLE }, description: SITE_DESCRIPTION,
  alternates: { canonical: `${SITE_URL}/` },
  openGraph: { title: SITE_TITLE, description: SITE_DESCRIPTION, url: `${SITE_URL}/`, siteName: SITE_NAME, type: "website", locale: "en_US", images: [DEFAULT_SOCIAL_IMAGE] },
  twitter: { card: "summary_large_image", title: SITE_TITLE, description: SITE_DESCRIPTION, images: [DEFAULT_SOCIAL_IMAGE] },
};

const loadMarkets = cache(() => settleForPresentation(getMarketsWithFallback()));
const loadMovers = cache(() => settleForPresentation(getMoversSnapshot("24h")));

function DataUnavailable({ children }: { children: React.ReactNode }) {
  return <p className={styles.unavailable} role="status">{children}</p>;
}

async function LandingProductFrame() {
  const [snapshot, movers] = await Promise.all([loadMarkets(), loadMovers()]);
  const markets = selectLandingMarkets(snapshot, 5);
  const deltaById = new Map((movers?.movers ?? []).map((mover) => [mover.marketId, mover]));
  const observedAt = formatObservedAt(snapshot?.fetchedAt);
  const state = !snapshot ? "Unavailable" : snapshot.source === "live" ? "Live feed" : snapshot.source === "stale" ? "Last-known feed" : "Preview unavailable";
  const description = snapshot?.source === "stale"
    ? `Last-known probabilities${observedAt ? ` · observed ${observedAt}` : ""}`
    : snapshot?.source === "live" ? "Current outcome probabilities" : "Authoritative observations unavailable";

  return <div className={styles.productFrame} aria-label="oddsUp market interface preview">
    <div className={styles.frameTop}><span>oddsUp <i>/</i> Markets</span><span className={styles.feedState} data-source={snapshot?.source ?? "unavailable"}><b aria-hidden="true" />{state}</span></div>
    <div className={styles.frameBody}>
      <aside className={styles.frameRail} aria-hidden="true"><Image src="/brand/oddsup-mark.svg" alt="" width={25} height={25} /><Search size={17} /><TrendingUp size={17} /><BellRing size={17} /></aside>
      <div className={styles.marketPane}>
        <div className={styles.paneHead}><div><h2>Markets</h2><p>{description}</p></div><Search size={17} aria-hidden="true" /></div>
        {markets.length ? <div className={styles.marketTable} role="table" aria-label={description}>
          <div className={styles.tableHead} role="row"><span>Market</span><span>YES</span><span>24h change</span></div>
          {markets.map((market) => {
            const mover = deltaById.get(market.id);
            return <Link role="row" href={`/markets/${encodeURIComponent(market.id)}`} className={styles.marketRow} key={market.id}>
              <span role="cell"><strong>{market.name}</strong><small>{landingMarketContext(market)}</small></span>
              <strong role="cell">{formatProbability(market.yesPrice)}</strong>
              <span role="cell" className={mover ? mover.deltaPoints >= 0 ? styles.up : styles.down : styles.muted}>{mover ? formatDeltaPoints(mover.deltaPoints) : "—"}</span>
            </Link>;
          })}
        </div> : <DataUnavailable>{snapshot?.source === "preview" ? "Preview fallback values are not presented as observations. Open Markets to see the current data state." : "Market observations are temporarily unavailable."}</DataUnavailable>}
        <div className={styles.frameFoot}><span>{markets.length ? `${markets.length} verified markets` : "No observed prices shown"}</span><Link href="/markets">Open Markets</Link></div>
      </div>
      <aside className={styles.alertPane}><div className={styles.panelTitle}><Send size={17} aria-hidden="true" /><strong>Example notification</strong></div><div className={styles.telegramExample}><p>Threshold crossed</p><strong>[Market name]</strong><span>[YES or NO] crossed [above or below] [threshold].</span><span>Current probability: [observed probability]</span><small>Template preview · No message sent</small></div><div className={styles.activeRule}><BellRing size={15} aria-hidden="true" /><span><small>Alert rule</small><strong>YES crosses above 30%</strong><small>Delivery: Telegram</small></span></div></aside>
    </div>
  </div>;
}

function ProductFrameFallback() {
  return <div className={`${styles.productFrame} ${styles.frameLoading}`} aria-busy="true"><DataUnavailable>Loading the latest verified market state…</DataUnavailable></div>;
}

async function AlertConfigurationVisual() {
  const snapshot = await loadMarkets();
  const market = selectLandingMarkets(snapshot, 1)[0];
  return <div className={styles.visualStage}><div className={styles.setupCard}>
    <div className={styles.panelTitle}><BellRing size={17} aria-hidden="true" /><strong>Alert configuration</strong><span>Example</span></div>
    <dl><div><dt>Market</dt><dd>{market?.name ?? "Choose an available market"}</dd></div><div><dt>Outcome</dt><dd>YES</dd></div><div><dt>Trigger</dt><dd>Crosses above 70%</dd></div><div><dt>Delivery</dt><dd>Telegram</dd></div></dl>
    <p><BellRing size={14} aria-hidden="true" /> Notify me when YES crosses above 70%.</p><span>Configuration example · No alert is created</span>
  </div></div>;
}

async function LandingMoversVisual() {
  const snapshot = await loadMovers();
  const present = canPresentMovers(snapshot);
  const observedAt = formatObservedAt(snapshot?.fetchedAt);
  return <div className={styles.visualStage}><div className={styles.moversPanel}>
    <div className={styles.panelTitle}><TrendingUp size={17} aria-hidden="true" /><strong>Movers</strong><span>24h</span></div>
    <div className={styles.moversSubhead}><span>24-hour probability changes</span><span>{snapshot ? MOVER_STATE_LABELS[snapshot.state] : "Unavailable"}</span></div>
    {present ? <div className={styles.moversGrid}>{snapshot!.movers.slice(0, 4).map((mover) => {
      const Direction = mover.deltaPoints >= 0 ? ArrowUp : ArrowDown;
      return <Link href={`/markets/${encodeURIComponent(mover.marketId)}`} key={mover.marketId}><span><small>{mover.category ?? "HIP-4"}</small><Direction size={14} aria-hidden="true" /></span><strong>{mover.marketName}</strong><div><b>{formatProbability(mover.currentProbability)}</b><em className={mover.deltaPoints >= 0 ? styles.up : styles.down}>{formatDeltaPoints(mover.deltaPoints)}</em></div></Link>;
    })}</div> : <DataUnavailable>{snapshot ? MOVER_STATE_LABELS[snapshot.state] : "Movement data is temporarily unavailable"}. Actual changes appear only after a trustworthy 24-hour comparison is available.</DataUnavailable>}
    <div className={styles.moversFoot}><span>{observedAt ? `Observed ${observedAt}` : "No observation time available"}</span><Link href="/movers">View all movers <ArrowRight size={12} /></Link></div>
  </div></div>;
}

export default async function Home() {
  const viewer = await getViewer();
  const alertHref = viewer ? "/markets" : "/login?next=%2Fmarkets";
  return <>
    <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(homeJsonLd).replace(/</g, "\\u003c") }} />
    <PublicNav authenticated={Boolean(viewer)} />
    <main className={styles.landing} id="main">
      <section className={`${styles.hero} shell`} aria-labelledby="home-title">
        <div className={styles.heroCopy}><h1 id="home-title">Know the moment<br /><span>the odds move.</span></h1><p>Save probability thresholds for Hyperliquid HIP-4 outcome markets. Telegram alert delivery is temporarily suspended.</p><div className={styles.actions}><Link className="btn btn-primary" href={alertHref}>Set an alert</Link><Link className="btn btn-quiet" href="/markets">Explore markets <ArrowRight size={16} aria-hidden="true" /></Link></div></div>
        <Suspense fallback={<ProductFrameFallback />}><LandingProductFrame /></Suspense>
      </section>
      <section className={`${styles.steps} shell`} aria-label="How oddsUp works"><article><Search size={19} aria-hidden="true" /><span><h2>Pick any HIP-4 market</h2><p>Find the outcome you want to follow.</p></span></article><article><SlidersHorizontal size={19} aria-hidden="true" /><span><h2>Set your own level</h2><p>Choose YES or NO and a probability.</p></span></article><article><Send size={19} aria-hidden="true" /><span><h2>Telegram delivery suspended</h2><p>Saved alerts are not currently evaluated or delivered.</p></span></article></section>
      <section className={`${styles.feature} shell`} id="alerts" aria-labelledby="alerts-title"><div className={styles.featureCopy}><h2 id="alerts-title">Save the level you care about<span>.</span></h2><p>Choose a market, an outcome and a threshold. Alert evaluation and Telegram delivery remain suspended during production validation.</p><Link href={alertHref}>Set an alert <ArrowRight size={15} /></Link></div><Suspense fallback={<div className={styles.visualStage}><DataUnavailable>Loading available markets…</DataUnavailable></div>}><AlertConfigurationVisual /></Suspense></section>
      <section className={`${styles.feature} ${styles.reverse} shell`} id="moving" aria-labelledby="moving-title"><div className={styles.featureCopy}><h2 id="moving-title">See what’s moving<span>.</span></h2><p>Explore rising and falling outcome probabilities across an exact 24-hour comparison window. Movers shows only observed production samples.</p><Link href="/movers">View all movers <ArrowRight size={15} /></Link></div><Suspense fallback={<div className={styles.visualStage}><DataUnavailable>Loading verified 24-hour movement data…</DataUnavailable></div>}><LandingMoversVisual /></Suspense></section>
      <section className={`${styles.feature} shell`} id="delivery" aria-labelledby="delivery-title"><div className={styles.featureCopy}><h2 id="delivery-title">Telegram connection is available<span>.</span></h2><p>You can connect Telegram to your oddsUp account, but threshold evaluation and delivery are temporarily suspended. Free to use and watch-only, with no wallet connection; the preview shows the intended format only.</p><span className={styles.deliveryLine}><Send size={17} /> Telegram delivery suspended</span></div><div className={`${styles.visualStage} ${styles.phoneStage}`}><div className={styles.phone}><div className={styles.phoneHead}><Send size={17} /><span><strong>oddsUp</strong><small>Telegram alerts</small></span><em>Example</em></div><div className={styles.phoneChat}><small>EXAMPLE NOTIFICATION</small><div><span>Threshold crossed</span><strong>[Market name]</strong><p>[YES or NO] crossed [above or below] [threshold].</p><b>Current probability: [observed probability]</b><em>Template preview · Not delivered</em></div></div></div></div></section>
      <section className={`${styles.faq} shell`} id="faq" aria-labelledby="faq-title"><div><h2 id="faq-title">Frequently asked<br />questions<span>.</span></h2><p>Everything you need to know about monitoring with oddsUp.</p></div><div className={styles.faqList}><details><summary>What is oddsUp?</summary><p>oddsUp monitors Hyperliquid HIP-4 outcome market probabilities and lets you save threshold alerts. Crossing evaluation and Telegram delivery are temporarily suspended.</p></details><details><summary>Is oddsUp free?</summary><p>Yes. oddsUp is currently free to use.</p></details><details><summary>Does oddsUp trade or access my wallet?</summary><p>No. oddsUp is watch-only. It does not execute trades, connect to your wallet or access funds.</p></details><details><summary>How are alerts delivered?</summary><p>Telegram is the intended delivery channel, but alert evaluation and delivery are currently suspended.</p></details><details><summary>Is oddsUp affiliated with Hyperliquid?</summary><p>No. oddsUp is an independent monitoring tool and is not affiliated with, endorsed by or operated by Hyperliquid.</p></details></div></section>
      <section className={styles.closing} aria-labelledby="closing-title"><div className="shell"><h2 id="closing-title">Save your first threshold<span>.</span></h2><p>Pick a market and set your level. Telegram delivery is temporarily suspended.</p><Link href={alertHref} className="btn btn-primary">Set an alert <ArrowRight size={16} /></Link></div></section>
      <footer className={styles.footer}><div className="shell"><div className={styles.footerGrid}><div><Image src="/brand/oddsup-lockup.svg" alt="oddsUp" width={118} height={30} /><p>Watch-only outcome market monitoring. Telegram delivery is temporarily suspended. Independent from Hyperliquid.</p></div><nav aria-label="Product"><strong>Product</strong><Link href="/markets">Markets</Link><Link href="/movers">Movers</Link><Link href={alertHref}>Alerts</Link></nav><nav aria-label="Company"><strong>Company</strong><Link href="/about">About</Link><Link href="/#faq">FAQ</Link></nav><nav aria-label="Legal"><strong>Legal</strong><Link href="/privacy">Privacy</Link><Link href="/terms">Terms</Link></nav></div><div className={styles.footerBottom}><span>© {new Date().getUTCFullYear()} oddsUp</span><p><Check size={13} /> Watch-only · No wallet access · No trade execution</p></div></div></footer>
    </main>
  </>;
}
