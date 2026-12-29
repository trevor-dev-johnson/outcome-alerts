import WebSocket from "ws";
import type { BookQuote } from "@/lib/price-quality";
import { privacySafeError } from "./logging";

type QuoteHandler = (quote: BookQuote) => void | Promise<void>;
type StreamStatusHandler = (status: "connecting" | "connected" | "disconnected" | "error" | "stopped") => void;

export type HyperliquidSubscriptionCoverage = {
  requested: number;
  selected: number;
  acknowledged: number;
  rejected: number;
  pending: number;
  disconnected: number;
  acknowledgedCoins: ReadonlySet<string>;
};
type CoverageHandler = (coverage: HyperliquidSubscriptionCoverage) => void;

export const HYPERLIQUID_HEARTBEAT_INTERVAL_MS = 50_000;
export const HYPERLIQUID_HEARTBEAT_TIMEOUT_MS = 10_000;
// Hyperliquid documents these as aggregate API limits. This worker deliberately
// uses one socket and never treats extra connections as additional capacity.
export const HYPERLIQUID_MAX_SUBSCRIPTIONS = 1_000;
export const HYPERLIQUID_WORKER_CONNECTIONS = 1;
// Four YES/NO pairs per second is 480 l2Book info posts, or 960 weighted
// request units per minute. This leaves headroom beneath Hyperliquid's 1,200
// aggregate info-request budget as well as its 2,000 client-message limit.
export const HYPERLIQUID_BOOTSTRAP_PAIRS_PER_SECOND = 4;
export const HYPERLIQUID_BOOTSTRAP_MAX_ATTEMPTS = 3;
const HYPERLIQUID_MAX_IN_FLIGHT_POSTS = 100;
const HYPERLIQUID_MAX_MESSAGES_PER_MINUTE = 2_000;
const MESSAGE_WINDOW_MS = 60_000;
const HEARTBEAT_MESSAGE_RESERVE = 2;
const BOOTSTRAP_STALL_MS = 30_000;
const ALERT_BASELINE_PRIME_COOLDOWN_MS = 15_000;
const BOOK_SUBSCRIPTION = "l2Book";

export class HyperliquidStream {
  private socket: WebSocket | null = null;
  private requestedCoins = new Set<string>();
  private coins = new Set<string>();
  private acknowledgedCoins = new Set<string>();
  private pendingCoins = new Set<string>();
  private rejectedCoins = new Set<string>();
  private capacityRejectedCoins = new Set<string>();
  private connected = false;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private heartbeatTimeout: NodeJS.Timeout | null = null;
  private heartbeatDeadline: number | null = null;
  private reconnectAttempt = 0;
  private sentAt: number[] = [];
  private stopped = true;
  private pendingQuotes = new Map<string, BookQuote>();
  private processingCoins = new Set<string>();
  private coinPairs: ReadonlyArray<readonly [string, string]> = [];
  private watchedCoins: ReadonlySet<string> = new Set();
  private bootstrapQueue: Array<readonly [string, string]> = [];
  private queuedBootstrapPairs = new Set<string>();
  private bootstrappedPairs = new Set<string>();
  private bootstrapTimer: NodeJS.Timeout | null = null;
  private nextPostId = 1;
  private pendingBookRequests = new Map<number, { coin: string; pair: readonly [string, string]; sentAt: number }>();
  private bootstrapAttempts = new Map<string, number>();
  private lastAlertBaselinePrime = new Map<string, number>();

