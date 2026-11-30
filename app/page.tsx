import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight, BellRing, Search, Send, SlidersHorizontal, TrendingUp } from "lucide-react";
import { PublicNav } from "@/components/public-nav";
import { formatProbability } from "@/lib/format";
import { getViewer } from "@/lib/auth";
import { getMarketsWithFallback } from "@/lib/hyperliquid/client";
import { DEFAULT_SOCIAL_IMAGE, homeJsonLd, SITE_DESCRIPTION, SITE_NAME, SITE_TITLE, SITE_URL } from "@/lib/site";
import styles from "./landing.module.css";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: { absolute: SITE_TITLE },
  description: SITE_DESCRIPTION,
  alternates: { canonical: `${SITE_URL}/` },
  openGraph: { title: SITE_TITLE, description: SITE_DESCRIPTION, url: `${SITE_URL}/`, siteName: SITE_NAME, type: "website", locale: "en_US", images: [DEFAULT_SOCIAL_IMAGE] },
  twitter: { card: "summary_large_image", title: SITE_TITLE, description: SITE_DESCRIPTION, images: [DEFAULT_SOCIAL_IMAGE] },
};

export default async function Home() {
  const [viewer, snapshot] = await Promise.all([getViewer(), getMarketsWithFallback()]);
  const markets = snapshot.markets.filter((market) => market.yesPrice != null).slice(0, 4);
  const alertHref = viewer ? "/markets" : "/login?next=%2Fmarkets";
  const feedLabel = snapshot.source === "live" ? "Live feed" : snapshot.source === "stale" ? "Last-known feed" : "Preview feed";

  return <>
    <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(homeJsonLd).replace(/</g, "\\u003c") }} />
    <PublicNav authenticated={Boolean(viewer)} />

    <main className={styles.landing} id="main">

    <section className={`${styles.hero} shell`} aria-labelledby="home-title">
      <div className={styles.heroCopy}>
        <h1 id="home-title">Know the moment<br /><span>the odds move.</span></h1>
        <p>Set a probability alert for any Hyperliquid HIP-4 outcome market. Get notified on Telegram.</p>
        <div className={styles.actions}><Link className="btn btn-primary" href={alertHref}>Set an alert</Link><Link className="btn btn-quiet" href="/markets">Explore markets <ArrowRight size={16} aria-hidden="true" /></Link></div>
      </div>

      <div className={styles.productFrame} aria-label="Current oddsUp market interface">
        <div className={styles.frameTop}><span>oddsUp / Markets</span><span className={styles.feedState}><i aria-hidden="true" />{feedLabel}</span></div>
        <div className={styles.frameBody}>
          <aside className={styles.frameRail} aria-hidden="true"><Search size={18} /><TrendingUp size={18} /><BellRing size={18} /></aside>
          <div className={styles.marketPane}>
            <div className={styles.paneHead}><div><h2>Markets</h2><p>Current outcome probabilities</p></div><Search size={18} aria-hidden="true" /></div>
            <div className={styles.marketRows}>
              {markets.length ? markets.map((market) => <Link href={`/markets/${encodeURIComponent(market.id)}`} className={styles.marketRow} key={market.id}><span><strong>{market.name}</strong><small>{market.category ?? "HIP-4 outcome"}</small></span><span><small>YES</small><strong>{formatProbability(market.yesPrice)}</strong></span></Link>) : <p className={styles.unavailable}>Market prices are temporarily unavailable. The Markets page will show the durable fallback state.</p>}
            </div>
            <div className={styles.frameFoot}><span>{markets.length ? `${markets.length} current markets shown` : "Feed unavailable"}</span><Link href="/markets">Open Markets</Link></div>
          </div>
          <aside className={styles.alertPane}><BellRing size={20} aria-hidden="true" /><p>Probability alerts</p><h3>Choose the crossing that matters.</h3><dl><div><dt>Outcome</dt><dd>YES or NO</dd></div><div><dt>Condition</dt><dd>Above or below</dd></div><div><dt>Delivery</dt><dd>Telegram</dd></div></dl><Link href={alertHref}>Set an alert <ArrowRight size={14} aria-hidden="true" /></Link></aside>
        </div>
      </div>
    </section>

    <section className={`${styles.steps} shell`} aria-label="How oddsUp works">
      <article><Search size={21} aria-hidden="true" /><h2>Pick any HIP-4 market</h2><p>Find the live outcome you want to follow.</p></article>
      <article><SlidersHorizontal size={21} aria-hidden="true" /><h2>Set your own level</h2><p>Choose YES or NO and an exact probability.</p></article>
      <article><Send size={21} aria-hidden="true" /><h2>Get pinged on Telegram</h2><p>Receive one notification when the level is crossed.</p></article>
    </section>

    <section className={`${styles.feature} shell`} id="alerts" aria-labelledby="alerts-title">
      <div className={styles.featureCopy}><h2 id="alerts-title">Alerts that fire when the level crosses<span>.</span></h2><p>Choose a market, an outcome and the level you care about. oddsUp watches for the crossing so you do not have to keep refreshing.</p><Link href={alertHref}>Set an alert <ArrowRight size={15} aria-hidden="true" /></Link></div>
      <div className={styles.rulePanel}><div className={styles.panelTitle}><BellRing size={18} aria-hidden="true" /><strong>Alert configuration</strong></div><dl><div><dt>Market</dt><dd>{markets[0]?.name ?? "Select an available HIP-4 market"}</dd></div><div><dt>Outcome</dt><dd>YES or NO</dd></div><div><dt>Trigger</dt><dd>Crosses above or below your threshold</dd></div></dl><p>Alerts are one-shot. Re-arm a triggered alert only when you want to monitor the crossing again.</p></div>
    </section>

    <section className={`${styles.feature} ${styles.reverse} shell`} id="moving" aria-labelledby="moving-title">
      <div className={styles.featureCopy}><h2 id="moving-title">See what is moving<span>.</span></h2><p>Rank probability changes across 5-minute, 1-hour and 24-hour windows. Movers uses observed production samples and states when a comparison is unavailable.</p><Link href="/movers">View all movers <ArrowRight size={15} aria-hidden="true" /></Link></div>
      <div className={styles.moversPanel}><div className={styles.panelTitle}><TrendingUp size={18} aria-hidden="true" /><strong>Movers</strong><span>5m · 1h · 24h</span></div>{markets.slice(0, 3).map((market) => <Link href={`/markets/${encodeURIComponent(market.id)}`} key={market.id}><span>{market.name}</span><strong>{formatProbability(market.yesPrice)}</strong></Link>)}{!markets.length && <p className={styles.unavailable}>Movement rankings are available on Movers when the observation windows have trustworthy data.</p>}</div>
    </section>

    <section className={`${styles.delivery} shell`} aria-labelledby="delivery-title">
      <div><h2 id="delivery-title">Delivered where you already are<span>.</span></h2><p>Connect Telegram to your oddsUp account and receive threshold alerts there. Free to use. Watch-only. Independent from Hyperliquid, with no wallet connection or trade execution.</p><span><Send size={18} aria-hidden="true" /> Telegram delivery</span></div>
      <div className={styles.deliveryPanel}><div><Send size={18} aria-hidden="true" /><span><strong>oddsUp</strong><small>Telegram alerts</small></span></div><p>A notification identifies the market, outcome, configured threshold and observed crossing. Delivery depends on current market data and Telegram availability.</p></div>
    </section>

    <section className={`${styles.faq} shell`} id="faq" aria-labelledby="faq-title">
      <div><h2 id="faq-title">Frequently asked questions<span>.</span></h2><p>What to know before monitoring with oddsUp.</p></div>
      <div className={styles.faqList}>
        <details><summary>What is oddsUp?</summary><p>oddsUp monitors Hyperliquid HIP-4 outcome market probabilities and sends a Telegram alert when your selected level is crossed.</p></details>
        <details><summary>Is oddsUp free?</summary><p>Yes. oddsUp is currently free to use.</p></details>
        <details><summary>Does oddsUp trade or access my wallet?</summary><p>No. oddsUp is watch-only. It does not execute trades, connect to your wallet or access funds.</p></details>
        <details><summary>How are alerts delivered?</summary><p>Connect Telegram in Settings, choose a market and configure a crossing. Delivery depends on available market data and Telegram.</p></details>
        <details><summary>Is oddsUp affiliated with Hyperliquid?</summary><p>No. oddsUp is an independent monitoring tool and is not affiliated with, endorsed by or operated by Hyperliquid.</p></details>
      </div>
    </section>

      <section className={styles.closing} aria-labelledby="closing-title"><div className="shell"><h2 id="closing-title">Set your first alert<span>.</span></h2><p>Pick a market. Set your level. Get notified on Telegram.</p><Link href={alertHref} className="btn btn-primary">Set an alert <ArrowRight size={16} aria-hidden="true" /></Link></div></section>
    </main>
  </>;
}
