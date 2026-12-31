"use client";

import Link from "next/link";
import { ShareAction } from "@/components/share-action";
import { alertShare } from "@/lib/share-card";
import { useFormStatus } from "react-dom";
import {
  ArrowDownRight,
  ArrowUpRight,
  Bell,
  BellOff,
  CheckCircle2,
  Clock,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { formatProbability, formatRelativeTime } from "@/lib/format";
import type { Alert, MarketSource } from "@/lib/types";
import { deleteAlert, disableAlert, enableAlert, rearmAlert } from "@/app/(app)/alerts/actions";

export type AlertMarketContext = {
  category: string | null;
  venue: string | null;
  currentProbability: number | null;
  source: MarketSource;
  identity?: string;
  observedAt?: string;
  legacyMarket?: "listed" | "unlisted";
};

export type AlertMarketContextByAlert = Record<string, AlertMarketContext>;

export function getAlertDisplayProbability(alert: Alert, context?: AlertMarketContext) {
  if (context && context.source !== "preview" && context.currentProbability != null) {
    return {
      label: context.source === "live" ? "Current probability" : "Last known probability",
      value: context.currentProbability,
    };
  }
  return {
    label: alert.status === "triggered" && alert.triggered_at ? "Triggered at" : "Last observed",
    value: alert.last_observed_price,
  };
}

export function getAlertDistance(alert: Alert, context?: AlertMarketContext) {
  const current = getAlertDisplayProbability(alert, context).value;
  if (current == null || !Number.isFinite(current)) return null;
  return Math.abs(current - alert.threshold);
}

export function getAlertTargetPosition(alert: Alert, context?: AlertMarketContext) {
  const current = getAlertDisplayProbability(alert, context).value;
  if (current == null || !Number.isFinite(current)) return null;
  const difference = current - alert.threshold;
  return {
    distance: Math.abs(difference),
    direction: Math.abs(difference) < 1e-9 ? "at" as const : difference > 0 ? "above" as const : "below" as const,
  };
}

function AlertActionButton({ children, danger = false, ariaLabel }: { children: React.ReactNode; danger?: boolean; ariaLabel?: string }) {
  const { pending } = useFormStatus();
  return <button className={`alert-action${danger ? " alert-action-danger" : ""}`} disabled={pending} aria-disabled={pending} aria-label={ariaLabel}>
    {pending ? "Working…" : children}
  </button>;
}

function AlertCard({ alert, context }: { alert: Alert; context?: AlertMarketContext }) {
  const legacy = !alert.market_identity_key || !alert.yes_coin || !alert.no_coin;
  const marketHref = `/markets/${encodeURIComponent(alert.market_id)}`;
  const effectiveContext = legacy ? undefined : context;
  const probability = getAlertDisplayProbability(alert, effectiveContext);
  const targetPosition = getAlertTargetPosition(alert, effectiveContext);
  const StatusIcon = legacy ? BellOff : alert.status === "active" ? Bell : alert.status === "triggered" ? CheckCircle2 : BellOff;
  const DirectionIcon = alert.operator === "above" ? ArrowUpRight : ArrowDownRight;
  const share = alertShare(alert, effectiveContext?.identity, effectiveContext?.source === "live" ? effectiveContext.currentProbability : null, effectiveContext?.observedAt);
  const metadata = [effectiveContext?.category, effectiveContext?.venue].filter(Boolean).join(" · ");

  return <article className={`alert-card alert-card-${alert.status}`}>
    <header className="alert-card-head">
      <div className="alert-card-market">
        <h2>{!legacy || context?.legacyMarket === "listed" ? <Link href={marketHref}>{alert.market_name}</Link> : alert.market_name}</h2>
        {metadata && <div className="alert-card-meta">{metadata}</div>}
      </div>
      <span className={`alert-status alert-status-${legacy ? "disabled" : alert.status}`}><StatusIcon size={13} aria-hidden="true" />{legacy ? "legacy" : alert.status}</span>
    </header>

    <div className="alert-condition" aria-label={`${alert.outcome} probability crosses ${alert.operator} ${formatProbability(alert.threshold)}`}>
      <span className={`alert-outcome alert-outcome-${alert.outcome.toLowerCase()}`}>{alert.outcome}</span>
      <DirectionIcon size={15} aria-hidden="true" />
      <span>Crosses {alert.operator} {formatProbability(alert.threshold)}</span>
    </div>

    <div className="alert-probabilities">
      <div><span>{probability.label}</span><strong>{formatProbability(probability.value)}</strong></div>
      <div><span>Target</span><strong>{formatProbability(alert.threshold)}</strong></div>
    </div>

    {legacy && <div className="alert-state-note">This saved alert is no longer monitored. {context?.legacyMarket === "listed"
      ? <><Link href={`${marketHref}#alert-configuration`}>Create a new alert for this market</Link>.</>
      : <>{context?.legacyMarket === "unlisted" ? "The original market has closed or is no longer listed. " : ""}<Link href="/markets">Choose an open market</Link> to create a new alert.</>}</div>}
    {!legacy && alert.status === "active" && <div className="alert-state-note">
      {targetPosition == null
        ? "Waiting for a live price."
        : targetPosition.direction === "at"
          ? "At target"
          : `${(targetPosition.distance * 100).toFixed(1)} pp ${targetPosition.direction} target`}
    </div>}
    {!legacy && alert.status === "triggered" && <div className="alert-state-note alert-state-note-triggered"><CheckCircle2 size={15} aria-hidden="true" />Triggered {formatRelativeTime(alert.triggered_at)}</div>}
    {!legacy && alert.status === "disabled" && <div className="alert-state-note">Not monitoring this market.</div>}

    <footer className="alert-card-footer">
      <span><Clock size={13} aria-hidden="true" />Created {formatRelativeTime(alert.created_at)}</span>
      <div className="alert-card-actions" aria-label={`Manage alert for ${alert.market_name}`}>
        {share && <ShareAction card={share} />}
        {!legacy && alert.status === "active" && <form action={disableAlert}><input type="hidden" name="id" value={alert.id}/><AlertActionButton ariaLabel={`Disable alert for ${alert.market_name}`}><BellOff size={14} aria-hidden="true" />Disable</AlertActionButton></form>}
        {!legacy && alert.status === "disabled" && <form action={enableAlert}><input type="hidden" name="id" value={alert.id}/><AlertActionButton><Bell size={14} aria-hidden="true" />Enable alert</AlertActionButton></form>}
        {!legacy && alert.status === "triggered" && <form action={rearmAlert}><input type="hidden" name="id" value={alert.id}/><AlertActionButton><RotateCcw size={14} aria-hidden="true" />Re-arm</AlertActionButton></form>}
        <form action={deleteAlert}><input type="hidden" name="id" value={alert.id}/><AlertActionButton danger><Trash2 size={14} aria-hidden="true" />Delete</AlertActionButton></form>
      </div>
    </footer>
  </article>;
}

export function AlertList({ alerts, marketContext = {} }: { alerts: Alert[]; marketContext?: AlertMarketContextByAlert }) {
  return <div className="alert-list">{alerts.map((alert) => <AlertCard key={alert.id} alert={alert} context={marketContext[alert.id]} />)}</div>;
}
