import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ImageResponse } from "next/og";
import type { MarketHistory } from "@/lib/market-history-data";
import { cardHistory, shareObservationStamp, sharePalette as tide, snapshotProbability, type ShareCard } from "@/lib/share-card";

export const SOCIAL_SIZE = { width: 1200, height: 630 };
export const MARKET_SOCIAL_SIZE = { width: 1200, height: 675 };

let mark: Promise<string> | undefined;
async function branding() {
  const source = await (mark ??= readFile(join(process.cwd(), "public", "brand", "oddsup-mark.png"))
    .then(bytes => "data:image/png;base64," + bytes.toString("base64")));
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={source} alt="" width={48} height={48} />
      <span style={{ color: tide.text, fontSize: 39, fontWeight: 700, letterSpacing: -2 }}>odds<span style={{ color: tide.up }}>Up</span></span>
    </div>
  );
}

export async function productSocialImage(section: "home" | "movers") {
  const movers = section === "movers";
  return new ImageResponse(
    <div style={{ display: "flex", flexDirection: "column", justifyContent: "space-between", width: "100%", height: "100%", background: tide.dark, color: tide.text, padding: "62px 76px" }}>
      {await branding()}
      <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
        <span style={{ fontSize: 93, fontWeight: 700, letterSpacing: -5, color: tide.up }}>{movers ? "Movers" : "Market alerts"}</span>
        <span style={{ fontSize: 34, color: tide.text, maxWidth: 900, lineHeight: 1.25 }}>
          {movers ? "The biggest probability moves across 5m, 1h and 24h." : "Live market probabilities and threshold alerts on Telegram."}
        </span>
      </div>
      <span style={{ color: tide.muted, fontSize: 24 }}>oddsup.xyz</span>
    </div>,
    SOCIAL_SIZE,
  );
}

function MarketTrend({ card, history }: { card: ShareCard; history?: MarketHistory }) {
  const segments = cardHistory(card, history);
  const points = segments.flat();
  if (!history || points.length < 2) return null;
  const endAt = Date.parse(card.observedAt ?? "");
  const prices = points.map(([, price]) => price);
  const low = Math.min(...prices), high = Math.max(...prices);
  const midpoint = (low + high) / 2;
  const span = Math.max(.06, high - low);
  const x = (at: number) => 8 + 480 * (at - history.startAt) / (endAt - history.startAt);
  const y = (price: number) => 65 - 104 * (price - midpoint) / span;
  return (
    <div style={{ display: "flex", flexDirection: "column", flexShrink: 0, color: tide.muted, fontSize: 19, gap: 10 }}>
      <svg width="496" height="130" viewBox="0 0 496 130">
        {segments.map((segment) => {
          const [at, price] = segment[0];
          return segment.length === 1
            ? <circle key={at} cx={x(at)} cy={y(price)} r={4} fill={tide.up} />
            : <polyline key={at} points={segment.map(([time, value]) => x(time) + "," + y(value)).join(" ")}
                fill="none" stroke={tide.up} strokeWidth={5} strokeLinejoin="round" strokeLinecap="round" />;
        })}
      </svg>
      <span>{history.partial ? "Partial 24h history" : "24h history"}</span>
    </div>
  );
}

export async function marketSocialImage(card: Extract<ShareCard, { kind: "snapshot" }>, history?: MarketHistory, cacheSeconds = 0) {
  const question = card.question.trim().replace(/\s+/g, " ");
  const titleSize = question.length > 160 ? 32 : question.length > 86 ? 41 : 49;
  const stamp = shareObservationStamp(card.observedAt);
  return new ImageResponse(
    <div style={{ display: "flex", width: "100%", height: "100%", background: tide.dark, color: tide.text }}>
      <div style={{ display: "flex", width: 600, flexDirection: "column", padding: "46px 52px", gap: 16 }}>
        {await branding()}
        <div style={{ display: "flex", flexDirection: "column", justifyContent: "center", flexGrow: 1, minHeight: 0, gap: 12 }}>
          {card.category && <span style={{ fontSize: 23, color: tide.muted }}>{card.category}</span>}
          <span style={{ display: "block", fontSize: titleSize, lineHeight: 1.12, fontWeight: 650, letterSpacing: -1.8, lineClamp: 5, overflow: "hidden" }}>{question}</span>
        </div>
        <MarketTrend card={card} history={history} />
      </div>
      <div style={{ display: "flex", width: 600, flexDirection: "column", justifyContent: "space-between", padding: "56px 52px 44px", background: tide.neutral }}>
        <span style={{ fontSize: 31, color: tide.muted }}>YES probability</span>
        <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
          <span style={{ fontSize: card.probability == null ? 54 : 138, color: card.probability == null ? tide.text : tide.up, fontWeight: 650, letterSpacing: card.probability == null ? -2 : -7 }}>
            {snapshotProbability(card.probability)}
          </span>
          {stamp && <span style={{ fontSize: 24, color: tide.muted }}>{stamp}</span>}
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <span style={{ fontSize: 25, fontWeight: 600 }}>oddsup.xyz</span>
          <span style={{ fontSize: 22, color: tide.muted }}>Not affiliated with Hyperliquid</span>
        </div>
      </div>
    </div>,
    {
      ...MARKET_SOCIAL_SIZE,
      headers: { "Cache-Control": cacheSeconds > 0 ? "public, max-age=0, s-maxage=" + cacheSeconds : "no-store" },
    },
  );
}
