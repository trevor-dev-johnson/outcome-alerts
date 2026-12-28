import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getViewer: vi.fn(),
  createClient: vi.fn(),
  revalidatePath: vi.fn(),
  getMarketsWithFallback: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("@/lib/auth", () => ({ getViewer: mocks.getViewer }));
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.createClient }));
vi.mock("@/lib/hyperliquid/client", () => ({
  getMarketsWithFallback: mocks.getMarketsWithFallback,
  isMarketSnapshotUsable: () => true,
}));

import { createAlert } from "./actions";

describe("createAlert ownership", () => {
  const viewerId = "11111111-1111-4111-8111-111111111111";
  const insert = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getViewer.mockResolvedValue({ id: viewerId, email: "owner@example.com", preview: false });
    mocks.getMarketsWithFallback.mockResolvedValue({
      source: "live",
      fetchedAt: new Date().toISOString(),
      markets: [{
        id: "42",
        identityKey: `hip4:42:${"a".repeat(64)}`,
        name: "Authoritative market",
        yesCoin: "#420",
        noCoin: "#421",
        yesPrice: 0.4,
        noPrice: 0.6,
        closesAt: null,
      }],
    });
    insert.mockReturnValue({
      select: () => ({ single: async () => ({ data: { id: "alert-id" }, error: null }) }),
    });
    mocks.createClient.mockResolvedValue({
      from(table: string) {
        if (table === "alerts") return { insert };
        return {
          select: () => ({
            eq: () => ({ maybeSingle: async () => ({ data: { telegram_chat_id: null }, error: null }) }),
          }),
        };
      },
    });
  });

  it("ignores a forged client user_id and inserts the authenticated UUID", async () => {
    const formData = new FormData();
    formData.set("marketId", "42");
    formData.set("marketName", "Isolation market");
    formData.set("outcome", "YES");
    formData.set("operator", "below");
    formData.set("threshold", "60");
    formData.set("currentPrice", "0.4");
    formData.set("user_id", "22222222-2222-4222-8222-222222222222");

    const result = await createAlert({}, formData);

    expect(insert).toHaveBeenCalledWith(expect.objectContaining({
      user_id: viewerId,
      market_identity_key: `hip4:42:${"a".repeat(64)}`,
      market_name: "Authoritative market",
      yes_coin: "#420",
      no_coin: "#421",
      last_observed_price: 0.4,
      operator: "below",
    }));
    expect(result.success).toBe("Alert saved. Connect Telegram to receive future alerts.");
    expect(insert.mock.calls[0][0].user_id).not.toBe(formData.get("user_id"));
  });

  it("requires authentication only when the visitor creates an alert", async () => {
    mocks.getViewer.mockResolvedValue(null);
    const formData = new FormData();
    formData.set("marketId", "42");
    formData.set("marketName", "Public market");
    formData.set("outcome", "YES");
    formData.set("operator", "above");
    formData.set("threshold", "60");
    formData.set("currentPrice", "0.4");

    await expect(createAlert({}, formData)).resolves.toEqual({
      error: "Sign in to create an alert.",
      needsAuth: true,
    });
    expect(mocks.createClient).not.toHaveBeenCalled();
  });
});
