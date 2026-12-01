import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PublicNav } from "./public-nav";

describe("PublicNav authentication state", () => {
  it("shows the standard anonymous navigation", () => {
    const html = renderToStaticMarkup(createElement(PublicNav));
    const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map((match) => match[1]);

    expect(hrefs).toEqual(["#main", "/", "/markets", "/movers", "/#faq", "/login", "/markets", "/movers", "/#faq", "/login"]);
    expect(html).toContain('class="skip-link" href="#main"');
    expect(html).toContain('href="/markets"');
    expect(html).toContain(">Sign in</a>");
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain(">Dashboard</a>");
  });

  it("shows the standard authenticated navigation without user details", () => {
    const html = renderToStaticMarkup(createElement(PublicNav, {
      authenticated: true,
      current: "markets",
    }));
    const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map((match) => match[1]);

    expect(hrefs).toEqual(["#main", "/", "/markets", "/movers", "/#faq", "/alerts", "/markets", "/movers", "/#faq", "/alerts"]);
    expect(html).toContain('aria-current="page" href="/markets"');
    expect(html).not.toContain('href="/login"');
    expect(html).toContain(">Dashboard</a>");
  });
});
