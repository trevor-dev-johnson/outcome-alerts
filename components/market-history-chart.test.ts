import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { buildMarketHistoryChartGeometry, MarketHistoryChart } from "./market-history-chart";
import type { MarketSparklineSeries } from "@/lib/market-sparklines";

const start = Date.parse("2026-12-02T18:00:00.000Z");

describe("MarketHistoryChart", () => {
  it("breaks the SVG path at missing observations instead of interpolating them", () => {
    const series = Array.from({ length: 25 }, (_, index) => (
      index === 5 || index === 6 ? null : [start + index * 3_600_000, 0.52 + index * 0.002]
    )) as MarketSparklineSeries;

    const geometry = buildMarketHistoryChartGeometry(series);

    expect(geometry?.paths).toHaveLength(2);
    expect(geometry?.paths[0]).toContain("L");
    expect(geometry?.paths[1]).toMatch(/^M /);
  });

  it("renders actual 24-hour observations with an accessible overall direction", () => {
    const series = Array.from({ length: 25 }, (_, index) => [start + index * 3_600_000, 0.52 + index * 0.002] as const);
    const html = renderToStaticMarkup(createElement(MarketHistoryChart, {
      series,
      movement: {
        deltaPoints: 4.8,
        direction: "up",
        currentObservedAt: "2026-12-03T18:00:00.000Z",
        historicalObservedAt: "2026-12-02T18:00:00.000Z",
      },
    }));

    expect(html).toContain("market-history-svg-up");
    expect(html).toContain("Actual YES probability observations over the previous 24 hours, rising overall");
    expect(html).not.toContain("linearGradient");
  });

  it("rejects a series without two trustworthy observations", () => {
    const series = Array.from({ length: 25 }, (_, index) => index === 0 ? [start, 0.52] as const : null) as MarketSparklineSeries;
    expect(buildMarketHistoryChartGeometry(series)).toBeNull();
  });
});
