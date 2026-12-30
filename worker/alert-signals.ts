import type { SupabaseClient } from "@supabase/supabase-js";

export type AlertSignalReason = "signal" | "reconnect";

export function subscribeToAlertSignals(supabase: SupabaseClient, invalidate: (reason: AlertSignalReason) => void) {
  const channel = supabase.channel("oddsup:worker:alerts:v1", { config: { private: true } })
    .on("broadcast", { event: "changed" }, () => invalidate("signal"))
    .subscribe((status) => {
      console.info("alert_realtime_status", { status });
      if (status === "SUBSCRIBED") invalidate("reconnect");
    });
  return async () => {
    if (await supabase.removeChannel(channel) !== "ok") throw new Error("alert_realtime_unsubscribe_failed");
  };
}
