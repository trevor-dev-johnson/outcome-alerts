import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Listener = (...args: unknown[]) => void;

const websocketState = vi.hoisted(() => ({
  instances: [] as Array<{
    emit: (event: string, ...args: unknown[]) => void;
    sent: string[];
    timestamps: number[];
  }>,
}));

vi.mock("ws", () => {
  class FakeWebSocket {
    static readonly OPEN = 1;
    readonly sent: string[] = [];
    readonly timestamps: number[] = [];
    readonly listeners = new Map<string, Listener[]>();
    readyState = FakeWebSocket.OPEN;

    constructor(readonly url: string) {
      websocketState.instances.push(this);
    }

    on(event: string, listener: Listener) {
      this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
      return this;
    }

    emit(event: string, ...args: unknown[]) {
      for (const listener of this.listeners.get(event) ?? []) listener(...args);
    }

    send(message: string) {
      this.sent.push(message);
      this.timestamps.push(Date.now());
    }

    close() {
      this.emit("close", 1000);
    }

    terminate() {
      this.readyState = 3;
      this.emit("close", 1006);
    }
  }

  return { default: FakeWebSocket };
});

import { HYPERLIQUID_BOOTSTRAP_PAIRS_PER_SECOND, HYPERLIQUID_HEARTBEAT_INTERVAL_MS, HYPERLIQUID_HEARTBEAT_TIMEOUT_MS, HYPERLIQUID_MAX_SUBSCRIPTIONS, HyperliquidStream } from "./hyperliquid";
import { QualifiedMarketPipeline } from "./price-pipeline";
import { AlertEvaluator } from "./alerts";
import { didCrossThreshold } from "@/lib/alerts/evaluate";
import { WorkerHealthReporter } from "./health";
import { MarketHistoryRecorder } from "./history";

