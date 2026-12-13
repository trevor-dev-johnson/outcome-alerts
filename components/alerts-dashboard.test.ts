import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AlertsDashboard, filterAndSortAlerts, getAlertCounts } from "./alerts-dashboard";
import type { Alert } from "@/lib/types";
import type { AlertMarketContextByAlert } from "./alert-list";

function makeAlert(id: string, status: Alert["status"], overrides: Partial<Alert> = {}): Alert {
  return {
    id,
    user_id: "user-1",
    market_id: `market-${id}`,
    market_identity_key: `hip4:market-${id}:${"a".repeat(64)}`,
    yes_coin: `#${id}0`,
    no_coin: `#${id}1`,
    market_name: `Market ${id}`,
    outcome: "YES",
    operator: "above",
    threshold: 0.7,
    status,
    arm_generation: 1,
    last_observed_price: 0.5,
    triggered_at: status === "triggered" ? "2026-11-16T12:00:00.000Z" : null,
    created_at: "2026-11-15T12:00:00.000Z",
    updated_at: "2026-11-15T12:00:00.000Z",
    ...overrides,
  };
}

const alerts = [
  makeAlert("far", "active"),
  makeAlert("near", "active"),
  makeAlert("triggered", "triggered"),
  makeAlert("disabled", "disabled"),
];

const context: AlertMarketContextByAlert = {
  far: { category: "Crypto", venue: "Outcome (out)", currentProbability: 0.4, source: "live" },
  near: { category: "Sports", venue: "Outcome (out)", currentProbability: 0.68, source: "live" },
  triggered: { category: "Economics", venue: "Outcome (out)", currentProbability: 0.72, source: "live" },
  disabled: { category: "Business", venue: "Outcome (out)", currentProbability: 0.3, source: "live" },
};

describe("AlertsDashboard", () => {
  it("counts each authoritative alert status", () => {
    expect(getAlertCounts(alerts)).toEqual({ all: 4, active: 2, triggered: 1, disabled: 1 });
  });

  it("sorts active alerts by genuine distance and uses deterministic missing-value placement", () => {
    const missing = makeAlert("missing", "active", { last_observed_price: null });
    expect(filterAndSortAlerts([...alerts, missing], context, "active", "").map((alert) => alert.id)).toEqual(["near", "far", "missing"]);
  });

  it("combines status and genuine market metadata search", () => {
    expect(filterAndSortAlerts(alerts, context, "active", "sports").map((alert) => alert.id)).toEqual(["near"]);
    expect(filterAndSortAlerts(alerts, context, "triggered", "economics").map((alert) => alert.id)).toEqual(["triggered"]);
    expect(filterAndSortAlerts(alerts, context, "disabled", "crypto")).toEqual([]);
  });

  it("renders summary statistics, filters, Telegram status and the default active view", () => {
    const html = renderToStaticMarkup(createElement(AlertsDashboard, { alerts, connected: true, marketContext: context }));
    expect(html).toContain("My alerts");
    expect(html).toContain("Telegram notifications");
    expect(html).toContain("Connected");
    expect(html).toContain("New alert");
    expect(html).toContain("Nearest trigger first");
    expect(html).toContain("Market near");
    expect(html).not.toContain("Market triggered");
    expect(html).toContain('role="group"');
    expect(html).toContain('aria-label="Filter by alert status"');
    expect(html).toContain('aria-pressed="true"');
    expect(html).not.toContain('role="tab"');
    expect(html).not.toContain('role="tablist"');
  });

  it("renders contextual filtered and empty states without mock controls", () => {
    const triggered = renderToStaticMarkup(createElement(AlertsDashboard, { alerts, connected: false, marketContext: context, initialFilter: "triggered" }));
    const empty = renderToStaticMarkup(createElement(AlertsDashboard, { alerts: [], connected: false, marketContext: {} }));
    expect(triggered).toContain("Market triggered");
    expect(triggered).toContain("Re-arm");
    expect(empty).toContain("No active alerts");
    expect(empty).toContain('href="/markets"');
    expect(empty).toContain("Explore markets");
    expect(empty).not.toContain("Reset to sample alerts");
  });
});
