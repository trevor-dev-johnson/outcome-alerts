import type { Metadata } from "next";
import { MoversRefresh } from "@/components/movers-refresh";
import { MoversResults } from "@/components/movers-results";
import { PublicNav } from "@/components/public-nav";
import { getViewer } from "@/lib/auth";
import { isMarketCategory } from "@/lib/market-discovery";
import { getMoversSnapshot, type MoversSnapshot } from "@/lib/movers-data";
import { parseMoverWindow } from "@/lib/movers";
import { MOVERS_SOCIAL_IMAGE, SITE_NAME, SITE_URL } from "@/lib/site";

const title = "HIP-4 Movers | OddsUp";
const description = "See which active Hyperliquid HIP-4 outcome probabilities are moving most over 5 minutes, 1 hour, and 24 hours.";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: { absolute: title },
  description,
  alternates: { canonical: "/movers" },
  openGraph: {
    title,
    description,
    url: `${SITE_URL}/movers`,
    siteName: SITE_NAME,
    type: "website",
    locale: "en_US",
    images: [MOVERS_SOCIAL_IMAGE],
  },
  twitter: { card: "summary_large_image", title, description, images: [MOVERS_SOCIAL_IMAGE] },
};

function freshnessLabel(fetchedAt: string | null) {
  if (!fetchedAt) return null;
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
    timeZone: "UTC",
    timeZoneName: "short",
  }).format(new Date(fetchedAt));
}

function freshnessState(state: MoversSnapshot["state"]) {
  if (state === "live") return "Live";
  if (state === "last-known") return "Last known";
  if (state === "updating") return "Updating";
  if (state === "collecting") return "Collecting history";
  return "Updating";
}

export default async function MoversPage({
  searchParams,
}: {
  searchParams: Promise<{
    window?: string | string[];
    q?: string | string[];
    category?: string | string[];
    venue?: string | string[];
  }>;
}) {
  const params = await searchParams;
  const window = parseMoverWindow(params.window);
  const requestedQuery = Array.isArray(params.q) ? params.q[0] : params.q;
  const requestedCategory = Array.isArray(params.category) ? params.category[0] : params.category;
  const requestedVenue = Array.isArray(params.venue) ? params.venue[0] : params.venue;
  const initialQuery = requestedQuery?.slice(0, 200) ?? "";
  const initialCategory = requestedCategory && isMarketCategory(requestedCategory)
    ? requestedCategory
    : "all";
  const initialVenue = requestedVenue?.slice(0, 120) || "all";
  const [snapshot, viewer] = await Promise.all([
    getMoversSnapshot(window),
    getViewer(),
  ]);

  return <>
    <PublicNav authenticated={Boolean(viewer)} current="movers" />
    <main className="app-main movers-main">
      <div className="shell">
        <header className="movers-head">
          <div><h1>Movers</h1><p className="movers-subtitle">Ranked probability changes across active HIP-4 markets.</p></div>
          <div className="movers-freshness" data-state={snapshot.state}>
            <span className={`status-dot ${snapshot.state === "live" ? "" : "status-dot-muted"}`} />
            <span className="movers-freshness-state">{freshnessState(snapshot.state)}</span>
            {freshnessLabel(snapshot.fetchedAt) && (
              <time dateTime={snapshot.fetchedAt ?? undefined}>Observed {freshnessLabel(snapshot.fetchedAt)}</time>
            )}
          </div>
        </header>

        <MoversResults
          key={`${window}:${initialQuery}:${initialCategory}:${initialVenue}`}
          snapshot={snapshot}
          selectedWindow={window}
          initialQuery={initialQuery}
          initialCategory={initialCategory}
          initialVenue={initialVenue}
          authenticated={Boolean(viewer)}
        />
      </div>
      <MoversRefresh />
    </main>
  </>;
}
