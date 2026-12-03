import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { buildMarketSparklinePaths, MarketSparkline } from "./market-sparkline";
import type { MarketSparklineSeries } from "@/lib/market-sparklines";

const start = Date.parse("2026-12-01T17:00:00.000Z");
const series = Array.from({ length: 25 }, (_, index) => [start + index * 3_600_000, 0.3 + index / 100] as const);
const movement = {
  deltaPoints: 24,
  direction: "up" as const,
  currentObservedAt: "2026-12-02T17:00:00.000Z",
  historicalObservedAt: "2026-12-01T17:00:00.000Z",
};

describe("market sparkline rendering", () => {
  it("matches the Lab dimensions, stroke, joins, caps, and direction color hook", () => {
    const html = renderToStaticMarkup(createElement(MarketSparkline, { series, movement }));
    expect(html).toContain('width="96"');
    expect(html).toContain('height="36"');
    expect(html).toContain('viewBox="0 0 100 36"');
    expect(html).toContain('stroke-width="1.8"');
    expect(html).toContain('stroke-linecap="round"');
    expect(html).toContain('stroke-linejoin="round"');
    expect(html).toContain("market-sparkline-up");
  });

  it("breaks paths at actual missing observations without interpolation", () => {
    const gapped = [...series] as MarketSparklineSeries[number][];
    gapped[9] = null;
    gapped[10] = null;
    const paths = buildMarketSparklinePaths(gapped);
    expect(paths).toHaveLength(2);
    expect(paths[0]).not.toContain("37.50");
    expect(paths[1]).toMatch(/^M /);
  });

  it("uses muted neutral styling and omits unavailable series", () => {
    const flat = { ...movement, deltaPoints: 0, direction: "flat" as const };
    expect(renderToStaticMarkup(createElement(MarketSparkline, { series, movement: flat }))).toContain("market-sparkline-flat");
    expect(renderToStaticMarkup(createElement(MarketSparkline, { movement }))).toBe("");
  });
});
