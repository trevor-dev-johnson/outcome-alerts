import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AlertList, getAlertDisplayProbability, getAlertDistance, type AlertMarketContextByAlert } from "./alert-list";
import type { Alert } from "@/lib/types";

function makeAlert(overrides: Partial<Alert> = {}): Alert {
  return {
    id: "alert-1",
    user_id: "user-1",
    market_id: "42",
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
    expect(html).toContain("4.0 pp from target");
    expect(html).toContain("Disable alert");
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

  it("does not present preview fallback prices as genuine current data", () => {
    const alert = makeAlert();
    const probability = getAlertDisplayProbability(alert, { category: "Crypto", venue: "Outcome (out)", currentProbability: 0.9, source: "preview" });
    expect(probability).toEqual({ label: "Last observed", value: 0.64 });
  });
});
