import { NextRequest } from "next/server";
import { createChunks, stringToBase64URL } from "@supabase/ssr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newVisitor } from "@/lib/analytics/server";
import { POST } from "./route";
import { POST as setPreference } from "./preference/route";

const mocks = vi.hoisted(() => ({ readSwitch: vi.fn(), insert: vi.fn(), getUser: vi.fn() }));
vi.mock("@/lib/analytics/database", () => ({ readCollectionSwitch: mocks.readSwitch, insertWebObservation: mocks.insert }));
vi.mock("@/lib/supabase/public", () => ({ createPublicClient: () => ({ auth: { getUser: mocks.getUser } }) }));

const origin = "https://oddsup.xyz";
const view = {
  id: "1e20be93-accc-4737-8b54-923cabb7967f",
  event: "movers_viewed",
  acquisition: { source: "telegram", campaign: "movers_share" },
};
const account = "64433976-ae80-4bd3-ab2b-2b9bacb8462a";

function request(payload: unknown = view, extra: Record<string, string> = {}) {
  return new NextRequest(`${origin}/api/product-analytics`, {
    method: "POST",
    headers: { origin, "sec-fetch-site": "same-origin", "content-type": "application/json", ...extra },
    body: JSON.stringify(payload),
  });
}

function visitor() {
  const result = newVisitor();
  return { id: result.id, cookie: `${result.cookie.name}=${result.cookie.value}` };
}

function preference(choice: string, cookie?: string, requestOrigin = origin) {
  return new NextRequest(`${origin}/api/product-analytics/preference?choice=${choice}`, {
    method: "POST",
    headers: { origin: requestOrigin, "sec-fetch-site": "same-origin", ...(cookie ? { cookie } : {}) },
  });
}

function sessionCookie(accessToken: string) {
  const session = JSON.stringify({ access_token: accessToken, refresh_token: "unused-refresh-token", user: { id: "untrusted" } });
  return createChunks("sb-fixture-auth-token", `base64-${stringToBase64URL(session)}`, 80)
    .map(({ name, value }) => `${name}=${value}`).join("; ");
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("VERCEL_ENV", "production");
  vi.stubEnv("NEXT_PUBLIC_PRODUCT_ANALYTICS", "true");
  vi.stubEnv("NEXT_PUBLIC_APP_URL", origin);
  vi.stubEnv("PRODUCT_ANALYTICS_COOKIE_SECRET", "local-fixture-value-for-test-cookie-signing");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://fixture.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "fixture");
  mocks.readSwitch.mockResolvedValue(false);
  mocks.insert.mockResolvedValue(undefined);
});
afterEach(() => vi.unstubAllEnvs());

