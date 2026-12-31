import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { buildMarketHistoryChartGeometry, MarketHistoryChart } from "./market-history-chart";
import type { MarketHistory } from "@/lib/market-history-data";

const startAt = Date.parse("2026-12-02T18:00:00.000Z");
const hour = 3_600_000;
const history: MarketHistory = {
  startAt,
  endAt: startAt + 24 * hour,
  partial: true,
  continuityInterrupted: true,
  segments: [
    [[startAt, 0.52], [startAt + 5 * 60_000, 0.52]],
    [[startAt + 6 * hour, 0.62], [startAt + 12 * hour, 0.60]],
    [[startAt + 18 * hour, 0.45]],
  ],
};

describe("MarketHistoryChart", () => {
  it("uses elapsed time and leaves gaps between line segments and isolated points", () => {
    const geometry = buildMarketHistoryChartGeometry(history);
    expect(geometry?.paths).toHaveLength(2);
    expect(geometry?.paths[0]).toMatch(/^M 0\.00 .* L 2\.58 /);
    expect(geometry?.paths[1]).toMatch(/^M 185\.50 .* L 371\.00 /);
    expect(geometry?.dots).toEqual([{ x: 556.5, y: expect.any(Number) }]);
  });

  it("renders partial observations without claiming a chart-wide direction", () => {
    const html = renderToStaticMarkup(createElement(MarketHistoryChart, {
      history,
      movement: {
        deltaPoints: 4.8, direction: "up",
        currentObservedAt: "2026-12-03T18:00:00.000Z",
        historicalObservedAt: "2026-12-02T18:00:00.000Z",
      },
    }));
    expect(html).toContain("Available YES probability observations within the previous 24 hours");
    expect(html).not.toContain("market-history-svg-up");
    expect(html).toContain("<circle");
  });

  it("renders full coverage as disconnected traces when continuity was interrupted", () => {
    const html = renderToStaticMarkup(createElement(MarketHistoryChart, {
      history: { ...history, partial: false },
    }));
    expect(html).toContain('aria-label="YES probability observations over the previous 24 hours"');
    expect(html.match(/<path/g)).toHaveLength(2);
    expect(html).toContain("<circle");
  });

  it("requires at least two observations", () => {
    expect(buildMarketHistoryChartGeometry({
      ...history,
      segments: [[[startAt, 0.52]]],
    })).toBeNull();
  });
});
