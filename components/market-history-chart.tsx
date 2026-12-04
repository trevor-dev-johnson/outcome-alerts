import type { MarketMovement24h } from "@/lib/market-movements";
import type { MarketSparklineSeries } from "@/lib/market-sparklines";

const WIDTH = 800;
const HEIGHT = 260;
const PLOT_WIDTH = 742;
const PADDING_Y = 16;

export type MarketHistoryChartGeometry = {
  paths: string[];
  ticks: number[];
  y: (value: number) => number;
};

export function buildMarketHistoryChartGeometry(series: MarketSparklineSeries): MarketHistoryChartGeometry | null {
  const values = series.flatMap((sample) => sample ? [sample[1] * 100] : []);
  if (values.length < 2) return null;

  const minimum = Math.max(0, Math.floor((Math.min(...values) - 5) / 10) * 10);
  const maximum = Math.min(100, Math.ceil((Math.max(...values) + 5) / 10) * 10);
  const range = maximum - minimum || 1;
  const x = (index: number) => index * (PLOT_WIDTH / (series.length - 1));
  const y = (value: number) => HEIGHT - PADDING_Y - ((value - minimum) / range) * (HEIGHT - PADDING_Y * 2);
  const paths: string[] = [];
  let points: string[] = [];

  const finishSegment = () => {
    if (points.length >= 2) paths.push(points.map((point, index) => `${index === 0 ? "M" : "L"} ${point}`).join(" "));
    points = [];
  };

  series.forEach((sample, index) => {
    if (!sample) {
      finishSegment();
      return;
    }
    points.push(`${x(index).toFixed(2)} ${y(sample[1] * 100).toFixed(2)}`);
  });
  finishSegment();

  if (paths.length === 0) return null;
  return {
    paths,
    ticks: Array.from({ length: 5 }, (_, index) => minimum + (range / 4) * index),
    y,
  };
}

export function MarketHistoryChart({
  series,
  movement,
}: {
  series: MarketSparklineSeries;
  movement: MarketMovement24h;
}) {
  const geometry = buildMarketHistoryChartGeometry(series);
  if (!geometry) return null;

  return <svg
    className={`market-history-svg market-history-svg-${movement.direction}`}
    viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
    role="img"
    aria-label={`Actual YES probability observations over the previous 24 hours, ${movement.direction === "up" ? "rising" : movement.direction === "down" ? "falling" : "unchanged"} overall`}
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
  </svg>;
}
