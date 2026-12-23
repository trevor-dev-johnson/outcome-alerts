"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { Bell, BellOff, CheckCircle2, Plus, Search, Send } from "lucide-react";
import { AlertList, getAlertDistance, type AlertMarketContextByAlert } from "@/components/alert-list";
import type { Alert, AlertStatus } from "@/lib/types";
import { ALERT_DELIVERY_SUSPENDED_MESSAGE } from "@/lib/alert-delivery-status";

export type AlertFilter = "all" | AlertStatus;

export function getAlertCounts(alerts: Alert[]) {
  return {
    all: alerts.length,
    active: alerts.filter((alert) => alert.status === "active").length,
    triggered: alerts.filter((alert) => alert.status === "triggered").length,
    disabled: alerts.filter((alert) => alert.status === "disabled").length,
  };
}

export function filterAndSortAlerts(alerts: Alert[], marketContext: AlertMarketContextByAlert, filter: AlertFilter, search: string) {
  const query = search.trim().toLowerCase();
  return alerts
    .filter((alert) => {
      if (filter !== "all" && alert.status !== filter) return false;
      if (!query) return true;
      const context = marketContext[alert.id];
      return [alert.market_name, alert.outcome, alert.operator, context?.category, context?.venue]
        .filter(Boolean).join(" ").toLowerCase().includes(query);
    })
    .sort((left, right) => {
      if (filter === "active" || filter === "all") {
        if (left.status === "active" && right.status !== "active") return -1;
        if (right.status === "active" && left.status !== "active") return 1;
        if (left.status === "active" && right.status === "active") {
          const leftDistance = getAlertDistance(left, marketContext[left.id]);
          const rightDistance = getAlertDistance(right, marketContext[right.id]);
          if (leftDistance != null && rightDistance == null) return -1;
          if (leftDistance == null && rightDistance != null) return 1;
          if (leftDistance != null && rightDistance != null && leftDistance !== rightDistance) return leftDistance - rightDistance;
        }
      }
      const created = new Date(right.created_at).getTime() - new Date(left.created_at).getTime();
      return created || left.id.localeCompare(right.id);
    });
}

const filters: Array<{ id: AlertFilter; label: string }> = [
  { id: "all", label: "All" },
  { id: "active", label: "Active" },
  { id: "triggered", label: "Triggered" },
  { id: "disabled", label: "Disabled" },
];

const stats = [
  { id: "active" as const, label: "Active", description: "Saved thresholds", Icon: Bell },
  { id: "triggered" as const, label: "Triggered", description: "Completed alerts", Icon: CheckCircle2 },
  { id: "disabled" as const, label: "Disabled", description: "Not monitoring", Icon: BellOff },
];

export function AlertsDashboard({ alerts, connected, marketContext, initialFilter = "active" }: { alerts: Alert[]; connected: boolean; marketContext: AlertMarketContextByAlert; initialFilter?: AlertFilter }) {
  const [filter, setFilter] = useState<AlertFilter>(initialFilter);
  const [search, setSearch] = useState("");
  const counts = useMemo(() => getAlertCounts(alerts), [alerts]);
  const visible = useMemo(() => filterAndSortAlerts(alerts, marketContext, filter, search), [alerts, marketContext, filter, search]);
  const emptyTitle = search ? "No matching alerts" : `No ${filter === "all" ? "" : `${filter} `}alerts`;

  return <>
    <header className="lab-page-heading alerts-lab-heading"><div><h1>My alerts</h1><p>Your markets. Your signals.</p></div><Link href="/markets" className="btn btn-primary"><Plus size={16} aria-hidden="true"/>New alert</Link></header>
    <div className="notice" role="status">{ALERT_DELIVERY_SUSPENDED_MESSAGE}</div>

    <section className="alert-overview" aria-label="Alert overview">
      {stats.map(({ id, label, description, Icon }) => <button key={id} type="button" onClick={() => setFilter(id)} aria-pressed={filter === id}><span>{label}<Icon size={16} aria-hidden="true" /></span><strong>{counts[id]}</strong><small>{description}</small></button>)}
    </section>

    <section className="alert-channel" aria-labelledby="alert-channel-title">
      <div><span className="alert-channel-icon"><Send size={20} aria-hidden="true" /></span><div><h2 id="alert-channel-title">Telegram notifications</h2><p>Your alert delivery channel</p></div></div>
      <div><span className="alert-channel-status"><i aria-hidden="true" />{connected ? "Connected" : "Not connected"} · Delivery suspended</span><Link href="/settings">Manage</Link></div>
    </section>

    <section className="alerts-controls" aria-label="Filter alerts">
      <div className="alerts-filter-row">
        <div className="alerts-tabs" role="group" aria-label="Filter by alert status">
          {filters.map((item) => <button key={item.id} type="button" aria-pressed={filter === item.id} onClick={() => setFilter(item.id)}>{item.label}<span>{counts[item.id]}</span></button>)}
        </div>
        <label className="alerts-search"><Search size={16} aria-hidden="true"/><span className="sr-only">Search alerts</span><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search alerts…" /></label>
      </div>
      <div className="alerts-control-divider" />
      <div className="alerts-result-summary" aria-live="polite"><span>{visible.length} {visible.length === 1 ? "alert" : "alerts"}</span>{filter === "active" && visible.length > 1 && <span>Nearest trigger first</span>}</div>
    </section>

    {visible.length > 0
      ? <AlertList alerts={visible} marketContext={marketContext}/>
      : <div className="alerts-empty"><span className="alerts-empty-icon"><BellOff size={23} aria-hidden="true" /></span><h2>{emptyTitle}</h2><p>{search ? "Try a different search." : "Discover a market and set your target probability."}</p>{search
        ? <button type="button" onClick={() => setSearch("")}>Clear search</button>
        : <Link href="/markets">Explore markets</Link>}</div>}
  </>;
}
