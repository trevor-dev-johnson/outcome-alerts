import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { MarketFilterControls } from "@/components/market-filter-controls";
import type { MarketCategory } from "@/lib/types";

function renderControls(venue = "all", sort: "volume" | "yes-high" = "volume") {
  return renderToStaticMarkup(createElement(MarketFilterControls, {
    idPrefix: "market",
    categories: ["Crypto", "Sports"] as MarketCategory[],
    venues: ["hyperliquid", "kalshi"],
    category: "all",
    venue,
    onCategoryChange: vi.fn(),
    onVenueChange: vi.fn(),
    hasProtocolNativeMarkets: true,
    hasUnknownVenueMarkets: true,
    sort,
    onSortChange: vi.fn(),
    searchControl: createElement("label", null, "Search"),
    visuallyHideSelectLabels: true,
  }));
}

describe("MarketFilterControls", () => {
  it("renders the Markets filter dialog with readable controls and actions", () => {
    const html = renderControls();

    expect(html).toContain('aria-label="Open filters"');
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain('id="market-filters"');
    expect(html).toContain(">Venue<");
    expect(html).toContain(">Sort by<");
    expect(html).toContain(">Highest volume<");
    expect(html).toContain(">Market order<");
    expect(html).toContain(">YES: high to low<");
    expect(html).toContain(">YES: low to high<");
    expect(html).toContain(">Reset<");
    expect(html).toContain(">Apply filters<");
  });

  it("announces and marks non-default applied filters", () => {
    const html = renderControls("kalshi", "yes-high");

    expect(html).toContain('aria-label="Open filters, filters applied"');
    expect(html).toContain('data-active="true"');
  });
});
