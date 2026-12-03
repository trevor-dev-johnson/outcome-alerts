import type { MarketMovement24h } from "@/lib/market-movements";
import type { MarketSparklineSeries } from "@/lib/market-sparklines";

const VIEWBOX_WIDTH = 100;
const RENDERED_WIDTH = 96;
const HEIGHT = 36;
const PADDING = 3;

export function buildMarketSparklinePaths(series: MarketSparklineSeries) {
  const probabilities = series.flatMap((sample) => sample ? [sample[1]] : []);
  if (probabilities.length < 2) return [];
  const minimum = Math.min(...probabilities);
  const maximum = Math.max(...probabilities);
  const range = maximum - minimum;
  const x = (index: number) => PADDING + index * ((VIEWBOX_WIDTH - PADDING * 2) / (series.length - 1));
  const y = (probability: number) => range === 0
    ? HEIGHT - PADDING
    : PADDING + (maximum - probability) * ((HEIGHT - PADDING * 2) / range);

  const paths: string[] = [];
  let points: string[] = [];
  const finishSegment = () => {
    if (points.length >= 2) paths.push(`M ${points.join(" L ")}`);
    points = [];
  };
  series.forEach((sample, index) => {
    if (!sample) {
      finishSegment();
      return;
    }
    points.push(`${x(index).toFixed(2)} ${y(sample[1]).toFixed(2)}`);
  });
  finishSegment();
  return paths;
}

export function MarketSparkline({
  series,
  movement,
}: {
  series?: MarketSparklineSeries;
  movement?: MarketMovement24h;
}) {
  if (!series || !movement) return null;
  const paths = buildMarketSparklinePaths(series);
  if (paths.length === 0) return null;
  return <svg
    className={`market-sparkline market-sparkline-${movement.direction}`}
    width={RENDERED_WIDTH}
    height={HEIGHT}
    viewBox={`0 0 ${VIEWBOX_WIDTH} ${HEIGHT}`}
    aria-hidden="true"
    focusable="false"
  >
    {paths.map((path, index) => <path
      key={`${index}-${path}`}
      d={path}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      vectorEffect="non-scaling-stroke"
    />)}
  </svg>;
}
