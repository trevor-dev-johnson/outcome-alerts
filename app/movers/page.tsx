import type { Metadata } from "next";
import { AnalyticsView } from "@/components/analytics-view";
import { MoversRefresh } from "@/components/movers-refresh";
import { MoversResults, type MoverDirectionFilter } from "@/components/movers-results";
import type { MoverMinimum } from "@/components/movers-filter-dialog";
import { ProductShell } from "@/components/product-shell";
import { getViewer } from "@/lib/auth";
import { isMarketCategory } from "@/lib/market-discovery";
import { getMoversSnapshot } from "@/lib/movers-data";
import { parseMoverWindow } from "@/lib/movers";
import { moversStatePresentation } from "@/lib/movers-presentation";
import { MOVERS_SOCIAL_IMAGE, SITE_NAME, SITE_URL } from "@/lib/site";

const title = "HIP-4 Movers | OddsUp";
const description = "See which active Hyperliquid HIP-4 outcome probabilities are moving most over 5 minutes, 1 hour, and 24 hours.";
const MOVER_MINIMUM_OPTIONS: readonly MoverMinimum[] = [0, 1, 2, 5, 10];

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

export default async function MoversPage({
  searchParams,
}: {
  searchParams: Promise<{
    window?: string | string[];
    q?: string | string[];
    category?: string | string[];
    venue?: string | string[];
    min?: string | string[];
    direction?: string | string[];
  }>;
}) {
  const params = await searchParams;
  const window = parseMoverWindow(params.window);
  const requestedQuery = Array.isArray(params.q) ? params.q[0] : params.q;
  const requestedCategory = Array.isArray(params.category) ? params.category[0] : params.category;
  const requestedVenue = Array.isArray(params.venue) ? params.venue[0] : params.venue;
  const requestedMinimum = Array.isArray(params.min) ? params.min[0] : params.min;
  const requestedDirection = Array.isArray(params.direction) ? params.direction[0] : params.direction;
  const initialQuery = requestedQuery?.slice(0, 200) ?? "";
  const initialCategory = requestedCategory && isMarketCategory(requestedCategory)
    ? requestedCategory
    : "all";
  const initialVenue = requestedVenue?.slice(0, 120) || "all";
  const parsedMinimum = Number(requestedMinimum);
  const initialMinimum: MoverMinimum = MOVER_MINIMUM_OPTIONS.includes(parsedMinimum as MoverMinimum)
    ? parsedMinimum as MoverMinimum
    : 0;
  const initialDirection: MoverDirectionFilter = requestedDirection === "rising" || requestedDirection === "falling"
    ? requestedDirection
    : "all";
  const [snapshot, viewer] = await Promise.all([
    getMoversSnapshot(window),
    getViewer(),
  ]);

  const status = moversStatePresentation(snapshot.state);
  const marketDataStatus = {
    source: snapshot.state === "live" ? "live" as const
      : snapshot.state === "updating" || snapshot.state === "last-known" || snapshot.state === "stale" ? "stale" as const
        : "preview" as const,
    fetchedAt: snapshot.fetchedAt ?? "",
    label: status.label,
  };

  return <ProductShell authenticated={Boolean(viewer)} current="movers" marketDataStatus={marketDataStatus}>
    <AnalyticsView event="movers_viewed" />
    <main className="app-main movers-main" id="main">
      <div className="movers-shell">
        <MoversResults
          key={`${window}:${initialQuery}:${initialCategory}:${initialVenue}:${initialMinimum}:${initialDirection}`}
          snapshot={snapshot}
          selectedWindow={window}
          initialQuery={initialQuery}
          initialCategory={initialCategory}
          initialVenue={initialVenue}
          initialMinimum={initialMinimum}
          initialDirection={initialDirection}
          authenticated={Boolean(viewer)}
        />
      </div>
      <MoversRefresh />
    </main>
  </ProductShell>;
}
