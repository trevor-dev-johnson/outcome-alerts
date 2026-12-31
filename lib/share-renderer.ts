import { cardHistory, crossingLabels, pct, signedPoints, type ShareCard } from "./share-card";
import type { MarketHistory } from "./market-history-data";

export type ShareFormat = "square" | "landscape";
const palette = { dark: "#0b1418", neutral: "#142329", up: "#75e8d0", down: "#f87171", text: "#edf6f6", muted: "#b9cdd0" };
let assets: Promise<HTMLImageElement> | undefined;
function loadAssets() {
  return assets ??= (async () => {
    const fonts = await Promise.all(["Inter", "InterTight"].map((name) =>
      new FontFace("Share" + name, `url(/share-assets/${name}-Variable.ttf)`, { weight: "100 900" }).load()));
    fonts.forEach(font => document.fonts.add(font));
    const logo = new Image();
    logo.src = "/share-assets/oddsup-lockup.svg";
    await logo.decode();
    return logo;
  })().catch(error => { assets = undefined; throw error; });
}

export async function renderSharePng(card: ShareCard, format: ShareFormat, history?: MarketHistory): Promise<Blob> {
  const logo = await loadAssets();
  const landscape = format === "landscape";
  const canvas = document.createElement("canvas");
  const width = canvas.width = landscape ? 1200 : 1080;
  const height = canvas.height = landscape ? 675 : 1080;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("PNG rendering unavailable");
  const left = landscape ? 46 : 72;
  const darkWidth = landscape ? 600 : width;
  const panelX = landscape ? 600 : 0;
  const panelY = landscape ? 0 : 600;
  const fx = panelX + (landscape ? 44 : 72);
  const right = width - (landscape ? 44 : 72);
  const d = card.kind === "mover" ? (card.probability - card.previous) * 100 : card.kind === "snapshot" ? card.delta : undefined;
  const direction = card.kind === "triggered" ? card.direction : (d ?? 0) < 0 ? "below" : "above";
  const tone = direction === "below" ? palette.down : palette.up;
  const neutral = card.kind === "snapshot" || (card.kind === "mover" && d === 0);
  const ink = neutral ? palette.text : palette.dark;
  const field = card.kind === "alert-set" ? palette.up : neutral ? palette.neutral : tone;
  ctx.fillStyle = palette.dark; ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = field; ctx.fillRect(panelX, panelY, width-panelX, height-panelY);
  const font = (size: number, weight = 400, tight = false) => {
    ctx.font = `${weight} ${size}px Share${tight ? "InterTight" : "Inter"}`;
    ctx.letterSpacing = tight ? `${-size * .027}px` : "0px";
  };
  const text = (value: string, x: number, y: number, color: string, size: number, weight = 400, align: CanvasTextAlign = "left") => {
    font(size, weight); ctx.textAlign = align; ctx.fillStyle = color; ctx.fillText(value, x, y);
  };
  const logoHeight = landscape ? 46 : 52;
  ctx.drawImage(logo, left, landscape ? 46 : 60, logo.width / logo.height * logoHeight, logoHeight);
  text(card.kind === "alert-set" ? "Alert set" : card.kind === "triggered" ? "oddsUp alert" : card.category ?? "",
    darkWidth-left, landscape ? 78 : 95, palette.muted, landscape ? 26 : 30, 400, "right");
  const question = card.question.trim().replace(/\s+/g, " ");
  const words = question.replace(/ (?=\S+$)/, "\u00a0").split(" ");
  let size = landscape ? 46 : 60;
  const budget = landscape ? 4 : 3;
  const lineWidth = darkWidth - left*2;
  let lines: string[];
  do {
    font(size, 500, true);
    lines = [];
    let line = "";
    for (const word of words) {
      if (line && ctx.measureText(line + " " + word).width > lineWidth) { lines.push(line); line = ""; }
      line += (line ? " " : "") + word;
    }
    if (line) lines.push(line);
    if (lines.length <= budget && lines.every(value => ctx.measureText(value).width <= lineWidth)) break;
    size -= 2;
  } while (size > 10);
  ctx.textAlign = "left"; ctx.fillStyle = palette.text;
  lines.forEach((line, i) => ctx.fillText(line, left, (landscape ? 166 : 154) + (i+1)*size*1.06, lineWidth));
  const label = card.kind === "snapshot" ? "YES probability"
    : card.kind === "mover" ? `${d === 0 ? "Unchanged" : direction === "above" ? "↑  Up" : "↓  Down"} in the last ${card.window === "1h" ? "hour" : card.window === "5m" ? "5 minutes" : "24 hours"}`
      : card.kind === "triggered" ? "Probability at crossing" : `Watching: ${card.side} crosses ${card.direction}`;
  const second = card.kind === "mover" ? `${pct(card.previous)} → ${pct(card.probability)} YES`
    : card.kind === "snapshot" && d !== undefined ? `${signedPoints(d)} points in the last 24 hours`
      : card.kind === "alert-set" && card.probability != null
        ? `Now ${pct(card.probability)}` + ((card.direction === "above" ? card.probability < card.threshold : card.probability > card.threshold)
          ? ` · ${(Math.abs(card.threshold-card.probability)*100).toFixed(1)} points to go` : "")
        : "";
  text(label, fx, panelY+(landscape ? 79 : 77), neutral ? palette.muted : ink, landscape ? 29 : 33, 600);
  if (second) text(second, landscape ? fx : right, panelY+(landscape ? 130 : 77),
    card.kind === "snapshot" && d ? tone : ink, landscape ? 30 : 32, 500, landscape ? "left" : "right");
  const crossing = card.kind === "triggered" ? crossingLabels(card.probability!, card.threshold) : undefined;
  const hero = card.kind === "mover" ? signedPoints(d ?? 0) : crossing ? crossing[0].slice(0,-1)
    : card.kind === "alert-set" ? String(Number((card.threshold*100).toFixed(8))) : card.probability == null ? "Price unavailable" : pct(card.probability).slice(0,-1);
  const unit = card.kind === "mover" ? "points" : hero === "Price unavailable" ? "" : "%";
  let heroSize = unit ? (landscape ? 176 : 240) : (landscape ? 54 : 76);
  let unitSize = 0, heroWidth = 0;
  do {
    font(heroSize, 600, true); heroWidth = ctx.measureText(hero).width;
    unitSize = unit === "points" ? (landscape ? 54 : 70) : heroSize*.46;
    font(unitSize || 1, 500);
    if (heroWidth + (unit ? ctx.measureText(unit).width + 12 : 0) <= right-fx) break;
    heroSize -= 3;
  } while (heroSize > 24);
  const baseline = landscape ? 506 : 897;
  font(heroSize, 600, true);
  ctx.textAlign = "left";
  ctx.fillStyle = neutral ? palette.up : ink;
  ctx.fillText(hero, fx, baseline);
  if (unit) text(unit, fx+heroWidth+(unit === "%" ? 6 : 15), baseline, neutral ? palette.up : ink, unitSize, 500);
  const stamp = card.observedAt ? new Intl.DateTimeFormat("en-US", {
    month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/New_York",
  }).format(new Date(card.observedAt)) + " ET" : "";
  text(stamp, fx, landscape ? 589 : 972, ink, landscape ? 27 : 30);
  text("oddsup.xyz", right, landscape ? 589 : 972, ink, landscape ? 27 : 30, 600, "right");
  text("Not affiliated with Hyperliquid" + (card.sample ? " · Sample" : ""), fx, landscape ? 631 : 1017, ink, landscape ? 25 : 29);

  if (card.kind === "triggered") {
    const crossingText = `${direction === "above" ? "↑" : "↓"}  ${card.side} crossed ${card.direction} ${crossing![1]}.`;
    let fontSize = landscape ? 40 : 66;
    font(fontSize, 500, true);
    while (ctx.measureText(crossingText).width > lineWidth && fontSize > 18) font(--fontSize, 500, true);
    ctx.textAlign = "left"; ctx.fillStyle = tone; ctx.fillText(crossingText, left, landscape ? 475 : 544);
  } else {
    const segments = cardHistory(card, history);
    const points = segments.flat();
    if (points.length >= 2) {
      const top = Math.max(landscape ? 345 : 420, (landscape ? 166 : 154) + (lines.length+1)*size*1.06 + 12);
      const bottom = landscape ? 575 : 545;
      const gutter = landscape ? 70 : 84;
      const [first, last] = [points[0], points[points.length-1]];
      const values = points.map(point => point[1]);
      if (card.kind === "alert-set") values.push(card.threshold);
      const lo = Math.min(...values), hi = Math.max(...values), mid = (lo+hi)/2, span = Math.max(.06,hi-lo);
      const chartStart = card.kind === "mover" ? Date.parse(card.from) : history!.startAt;
      const chartEnd = Date.parse(card.observedAt!);
      const x = (at: number) => left+gutter+(lineWidth-2*gutter)*(at-chartStart)/(chartEnd-chartStart);
      const y = (price: number) => bottom-(bottom-top)*(price-(mid-span/2))/span;
      const color = card.kind === "mover" ? tone : palette.up;
      if (card.kind === "alert-set") {
        const ty = y(card.threshold);
        ctx.strokeStyle = palette.muted; ctx.setLineDash([2,14]); ctx.lineWidth=3;
        ctx.beginPath(); ctx.moveTo(left,ty); ctx.lineTo(darkWidth-left,ty); ctx.stroke(); ctx.setLineDash([]);
        text("Alert at "+pct(card.threshold),left,ty-12,palette.muted,landscape ? 22 : 26);
      }
      ctx.lineWidth=7; ctx.lineJoin="round"; ctx.lineCap="round"; ctx.strokeStyle=color;
      for (const segment of segments) {
        ctx.beginPath();
        segment.forEach(([at, price], i) => i ? ctx.lineTo(x(at),y(price)) : ctx.moveTo(x(at),y(price)));
        if (card.kind === "snapshot" && segment.length>1) {
          ctx.lineTo(x(segment[segment.length-1][0]),bottom+25);ctx.lineTo(x(segment[0][0]),bottom+25);ctx.closePath();
          ctx.fillStyle=color;ctx.globalAlpha=.06;ctx.fill();ctx.globalAlpha=1;
          ctx.beginPath();segment.forEach(([at,price],i)=>i?ctx.lineTo(x(at),y(price)):ctx.moveTo(x(at),y(price)));
        }
        ctx.stroke();
        if (segment.length===1) {ctx.beginPath();ctx.arc(x(segment[0][0]),y(segment[0][1]),4,0,Math.PI*2);ctx.fillStyle=color;ctx.fill();}
      }
      for (const [point, start] of [[first,true],[last,false]] as const) {
        ctx.beginPath();ctx.arc(x(point[0]),y(point[1]),start?9:13,0,Math.PI*2);
        ctx.fillStyle=start?palette.dark:color;ctx.fill();if(start){ctx.lineWidth=5;ctx.stroke();}
        const labelSize=landscape?22:26;
        text(pct(point[1]),x(point[0])+(start?-14:20),y(point[1])+labelSize*.34,palette.muted,labelSize,400,start?"right":"left");
      }
    }
  }
  return new Promise((resolve,reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("PNG export failed")), "image/png"));
}
