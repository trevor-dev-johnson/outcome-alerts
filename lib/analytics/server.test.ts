import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newVisitor, observeAuthCallback, observeAuthStart, readVisitor } from "./server";

const mocks = vi.hoisted(() => ({ after: vi.fn(), insert: vi.fn() }));
vi.mock("next/server", () => ({ after: mocks.after }));
vi.mock("./database", () => ({ insertWebObservation: mocks.insert }));

const origin = "https://oddsup.xyz";
const user = { id: "1e20be93-accc-4737-8b54-923cabb7967f", email_confirmed_at: "2027-01-01T12:00:00Z" };

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("VERCEL_ENV", "production");
  vi.stubEnv("NEXT_PUBLIC_PRODUCT_ANALYTICS", "true");
  vi.stubEnv("NEXT_PUBLIC_APP_URL", origin);
  vi.stubEnv("PRODUCT_ANALYTICS_COOKIE_SECRET", "local-fixture-value-for-test-cookie-signing");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://fixture.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "fixture");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("authentication analytics isolation", () => {
  it("neither schedules observation nor creates cookies before opt-in", () => {
    const store = { get: vi.fn(), set: vi.fn() } as unknown as Parameters<typeof observeAuthStart>[1];
    observeAuthStart(origin, store);
    observeAuthCallback(origin, undefined, user);
    expect(store.set).not.toHaveBeenCalled();
    expect(mocks.after).not.toHaveBeenCalled();
  });

  it("schedules opt-in observation after auth and absorbs write failures", async () => {
    const visitor = newVisitor();
    const store = { get: () => visitor.cookie, set: vi.fn() } as unknown as Parameters<typeof observeAuthStart>[1];
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      mocks.insert.mockRejectedValue(new Error("private details"));
      observeAuthStart(origin, store);
      observeAuthCallback(origin, visitor.cookie.value, user);
      expect(mocks.insert).not.toHaveBeenCalled();
      expect(store.set).not.toHaveBeenCalled();
      for (const [callback] of mocks.after.mock.calls) await expect(callback()).resolves.toBeUndefined();
      expect(mocks.insert).toHaveBeenNthCalledWith(1, [
        "auth_started", expect.any(String), visitor.id, null, null, null, null, null, null,
      ]);
      expect(mocks.insert).toHaveBeenNthCalledWith(2, [
        "auth_completed", expect.any(String), visitor.id, user.id, null, null, null, null, user.email_confirmed_at,
      ]);
      expect(warn).toHaveBeenCalledWith("oddsup_analytics_write_failed");
    } finally {
      warn.mockRestore();
    }
  });

  it("rejects expired cookies and withholds measurement on deployment disablement", () => {
    vi.useFakeTimers();
    const visitor = newVisitor();
    expect(readVisitor(visitor.cookie.value)).toBe(visitor.id);
    vi.setSystemTime(new Date(Date.now() + 30 * 86400 * 1000));
    expect(readVisitor(visitor.cookie.value)).toBeNull();
    vi.stubEnv("NEXT_PUBLIC_PRODUCT_ANALYTICS", "false");
    observeAuthCallback(origin, newVisitor().cookie.value, user);
    expect(mocks.after).not.toHaveBeenCalled();
  });
});
