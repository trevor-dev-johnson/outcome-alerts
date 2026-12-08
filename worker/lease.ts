import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { defaultSupabaseRetryOptions, type RetryOptions, withRetry } from "./retry";

export const WORKER_LEASE_TTL_SECONDS = 60;
export const WORKER_LEASE_HEARTBEAT_MS = 20_000;

export interface WorkerLease {
  readonly holderId: string;
  acquire(): Promise<boolean>;
  renew(): Promise<boolean>;
  release(): Promise<void>;
}

export function createSupabaseWorkerLease(
  supabase: SupabaseClient,
  options: { holderId?: string; ttlSeconds?: number; retry?: Partial<RetryOptions> } = {},
): WorkerLease {
  const holderId = options.holderId ?? randomUUID();
  const ttlSeconds = options.ttlSeconds ?? WORKER_LEASE_TTL_SECONDS;
  const retry = { ...defaultSupabaseRetryOptions, ...options.retry };

  async function rpc(name: string) {
    return withRetry(async () => {
      const { data, error } = await supabase.rpc(name, {
        p_holder_id: holderId,
        ...(name === "acquire_worker_runtime_lease" ? { p_ttl_seconds: ttlSeconds } : {}),
      }).abortSignal(AbortSignal.timeout(5_000));
      if (error) throw error;
      return data;
    }, retry);
  }

  return {
    holderId,
    async acquire() { return (await rpc("acquire_worker_runtime_lease")) === true; },
    async renew() { return (await rpc("renew_worker_runtime_lease")) === true; },
    async release() { await rpc("release_worker_runtime_lease"); },
  };
}
