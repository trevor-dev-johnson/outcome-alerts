import { beforeEach, describe, expect, it, vi } from "vitest";

const publicState = vi.hoisted(() => ({ rpc: vi.fn() }));

vi.mock("@/lib/supabase/public", () => ({
  createPublicClient: () => ({ rpc: publicState.rpc }),
}));

const metadata = {
  outcomes: [{
    outcome: 1209,
    name: "template:priceTouch",
    description: "perp:HYPE|target:100|time:20261001-0000",
    status: "active",
    quoteToken: "USDC",
    sideSpecs: [{ name: "YES" }, { name: "NO" }],
  }],
  questions: [],
};
const mids = { "#12090": "0.34", "#12091": "0.66" };
const spotContexts: [Record<string, never>, Array<{ coin: string; dayNtlVlm: string; dayBaseVlm: string }>] = [{}, [
  { coin: "#12090", dayNtlVlm: "34", dayBaseVlm: "100" },
  { coin: "#12091", dayNtlVlm: "66", dayBaseVlm: "100" },
]];

function successfulFetch() {
  return vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { type: string };
    const value = body.type === "outcomeMeta"
      ? metadata
      : body.type === "spotMetaAndAssetCtxs"
        ? spotContexts
        : mids;
    return new Response(JSON.stringify(value), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
}

async function importClient() {
  return import("./client");
}

function qualifiedRows(overrides: Record<string, unknown> = {}) {
  const now = new Date(Date.now()).toISOString();
  return [{
    snapshot_observed_at: now,
    snapshot_market_count: 1,
    market_id: "1209",
    market_identity_key: `hip4:1209:${"a".repeat(64)}`,
    market_name: "Will HYPE touch $100 by Oct 1, 2026?",
    yes_coin: "#12090",
    no_coin: "#12091",
    category: "Crypto",
    venue: null,
    protocol_native: false,
    closes_at: null,
    price_available: true,
    yes_probability: 0.34,
    no_probability: 0.66,
    price_observed_at: now,
    continuity_started_at: new Date(Date.now() - 60 * 60_000).toISOString(),
    provenance: "hyperliquid-bbo-dual",
    yes_best_bid: 0.33,
    yes_best_ask: 0.35,
    no_best_bid: 0.65,
    no_best_ask: 0.67,
    max_spread: 0.02,
    ...overrides,
  }];
}

describe("public HIP-4 market snapshot cache", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-24T12:00:00.000Z"));
    publicState.rpc.mockReset();
    publicState.rpc.mockImplementation(async () => ({ data: qualifiedRows(), error: null }));
    vi.stubGlobal("fetch", successfulFetch());
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  it("coalesces sequential reads for one second without extending source freshness", async () => {
    const { getMarketsWithFallback, MARKET_READ_COALESCE_MS } = await importClient();

    const first = await getMarketsWithFallback();
    vi.advanceTimersByTime(999);
    const second = await getMarketsWithFallback();

    expect(first).toEqual(second);
    expect(publicState.rpc).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(first.volume24hUsd).toBe(100);
    expect(first.markets[0].volume24hUsd).toBe(100);
    expect(MARKET_READ_COALESCE_MS).toBe(1_000);
  });

  it("refreshes the snapshot after expiry", async () => {
    const { getMarketsWithFallback } = await importClient();
    const first = await getMarketsWithFallback();
    vi.advanceTimersByTime(1_001);
    const second = await getMarketsWithFallback();

    expect(publicState.rpc).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(Date.parse(second.fetchedAt)).toBeGreaterThan(Date.parse(first.fetchedAt));
  });

  it("coalesces concurrent cache misses", async () => {
    const { getMarketsWithFallback } = await importClient();
    const results = await Promise.all([
      getMarketsWithFallback(),
      getMarketsWithFallback(),
      getMarketsWithFallback(),
    ]);

    expect(publicState.rpc).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(results.every((result) => result.source === "live")).toBe(true);
  });

  it("revalidates after coalescing while preserving the 60-second source limit", async () => {
    const { getMarketsWithFallback, MARKET_SNAPSHOT_MAX_AGE_MS } = await importClient();
    const live = await getMarketsWithFallback();
    expect(live.source).toBe("live");

    vi.advanceTimersByTime(1_001);
    const usable = await getMarketsWithFallback();
    expect(usable.source).toBe("live");
    expect(Date.parse(usable.fetchedAt)).toBeGreaterThan(Date.parse(live.fetchedAt));
    expect(publicState.rpc).toHaveBeenCalledTimes(2);
    expect(MARKET_SNAPSHOT_MAX_AGE_MS).toBe(60_000);
  });

  it("uses a newly qualified database value immediately after coalescing", async () => {
    const { getMarketsWithFallback } = await importClient();
    const first = await getMarketsWithFallback();
    expect(first.markets[0].yesPrice).toBe(0.34);

    vi.advanceTimersByTime(1_001);
    publicState.rpc.mockResolvedValue({ data: qualifiedRows({
      yes_probability: 0.55,
      no_probability: 0.45,
      yes_best_bid: 0.54,
      yes_best_ask: 0.56,
      no_best_bid: 0.44,
      no_best_ask: 0.46,
    }), error: null });
    const refreshed = await getMarketsWithFallback();
    expect(refreshed.source).toBe("live");
    expect(refreshed.markets[0].yesPrice).toBe(0.55);
  });

  it("fails closed for expired, invalid, and future snapshot timestamps", async () => {
    const { isMarketSnapshotUsable } = await importClient();
    const now = Date.parse("2026-09-24T12:00:00.000Z");

    expect(isMarketSnapshotUsable({ source: "stale", fetchedAt: "2026-09-24T11:59:50.000Z" }, now)).toBe(false);
    expect(isMarketSnapshotUsable({ source: "live", fetchedAt: "2026-09-24T11:59:30.000Z" }, now)).toBe(true);
    expect(isMarketSnapshotUsable({ source: "live", fetchedAt: "2026-09-24T11:58:59.999Z" }, now)).toBe(false);
    expect(isMarketSnapshotUsable({ source: "live", fetchedAt: "not-a-date" }, now)).toBe(false);
    expect(isMarketSnapshotUsable({ source: "live", fetchedAt: "2026-09-24T12:00:00.001Z" }, now)).toBe(false);
    expect(isMarketSnapshotUsable({ source: "preview", fetchedAt: "2026-09-24T12:00:00.000Z" }, now)).toBe(false);
  });

  it("classifies a cached snapshot older than 60 seconds as stale", async () => {
    const { getMarketsWithFallback } = await importClient();
    expect((await getMarketsWithFallback()).source).toBe("live");

    vi.advanceTimersByTime(60_001);
    publicState.rpc.mockRejectedValue(new Error("database unavailable"));
    const stale = await getMarketsWithFallback();
    expect(stale.source).toBe("stale");
    expect(stale.markets[0]).toMatchObject({ yesPrice: null, noPrice: null, priceQuality: "unverified" });
  });

  it("does not label a transient upstream failure as live", async () => {
    const { getMarketsWithFallback } = await importClient();
    expect((await getMarketsWithFallback()).source).toBe("live");

    vi.advanceTimersByTime(1_001);
    publicState.rpc.mockRejectedValue(new Error("database unavailable"));
    const fallback = await getMarketsWithFallback();

    expect(fallback.source).toBe("stale");
    expect(fallback.markets[0].yesPrice).toBeNull();
  });

  it("uses preview data when the initial upstream request fails", async () => {
    publicState.rpc.mockRejectedValue(new Error("database unavailable"));
    vi.stubGlobal("fetch", vi.fn(async () => new Response("upstream unavailable", { status: 503 })));
    const { getMarketsWithFallback } = await importClient();

    const fallback = await getMarketsWithFallback();
    expect(fallback.source).toBe("preview");
    expect(fallback.markets).toHaveLength(4);
  });

  it("keeps live markets and reports unavailable volume when only asset contexts fail", async () => {
    vi.stubGlobal("fetch", vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { type: string };
      if (body.type === "spotMetaAndAssetCtxs") return new Response("upstream unavailable", { status: 503 });
      const value = body.type === "outcomeMeta" ? metadata : mids;
      return new Response(JSON.stringify(value), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }));
    const { getMarketsWithFallback } = await importClient();

    const snapshot = await getMarketsWithFallback();

    expect(snapshot).toMatchObject({ source: "live", volume24hUsd: null, markets: [{ id: "1209" }] });
    expect(snapshot.markets[0].volume24hUsd).toBeUndefined();
  });

  it("rejects incomplete and non-BBO database responses", async () => {
    const { getMarketsWithFallback } = await importClient();
    publicState.rpc.mockResolvedValueOnce({
      data: qualifiedRows({ snapshot_market_count: 2 }),
      error: null,
    });
    expect(await getMarketsWithFallback()).toMatchObject({ source: "preview" });

    vi.resetModules();
    publicState.rpc.mockReset();
    publicState.rpc.mockResolvedValue({
      data: qualifiedRows({ provenance: "legacy-unverified" }),
      error: null,
    });
    const reloaded = await importClient();
    expect(await reloaded.getMarketsWithFallback()).toMatchObject({ source: "preview" });
  });

  it("re-runs BBO qualification instead of trusting cached probability fields", async () => {
    publicState.rpc.mockResolvedValue({
      data: qualifiedRows({ yes_probability: 0.5, no_probability: 0.5 }),
      error: null,
    });
    const { getMarketsWithFallback } = await importClient();
    const result = await getMarketsWithFallback();
    expect(result).toMatchObject({ source: "preview" });
    expect(result.markets.every((market) => market.yesPrice == null && market.noPrice == null)).toBe(true);
  });

  it("keeps qualified prices when volume metadata is partial", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify([{}, [
      { coin: "#12090", dayNtlVlm: "34" },
    ]]), { status: 200, headers: { "content-type": "application/json" } })));
    const { getMarketsWithFallback } = await importClient();
    const snapshot = await getMarketsWithFallback();
    expect(snapshot).toMatchObject({
      source: "live",
      volume24hUsd: null,
      markets: [{ id: "1209", yesPrice: 0.34, noPrice: 0.66, volume24hUsd: null }],
    });
  });

  it("caches only optional volume metadata and expires it deterministically", async () => {
    const { getMarketsWithFallback, VOLUME_CACHE_MS } = await importClient();
    await getMarketsWithFallback();
    vi.advanceTimersByTime(VOLUME_CACHE_MS - 1);
    await getMarketsWithFallback();
    expect(fetch).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1_002);
    await getMarketsWithFallback();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(publicState.rpc).toHaveBeenCalledTimes(3);
  });

  it("does not bypass a failed qualified snapshot with a direct upstream retry", async () => {
    publicState.rpc.mockRejectedValue(new Error("database unavailable"));
    const { getMarketsForMovers } = await importClient();

    const result = await getMarketsForMovers();

    expect(result).toMatchObject({ source: "preview" });
    expect(publicState.rpc).toHaveBeenCalledTimes(1);
  });

  it("coalesces concurrent Movers reads through the qualified store", async () => {
    const { getMarketsForMovers } = await importClient();

    const results = await Promise.all([
      getMarketsForMovers(),
      getMarketsForMovers(),
      getMarketsForMovers(),
    ]);

    expect(results.every((result) => result.source === "live")).toBe(true);
    expect(publicState.rpc).toHaveBeenCalledTimes(1);
  });

  it("keeps Movers fail-closed when the foreground retry also fails", async () => {
    publicState.rpc.mockRejectedValue(new Error("database unavailable"));
    vi.stubGlobal("fetch", vi.fn(async () => new Response("upstream unavailable", { status: 503 })));
    const { getMarketsForMovers } = await importClient();

    const result = await getMarketsForMovers();

    expect(result.source).toBe("preview");
    expect(result.markets).toHaveLength(4);
    expect(publicState.rpc).toHaveBeenCalledTimes(1);
  });

  it("replaces an expired cached snapshot before calculating Movers", async () => {
    const { getMarketsForMovers, getMarketsWithFallback } = await importClient();
    expect((await getMarketsWithFallback()).markets[0].yesPrice).toBe(0.34);

    publicState.rpc.mockImplementation(async () => ({
      data: qualifiedRows({
        yes_probability: 0.58,
        no_probability: 0.42,
        yes_best_bid: 0.57,
        yes_best_ask: 0.59,
        no_best_bid: 0.41,
        no_best_ask: 0.43,
      }),
      error: null,
    }));
    vi.advanceTimersByTime(60_001);

    const result = await getMarketsForMovers();

    expect(result.source).toBe("live");
    expect(result.markets[0].yesPrice).toBe(0.58);
  });

  it("caches only public market fields", async () => {
    const { getMarketsWithFallback } = await importClient();
    const result = await getMarketsWithFallback();
    const serialized = JSON.stringify(result);

    expect(serialized).not.toContain("user_id");
    expect(serialized).not.toContain("telegram");
    expect(serialized).not.toContain("refresh_token");
    expect(result.markets[0]).toMatchObject({ id: "1209", yesPrice: 0.34, noPrice: 0.66 });
  });

  it("rejects duplicate authoritative markets instead of trusting a status field", async () => {
    vi.stubGlobal("fetch", vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { type: string };
      const value = body.type === "outcomeMeta"
        ? {
            outcomes: [
              metadata.outcomes[0],
              { ...metadata.outcomes[0], outcome: 1210, status: "resolved" },
            ],
            questions: [],
          }
        : { ...mids, "#12100": "0.9", "#12101": "0.1" };
      return new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" } });
    }));
    const { fetchMarketCatalog } = await importClient();

    await expect(fetchMarketCatalog()).rejects.toThrow("Canonical market titles remain ambiguous");
  });
});

