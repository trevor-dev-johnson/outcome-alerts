import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ usePathname: () => "/markets/42" }));

import { ProductShell } from "./product-shell";

describe("ProductShell navigation", () => {
  it("renders the approved desktop and mobile product navigation for an authenticated market route", () => {
    const html = renderToStaticMarkup(createElement(
      ProductShell,
      { authenticated: true, current: "markets", marketDataStatus: { source: "live", fetchedAt: "2026-12-02T12:00:00.000Z" } },
      createElement("main", null, "Market content"),
    ));

    expect(html).toContain('class="app-sidebar');
    expect(html).toContain('aria-label="Desktop navigation"');
    expect(html).toContain('aria-label="Mobile navigation"');
    expect(html).toContain('data-authenticated="true"');
    expect(html).toContain('data-current="markets"');
    expect(html).toMatch(/<a[^>]*aria-label="Markets"[^>]*aria-current="page"[^>]*href="\/markets"/);
    expect(html).toMatch(/<a[^>]*aria-label="My alerts"[^>]*href="\/alerts"/);
    expect(html).toMatch(/<a[^>]*aria-label="Settings"[^>]*href="\/settings"/);
    expect(html).toMatch(/<a class="app-account-control" href="\/alerts">Dashboard/);
    expect(html).toMatch(/<span class="app-market-data-status" role="status"><i class="status-dot" aria-hidden="true"><\/i>Live data<\/span><a class="app-account-control"/);
    expect(html).toContain('href="#main-content" class="skip-link"');
  });

  it("uses the production sign-in destination for an anonymous visitor", () => {
    const html = renderToStaticMarkup(createElement(ProductShell, null, "Content"));

    expect(html).toContain('data-authenticated="false"');
    expect(html).toMatch(/<a class="app-account-control" href="\/login">Sign in/);
  });
});