describe("Hyperliquid alert price stream", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    websocketState.instances.length = 0;
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "debug").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("forwards timestamped top levels from two-sided L2 observations without midpoint fallbacks", () => {
    const onQuote = vi.fn();
    const stream = new HyperliquidStream("wss://example.test/ws", onQuote);
    stream.setCoins(["#1010"]);
    stream.start();

    const socket = websocketState.instances[0];
    socket.emit("open");
    socket.emit("message", JSON.stringify({
      channel: "l2Book",
      data: { coin: "#1010", time: 1_800_000_000_000, levels: [[{ px: "0.60", sz: "10" }], [{ px: "0.62", sz: "11" }]] },
    }));

    expect(onQuote).toHaveBeenCalledOnce();
    expect(onQuote).toHaveBeenCalledWith({ coin: "#1010", observedAt: 1_800_000_000_000, bestBid: 0.6, bestAsk: 0.62 });
    expect(socket.sent).toContain(JSON.stringify({
      method: "subscribe",
      subscription: { type: "l2Book", coin: "#1010" },
    }));

    stream.stop();
  });

  it("sends one application heartbeat every 50 seconds and ignores pong messages", () => {
    const onQuote = vi.fn();
    const stream = new HyperliquidStream("wss://example.test/ws", onQuote);
    stream.start();

    const socket = websocketState.instances[0];
    socket.emit("open");
    expect(vi.getTimerCount()).toBe(2);

    vi.advanceTimersByTime(HYPERLIQUID_HEARTBEAT_INTERVAL_MS - 1);
    expect(socket.sent).not.toContain(JSON.stringify({ method: "ping" }));
    vi.advanceTimersByTime(1);
    expect(socket.sent).toEqual([JSON.stringify({ method: "ping" })]);

    socket.emit("message", JSON.stringify({ channel: "pong" }));
    vi.advanceTimersByTime(HYPERLIQUID_HEARTBEAT_TIMEOUT_MS);
    expect(onQuote).not.toHaveBeenCalled();
    expect(websocketState.instances).toHaveLength(1);

    stream.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("invalidates acknowledged books after a missed heartbeat and seeds a new segment after reconnect", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    const pipeline = new QualifiedMarketPipeline(async () => [{
      id: "101", identityKey: `hip4:101:${"a".repeat(64)}`,
      name: "Quiet market", yesCoin: "#1010", noCoin: "#1011", yesPrice: null, noPrice: null,
    }]);
    const observations: ReturnType<typeof pipeline.updateQuote>[] = [];
    const stream = new HyperliquidStream("wss://example.test/ws", quote => {
      observations.push(pipeline.updateQuote(quote));
    }, undefined, coverage => pipeline.setMonitoredCoins(coverage.acknowledgedCoins));
    stream.setCoins(await pipeline.refreshCatalog());
    stream.start();
    const book = (index: number, bid: string, ask: string) => websocketState.instances[index].emit(
      "message", JSON.stringify({
        channel: "l2Book",
        data: { coin: "#1010", time: Date.now(), levels: [[{ px: bid, sz: "1" }], [{ px: ask, sz: "1" }]] },
      }),
    );
    websocketState.instances[0].emit("open");
    book(0, "0.39", "0.41");
    expect(pipeline.qualifiedMarkets()[0]?.yesPrice).toBe(0.4);

    await vi.advanceTimersByTimeAsync(HYPERLIQUID_HEARTBEAT_INTERVAL_MS + HYPERLIQUID_HEARTBEAT_TIMEOUT_MS);
    expect(console.warn).toHaveBeenCalledWith("hyperliquid_heartbeat_timeout");
    expect(stream.coverage().acknowledged).toBe(0);
    expect(pipeline.qualifiedMarkets()).toEqual([]);
    book(0, "0.60", "0.62");
    expect(observations).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(1_000);
    websocketState.instances[1].emit("open");
    book(1, "0.60", "0.62");
    expect(observations.at(-1)).toEqual(expect.objectContaining({
      alertContinuityBreak: "new-qualified-segment", continuous: false,
    }));
    stream.stop();
  });

  it("replaces the heartbeat on reconnect and restores each subscription once", () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    const onQuote = vi.fn();
    const stream = new HyperliquidStream("wss://example.test/ws", onQuote);
    stream.setCoins(["#1010", "#1011"]);
    stream.start();
    stream.start();

    expect(websocketState.instances).toHaveLength(1);
    const firstSocket = websocketState.instances[0];
    firstSocket.emit("open");
    expect(firstSocket.sent).toEqual([
      JSON.stringify({ method: "subscribe", subscription: { type: "l2Book", coin: "#1010" } }),
      JSON.stringify({ method: "subscribe", subscription: { type: "l2Book", coin: "#1011" } }),
    ]);

    firstSocket.emit("close", 1006);
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(1_000);
    expect(websocketState.instances).toHaveLength(2);

    const secondSocket = websocketState.instances[1];
    secondSocket.emit("open");
    expect(vi.getTimerCount()).toBe(2);
    expect(secondSocket.sent).toEqual([
      JSON.stringify({ method: "subscribe", subscription: { type: "l2Book", coin: "#1010" } }),
      JSON.stringify({ method: "subscribe", subscription: { type: "l2Book", coin: "#1011" } }),
    ]);

    vi.advanceTimersByTime(HYPERLIQUID_HEARTBEAT_INTERVAL_MS);
    expect(firstSocket.sent).not.toContain(JSON.stringify({ method: "ping" }));
    expect(secondSocket.sent.filter((message) => message === JSON.stringify({ method: "ping" }))).toHaveLength(1);

    secondSocket.emit("message", JSON.stringify({
      channel: "l2Book",
      data: { coin: "#1010", time: 1_800_000_000_000, levels: [[{ px: "0.61", sz: "3" }], [{ px: "0.63", sz: "4" }]] },
    }));
    expect(onQuote).toHaveBeenCalledOnce();
    expect(onQuote).toHaveBeenCalledWith({ coin: "#1010", observedAt: 1_800_000_000_000, bestBid: 0.61, bestAsk: 0.63 });

    stream.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("preserves one-sided L2 books and ignores BBO and legacy asset contexts", () => {
    const onQuote = vi.fn();
    const stream = new HyperliquidStream("wss://example.test/ws", onQuote);
    stream.setCoins(["#1010"]);
    stream.start();
    const socket = websocketState.instances[0];
    socket.emit("open");
    socket.emit("message", JSON.stringify({ channel: "activeAssetCtx", data: { coin: "#1010", ctx: { midPx: "0.50" } } }));
    socket.emit("message", JSON.stringify({
      channel: "bbo", data: { coin: "#1010", time: 1_800_000_000_001, bbo: [{ px: "0.3811", sz: "50" }, null] },
    }));
    socket.emit("message", JSON.stringify({
      channel: "l2Book",
      data: { coin: "#1010", time: 1_800_000_000_000, levels: [[{ px: "0.01", sz: "0" }], []] },
    }));
    expect(onQuote).toHaveBeenCalledOnce();
    expect(onQuote).toHaveBeenCalledWith({ coin: "#1010", observedAt: 1_800_000_000_000, bestBid: null, bestAsk: null });
    stream.stop();
  });

  it("publishes the genuine two-sided outcome book and rejects an invalid L2 companion", async () => {
    const time = 1_798_336_167_906;
    let now = time;
    const yesCoin = "#812140";
    const noCoin = "#812141";
    const pipeline = new QualifiedMarketPipeline(async () => [{
      id: "81214", identityKey: `hip4:81214:${"a".repeat(64)}`,
      name: "Orlando Magic vs. Toronto Raptors", yesCoin, noCoin, yesPrice: null, noPrice: null,
    }], () => now);
    const stream = new HyperliquidStream("wss://example.test/ws", quote => {
      pipeline.updateQuote(quote);
    }, undefined, coverage => pipeline.setMonitoredCoins(coverage.acknowledgedCoins));
    stream.setCoins(await pipeline.refreshCatalog());
    stream.start();
    const socket = websocketState.instances[0];
    socket.emit("open");
    const send = (channel: string, data: object) => socket.emit("message", JSON.stringify({ channel, data }));
    const levels = (bid: string, ask?: string) => [
      [{ px: bid, sz: "50" }],
      ask ? [{ px: ask, sz: "6" }] : [],
    ];
    send("l2Book", { coin: yesCoin, time, levels: levels("0.53", "0.5416") });
    send("l2Book", { coin: noCoin, time, levels: levels("0.4584", "0.47") });
    send("bbo", { coin: yesCoin, time, bbo: [{ px: "0.53", sz: "98" }, null] });

    const publishCurrentSnapshot = vi.fn(async () => {});
    const recorder = new MarketHistoryRecorder({
      publishCurrentSnapshot, insertBucket: async rows => rows.length, deleteBefore: async () => {},
    }, async () => pipeline.snapshotMarkets(), { now: () => now });
    await recorder.record();
    expect(publishCurrentSnapshot).toHaveBeenLastCalledWith(expect.any(String), [
      expect.objectContaining({
        quality_status: "qualified", provenance: "hyperliquid-bbo-dual",
        yes_probability: expect.closeTo(0.5358, 6), yes_best_ask: 0.5416, no_best_ask: 0.47,
      }),
    ]);

    now += 2;
    send("l2Book", { coin: noCoin, time: now, levels: levels("0.4584") });
    await recorder.record();
    expect(publishCurrentSnapshot).toHaveBeenLastCalledWith(expect.any(String), [
      expect.objectContaining({ quality_status: "unavailable", yes_probability: null }),
    ]);
    stream.stop();
  });

  it("bounds slow quote handling to the active and newest waiting quote per coin", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const onQuote = vi.fn(async (quote: { observedAt: number }) => {
      expect(quote.observedAt).toBeGreaterThan(0);
      return gate;
    });
    const stream = new HyperliquidStream("wss://example.test/ws", onQuote);
    stream.setCoins(["#1010"]);
    stream.start();
    const socket = websocketState.instances[0];
    socket.emit("open");
    for (const time of [1, 2, 3]) socket.emit("message", JSON.stringify({
      channel: "l2Book", data: { coin: "#1010", time, levels: [[{ px: "0.4", sz: "1" }], [{ px: "0.5", sz: "1" }]] },
    }));
    expect(onQuote).toHaveBeenCalledTimes(1);
    release();
    await vi.waitFor(() => expect(onQuote).toHaveBeenCalledTimes(2));
    expect(onQuote.mock.calls[1][0].observedAt).toBe(3);
    stream.stop();
  });

  it("enforces the aggregate worker subscription ceiling and reports 900-market coverage truthfully", () => {
    const coverage = vi.fn();
    const stream = new HyperliquidStream("wss://example.test/ws", vi.fn(), vi.fn(), coverage);
    const coins = Array.from({ length: 900 }, (_, market) => [`#${market}0`, `#${market}1`]).flat();
    stream.setCoins(coins);
    expect(stream.coverage()).toEqual(expect.objectContaining({
      requested: 1_800,
      selected: HYPERLIQUID_MAX_SUBSCRIPTIONS,
      acknowledged: 0,
      rejected: 800,
      pending: 0,
      disconnected: 1_000,
    }));
    stream.start();
    const socket = websocketState.instances[0];
    socket.emit("open");
    expect(socket.sent).toHaveLength(1_000);
    expect(stream.coverage()).toEqual(expect.objectContaining({ pending: 1_000, disconnected: 0 }));
    for (const coin of coins.slice(0, 1_000)) socket.emit("message", JSON.stringify({
      channel: "subscriptionResponse",
      data: { status: "ok", subscription: { type: "l2Book", coin } },
    }));
    expect(stream.coverage()).toEqual(expect.objectContaining({ acknowledged: 1_000, pending: 0, rejected: 800 }));
    socket.emit("close", 1006);
    expect(stream.coverage()).toEqual(expect.objectContaining({ acknowledged: 0, disconnected: 1_000 }));
    expect(coverage).toHaveBeenCalled();
    stream.stop();
  });

  it("tracks explicit subscription rejection independently from pending acknowledgements", () => {
    const stream = new HyperliquidStream("wss://example.test/ws", vi.fn());
    stream.setCoins(["#1010", "#1011"]);
    stream.start();
    const socket = websocketState.instances[0];
    socket.emit("open");
    socket.emit("message", JSON.stringify({
      channel: "subscriptionResponse",
      data: { status: "error", subscription: { type: "l2Book", coin: "#1011" } },
    }));
    expect(stream.coverage()).toEqual(expect.objectContaining({
      requested: 2, selected: 2, acknowledged: 0, rejected: 1, pending: 1, disconnected: 0,
    }));
    stream.stop();
  });

  it("bootstraps acknowledged YES/NO pairs with current authoritative books", async () => {
    const onQuote = vi.fn();
    const stream = new HyperliquidStream("wss://example.test/ws", onQuote);
    stream.setCoins(["#14880", "#14881"]);
    stream.setCoinPairs([["#14880", "#14881"]]);
    stream.start();
    const socket = websocketState.instances[0];
    socket.emit("open");
    for (const coin of ["#14880", "#14881"]) socket.emit("message", JSON.stringify({
      channel: "subscriptionResponse",
      data: { status: "ok", subscription: { type: "l2Book", coin } },
    }));
    vi.advanceTimersByTime(1_000);

    const posts = socket.sent.map((value) => JSON.parse(value)).filter((value) => value.method === "post");
    expect(posts).toHaveLength(2);
    expect(posts.map((value) => value.request.payload.coin)).toEqual(["#14880", "#14881"]);
    for (const post of posts) socket.emit("message", JSON.stringify({
      channel: "post",
      data: {
        id: post.id,
        response: { type: "info", payload: { type: "l2Book", data: {
          coin: post.request.payload.coin,
          time: 1_800_000_000_000,
          levels: post.request.payload.coin.endsWith("0")
            ? [[{ px: "0.16684", sz: "10" }], [{ px: "0.16685", sz: "11" }]]
            : [[{ px: "0.83315", sz: "12" }], [{ px: "0.83316", sz: "13" }]],
        } } },
      },
    }));

    await vi.waitFor(() => expect(onQuote).toHaveBeenCalledTimes(2));
    expect(onQuote).toHaveBeenNthCalledWith(1, {
      coin: "#14880", observedAt: 1_800_000_000_000, bestBid: 0.16684, bestAsk: 0.16685,
    });
    expect(onQuote).toHaveBeenNthCalledWith(2, {
      coin: "#14881", observedAt: 1_800_000_000_000, bestBid: 0.83315, bestAsk: 0.83316,
    });
    stream.stop();
  });

  it("promotes both books of a newly watched market in an existing 362-pair queue", () => {
    const stream = new HyperliquidStream("wss://example.test/ws", vi.fn());
    const pairs = Array.from({ length: 362 }, (_, market) => [`#${market}0`, `#${market}1`] as const);
    const coins = pairs.flat();
    stream.setCoins(coins);
    stream.setCoinPairs(pairs);
    stream.start();
    const socket = websocketState.instances[0];
    socket.emit("open");
    for (const coin of coins) socket.emit("message", JSON.stringify({
      channel: "subscriptionResponse", data: { status: "ok", subscription: { type: "l2Book", coin } },
    }));
    stream.setCoins(coins, new Set(["#3611"]));
    vi.advanceTimersByTime(1_000);
    const posts = socket.sent.map((value) => JSON.parse(value)).filter((value) => value.method === "post");
    expect(posts).toHaveLength(HYPERLIQUID_BOOTSTRAP_PAIRS_PER_SECOND * 2);
    expect(posts.slice(0, 2).map((post) => post.request.payload.coin)).toEqual(["#3610", "#3611"]);
    stream.stop();
  });

  it("shares the rolling message budget across reconnects at subscription capacity", () => {
    const stream = new HyperliquidStream("wss://example.test/ws", vi.fn());
    const coins = Array.from({ length: 1_000 }, (_, index) => `#${index}`);
    stream.setCoins(coins);
    stream.start();
    const first = websocketState.instances[0];
    first.emit("open");
    expect(first.sent).toHaveLength(1_000);
    first.emit("close", 1006);
    vi.advanceTimersByTime(59_999);
    expect(websocketState.instances).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(websocketState.instances).toHaveLength(2);
    const second = websocketState.instances[1];
    second.emit("open");
    expect(second.sent).toHaveLength(1_000);
    stream.stop();
  });

  it("caps outstanding bootstrap posts while responses are delayed", () => {
    const stream = new HyperliquidStream("wss://example.test/ws", vi.fn());
    const pairs = Array.from({ length: 362 }, (_, market) => [`#${market}0`, `#${market}1`] as const);
    const coins = pairs.flat();
    stream.setCoins(coins, new Set(["#3611"]));
    stream.setCoinPairs(pairs);
    stream.start();
    const socket = websocketState.instances[0];
    socket.emit("open");
    for (const coin of coins) socket.emit("message", JSON.stringify({
      channel: "subscriptionResponse", data: { status: "ok", subscription: { type: "l2Book", coin } },
    }));
    const posts = () => socket.sent.map((message) => JSON.parse(message)).filter((message) => message.method === "post");
    vi.advanceTimersByTime(20_000);
    expect(posts()).toHaveLength(100);
    expect(posts().slice(0, 2).map((post) => post.request.payload.coin)).toEqual(["#3610", "#3611"]);
    for (const post of posts().slice(0, 2)) socket.emit("message", JSON.stringify({
      channel: "post", data: { id: post.id, response: { type: "info", payload: {
        type: "l2Book", data: { coin: post.request.payload.coin, time: Date.now(), levels: [[], []] },
      } } },
    }));
    vi.advanceTimersByTime(1_000);
    expect(posts()).toHaveLength(102);
    stream.stop();
  });

  it("primes an already bootstrapped watched market once without exceeding the shared pair budget", () => {
    const stream = new HyperliquidStream("wss://example.test/ws", vi.fn());
    const pair = ["#10", "#11"] as const;
    stream.setCoins(pair, new Set(["#11"]));
    stream.setCoinPairs([pair]);
    stream.start();
    const socket = websocketState.instances[0];
    socket.emit("open");
    for (const coin of pair) socket.emit("message", JSON.stringify({
      channel: "subscriptionResponse", data: { status: "ok", subscription: { type: "l2Book", coin } },
    }));
    const posts = () => socket.sent.map((message) => JSON.parse(message)).filter((message) => message.method === "post");
    vi.advanceTimersByTime(1_000);
    expect(posts()).toHaveLength(2);
    stream.primeAlertBaseline("#11");
    for (const post of posts()) socket.emit("message", JSON.stringify({
      channel: "post", data: { id: post.id, response: { type: "info", payload: {
        type: "l2Book", data: { coin: post.request.payload.coin, time: Date.now(), levels: [[], []] },
      } } },
    }));
    stream.primeAlertBaseline("#11");
    stream.primeAlertBaseline("#11");
    vi.advanceTimersByTime(1_000);
    expect(posts()).toHaveLength(4);
    stream.primeAlertBaseline("#11");
    vi.advanceTimersByTime(1_000);
    expect(posts()).toHaveLength(4);
    stream.stop();
  });

  it("throttles bootstrap posts below the aggregate client-message ceiling", () => {
    const stream = new HyperliquidStream("wss://example.test/ws", vi.fn());
    const pairs = Array.from({ length: 10 }, (_, market) => [`#${market}0`, `#${market}1`] as const);
    const coins = pairs.flat();
    stream.setCoins(coins);
    stream.setCoinPairs(pairs);
    stream.start();
    const socket = websocketState.instances[0];
    socket.emit("open");
    for (const coin of coins) socket.emit("message", JSON.stringify({
      channel: "subscriptionResponse", data: { status: "ok", subscription: { type: "l2Book", coin } },
    }));
    vi.advanceTimersByTime(1_000);
    expect(socket.sent.map((value) => JSON.parse(value)).filter((value) => value.method === "post"))
      .toHaveLength(HYPERLIQUID_BOOTSTRAP_PAIRS_PER_SECOND * 2);
    vi.advanceTimersByTime(1_000);
    expect(socket.sent.map((value) => JSON.parse(value)).filter((value) => value.method === "post"))
      .toHaveLength(HYPERLIQUID_BOOTSTRAP_PAIRS_PER_SECOND * 4);
    vi.advanceTimersByTime(1_000);
    expect(socket.sent.map((value) => JSON.parse(value)).filter((value) => value.method === "post"))
      .toHaveLength(20);
    stream.stop();
  });

  it("retries a rejected bootstrap pair without accepting a synthetic quote", () => {
    const onQuote = vi.fn();
    const stream = new HyperliquidStream("wss://example.test/ws", onQuote);
    stream.setCoins(["#14880", "#14881"]);
    stream.setCoinPairs([["#14880", "#14881"]]);
    stream.start();
    const socket = websocketState.instances[0];
    socket.emit("open");
    for (const coin of ["#14880", "#14881"]) socket.emit("message", JSON.stringify({
      channel: "subscriptionResponse", data: { status: "ok", subscription: { type: "l2Book", coin } },
    }));
    vi.advanceTimersByTime(1_000);
    const firstPosts = socket.sent.map((value) => JSON.parse(value)).filter((value) => value.method === "post");
    socket.emit("message", JSON.stringify({
      channel: "post", data: { id: firstPosts[0].id, response: { type: "error", payload: "rate limited" } },
    }));
    expect(onQuote).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1_000);
    expect(socket.sent.map((value) => JSON.parse(value)).filter((value) => value.method === "post"))
      .toHaveLength(4);
    stream.stop();
  });

  it("publishes unavailable during a stalled reconnect and starts fresh history and alert continuity", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    const pipeline = new QualifiedMarketPipeline(async () => [{
      id: "101", identityKey: `hip4:101:${"a".repeat(64)}`,
      name: "Test", yesCoin: "#1010", noCoin: "#1011", yesPrice: null, noPrice: null,
    }]);
    vi.setSystemTime(new Date("2026-12-31T06:39:40Z"));
    const publishCurrentSnapshot = vi.fn();
    const history = new MarketHistoryRecorder({
      insertBucket: async rows => rows.length, publishCurrentSnapshot, deleteBefore: vi.fn(),
    }, async () => pipeline.snapshotMarkets());
    const health = new WorkerHealthReporter("a".repeat(40), "suspended", "compatible");
    const updates: ReturnType<typeof pipeline.updateQuote>[] = [];
    const stream = new HyperliquidStream("wss://example.test", quote => {
      updates.push(pipeline.updateQuote(quote));
    }, undefined, coverage => {
      pipeline.setMonitoredCoins(coverage.acknowledgedCoins);
      health.recordSubscriptionCoverage(coverage);
    });
    health.observeCoverage(() => ({ recovery: stream.recoveryMetrics(), history: history.recordingMetrics() }));
    stream.setCoins(await pipeline.refreshCatalog());
    stream.setCoinPairs(pipeline.coinPairs());
    stream.start();
    health.start();
    const book = (index: number, bid: string, ask: string, coin = "#1010") =>
      websocketState.instances[index].emit("message", JSON.stringify({
        channel: "l2Book", data: { coin, time: Date.now(),
          levels: [[{ px: bid, sz: "1" }], [{ px: ask, sz: "1" }]] },
      }));
    websocketState.instances[0].emit("open");
    book(0, "0.39", "0.41");
    book(0, "0.59", "0.61", "#1011");
    expect((await history.record()).inserted).toBe(1);
    websocketState.instances[0].emit("close", 1006);
    vi.advanceTimersByTime(1000);
    const socket = websocketState.instances[1];
    socket.emit("open");
    vi.advanceTimersByTime(50_000);
    socket.emit("message", '{"channel":"pong"}');
    vi.advanceTimersByTime(9000);
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("hyperliquid_coverage_degraded"));
    expect((await history.record()).attempted).toBe(0);
    expect(publishCurrentSnapshot).toHaveBeenLastCalledWith(expect.any(String), [
      expect.objectContaining({ quality_status: "unavailable", yes_probability: null, no_probability: null }),
    ]);
    expect(health.snapshot().history?.qualifiedMarkets).toBe(0);
    vi.advanceTimersByTime(41_000);
    socket.emit("message", '{"channel":"pong"}');
    vi.advanceTimersByTime(7000);
    const restored = websocketState.instances[2];
    restored.emit("open");
    ack(restored, "#1010");
    ack(restored, "#1011");
    expect((await history.record()).attempted).toBe(0);
    book(2, "0.60", "0.62");
    expect(updates.at(-1)).toMatchObject({ continuous: false, alertContinuityBreak: "new-qualified-segment" });
    book(2, "0.38", "0.40", "#1011");
    expect((await history.record()).attempted).toBe(1);
    expect(health.snapshot()).toMatchObject({
      recovery: { coveragePercent: 100, degradedMs: 0, recoveryReconnects: 1 },
      history: { coveredMarkets: 1, qualifiedMarkets: 1 },
    });
    health.stop();
    stream.stop();
  });

  const ack = (socket: typeof websocketState.instances[number], coin: string, status = "ok") =>
    socket.emit("message", JSON.stringify({
      channel: "subscriptionResponse", data: { status, subscription: { type: "l2Book", coin } },
    }));
  const subscriptions = (socket: typeof websocketState.instances[number]) =>
    socket.sent.map(raw => JSON.parse(raw)).filter(frame => frame.method === "subscribe")
      .map(frame => frame.subscription.coin as string);

  it("recovers 296/704 with pongs, delayed capacity and a rolling budget shared with the lost socket", () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    const coins = Array.from({ length: 704 }, (_, i) => "#" + i);
    const stream = new HyperliquidStream("wss://example.test", vi.fn());
    stream.setCoins(coins);
    stream.start();
    const first = websocketState.instances[0];
    first.emit("open");
    for (const coin of coins) ack(first, coin);
    first.emit("close", 1006);
    vi.advanceTimersByTime(1000);
    const replacement = websocketState.instances[1];
    replacement.emit("open");
    const start = Date.now();
    const accepted = new Set<string>();
    let cursor = 0;
    const respond = () => {
      const frames = subscriptions(replacement);
      const capacity = Date.now() - start < 40_000 ? 296 : 704;
      for (const coin of frames.slice(cursor)) {
        expect(accepted.has(coin)).toBe(false);
        if (accepted.size < capacity) {
          accepted.add(coin);
          ack(replacement, coin);
        }
      }
      cursor = frames.length;
    };
    respond();
    expect(stream.coverage()).toMatchObject({ acknowledged: 296, pending: 408 });
    vi.advanceTimersByTime(15_000);
    respond();
    expect(stream.recoveryMetrics()).toMatchObject({ retryMessages: 392, oldestPendingMs: 15_000 });
    vi.advanceTimersByTime(35_000);
    replacement.emit("message", '{"channel":"pong"}');
    respond();
    expect(first.sent.length + replacement.sent.length).toBe(1801);
    stream.setCoins(coins); // Routine synchronization must not consume the heartbeat reserve.
    expect(stream.coverage().pending).toBe(408);
    vi.advanceTimersByTime(9_000);
    respond();
    expect(Date.now() - start).toBe(59_000);
    expect(stream.coverage()).toMatchObject({ acknowledged: 704, pending: 0 });
    expect(stream.recoveryMetrics()).toMatchObject({ retryMessages: 800, recoveryReconnects: 0,
      lastRecoveredAt: new Date().toISOString() });
    expect(websocketState.instances).toHaveLength(2);
    stream.stop();
  });

  it("escalates despite successful pongs, ignores stale callbacks and backs off across partial opens", () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    const status = vi.fn();
    const stream = new HyperliquidStream("wss://example.test", vi.fn(), status);
    stream.setCoins(["a", "b", "c"]);
    stream.start();
    for (let i = 0; i < 3; i++) {
      const socket = websocketState.instances[i];
      socket.emit("open");
      ack(socket, "a");
      for (let tick = 0; tick < 2; tick++) {
        vi.advanceTimersByTime(50_000);
        socket.emit("message", '{"channel":"pong"}');
      }
      expect(subscriptions(socket)).toEqual(["a", "b", "c", "b", "c", "b", "c"]);
      vi.advanceTimersByTime(5000);
      expect(stream.coverage().disconnected).toBe(3);
      vi.advanceTimersByTime(1000 * 2 ** i - 1);
      expect(websocketState.instances).toHaveLength(i + 1);
      vi.advanceTimersByTime(1);
      socket.emit("error", new Error("private"));
      socket.emit("open");
      ack(socket, "b");
      socket.emit("close", 1006);
      expect(status).toHaveBeenLastCalledWith("connecting");
      expect(stream.coverage().acknowledged).toBe(0);
    }
    const healthy = websocketState.instances[3];
    healthy.emit("open");
    ack(healthy, "a");
    ack(healthy, "b");
    ack(healthy, "c");
    for (let i = 0; i < 6; i++) {
      vi.advanceTimersByTime(50_000);
      healthy.emit("message", '{"channel":"pong"}');
    }
    expect(subscriptions(healthy)).toEqual(["a", "b", "c"]);
    expect(stream.recoveryMetrics().recoveryReconnects).toBe(3);
    healthy.emit("close", 1006);
    vi.advanceTimersByTime(1000);
    expect(websocketState.instances).toHaveLength(5);
    stream.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["silent", "rejected"])("keeps 999 books and alert crossings live for six hours with one %s book", async mode => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    const pipeline = new QualifiedMarketPipeline(async () => [{
      id: "101", identityKey: `hip4:101:${"a".repeat(64)}`,
      name: "Healthy", yesCoin: "#1010", noCoin: "#1011", yesPrice: null, noPrice: null,
    }]);
    await pipeline.refreshCatalog();
    let previousPrice: number | null = null;
    let crossings = 0, observations = 0, breaks = 0;
    const stream = new HyperliquidStream("wss://example.test", quote => {
      const update = pipeline.updateQuote(quote);
      if (!update) return;
      observations++;
      if (!update.continuous) { previousPrice = null; breaks++; }
      const currentPrice = update.price.yesProbability;
      if (didCrossThreshold({ previousPrice, currentPrice, threshold: 0.5, operator: "above" })) crossings++;
      previousPrice = currentPrice;
    }, undefined, coverage => pipeline.setMonitoredCoins(coverage.acknowledgedCoins));
    const healthy = ["#1010", "#1011", ...Array.from({ length: 997 }, (_, i) => String(i))];
    stream.setCoinPairs([["#1010", "#1011"], ["0", "bad"]]);
    stream.setCoins([...healthy, "bad"], new Set(["#1010", "bad"]));
    stream.start();
    const socket = websocketState.instances[0];
    socket.emit("open");
    for (const coin of healthy) ack(socket, coin);
    let cursor = 0;
    for (let i = 0; i < 432; i++) {
      for (const raw of socket.sent.slice(cursor)) {
        if (mode === "rejected" && JSON.parse(raw).subscription?.coin === "bad") ack(socket, "bad", "error");
      }
      cursor = socket.sent.length;
      vi.advanceTimersByTime(50_000);
      socket.emit("message", '{"channel":"pong"}');
      socket.emit("message", JSON.stringify({ channel: "l2Book", data: {
        coin: "#1010", time: Date.now(),
        levels: [[{ px: i % 2 ? "0.59" : "0.39", sz: "1" }], [{ px: i % 2 ? "0.61" : "0.41", sz: "1" }]],
      } }));
      expect(stream.coverage().acknowledged).toBe(999);
    }
    expect({ observations, crossings, breaks }).toEqual({ observations: 432, crossings: 216, breaks: 1 });
    expect(stream.recoveryMetrics()).toMatchObject({
      isolatedSubscriptions: 1, coveragePercent: 99.9, recoveryReconnects: 0,
      fullyMonitoredAlertMarkets: 1, partiallyMonitoredAlertMarkets: 1, lastRecoveredAt: null,
    });
    const retries = subscriptions(socket).slice(1000);
    expect(new Set(retries)).toEqual(new Set(["bad"]));
    expect(retries.length).toBeGreaterThan(70);
    expect(retries.length).toBeLessThan(80);
    expect(websocketState.instances).toHaveLength(1);
    ack(socket, "bad");
    expect(stream.recoveryMetrics()).toMatchObject({ isolatedSubscriptions: 0, coveragePercent: 100 });
    stream.stop();
  });

  it("reserves rolling headroom for alert activation, catalog churn and abnormal reconnects", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    const stream = new HyperliquidStream("wss://example.test", vi.fn());
    const coins = Array.from({ length: 704 }, (_, i) => String(i));
    stream.setCoins(coins);
    stream.start();
    const first = websocketState.instances[0];
    first.emit("open");
    first.emit("close", 1006);
    vi.advanceTimersByTime(1000);
    const second = websocketState.instances[1];
    second.emit("open");
    for (const coin of coins.slice(0, 296)) ack(second, coin);
    vi.advanceTimersByTime(15_000);
    expect(first.sent.length + second.sent.length).toBe(1800);
    const pairs = Array.from({ length: 40 }, (_, i) => [String(2*i), String(2*i+1)] as const);
    const alerts = pairs.map(([yes_coin, no_coin], i) => ({
      id: String(i), market_id: String(i), market_identity_key: `hip4:${i}:${"a".repeat(64)}`,
      arm_generation: 1, outcome: "YES", yes_coin, no_coin, created_at: new Date().toISOString(),
      last_observed_price: null, status: "active",
    }));
    const db = { from: () => ({ select: () => ({
      eq: async () => ({ data: alerts }), in: async () => ({ data: [] }),
    }) }) };
    const evaluator = new AlertEvaluator(db as never, {} as never, {
      delivery: { mode: "active" }, requireFreshBaseline: true,
    });
    const arms: string[] = [];
    const watched = await evaluator.refresh(arm => arms.push(arm.yes_coin!), "realtime");
    expect(arms).toHaveLength(40);
    stream.setCoinPairs(pairs);
    stream.setCoins(coins, watched);
    for (const coin of arms) stream.primeAlertBaseline(coin);
    vi.advanceTimersByTime(1000);
    expect(second.sent.filter(raw => JSON.parse(raw).method === "post")).toHaveLength(8);
    vi.advanceTimersByTime(9000);
    const posts = second.sent.map(raw => JSON.parse(raw)).filter(frame => frame.method === "post");
    expect(posts.map(post => post.request.payload.coin)).toEqual(pairs.flat());
    const changed = [...coins.slice(0, 664), ...coins.slice(664).map(c => "new-" + c)];
    stream.setCoins(changed, watched);
    expect(first.sent.length + second.sent.length).toBe(1960);
    vi.advanceTimersByTime(25_000);
    expect(second.sent.at(-1)).toBe('{"method":"ping"}');
    second.emit("message", '{"channel":"pong"}');
    second.emit("close", 1006);
    vi.advanceTimersByTime(8999);
    expect(websocketState.instances).toHaveLength(2);
    vi.advanceTimersByTime(1);
    const third = websocketState.instances[2];
    third.emit("open");
    expect(new Set(subscriptions(third))).toEqual(new Set(changed));
    const times = websocketState.instances.flatMap(socket => socket.timestamps);
    let left = 0, peak = 0;
    for (const [right, time] of times.entries()) {
      while (times[left] <= time - 60_000) left++;
      peak = Math.max(peak, right - left + 1);
    }
    expect(peak).toBe(1961);
    stream.stop();
  });

  it("prioritizes both newly watched outcomes, redacts errors and retires removed or delayed retries", () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    const stream = new HyperliquidStream("wss://example.test", vi.fn());
    stream.setCoinPairs([["y", "n"], ["a", "b"]]);
    stream.setCoins(["removed", "a", "b", "y", "n"]);
    stream.start();
    const socket = websocketState.instances[0];
    socket.emit("open");
    socket.emit("message", '{"channel":"error","data":"secret upstream payload"}');
    socket.emit("message", JSON.stringify({ channel: "error", data: {
      subscription: { type: "l2Book", coin: "n" }, error: "secret" },
    }));
    ack(socket, "y", "error");
    expect(stream.coverage().rejected).toBe(2);
    expect(stream.recoveryMetrics().upstreamErrors).toBe(3);
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain("secret");
    vi.advanceTimersByTime(10_000);
    stream.setCoins(["a", "b", "y", "n", "new"], new Set(["n"]));
    ack(socket, "removed");
    ack(socket, "a");
    vi.advanceTimersByTime(5_000);
    expect(subscriptions(socket).slice(5)).toEqual(["new", "y", "n", "b"]);
    ack(socket, "y");
    expect(stream.recoveryMetrics()).toMatchObject({ activeAlertMarkets: 1, partiallyMonitoredAlertMarkets: 1 });
    ack(socket, "n");
    ack(socket, "n", "error");
    expect(stream.recoveryMetrics().fullyMonitoredAlertMarkets).toBe(1);
    stream.stop();
    vi.advanceTimersByTime(300_000);
    expect(websocketState.instances).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});