describe("HIP-4 24-hour notional volume", () => {
  it("sums each USDC-denominated YES and NO outcome coin exactly once", async () => {
    const { aggregateOutcomeVolume24hUsd } = await importClient();
    const market = {
      id: "1209",
      name: "Will HYPE touch $100?",
      yesCoin: "#12090",
      noCoin: "#12091",
      yesPrice: 0.34,
      noPrice: 0.66,
    };
    const outcomes = [{
      ...metadata.outcomes[0],
      quoteToken: "USDC",
    }];

    expect(aggregateOutcomeVolume24hUsd(
      [market, market],
      [outcomes[0], outcomes[0]],
      [
        { coin: "#12090", dayNtlVlm: "34" },
        { coin: "#12091", dayNtlVlm: "66" },
      ],
    )).toBe(100);
  });

  it("returns an authoritative per-market breakdown including true zero volume", async () => {
    const { outcomeVolume24hUsdByMarket } = await importClient();
    const markets = [
      { id: "1209", name: "First", yesCoin: "#12090", noCoin: "#12091", yesPrice: 0.34, noPrice: 0.66 },
      { id: "1210", name: "Second", yesCoin: "#12100", noCoin: "#12101", yesPrice: 0.5, noPrice: 0.5 },
    ];
    const outcomes = [
      { ...metadata.outcomes[0], quoteToken: "USDC" },
      { ...metadata.outcomes[0], outcome: 1210, quoteToken: "USDC" },
    ];

    const volumes = outcomeVolume24hUsdByMarket(markets, outcomes, [
      { coin: "#12090", dayNtlVlm: "24.8" },
      { coin: "#12091", dayNtlVlm: "75.2" },
      { coin: "#12100", dayNtlVlm: "0" },
      { coin: "#12101", dayNtlVlm: "0" },
    ]);

    expect(volumes?.get("1209")).toBe(100);
    expect(volumes?.get("1210")).toBe(0);
  });

  it("returns unavailable instead of a partial or non-USDC aggregate", async () => {
    const { aggregateOutcomeVolume24hUsd } = await importClient();
    const market = {
      id: "1209",
      name: "Will HYPE touch $100?",
      yesCoin: "#12090",
      noCoin: "#12091",
      yesPrice: 0.34,
      noPrice: 0.66,
    };

    expect(aggregateOutcomeVolume24hUsd(
      [market],
      [{ ...metadata.outcomes[0], quoteToken: "USDC" }],
      [{ coin: "#12090", dayNtlVlm: "34" }],
    )).toBeNull();
    expect(aggregateOutcomeVolume24hUsd(
      [market],
      [{ ...metadata.outcomes[0], quoteToken: "EUR" }],
      spotContexts[1],
    )).toBeNull();
    expect(aggregateOutcomeVolume24hUsd(
      [market],
      [{ ...metadata.outcomes[0], quoteToken: "USDC" }],
      [
        { coin: "#12090", dayNtlVlm: "-1" },
        { coin: "#12091", dayNtlVlm: "66" },
      ],
    )).toBeNull();
  });

  it("fails closed if two markets reuse an outcome coin", async () => {
    const { outcomeVolume24hUsdByMarket } = await importClient();
    const markets = [
      { id: "1209", name: "First", yesCoin: "#12090", noCoin: "#12091", yesPrice: 0.34, noPrice: 0.66 },
      { id: "1210", name: "Second", yesCoin: "#12090", noCoin: "#12101", yesPrice: 0.5, noPrice: 0.5 },
    ];
    const outcomes = [
      { ...metadata.outcomes[0], quoteToken: "USDC" },
      { ...metadata.outcomes[0], outcome: 1210, quoteToken: "USDC" },
    ];

    expect(outcomeVolume24hUsdByMarket(markets, outcomes, [
      { coin: "#12090", dayNtlVlm: "24.8" },
      { coin: "#12091", dayNtlVlm: "75.2" },
      { coin: "#12101", dayNtlVlm: "0" },
    ])).toBeNull();
  });
});

