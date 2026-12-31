import type { MarketHistory } from "@/lib/market-history-data";
import type { MarketMovement24h } from "@/lib/market-movements";

const WIDTH = 800;
const HEIGHT = 260;
const PLOT_WIDTH = 742;
const PADDING_Y = 16;

export function buildMarketHistoryChartGeometry(history: MarketHistory) {
  const { segments, startAt, endAt } = history;
  const values = segments.flatMap((segment) => segment.map(([, probability]) => probability * 100));
  if (values.length < 2 || endAt <= startAt) return null;

  const minimum = Math.max(0, Math.floor((Math.min(...values) - 5) / 10) * 10);
  const maximum = Math.min(100, Math.ceil((Math.max(...values) + 5) / 10) * 10);
  const range = maximum - minimum || 1;
  const x = (timestamp: number) => (timestamp - startAt) * (PLOT_WIDTH / (endAt - startAt));
  const y = (value: number) => HEIGHT - PADDING_Y - ((value - minimum) / range) * (HEIGHT - PADDING_Y * 2);
  const paths: string[] = [];
  const dots: Array<{ x: number; y: number }> = [];

  for (const segment of segments) {
    const points = segment.map(([timestamp, probability]) => ({ x: x(timestamp), y: y(probability * 100) }));
    if (points.length === 1) {
      dots.push(points[0]);
    } else if (points.length > 1) {
      paths.push(points.map((point, index) =>
        `${index === 0 ? "M" : "L"} ${point.x.toFixed(2)} ${point.y.toFixed(2)}`).join(" "));
    }
  }

  return {
    paths,
    dots,
    ticks: Array.from({ length: 5 }, (_, index) => minimum + (range / 4) * index),
    y,
  };
}

export function MarketHistoryChart({ history, movement }: { history: MarketHistory; movement?: MarketMovement24h }) {
  const geometry = buildMarketHistoryChartGeometry(history);
  if (!geometry) return null;
  const tone = history.partial || history.continuityInterrupted ? undefined : movement?.direction;

  return <svg
    className={tone ? `market-history-svg market-history-svg-${tone}` : "market-history-svg"}
    viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
    role="img"
    aria-label={history.partial
      ? "Available YES probability observations within the previous 24 hours"
      : "YES probability observations over the previous 24 hours"}
  >
    {geometry.ticks.map((tick) => <g key={tick}>
      <line x1="0" x2={PLOT_WIDTH} y1={geometry.y(tick)} y2={geometry.y(tick)} className="market-history-gridline" />
      <text x={WIDTH - 4} y={geometry.y(tick) + 4} className="market-history-tick" textAnchor="end">
        {Number(tick.toFixed(1))}%
      </text>
    </g>)}
    {geometry.paths.map((path) => <path
      key={path}
      d={path}
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      vectorEffect="non-scaling-stroke"
    />)}
    {geometry.dots.map((point) => <circle key={point.x} cx={point.x} cy={point.y} r="3" fill="currentColor" />)}
  </svg>;
}