  constructor(
    private readonly url: string,
    private readonly onQuote: QuoteHandler,
    private readonly onStatus: StreamStatusHandler = () => undefined,
    private readonly onCoverage: CoverageHandler = () => undefined,
  ) {}

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this.connect();
  }

  stop() {
    this.stopped = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.clearHeartbeat();
    this.clearBootstrap();
    this.pendingQuotes.clear();
    this.connected = false;
    this.acknowledgedCoins.clear();
    this.pendingCoins.clear();
    this.reportCoverage();
    this.onStatus("stopped");
    const socket = this.socket;
    this.socket = null;
    socket?.close();
  }

  setCoins(nextCoins: Iterable<string>, watched: ReadonlySet<string> = new Set()) {
    this.watchedCoins = new Set(watched);
    const requested = new Set(nextCoins);
    const selected = new Set([...requested].slice(0, HYPERLIQUID_MAX_SUBSCRIPTIONS));
    const capacityRejected = new Set([...requested].slice(HYPERLIQUID_MAX_SUBSCRIPTIONS));
    const subscriptionChanges = [...this.coins].filter((coin) => !selected.has(coin)).length
      + [...selected].filter((coin) => !this.coins.has(coin)).length;
    if (this.connected && !this.messageCapacity(subscriptionChanges + HEARTBEAT_MESSAGE_RESERVE)) {
      // Reconnect with the complete current selection once the shared send
      // budget permits it. Never pretend an unsent change was acknowledged.
      this.connected = false;
      this.acknowledgedCoins.clear();
      this.pendingCoins.clear();
      this.pendingQuotes.clear();
      this.clearBootstrap();
      this.socket?.terminate();
    }
    for (const coin of this.coins) {
      if (selected.has(coin)) continue;
      this.pendingQuotes.delete(coin);
      if (this.connected) this.send("unsubscribe", coin);
    }
    for (const coin of selected) {
      if (!this.coins.has(coin) && this.connected) {
        this.pendingCoins.add(coin);
        this.send("subscribe", coin);
      }
    }
    for (const coin of this.acknowledgedCoins) if (!selected.has(coin)) this.acknowledgedCoins.delete(coin);
    for (const coin of this.pendingCoins) if (!selected.has(coin)) this.pendingCoins.delete(coin);
    for (const coin of this.rejectedCoins) if (!selected.has(coin)) this.rejectedCoins.delete(coin);
    this.requestedCoins = requested;
    this.coins = selected;
    this.capacityRejectedCoins = capacityRejected;
    this.reportCoverage();
    this.queueBootstrapPairs();
  }

  setCoinPairs(pairs: Iterable<readonly [string, string]>) {
    this.coinPairs = [...pairs].filter(([yes, no]) => yes !== no);
    if (this.lastAlertBaselinePrime.size) {
      const keys = new Set(this.coinPairs.map((pair) => this.pairKey(pair)));
      for (const key of this.lastAlertBaselinePrime.keys()) {
        if (!keys.has(key)) this.lastAlertBaselinePrime.delete(key);
      }
    }
    this.queueBootstrapPairs();
  }

  primeAlertBaseline(coin: string) {
    if (!this.connected || !this.watchedCoins.has(coin)) return;
    const pair = this.coinPairs.find(([yes, no]) => yes === coin || no === coin);
    if (!pair || !pair.every((side) => this.coins.has(side) && this.acknowledgedCoins.has(side))) return;
    const key = this.pairKey(pair);
    const now = Date.now();
    if (now - (this.lastAlertBaselinePrime.get(key) ?? -Infinity) < ALERT_BASELINE_PRIME_COOLDOWN_MS
      || this.queuedBootstrapPairs.has(key)
      || [...this.pendingBookRequests.values()].some((request) => this.pairKey(request.pair) === key)) return;
    this.lastAlertBaselinePrime.set(key, now);
    this.queuedBootstrapPairs.add(key);
    this.bootstrapQueue.push(pair);
    if (!this.bootstrapTimer) this.bootstrapTimer = setInterval(() => this.sendBootstrapBatch(), 1_000);
  }

  coverage(): HyperliquidSubscriptionCoverage {
    return {
      requested: this.requestedCoins.size,
      selected: this.coins.size,
      acknowledged: this.acknowledgedCoins.size,
      rejected: this.rejectedCoins.size + this.capacityRejectedCoins.size,
      pending: this.pendingCoins.size,
      disconnected: this.connected ? 0 : this.coins.size,
      acknowledgedCoins: new Set(this.acknowledgedCoins),
    };
  }

  private reportCoverage() { this.onCoverage(this.coverage()); }

  private connect() {
    if (this.stopped) return;
    if (!this.messageCapacity(this.coins.size + HEARTBEAT_MESSAGE_RESERVE)) {
      const next = this.sentAt[this.sentAt.length + this.coins.size + HEARTBEAT_MESSAGE_RESERVE
        - HYPERLIQUID_MAX_MESSAGES_PER_MINUTE - 1];
      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = null;
        this.connect();
      }, Math.max(1, next + MESSAGE_WINDOW_MS - Date.now()));
      return;
    }
    console.info("hyperliquid_connecting", { attempt: this.reconnectAttempt + 1 });
    this.onStatus("connecting");
    const socket = new WebSocket(this.url);
    this.socket = socket;
    socket.on("open", () => {
      if (this.socket !== socket || this.stopped) return;
      if (!this.messageCapacity(this.coins.size + HEARTBEAT_MESSAGE_RESERVE)) {
        socket.close();
        return;
      }
      this.reconnectAttempt = 0;
      this.connected = true;
      this.acknowledgedCoins.clear();
      this.rejectedCoins.clear();
      this.pendingCoins = new Set(this.coins);
      this.clearBootstrap();
      console.info("hyperliquid_connected", { subscriptions: this.coins.size });
      this.onStatus("connected");
      for (const coin of this.coins) this.send("subscribe", coin);
      this.reportCoverage();
      this.startHeartbeat(socket);
    });
    socket.on("message", (raw) => {
      if (this.socket !== socket || socket.readyState !== WebSocket.OPEN) return;
      if (this.heartbeatDeadline != null && Date.now() >= this.heartbeatDeadline) {
        this.expireHeartbeat(socket);
        return;
      }
      this.handleMessage(String(raw));
    });
    socket.on("error", (error) => {
      this.onStatus("error");
      console.error("hyperliquid_socket_error", { error: privacySafeError(error) });
    });
    socket.on("close", (code) => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.connected = false;
      this.pendingQuotes.clear();
      this.acknowledgedCoins.clear();
      this.pendingCoins.clear();
      this.clearHeartbeat();
      this.clearBootstrap();
      console.warn("hyperliquid_disconnected", { code });
      this.onStatus("disconnected");
      this.reportCoverage();
      if (this.stopped) return;
      const delay = Math.min(30_000, 1_000 * 2 ** this.reconnectAttempt++) + Math.floor(Math.random() * 500);
      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = null;
        this.connect();
      }, delay);
    });
  }

  private startHeartbeat(socket: WebSocket) {
    this.clearHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      if (this.socket !== socket || socket.readyState !== WebSocket.OPEN) return;
      this.heartbeatDeadline = Date.now() + HYPERLIQUID_HEARTBEAT_TIMEOUT_MS;
      this.heartbeatTimeout = setTimeout(() => this.expireHeartbeat(socket), HYPERLIQUID_HEARTBEAT_TIMEOUT_MS);
      this.sendFrame(socket, { method: "ping" });
      console.debug("hyperliquid_heartbeat_sent");
    }, HYPERLIQUID_HEARTBEAT_INTERVAL_MS);
  }

  private clearHeartbeat() {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
    this.clearHeartbeatDeadline();
  }

  private clearHeartbeatDeadline() {
    if (this.heartbeatTimeout) clearTimeout(this.heartbeatTimeout);
    this.heartbeatTimeout = null;
    this.heartbeatDeadline = null;
  }

  private expireHeartbeat(socket: WebSocket) {
    if (this.socket !== socket || socket.readyState !== WebSocket.OPEN) return;
    console.warn("hyperliquid_heartbeat_timeout");
    // Stop accepting frames from an unverified connection. Close handling
    // invalidates subscriptions and their queued quotes before reconnecting.
    socket.terminate();
  }

  private pairKey([yes, no]: readonly [string, string]) { return `${yes}\u0000${no}`; }

  private clearBootstrap() {
    if (this.bootstrapTimer) clearInterval(this.bootstrapTimer);
    this.bootstrapTimer = null;
    this.bootstrapQueue = [];
    this.queuedBootstrapPairs.clear();
    this.bootstrappedPairs.clear();
    this.pendingBookRequests.clear();
    this.bootstrapAttempts.clear();
    this.lastAlertBaselinePrime.clear();
  }

  private queueBootstrapPairs() {
    if (!this.connected) return;
    for (const pair of this.coinPairs) {
      const key = this.pairKey(pair);
      if (
        this.bootstrappedPairs.has(key) || this.queuedBootstrapPairs.has(key)
        || !pair.every((coin) => this.coins.has(coin) && this.acknowledgedCoins.has(coin))
      ) continue;
      this.queuedBootstrapPairs.add(key);
      this.bootstrapQueue.push(pair);
    }
    if (!this.bootstrapQueue.length || this.bootstrapTimer) return;
    this.bootstrapTimer = setInterval(() => this.sendBootstrapBatch(), 1_000);
  }

  private sendBootstrapBatch() {
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    // Acks and active alerts can change after enqueue. Keep FIFO within
    // each group and use the existing shared request budget for both.
    if (this.watchedCoins.size) {
      const priority = ([yes, no]: readonly [string, string]) =>
        Number(this.watchedCoins.has(yes) || this.watchedCoins.has(no));
      this.bootstrapQueue.sort((a, b) => priority(b) - priority(a));
    }
    for (let index = 0; index < HYPERLIQUID_BOOTSTRAP_PAIRS_PER_SECOND; index += 1) {
      if (this.pendingBookRequests.size + 2 > HYPERLIQUID_MAX_IN_FLIGHT_POSTS) {
        const oldest = this.pendingBookRequests.values().next().value;
        if (oldest && Date.now() - oldest.sentAt >= BOOTSTRAP_STALL_MS) {
          console.warn("hyperliquid_book_bootstrap_stalled", { pending: this.pendingBookRequests.size });
          this.socket.terminate();
        }
        break;
      }
      if (!this.messageCapacity(2 + HEARTBEAT_MESSAGE_RESERVE)) break;
      const pair = this.bootstrapQueue.shift();
      if (!pair) break;
      const key = this.pairKey(pair);
      this.queuedBootstrapPairs.delete(key);
      if (!pair.every((coin) => this.coins.has(coin) && this.acknowledgedCoins.has(coin))) continue;
      this.bootstrappedPairs.add(key);
      this.bootstrapAttempts.set(key, (this.bootstrapAttempts.get(key) ?? 0) + 1);
      for (const coin of pair) {
        const id = this.nextPostId++;
        this.pendingBookRequests.set(id, { coin, pair, sentAt: Date.now() });
        this.sendFrame(this.socket, {
          method: "post",
          id,
          request: { type: "info", payload: { type: "l2Book", coin } },
        });
      }
    }
    if (!this.bootstrapQueue.length && this.bootstrapTimer) {
      clearInterval(this.bootstrapTimer);
      this.bootstrapTimer = null;
    }
  }

  private retryBootstrapPair(pair: readonly [string, string]) {
    const key = this.pairKey(pair);
    this.bootstrappedPairs.delete(key);
    if (
      (this.bootstrapAttempts.get(key) ?? 0) >= HYPERLIQUID_BOOTSTRAP_MAX_ATTEMPTS
      || this.queuedBootstrapPairs.has(key)
      || !pair.every((coin) => this.coins.has(coin) && this.acknowledgedCoins.has(coin))
    ) return;
    this.queuedBootstrapPairs.add(key);
    this.bootstrapQueue.push(pair);
    if (!this.bootstrapTimer) this.bootstrapTimer = setInterval(() => this.sendBootstrapBatch(), 1_000);
  }

  private send(method: "subscribe" | "unsubscribe", coin: string) {
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    this.sendFrame(this.socket, { method, subscription: { type: BOOK_SUBSCRIPTION, coin } });
  }

  private messageCapacity(count: number) {
    const cutoff = Date.now() - MESSAGE_WINDOW_MS;
    while (this.sentAt.length && this.sentAt[0] <= cutoff) this.sentAt.shift();
    return this.sentAt.length + count <= HYPERLIQUID_MAX_MESSAGES_PER_MINUTE;
  }

  private sendFrame(socket: WebSocket, frame: object) {
    this.sentAt.push(Date.now());
    socket.send(JSON.stringify(frame));
  }

  private handleMessage(raw: string) {
    try {
      const message = JSON.parse(raw) as {
        channel?: string;
        data?: {
          method?: string;
          status?: string;
          subscription?: { type?: string; coin?: string };
          coin?: string;
          time?: number;
          levels?: Array<Array<{ px?: string; sz?: string }>>;
        };
      };
      if (message.channel === "pong") {
        this.clearHeartbeatDeadline();
        console.debug("hyperliquid_heartbeat_received");
        return;
      }
      if (message.channel === "subscriptionResponse") {
        const coin = message.data?.subscription?.coin;
        if (message.data?.subscription?.type !== BOOK_SUBSCRIPTION || message.data.method === "unsubscribe"
          || !coin || !this.coins.has(coin)) return;
        this.pendingCoins.delete(coin);
        if (message.data.status && message.data.status !== "ok") {
          this.acknowledgedCoins.delete(coin);
          this.rejectedCoins.add(coin);
          this.pendingQuotes.delete(coin);
        } else {
          this.rejectedCoins.delete(coin);
          this.acknowledgedCoins.add(coin);
        }
        this.reportCoverage();
        this.queueBootstrapPairs();
        return;
      }
      if (message.channel === "post") {
        const post = message as unknown as {
          data?: { id?: number; response?: { type?: string; payload?: {
            type?: string; data?: { coin?: string; time?: number; levels?: Array<Array<{ px?: string; sz?: string }>> };
          } } };
        };
        const id = Number(post.data?.id);
        const request = this.pendingBookRequests.get(id);
        if (!request) return;
        this.pendingBookRequests.delete(id);
        const payload = post.data?.response?.payload;
        const data = payload?.data;
        if (post.data?.response?.type !== "info" || payload?.type !== "l2Book" || data?.coin !== request.coin) {
          console.warn("hyperliquid_book_bootstrap_failed", { coin: request.coin });
          this.retryBootstrapPair(request.pair);
          return;
        }
        const [bids, asks] = data.levels ?? [];
        this.enqueueQuote({
          coin: request.coin,
          observedAt: Number(data.time),
          bestBid: this.parseLevel(bids?.[0]),
          bestAsk: this.parseLevel(asks?.[0]),
        });
        return;
      }
      if (message.channel !== BOOK_SUBSCRIPTION || !message.data?.coin) return;
      if (!this.coins.has(message.data.coin)) return;
      if (!this.acknowledgedCoins.has(message.data.coin)) {
        this.pendingCoins.delete(message.data.coin);
        this.rejectedCoins.delete(message.data.coin);
        this.acknowledgedCoins.add(message.data.coin);
        this.reportCoverage();
        this.queueBootstrapPairs();
      }
      // The outcome BBO channel can omit levels present in the L2 feed.
      // Use the actual top level from each L2 side and preserve missing levels.
      const levels = message.data.levels;
      this.enqueueQuote({
        coin: message.data.coin,
        observedAt: Number(message.data.time),
        bestBid: this.parseLevel(levels?.[0]?.[0]),
        bestAsk: this.parseLevel(levels?.[1]?.[0]),
      });
    } catch (error) { console.warn("hyperliquid_message_invalid", { error: privacySafeError(error) }); }
  }

  private parseLevel(level: { px?: string; sz?: string } | null | undefined) {
    const price = Number(level?.px);
    const size = Number(level?.sz);
    return Number.isFinite(price) && Number.isFinite(size) && size > 0 ? price : null;
  }

  private enqueueQuote(quote: BookQuote) {
    if (this.stopped || !this.coins.has(quote.coin)) return;
    // Keep only the newest waiting quote per subscribed coin. This bounds memory
    // while preserving per-coin ordering through slow database/delivery work.
    this.pendingQuotes.set(quote.coin, quote);
    if (this.processingCoins.has(quote.coin)) return;
    this.processingCoins.add(quote.coin);
    void this.processCoin(quote.coin);
  }

  private async processCoin(coin: string) {
    try {
      while (!this.stopped) {
        const quote = this.pendingQuotes.get(coin);
        if (!quote) break;
        this.pendingQuotes.delete(coin);
        try {
          const operation = this.onQuote(quote);
          if (operation) await operation;
        }
        catch (error) {
          console.error("hyperliquid_quote_handler_failed", {
            error: privacySafeError(error),
          });
        }
      }
    } finally {
      this.processingCoins.delete(coin);
      if (!this.stopped && this.pendingQuotes.has(coin)) this.enqueueQuote(this.pendingQuotes.get(coin)!);
    }
  }
}
