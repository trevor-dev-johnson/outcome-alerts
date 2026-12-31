import { getMarketsWithFallback } from "@/lib/hyperliquid/client";
import { classifyFreshness, CURRENT_PRICE_MAX_AGE_MS } from "@/lib/freshness";
import { getMarketHistorySeries } from "@/lib/market-history-data";
import { marketShare } from "@/lib/share-card";
import { marketSocialImage } from "@/lib/social-image";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^\d{1,120}$/.test(id)) return new Response(null, { status: 404 });
  const snapshot = await getMarketsWithFallback();
  const market = snapshot.source !== "preview" ? snapshot.markets.find(row => row.id === id) : undefined;
  if (!market) return new Response(null, { status: snapshot.source === "preview" ? 503 : 404 });

  const fresh = classifyFreshness(market.priceObservedAt ?? "", Date.now(), CURRENT_PRICE_MAX_AGE_MS) === "current";
  const card = marketShare(market, fresh ? snapshot.source : "stale");
  const history = card.identity && card.observedAt
    ? await getMarketHistorySeries(id, card.identity, card.observedAt)
    : undefined;

  // The history lookup can outlast the price's freshness window.
  if (!card.observedAt || classifyFreshness(card.observedAt, Date.now(), CURRENT_PRICE_MAX_AGE_MS) !== "current") {
    return marketSocialImage(marketShare(market, "stale"));
  }
  const expiresIn = CURRENT_PRICE_MAX_AGE_MS - (Date.now() - Date.parse(card.observedAt));
  return marketSocialImage(card, history, Math.min(20, Math.floor(expiresIn / 1000)));
}
