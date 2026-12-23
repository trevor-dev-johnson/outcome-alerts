"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { BellRing, Send, X } from "lucide-react";
import { createAlert, type AlertFormState } from "@/app/(app)/markets/actions";
import { formatProbability } from "@/lib/format";
import { ALERT_DELIVERY_SUSPENDED_MESSAGE } from "@/lib/alert-delivery-status";
import type { Market } from "@/lib/types";

export type AlertConfiguration = {
  outcome: "YES" | "NO";
  operator: "above" | "below";
  threshold: string;
  currentPrice: number | null;
};

export function isAlertThresholdValid(value: string) {
  if (!value.trim()) return false;
  const threshold = Number(value);
  return Number.isFinite(threshold) && threshold >= 0.1 && threshold <= 99.9;
}

export function describeAlertConfiguration({ outcome, operator, threshold, currentPrice }: AlertConfiguration) {
  const current = currentPrice == null ? null : formatProbability(currentPrice);
  if (!isAlertThresholdValid(threshold)) {
    return `${current ? `Current ${outcome} probability is ${current}. ` : `Current ${outcome} probability is unavailable. `}Enter a target from 0.1% to 99.9%.`;
  }
  return `Notify me when ${outcome} crosses ${operator} ${Number(threshold).toFixed(1)}%. ${current ? `Current ${outcome} is ${current}.` : `Current ${outcome} probability is unavailable.`}`;
}

export function AlertForm({ market, telegramConnected }: { market: Market; telegramConnected: boolean }) {
  const [outcome, setOutcome] = useState<"YES"|"NO">("YES");
  const [operator, setOperator] = useState<"above" | "below">("above");
  const [threshold, setThreshold] = useState("70");
  const [dismissedAlertId, setDismissedAlertId] = useState<string | null>(null);
  const [state, action, pending] = useActionState<AlertFormState, FormData>(createAlert, {});
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const current = outcome === "YES" ? market.yesPrice : market.noPrice;
  const thresholdValid = isAlertThresholdValid(threshold);
  const thresholdMessage = describeAlertConfiguration({ outcome, operator, threshold, currentPrice: current });
  const showTelegramPrompt = Boolean(
    state.needsTelegram && state.alertId && dismissedAlertId !== state.alertId,
  );
  useEffect(() => {
    if (!showTelegramPrompt) return;
    const dialog = dialogRef.current;
    const returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (dialog && !dialog.open) dialog.showModal();
    closeRef.current?.focus();
    return () => {
      if (dialog?.open) dialog.close();
      returnFocus?.focus();
    };
  }, [showTelegramPrompt]);
  const dismissTelegramPrompt = () => {
    dialogRef.current?.close();
    setDismissedAlertId(state.alertId ?? null);
  };
  return <aside className="form-panel alert-form-panel" id="alert-configuration" aria-labelledby="alert-configuration-title">
    <div className="alert-panel-title"><BellRing size={18} aria-hidden="true" /><h2 id="alert-configuration-title">Monitor this market</h2></div>
    <p className="alert-panel-copy">Save a probability threshold for this market.</p>
    <div className="notice" role="status">{ALERT_DELIVERY_SUSPENDED_MESSAGE}</div>
    <form action={action} aria-busy={pending}>
      <input type="hidden" name="marketId" value={market.id} />
      <fieldset className="field alert-fieldset"><legend className="field-label">Outcome</legend><div className="alert-outcome-options">
        {(["YES","NO"] as const).map((value) => {
          const probability = value === "YES" ? market.yesPrice : market.noPrice;
          return <label key={value} data-outcome={value.toLowerCase()}><input type="radio" name="outcome" value={value} checked={outcome===value} onChange={() => setOutcome(value)} /><span><strong>{value}</strong><small>{formatProbability(probability)}</small></span></label>;
        })}
      </div></fieldset>
      <fieldset className="field alert-fieldset"><legend className="field-label">Condition</legend><div className="segmented">
        {(["above", "below"] as const).map((value) => <label key={value}><input type="radio" name="operator" value={value} checked={operator === value} onChange={() => setOperator(value)} /><span>{value === "above" ? "Above" : "Below"}</span></label>)}
      </div></fieldset>
      <div className="field"><label htmlFor="threshold">Target probability</label><div className="threshold-wrap"><input id="threshold" name="threshold" type="number" inputMode="decimal" min="0.1" max="99.9" step="0.1" value={threshold} onChange={(event) => setThreshold(event.target.value)} required aria-invalid={threshold.length > 0 && !thresholdValid} aria-describedby={`threshold-help${state.error ? " alert-form-message" : ""}`} /><span aria-hidden="true">%</span></div><p className="alert-threshold-help" id="threshold-help">{thresholdMessage}</p></div>
      {!telegramConnected && <div className="notice">Telegram isn’t connected. You may connect it in Settings, but notifications remain suspended.</div>}
      {state.error && <p className="message danger" id="alert-form-message" role="alert">{state.error}</p>}
      {state.needsAuth && <Link className="btn btn-quiet" href={`/login?next=${encodeURIComponent(`/markets/${market.id}`)}`}>Sign in to continue</Link>}
      {state.success && <p className="message" role="status">{state.success}</p>}
      <button className="btn btn-primary" disabled={pending || !thresholdValid}><BellRing size={15} aria-hidden="true" />{pending ? "Arming…" : "Create alert"}</button>
    </form>
    {showTelegramPrompt && <dialog ref={dialogRef} className="telegram-prompt" aria-labelledby="telegram-prompt-title" aria-describedby="telegram-prompt-description" onCancel={(event) => { event.preventDefault(); dismissTelegramPrompt(); }}>
        <button ref={closeRef} className="modal-close" type="button" aria-label="Close" onClick={dismissTelegramPrompt}><X size={17}/></button>
        <span className="telegram-icon"><Send size={19} aria-hidden="true" /></span>
        <p className="eyebrow">One step left</p>
        <h2 id="telegram-prompt-title">Where should we send it?</h2>
        <p id="telegram-prompt-description">Your alert is saved. You may connect Telegram now, but notifications remain suspended until delivery is re-enabled.</p>
        <div className="modal-actions">
          <Link href="/settings?connect=telegram" className="btn btn-primary"><Send size={14} aria-hidden="true" /> Connect Telegram</Link>
          <button className="btn btn-quiet" type="button" onClick={dismissTelegramPrompt}>Not now</button>
        </div>
    </dialog>}
  </aside>;
}
