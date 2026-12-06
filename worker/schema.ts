import type { SupabaseClient } from "@supabase/supabase-js";
import type { SchemaCompatibilityStatus } from "./health";

export async function checkWorkerSchemaCompatibility(
  supabase: SupabaseClient,
): Promise<SchemaCompatibilityStatus> {
  try {
    const [alerts, claims] = await Promise.all([
      supabase.from("alerts").select("id,arm_generation,last_observed_price", { head: true }).limit(0),
      supabase.from("alert_delivery_claims").select("alert_id,arm_generation", { head: true }).limit(0),
    ]);
    return alerts.error || claims.error ? "incompatible" : "compatible";
  } catch {
    return "unknown";
  }
}