describe("HIP-4 market name normalization", () => {
  it("formats the active NFL total descriptor as a natural question", async () => {
    const { normalizeMarketName } = await importClient();
    const name = normalizeMarketName({
      outcome: 7048,
      name: "template:sportsTotal",
      description: "countedPlay:regulation time and any overtime|line:43.5|measure:points|officialSource:ESPN|participantA:Arizona Cardinals|participantB:New York Giants|resolutionDeadline:20261004-2300|scheduledStart:20261004-1700|sport:football",
    });

    expect(name).toBe("Will Arizona Cardinals vs New York Giants go over 43.5 total points?");
  });

  it("preserves existing crypto binary-price formatting", async () => {
    const { normalizeMarketName } = await importClient();
    expect(normalizeMarketName({
      outcome: 1209,
      name: "template:binaryPrice",
      description: "perp:BTC|threshold:100000|time:20261001-0000",
    })).toBe("Will BTC be above $100,000 on Oct 1, 2026?");
  });

  it("formats sports winner markets", async () => {
    const { normalizeMarketName } = await importClient();
    expect(normalizeMarketName({
      outcome: 6740,
      name: "template:sportsContestWinner",
      description: "participantA:Arizona Cardinals|participantB:New York Giants|scheduledStart:20261004-1700",
    })).toBe("Will Arizona Cardinals beat New York Giants on Oct 4, 2026?");
  });

  it("formats both legacy and current sports over-under templates", async () => {
    const { normalizeMarketName } = await importClient();
    const description = "participantA:Arizona Cardinals|participantB:New York Giants|line:43.5|measure:points";

    expect(normalizeMarketName({ outcome: 1, name: "template:sportsOverUnderMarket", description }))
      .toBe("Will Arizona Cardinals vs New York Giants go over 43.5 total points?");
    expect(normalizeMarketName({ outcome: 2, name: "template:sportsTotal", description }))
      .toBe("Will Arizona Cardinals vs New York Giants go over 43.5 total points?");
  });

  it("formats current sports spread and IPO market-cap templates", async () => {
    const { normalizeMarketName } = await importClient();

    expect(normalizeMarketName({
      outcome: 7046,
      name: "template:sportsSpread",
      description: "measure:points|participantA:Arizona Cardinals|participantB:New York Giants|spread:-2.5",
    })).toBe("Will Arizona Cardinals cover a -2.5-point spread vs New York Giants?");
    expect(normalizeMarketName({
      outcome: 7360,
      name: "template:companyIpoFirstDayMarketCap",
      description: "company:Anthropic|listingDeadline:20261231-2359|marketCapThresholdB:2000",
    })).toBe("Will Anthropic's first-day market cap be above $2,000B?");
  });

  it("never exposes an unknown raw descriptor", async () => {
    const { normalizeMarketName } = await importClient();
    const name = normalizeMarketName({
      outcome: 9999,
      name: "template:newUnknownMarket",
      description: "participantA:Alpha|mysteryValue:Beta|resolutionDeadline:20270101-0000",
    });

    expect(name).toBeNull();
  });

  it("leaves a plain human-readable upstream name unchanged", async () => {
    const { normalizeMarketName } = await importClient();
    expect(normalizeMarketName({ outcome: 88, name: "Will the launch happen this year?" }))
      .toBe("Will the launch happen this year?");
  });
});

