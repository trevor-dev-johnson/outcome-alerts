import { NextResponse, type NextRequest } from "next/server";
import { browserEvent } from "@/lib/analytics/browser-schema";
import { analyticsEnabled, readVisitor, visitorCookie, writeWebEvent } from "@/lib/analytics/server";
import { combineChunks, stringFromBase64URL } from "@supabase/ssr";
import { hasSupabaseSessionCookies, supabaseAuthStorageKey } from "@/lib/supabase/auth-state";
import { createPublicClient } from "@/lib/supabase/public";

const noContent = () => new NextResponse(null, { status: 204, headers: { "Cache-Control": "no-store" } });

async function readPayload(request: NextRequest) {
  const reader = request.body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder();
  let size = 0;
  let body = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 512) {
      void reader.cancel().catch(() => {});
      return null;
    }
    body += decoder.decode(value, { stream: true });
  }
  return JSON.parse(body + decoder.decode()) as unknown;
}

async function verifyAccount(request: NextRequest) {
  const key = supabaseAuthStorageKey();
  const value = key && await combineChunks(key, (name) => request.cookies.get(name)?.value);
  if (!value) return null;
  const stored = JSON.parse(value.startsWith("base64-") ? stringFromBase64URL(value.slice(7)) : value);
  if (typeof stored?.access_token !== "string" || !stored.access_token) return null;
  // Pass only the access token to a stateless client. An analytics request
  // must never refresh a token or write the product session cookies.
  const result = await createPublicClient().auth.getUser(stored.access_token);
  return result.error ? null : result.data.user?.id ?? null;
}

export async function POST(request: NextRequest) {
  const origin = request.nextUrl.origin;
  if (!analyticsEnabled(origin) || request.headers.get("origin") !== origin
    || request.headers.get("sec-fetch-site") !== "same-origin"
    || request.headers.get("content-type") !== "application/json"
    || /bot\b|crawler|spider|headless/i.test(request.headers.get("user-agent") ?? "")) return noContent();

  let parsed;
  try {
    parsed = browserEvent.safeParse(await readPayload(request));
  } catch {
    return noContent();
  }
  if (!parsed.success) return noContent();
  try {
    const visitor = readVisitor(request.cookies.get(visitorCookie)?.value);
    if (!visitor) return noContent();
    let user = null;
    if (hasSupabaseSessionCookies(request.cookies.getAll())) {
      user = await verifyAccount(request);
      if (!user) return noContent();
    }
    const { id, event } = parsed.data;
    const source = "acquisition" in parsed.data ? parsed.data.acquisition : undefined;
    await writeWebEvent(event, id, visitor, user, source?.source, source?.medium, source?.campaign,
      "method" in parsed.data ? parsed.data.method : null);
    return noContent();
  } catch {
    console.warn("oddsup_analytics_write_failed");
    return noContent();
  }
}
