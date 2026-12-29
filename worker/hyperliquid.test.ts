import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Listener = (...args: unknown[]) => void;

const websocketState = vi.hoisted(() => ({
  instances: [] as Array<{
    emit: (event: string, ...args: unknown[]) => void;
    sent: string[];
  }>,
}));

vi.mock("ws", () => {
  class FakeWebSocket {
    static readonly OPEN = 1;
    readonly sent: string[] = [];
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
    expect(vi.getTimerCount()).toBe(1);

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
    expect(vi.getTimerCount()).toBe(1);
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
      publishCurrentSnapshot, insertBucket: async () => {}, deleteBefore: async () => {},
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
});
