import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  markets: vi.fn(),
  history: vi.fn(),
  render: vi.fn(async () => new Response("image")),
}));

vi.mock("@/lib/hyperliquid/client", () => ({ getMarketsWithFallback: mocks.markets }));
vi.mock("@/lib/market-history-data", () => ({ getMarketHistorySeries: mocks.history }));
vi.mock("@/lib/social-image", () => ({ marketSocialImage: mocks.render }));

import { GET } from "./route";

const observedAt = "2026-12-31T11:59:55Z";
const identityKey = "hip4:42:" + "a".repeat(64);
const market = { id: "42", name: "Market question", identityKey, priceQuality: "qualified", priceObservedAt: observedAt, yesPrice: .6 };
const request = new Request("https://oddsup.xyz/markets/42/social-image?test_secret=private-query", { headers: { Cookie: "test=private-cookie" } });
const run = (id = "42") => GET(request, { params: Promise.resolve({ id }) });

describe("market link preview", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-31T12:00:00Z"));
    mocks.markets.mockResolvedValue({ source: "live", markets: [{ ...market, privateField: "private-market-field" }] });
    mocks.render.mockImplementation(async () => new Response("image"));
  });

  afterEach(() => vi.useRealTimers());

  it("uses the exact public quote and omits missing history and request credentials", async () => {
    await expect(run()).resolves.toMatchObject({ status: 200 });
    expect(mocks.history).toHaveBeenCalledExactlyOnceWith("42", identityKey, observedAt);
    expect(mocks.render).toHaveBeenCalledExactlyOnceWith({
      kind: "snapshot", marketId: "42", question: "Market question", category: undefined,
      probability: .6, observedAt, identity: identityKey,
    }, undefined, 20);
    expect(JSON.stringify(mocks.render.mock.calls)).not.toContain("private-");
  });

  it.each(["invalid", "2026-12-31T12:00:01Z", "2026-12-31T11:58:00Z"])("omits the price and chart when the timestamp is %s", async priceObservedAt => {
    mocks.markets.mockResolvedValue({ source: "live", markets: [{ ...market, priceObservedAt }] });
    await run();
    expect(mocks.history).not.toHaveBeenCalled();
    expect(mocks.render).toHaveBeenCalledExactlyOnceWith({
      kind: "snapshot", marketId: "42", question: "Market question", category: undefined, probability: null,
    });
  });

  it("drops the price if it expires while reading history", async () => {
    mocks.history.mockImplementationOnce(async () => {
      vi.setSystemTime(new Date("2026-12-31T12:01:00Z"));
      return { segments: [[[0, .6]]] };
    });
    await run();
    expect(mocks.render).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ probability: null }));
  });

  it("fails closed for a malformed ID, lost catalog, or an unknown market", async () => {
    await expect(run("private-alert")).resolves.toMatchObject({ status: 404 });
    expect(mocks.markets).not.toHaveBeenCalled();
    await expect(run("43")).resolves.toMatchObject({ status: 404 });
    mocks.markets.mockResolvedValue({ source: "preview", markets: [market] });
    await expect(run()).resolves.toMatchObject({ status: 503 });
    expect(mocks.render).not.toHaveBeenCalled();
  });
});
