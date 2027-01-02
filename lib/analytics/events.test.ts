import { describe, expect, it } from "vitest";
import { classifyAcquisition } from "./events";

const site = "https://oddsup.xyz";
describe("acquisition classification", () => {
  it.each([
    ["https://t.co/some-path", "x"],
    ["https://t.me/private-handle", "telegram"],
    ["https://x.com.example.test/private-path", "other_referral"],
    ["https://unknown.test/?key=secret", "other_referral"],
    ["https://oddsup.xyz/login?code=secret", "direct_or_unattributed"],
    ["android-app://example.private", "direct_or_unattributed"],
    ["", "direct_or_unattributed"],
  ])("classifies referrers without retaining their contents", (referrer, source) => {
    expect(JSON.parse(JSON.stringify(classifyAcquisition(site, referrer)))).toEqual({ source });
  });

  it("keeps only explicit campaign labels and known tags", () => {
    expect(classifyAcquisition(
      `${site}/?utm_source=Twitter&utm_medium=SOCIAL&utm_campaign=market_share&email=user@example.com`, "",
    )).toEqual({ source: "x", medium: "social", campaign: "market_share" });
    expect(JSON.parse(JSON.stringify(classifyAcquisition(
      `${site}/?utm_source=unknown&utm_medium=user@example.com&utm_campaign=token-secret`, "",
    )))).toEqual({ source: "direct_or_unattributed" });
  });
});
