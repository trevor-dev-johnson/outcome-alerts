import type { SupabaseClient } from "@supabase/supabase-js";
import type { SchemaCompatibilityStatus } from "./health";

export async function checkWorkerSchemaCompatibility(
  supabase: SupabaseClient,
): Promise<SchemaCompatibilityStatus> {
  try {
    const [alerts, claims, observations, current, lease] = await Promise.all([
      supabase.from("alerts").select("id,arm_generation,last_observed_price,market_identity_key,yes_coin,no_coin", { head: true }).limit(0),
      supabase.from("alert_delivery_claims").select("alert_id,arm_generation", { head: true }).limit(0),
      supabase.from("market_probability_observations").select(
        "market_id,market_identity_key,bucket_at,observed_at,ingested_at,continuity_started_at,quality_status,provenance,yes_best_bid,yes_best_ask,no_best_bid,no_best_ask,max_spread",
        { head: true },
      ).limit(0),
      supabase.from("market_current_snapshot_markets").select(
        "market_id,market_identity_key,yes_coin,no_coin,price_observed_at,continuity_started_at,quality_status,provenance,yes_best_bid,yes_best_ask,no_best_bid,no_best_ask,max_spread",
        { head: true },
      ).limit(0),
      supabase.from("worker_runtime_leases").select("lease_name,holder_id,heartbeat_at,expires_at,contract_version", { head: true }).limit(0),
    ]);
    return alerts.error || claims.error || observations.error || current.error || lease.error
      ? "incompatible"
      : "compatible";
  } catch {
    return "unknown";
  }
}