describe("HIP-4 market search metadata", () => {
  it("preserves authoritative NBA and NFL metadata for team-name market titles", async () => {
    const outcomes = [
      {
        outcome: 1,
        name: "template:sportsContestWinner",
        description: "competition:NBA|participantA:Detroit Pistons|participantB:Boston Celtics|resolutionDeadline:20261019-1700|scheduledStart:20261018-1700|sport:basketball",
        venue: "out",
        quoteToken: "USDC",
        sideSpecs: [{ name: "YES" }, { name: "NO" }],
      },
      {
        outcome: 2,
        name: "template:sportsTournamentParticipant",
        description: "participant:San Antonio Spurs",
        sideSpecs: [{ name: "YES" }, { name: "NO" }],
        quoteToken: "USDC",
      },
      {
        outcome: 3,
        name: "template:sportsContestWinner",
        description: "competition:NFL|participantA:Baltimore Ravens|participantB:Cleveland Browns|resolutionDeadline:20261019-1700|scheduledStart:20261018-1700|sport:football",
        sideSpecs: [{ name: "YES" }, { name: "NO" }],
        quoteToken: "USDC",
      },
      {
        outcome: 4,
        name: "template:sportsTotal",
        description: "line:41.5|measure:points|participantA:Baltimore Ravens|participantB:Cleveland Browns|resolutionDeadline:20261019-1700|scheduledStart:20261018-1700|sport:football",
        venue: "future-venue",
        sideSpecs: [{ name: "YES" }, { name: "NO" }],
        quoteToken: "USDC",
      },
      {
        outcome: 5, name: "Recurring Fallback", description: "resolutionDeadline:20261019-1700",
        sideSpecs: [{ name: "YES" }, { name: "NO" }], quoteToken: "USDC",
      },
    ];
    vi.stubGlobal("fetch", vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { type: string };
      const value = body.type === "outcomeMeta"
        ? {
            outcomes,
            questions: [{
              question: 9,
              name: "template:sportsTournamentWinner",
              description: "competition:NBA|resolutionDeadline:20261019-1700|season:2026|sport:basketball",
              fallbackOutcome: 5,
              namedOutcomes: [2],
            }],
          }
        : {};
      return new Response(JSON.stringify(value), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }));
    const { fetchMarketCatalog } = await importClient();
    const markets = await fetchMarketCatalog();

    expect(markets.find((market) => market.id === "1")).toMatchObject({
      name: "Will Detroit Pistons beat Boston Celtics on Oct 18, 2026?",
      searchTerms: ["NBA", "basketball"],
      category: "Sports",
      venue: "out",
    });
    expect(markets.find((market) => market.id === "2")?.searchTerms).toEqual(["NBA", "basketball"]);
    expect(markets.find((market) => market.id === "2")?.protocolNative).toBe(false);
    expect(markets.find((market) => market.id === "3")?.searchTerms).toEqual(["NFL", "football"]);
    expect(markets.find((market) => market.id === "4")?.searchTerms).toEqual(["NFL", "football"]);
    expect(markets.find((market) => market.id === "4")?.venue).toBe("future-venue");
  });
});