describe("same-origin analytics collection", () => {
  it("issues a signed cookie only after explicit opt-in and a live database switch", async () => {
    const first = await POST(request());
    expect(first.status).toBe(204);
    expect(first.headers.get("set-cookie")).toBeNull();
    expect(mocks.insert).not.toHaveBeenCalled();
    expect(mocks.readSwitch).not.toHaveBeenCalled();

    mocks.readSwitch.mockResolvedValueOnce(true);
    const allowed = await setPreference(preference("allow"));
    expect(allowed.status).toBe(204);
    const [setCookie, marker] = allowed.headers.getSetCookie();
    expect(setCookie).toMatch(/Max-Age=2592000.*Secure.*HttpOnly.*SameSite=lax/i);
    expect(marker).toMatch(/choice=allow.*Max-Age=2592000/i);
    expect(mocks.readSwitch).toHaveBeenCalledExactlyOnceWith();
    const result = await POST(request(view, { cookie: [setCookie, marker].map((value) => value.split(";")[0]).join("; ") }));
    expect(result.status).toBe(204);
    expect(mocks.insert).toHaveBeenCalledExactlyOnceWith([
      "movers_viewed", view.id, expect.any(String), null, "telegram", null, "movers_share", null, null,
    ]);
    expect(mocks.getUser).not.toHaveBeenCalled();
  });

  it("fails closed on DB disablement or errors and still supports withdrawal", async () => {
    mocks.readSwitch.mockResolvedValueOnce(false);
    mocks.readSwitch.mockRejectedValueOnce(new Error("Unavailable"));
    for (let n = 0; n < 2; n++) {
      const result = await setPreference(preference("allow"));
      expect(result.status).toBe(503);
      expect(result.headers.get("set-cookie")).toBeNull();
    }
    vi.stubEnv("NEXT_PUBLIC_PRODUCT_ANALYTICS", "false");
    const blocked = await setPreference(preference("allow"));
    expect(blocked.status).toBe(503);
    expect(blocked.headers.get("set-cookie")).toBeNull();
    const withdrawn = await setPreference(preference("off", visitor().cookie));
    expect(withdrawn.status).toBe(204);
    expect(withdrawn.headers.getSetCookie()).toHaveLength(3);
    expect(withdrawn.headers.getSetCookie().every((cookie) => cookie.includes("Max-Age=0"))).toBe(true);
    expect((await setPreference(preference("allow", undefined, "https://external.example"))).status).toBe(400);
    expect(mocks.readSwitch).toHaveBeenCalledTimes(2);
  });

  it("uses only the verified account and reports share selections by allowlisted method", async () => {
    const known = visitor();
    mocks.getUser.mockResolvedValue({ data: { user: { id: account } }, error: null });
    await POST(request({ id: view.id, event: "share_action_selected", method: "native_file" }, {
      cookie: `${known.cookie}; ${sessionCookie("auth-fixture")}`,
    }));
    expect(mocks.getUser).toHaveBeenCalledWith("auth-fixture");
    expect(mocks.insert).toHaveBeenCalledExactlyOnceWith([
      "share_action_selected", view.id, known.id, account, null, null, null, "native_file", null,
    ]);
  });

  it("drops a view when a session cannot be verified and keeps the response quiet", async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: { status: 401 } });
    const result = await POST(request(view, { cookie: `${visitor().cookie}; ${sessionCookie("expired")}` }));
    expect(result.status).toBe(204);
    expect(result.headers.get("set-cookie")).toBeNull();
    expect(mocks.insert).not.toHaveBeenCalled();
  });

  it.each([
    { ...view, user_id: account },
    { ...view, acquisition: { source: "x", url: "https://example.com/?token=secret" } },
    { ...view, acquisition: { source: "direct_or_unattributed", campaign: "user@example.com" } },
    { id: view.id, event: "signup_linked" },
    { id: view.id, event: "auth_started" },
    { id: view.id, event: "share_action_selected", method: "posted" },
    { ...view, junk: "x".repeat(600) },
  ])("rejects unapproved payload fields and values", async (payload) => {
    expect((await POST(request(payload, { cookie: visitor().cookie }))).status).toBe(204);
    expect(mocks.insert).not.toHaveBeenCalled();
  });

  it("drops cross-site and preview traffic without replacing a tampered cookie", async () => {
    expect((await POST(request(view, { origin: "https://example.com" }))).status).toBe(204);
    const forged = visitor().cookie.replace(/.$/, (last) => last === "a" ? "b" : "a");
    const tampered = await POST(request(view, { cookie: forged }));
    expect(tampered.status).toBe(204);
    expect(tampered.headers.get("set-cookie")).toBeNull();
    vi.stubEnv("VERCEL_ENV", "preview");
    expect((await POST(request())).status).toBe(204);
    expect(mocks.insert).not.toHaveBeenCalled();
  });

  it("absorbs database errors", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mocks.insert.mockRejectedValueOnce(new Error("private error detail"));
    try {
      expect((await POST(request(view, { cookie: visitor().cookie }))).status).toBe(204);
      expect(warn).toHaveBeenCalledWith("oddsup_analytics_write_failed");
    } finally {
      warn.mockRestore();
    }
  });
});
