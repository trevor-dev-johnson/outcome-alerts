import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AlertList, getAlertDisplayProbability, getAlertDistance, getAlertTargetPosition, type AlertMarketContextByAlert } from "./alert-list";
import type { Alert } from "@/lib/types";

function makeAlert(overrides: Partial<Alert> = {}): Alert {
  return {
    id: "alert-1",
    user_id: "user-1",
    market_id: "42",
    market_identity_key: `hip4:42:${"a".repeat(64)}`,
    yes_coin: "#420",
    no_coin: "#421",
    market_name: "Will Boston beat New York?",
    outcome: "YES",
    operator: "above",
    threshold: 0.7,
    status: "active",
    arm_generation: 1,
    last_observed_price: 0.64,
    triggered_at: null,
    created_at: "2026-11-15T12:00:00.000Z",
    updated_at: "2026-11-15T12:00:00.000Z",
    ...overrides,
  };
}

const marketContext: AlertMarketContextByAlert = {
  "alert-1": { category: "Sports", venue: "Outcome (out)", currentProbability: 0.66, source: "live" },
};

describe("AlertList", () => {
  it("keeps genuine alert facts and active management actions visible", () => {
    const html = renderToStaticMarkup(createElement(AlertList, { alerts: [makeAlert()], marketContext }));

    expect(html).toContain("Will Boston beat New York?");
    expect(html).toContain("Sports · Outcome (out)");
    expect(html).toContain("YES");
    expect(html).toContain("Crosses above 70.0%");
    expect(html).toContain("Current probability");
    expect(html).toContain("66.0%");
    expect(html).toContain("4.0 pp below target");
    expect(html).toContain('aria-label="Disable alert for Will Boston beat New York?"');
    expect(html).toContain(">Disable</button>");
    expect(html.match(/Created /g)).toHaveLength(1);
    expect(html).toContain("Delete");
  });

  it.each([
    ["triggered", "Re-arm", "Triggered"],
    ["disabled", "Enable alert", "Not monitoring this market."],
  ] as const)("renders the %s state and its real action", (status, action, note) => {
    const alert = makeAlert({ id: status, status, triggered_at: status === "triggered" ? "2026-11-16T12:00:00.000Z" : null });
    const html = renderToStaticMarkup(createElement(AlertList, { alerts: [alert] }));

    expect(html).toContain(action);
    expect(html).toContain(note);
    expect(html).toContain("Delete");
  });

  it("distinguishes unavailable probability from genuine zero", () => {
    const alert = makeAlert({ last_observed_price: null });
    expect(getAlertDisplayProbability(alert).value).toBeNull();
    expect(getAlertDistance(alert)).toBeNull();
    expect(getAlertDisplayProbability(alert, { category: null, venue: null, currentProbability: 0, source: "live" }).value).toBe(0);
    expect(getAlertDistance(alert, { category: null, venue: null, currentProbability: 0, source: "live" })).toBe(0.7);
  });

  it("describes the observed side of the target without implying a trigger", () => {
    const alert = makeAlert({ last_observed_price: 0.714 });
    const html = renderToStaticMarkup(createElement(AlertList, { alerts: [alert] }));
    const position = getAlertTargetPosition(alert);

    expect(getAlertDistance(alert)).toBeCloseTo(0.014);
    expect(position?.distance).toBeCloseTo(0.014);
    expect(position?.direction).toBe("above");
    expect(html).toContain("1.4 pp above target");
    expect(html).not.toContain("Target reached");
    expect(html).not.toContain("Triggered");
  });

  it("does not present preview fallback prices as genuine current data", () => {
    const alert = makeAlert();
    const probability = getAlertDisplayProbability(alert, { category: "Crypto", venue: "Outcome (out)", currentProbability: 0.9, source: "preview" });
    expect(probability).toEqual({ label: "Last observed", value: 0.64 });
  });

  it("presents legacy alerts as unmonitored and does not offer unsafe reactivation", () => {
    const legacy = makeAlert({ market_identity_key: null, yes_coin: null, no_coin: null, status: "disabled" });
    const html = renderToStaticMarkup(createElement(AlertList, {
      alerts: [legacy],
      marketContext: { "alert-1": { category: "Sports", venue: "Replacement", currentProbability: 0.9, source: "live", legacyMarket: "unlisted" } },
    }));
    expect(html).toContain(">legacy</span>");
    expect(html).toContain("The original market has closed or is no longer listed.");
    expect(html).toContain('href="/markets"');
    expect(html).not.toContain('href="/markets/42"');
    expect(html).not.toContain("Enable alert");
    expect(html).not.toContain(">Enable</button>");
    expect(html).not.toContain("Replacement");
    expect(html).not.toContain("90.0%");
    expect(html).toContain("64.0%");
    expect(html).toContain("Delete");
  });

  it("offers a creation link for a legacy alert whose market is still listed", () => {
    const legacy = makeAlert({ market_identity_key: null, yes_coin: null, no_coin: null });
    const html = renderToStaticMarkup(createElement(AlertList, {
      alerts: [legacy],
      marketContext: { "alert-1": { category: null, venue: null, currentProbability: null, source: "live", legacyMarket: "listed" } },
    }));
    expect(html).toContain('href="/markets/42#alert-configuration"');
    expect(html).toContain("create a new alert on the current market");
    expect(html).toContain("Delete");
  });
});
