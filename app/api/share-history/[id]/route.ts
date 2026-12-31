import { getMarketsWithFallback } from "@/lib/hyperliquid/client";
import { getMarketHistorySeries } from "@/lib/market-history-data";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const query = new URL(request.url).searchParams;
  const identity = query.get("identity");
  const at = query.get("at");
  if (!/^\d{1,120}$/.test(id) || !at || !identity || !Number.isFinite(Date.parse(at))) {
    return Response.json(null, { status: 400 });
  }
  const snapshot = await getMarketsWithFallback();
  const market = snapshot.markets.find(row => row.id === id && row.identityKey === identity);
  const age = Date.now() - Date.parse(at);
  if (!market || snapshot.source !== "live" || age < 0 || age > 5 * 60_000) return Response.json(null);
  return Response.json(await getMarketHistorySeries(id, identity, at) ?? null, {
    headers: { "Cache-Control": "no-store" },
  });
}
