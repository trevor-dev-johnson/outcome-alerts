import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { SiteFooter } from "@/components/site-footer";
import Home from "./page";
import PrivacyPage, { metadata as privacyMetadata } from "./privacy/page";
import TermsPage, { metadata as termsMetadata } from "./terms/page";

vi.mock("@/lib/auth", () => ({ getViewer: vi.fn(async () => null) }));
vi.mock("@/lib/hyperliquid/client", () => ({
  getMarketsWithFallback: vi.fn(async () => ({
    source: "live",
    fetchedAt: "2026-11-30T00:00:00.000Z",
    markets: [{ id: "42", name: "Will the outcome happen?", category: "Other", yesCoin: "YES", noCoin: "NO", yesPrice: 0.64, noPrice: 0.36 }],
  })),
}));

describe("trust and policy pages", () => {
  it("states the homepage trust principles without implying a trading product", async () => {
    const html = renderToStaticMarkup(await Home());
    expect(html).toContain("Free");
    expect(html).toContain("Watch-only");
    expect(html).toContain("Independent from Hyperliquid");
    expect(html).toContain('href="/markets"');
    expect(html).toContain('href="/movers"');
    expect(html).toContain("no wallet connection");
    expect(html).toContain("Know the moment");
    expect(html.indexOf("Set an alert")).toBeLessThan(html.indexOf("Explore markets"));
    expect(html).toContain("Will the outcome happen?");
    expect(html).toContain("64.0%");
    expect(html).not.toContain("Free · Watch-only · TG Alerts");
    expect(html).not.toContain("Illustrative probabilities");
  });

  it("publishes global Privacy and Terms links", () => {
    const html = renderToStaticMarkup(createElement(SiteFooter));
    expect(html).toContain('href="/privacy"');
    expect(html).toContain('href="/terms"');
  });

  it("describes implemented privacy behavior and publishes the approved contact", () => {
    const html = renderToStaticMarkup(createElement(PrivacyPage));
    expect(privacyMetadata.alternates).toEqual({ canonical: "https://oddsup.xyz/privacy" });
    expect(html).toContain("Supabase Auth");
    expect(html).toContain("roughly 48 hours");
    expect(html).toContain("30-day cleanup window");
    expect(html).toContain("Resend");
    expect(html).toContain("There is no in-product account-deletion button");
    expect(html).toContain('href="https://x.com/whizzkee"');
    expect(html).not.toContain("Contact pending owner confirmation");
  });

  it("states concise watch-only terms and publishes the approved contact", () => {
    const html = renderToStaticMarkup(createElement(TermsPage));
    expect(termsMetadata.alternates).toEqual({ canonical: "https://oddsup.xyz/terms" });
    expect(html).toContain("watch-only monitoring tool");
    expect(html).toContain("Nothing on oddsUp is financial");
    expect(html).toContain("independent from Hyperliquid");
    expect(html).toContain("Radar is marked Coming Soon");
    expect(html).toContain("You remain responsible for every decision you make");
    expect(html).toContain('href="https://x.com/whizzkee"');
    expect(html).not.toContain("Legal terms still requiring owner review");
  });
});
