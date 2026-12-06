import { NextResponse } from "next/server";
import { getMarketsPresentationSnapshot } from "@/lib/markets-data";

export const dynamic = "force-dynamic";

export async function GET() {
  const startedAt = performance.now();
  const result = await getMarketsPresentationSnapshot();
  const durationMs = Math.round(performance.now() - startedAt);
  return NextResponse.json(result, {
    headers: {
      "cache-control": "no-store, max-age=0",
      "server-timing": `markets;dur=${durationMs}`,
    },
  });
}
