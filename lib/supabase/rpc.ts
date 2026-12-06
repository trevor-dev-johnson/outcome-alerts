import type { SupabaseClient } from "@supabase/supabase-js";

export const PUBLIC_DATA_TIMEOUT_MS = 2_500;

type RpcResult<T> = { data: T | null; error: { code?: string; message?: string } | null };

export async function rpcWithTimeout<T>(
  client: SupabaseClient,
  name: string,
  args: Record<string, unknown>,
  timeoutMs = PUBLIC_DATA_TIMEOUT_MS,
): Promise<RpcResult<T>> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const query = client.rpc(name, args);
  const request = typeof query.abortSignal === "function"
    ? query.abortSignal(controller.signal)
    : query;
  try {
    return await Promise.race([
      Promise.resolve(request as unknown as PromiseLike<RpcResult<T>>),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error(`Public data request timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
