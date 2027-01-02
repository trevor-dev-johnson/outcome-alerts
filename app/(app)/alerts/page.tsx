import { AlertsDashboard, type AlertFilter } from "@/components/alerts-dashboard";
import type { AlertMarketContext } from "@/components/alert-list";
import { getAlerts, getProfile } from "@/lib/auth";
import { AnalyticsView } from "@/components/analytics-view";
import { getMarketsWithFallback } from "@/lib/hyperliquid/client";
import { formatVenueLabel } from "@/lib/market-discovery";

export const dynamic = "force-dynamic";
export const metadata = { title: "Alerts" };

export default async function AlertsPage({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  const [{ status }, alerts, profile, marketSnapshot] = await Promise.all([
    searchParams,
    getAlerts(),
    getProfile(),
    getMarketsWithFallback(),
  ]);
  const initialFilter: AlertFilter = ["all", "active", "triggered", "disabled"].includes(status ?? "")
    ? status as AlertFilter
    : "active";
  const marketById = new Map(
    marketSnapshot.source === "preview" ? [] : marketSnapshot.markets.map((market) => [market.id, market]),
  );
  const marketContext = Object.fromEntries(alerts.flatMap<[string, AlertMarketContext]>((alert) => {
    const market = marketById.get(alert.market_id);
    if (!alert.market_identity_key || !alert.yes_coin || !alert.no_coin) {
      if (marketSnapshot.source !== "live" || (market && market.name !== alert.market_name)) return [];
      const listed = market && (market.closesAt == null || Date.parse(market.closesAt) > Date.parse(marketSnapshot.fetchedAt));
      return [[alert.id, {
        category: null, venue: null, currentProbability: null, source: "live",
        legacyMarket: listed ? "listed" : "unlisted",
      }]];
    }
    if (!market) return [];
    return [[alert.id, {
      category: market.category ?? null,
      venue: market.protocolNative ? "Hyperliquid" : market.venue ? formatVenueLabel(market.venue) : null,
      currentProbability: alert.outcome === "YES" ? market.yesPrice : market.noPrice,
      source: marketSnapshot.source,
      ...(market.identityKey === alert.market_identity_key ? { identity: market.identityKey } : {}),
      ...(market.priceQuality === "qualified" && market.priceObservedAt ? { observedAt: market.priceObservedAt } : {}),
    }]];
  }));

  return <main className="app-main alerts-main" id="main"><div className="alerts-shell">
    <AnalyticsView event="account_page_viewed" />
    <AlertsDashboard
      alerts={alerts}
      connected={Boolean(profile?.telegram_chat_id)}
      marketContext={marketContext}
      initialFilter={initialFilter}
    />
  </div></main>;
}