describe("HIP-4 market classification", () => {
  it("uses authoritative templates and perp identifiers instead of title guesses", async () => {
    const { classifyMarketCategory } = await importClient();

    expect(classifyMarketCategory({ name: "template:sportsContestWinner" })).toBe("Sports");
    expect(classifyMarketCategory({ name: "template:policyRateDecrease" })).toBe("Economics");
    expect(classifyMarketCategory({ name: "template:companyIpoConfirmed" })).toBe("Business");
    expect(classifyMarketCategory({
      name: "template:binaryPrice",
      description: "perp:BTC|threshold:100000|time:20261231-0000",
    })).toBe("Crypto");
    expect(classifyMarketCategory({
      name: "template:binaryPrice",
      description: "perp:xyz:NFLX|threshold:100|time:20261231-0000",
    })).toBe("Other");
    expect(classifyMarketCategory({
      name: "Recurring",
      description: "class:priceBinary|underlying:ETH|targetPrice:5000|expiry:20261231-0000",
    })).toBe("Crypto");
    expect(classifyMarketCategory({ name: "Will something happen?" })).toBe("Other");
  });

  it("identifies only no-venue recurring templates as protocol-native", async () => {
    const { isProtocolNativeOutcome } = await importClient();

    expect(isProtocolNativeOutcome({ name: "Recurring" })).toBe(true);
    expect(isProtocolNativeOutcome({ name: "Recurring Fallback" })).toBe(false);
    expect(isProtocolNativeOutcome({ name: "Recurring Named Outcome" })).toBe(false);
    expect(isProtocolNativeOutcome({ name: "template:sportsContestWinner" })).toBe(false);
    expect(isProtocolNativeOutcome({ name: "Recurring", venue: "out" })).toBe(false);
  });
});
