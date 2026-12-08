import WebSocket from "ws";
import type { BookQuote } from "@/lib/price-quality";
import { privacySafeError } from "./logging";

type QuoteHandler = (quote: BookQuote) => void | Promise<void>;
type StreamStatusHandler = (status: "connecting" | "connected" | "disconnected" | "error" | "stopped") => void;

export const HYPERLIQUID_HEARTBEAT_INTERVAL_MS = 50_000;

export class HyperliquidStream {
  private socket: WebSocket | null = null;
  private coins = new Set<string>();
  private reconnectTimer: NodeJS.Timeout | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private reconnectAttempt = 0;
  private stopped = true;
  private pendingQuotes = new Map<string, BookQuote>();
  private processingCoins = new Set<string>();

  constructor(
    private readonly url: string,
    private readonly onQuote: QuoteHandler,
    private readonly onStatus: StreamStatusHandler = () => undefined,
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
    this.pendingQuotes.clear();
    this.onStatus("stopped");
    const socket = this.socket;
    this.socket = null;
    socket?.close();
  }

  setCoins(nextCoins: Iterable<string>) {
    const next = new Set(nextCoins);
    for (const coin of this.coins) if (!next.has(coin)) this.send("unsubscribe", coin);
    for (const coin of next) if (!this.coins.has(coin)) this.send("subscribe", coin);
    this.coins = next;
  }

  private connect() {
    if (this.stopped) return;
    console.info("hyperliquid_connecting", { attempt: this.reconnectAttempt + 1 });
    this.onStatus("connecting");
    const socket = new WebSocket(this.url);
    this.socket = socket;
    socket.on("open", () => {
      if (this.socket !== socket || this.stopped) return;
      this.reconnectAttempt = 0;
      console.info("hyperliquid_connected", { subscriptions: this.coins.size });
      this.onStatus("connected");
      for (const coin of this.coins) this.send("subscribe", coin);
      this.startHeartbeat(socket);
    });
    socket.on("message", (raw) => {
      if (this.socket === socket) this.handleMessage(String(raw));
    });
    socket.on("error", (error) => {
      this.onStatus("error");
      console.error("hyperliquid_socket_error", { error: privacySafeError(error) });
    });
    socket.on("close", (code) => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.clearHeartbeat();
      console.warn("hyperliquid_disconnected", { code });
      this.onStatus("disconnected");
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
      socket.send(JSON.stringify({ method: "ping" }));
      console.debug("hyperliquid_heartbeat_sent");
    }, HYPERLIQUID_HEARTBEAT_INTERVAL_MS);
  }

  private clearHeartbeat() {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
  }

  private send(method: "subscribe" | "unsubscribe", coin: string) {
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    this.socket.send(JSON.stringify({ method, subscription: { type: "bbo", coin } }));
  }

  private handleMessage(raw: string) {
    try {
      const message = JSON.parse(raw) as {
        channel?: string;
        data?: {
          coin?: string;
          time?: number;
          bbo?: Array<{ px?: string; sz?: string } | null>;
        };
      };
      if (message.channel === "pong") {
        console.debug("hyperliquid_heartbeat_received");
        return;
      }
      if (message.channel !== "bbo" || !message.data?.coin) return;
      const [bid, ask] = message.data.bbo ?? [];
      const parseLevel = (level: { px?: string; sz?: string } | null | undefined) => {
        const price = Number(level?.px);
        const size = Number(level?.sz);
        return Number.isFinite(price) && Number.isFinite(size) && size > 0 ? price : null;
      };
      this.enqueueQuote({
        coin: message.data.coin,
        observedAt: Number(message.data.time),
        bestBid: parseLevel(bid),
        bestAsk: parseLevel(ask),
      });
    } catch (error) { console.warn("hyperliquid_message_invalid", { error: privacySafeError(error) }); }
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
        try { await this.onQuote(quote); }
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
