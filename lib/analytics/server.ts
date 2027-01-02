import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { after } from "next/server";
import type { cookies } from "next/headers";
import { z } from "zod";
import { hasSupabaseEnv } from "@/lib/env";
import { analyticsPreferenceCookie } from "./preference";
import { insertWebObservation, readCollectionSwitch } from "./database";

export const visitorCookie = "__Host-oddsup-analytics-v1";
export const legacyVisitorCookie = "__Host-oddsup-analytics";
const cookieLifetime = 30 * 86400;
const visitorPattern = /^([0-9a-f-]{36})\.(\d{10})\.([0-9a-f]{64})$/;
export const analyticsCookieOptions = { path: "/", secure: true, sameSite: "lax" as const };

export function analyticsEnabled(origin: string) {
  return process.env.VERCEL_ENV === "production"
    && process.env.NEXT_PUBLIC_PRODUCT_ANALYTICS === "true"
    && origin.startsWith("https://")
    && origin === process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, "")
    && (process.env.PRODUCT_ANALYTICS_COOKIE_SECRET?.length ?? 0) >= 32
    && hasSupabaseEnv();
}

function signature(value: string) {
  return createHmac("sha256", process.env.PRODUCT_ANALYTICS_COOKIE_SECRET!)
    .update(`product-analytics-opt-in-v1:${value}`).digest("hex");
}

export function readVisitor(value: string | undefined) {
  const match = value?.match(visitorPattern);
  if (!match) return null;
  const [, id, expiry, mac] = match;
  if (!z.uuid().safeParse(id).success || Number(expiry) <= Math.floor(Date.now() / 1000)) return null;
  return timingSafeEqual(Buffer.from(signature(`${id}.${expiry}`), "hex"), Buffer.from(mac, "hex")) ? id : null;
}

export function newVisitor() {
  const id = randomUUID();
  const value = `${id}.${Math.floor(Date.now() / 1000) + cookieLifetime}`;
  return {
    id,
    cookie: { name: visitorCookie, value: `${value}.${signature(value)}`,
      ...analyticsCookieOptions, httpOnly: true, maxAge: cookieLifetime },
    preference: { name: analyticsPreferenceCookie, value: "allow",
      ...analyticsCookieOptions, httpOnly: false, maxAge: cookieLifetime },
  };
}

export async function databaseCollectionEnabled() {
  return readCollectionSwitch();
}

export async function writeWebEvent(event: string, id: string, visitor: string, user: string | null,
  source: string | null = null, medium: string | null = null, campaign: string | null = null,
  method: string | null = null, confirmedAt: string | null = null) {
  await insertWebObservation([event, id, visitor, user, source, medium, campaign, method, confirmedAt]);
}

function scheduleAuthEvent(event: "auth_started" | "auth_completed", visitor: string, user: string | null,
  confirmation?: string) {
  after(async () => {
    try {
      await writeWebEvent(event, randomUUID(), visitor, user, null, null, null, null, confirmation);
    } catch {
      console.warn("oddsup_analytics_write_failed");
    }
  });
}

export function observeAuthStart(origin: string, store: Awaited<ReturnType<typeof cookies>>) {
  try {
    if (!analyticsEnabled(origin)) return;
    const visitor = readVisitor(store.get(visitorCookie)?.value);
    if (visitor) scheduleAuthEvent("auth_started", visitor, null);
  } catch {
    // Analytics cannot prevent sending a link.
  }
}

export function observeAuthCallback(origin: string, cookie: string | undefined,
  user: { id: string; email_confirmed_at?: string } | null | undefined) {
  try {
    if (!user || !analyticsEnabled(origin)) return;
    const visitor = readVisitor(cookie);
    if (visitor) scheduleAuthEvent("auth_completed", visitor, user.id, user.email_confirmed_at);
  } catch {
    // The auth redirect must succeed independently of measurement.
  }
}
