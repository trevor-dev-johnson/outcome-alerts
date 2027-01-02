"use client";

import { classifyAcquisition, pageEvents, type ShareMethod } from "./events";
import { analyticsBrowserAllowed } from "./preference";

type PageEvent = typeof pageEvents[number];
type Interaction = "alert_creation_started" | "share_dialog_opened" | "share_action_selected";
let pending = Promise.resolve();
let queued = 0;
let acquisition: ReturnType<typeof classifyAcquisition> | undefined;

export function track(event: PageEvent | Interaction, method?: ShareMethod) {
  if (process.env.NEXT_PUBLIC_PRODUCT_ANALYTICS !== "true" || queued >= 8) return;
  try {
    if (!analyticsBrowserAllowed(document.cookie)) return;
    acquisition ??= classifyAcquisition(location.href, document.referrer);
    const body = JSON.stringify({
      id: crypto.randomUUID(),
      event,
      ...(pageEvents.some((name) => name === event) ? { acquisition } : {}),
      ...(method ? { method } : {}),
    });
    queued++;
    pending = pending.then(async () => {
      if (!analyticsBrowserAllowed(document.cookie)) return;
      await fetch("/api/product-analytics", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
        keepalive: true,
        signal: AbortSignal.timeout(4000),
      });
    }).catch(() => {}).finally(() => { queued--; });
  } catch {
    // Analytics never owns product interactions.
  }
}
