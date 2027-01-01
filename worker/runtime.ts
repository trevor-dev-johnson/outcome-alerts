import type { Alert } from "@/lib/types";
import type { AlertSignalReason } from "./alert-signals";
import type { AlertEvaluator, AlertSyncSource } from "./alerts";
import type { HyperliquidStream } from "./hyperliquid";
import type { MarketHistoryRecorder } from "./history";
import type { AlertDeliveryMode } from "./config";
import type { WorkerHealthReporter } from "./health";
import type { WorkerLease } from "./lease";
import { privacySafeError } from "./logging";

const LEASE_ACQUIRE_RETRY_MS = 5_000;
const LEASE_ACQUIRE_HANDOFF_MS = 70_000;
const ALERT_CHANGE_BATCH_MS = 100;

type ShutdownReason = "SIGINT" | "SIGTERM" | "LEASE_LOST" | "BOT_STOPPED";

type RuntimeBot = {
  start(options: { onStart: (botInfo: { username: string }) => void; allowed_updates: ("message" | "callback_query")[] }): Promise<void>;
  stop(): Promise<void>;
};

type RuntimeEvaluator = Pick<AlertEvaluator, "refresh" | "beginShutdown" | "drain">;

type RuntimeOptions = {
  alertSyncIntervalMs: number;
  historyIntervalMs: number;
  shutdownTimeoutMs: number;
  deliveryMode: AlertDeliveryMode;
  historyEnabled: boolean;
  health: Pick<WorkerHealthReporter,
    "start" | "stop" | "recordWorkerLease" | "recordOperationFailure"
    | "recordDurableSnapshotPublication" | "recordDurableSnapshotPublicationFailure">;
  lease: WorkerLease;
  leaseHeartbeatMs: number;
  catalogCoins: () => ReadonlySet<string>;
  onAlertArmed?: (alert: Alert) => void;
  subscribeToAlertChanges?: (invalidate: (reason: AlertSignalReason) => void) => () => Promise<void>;
  exit?: (code: number) => void;
  radar?: { run: () => Promise<void>; stop: () => void };
};

export class WorkerRuntime {
  private acceptingWork = true;
  private alertTimer: ReturnType<typeof setInterval> | null = null;
  private alertChangeTimer: ReturnType<typeof setTimeout> | null = null;
  private alertChangePending: AlertSignalReason | null = null;
  private stopAlertChanges: (() => Promise<void>) | null = null;
  private historyTimer: ReturnType<typeof setInterval> | null = null;
  private leaseTimer: ReturnType<typeof setInterval> | null = null;
  private activeOperations = new Set<Promise<void>>();
  private botPolling: Promise<void> | null = null;
  private shutdownPromise: Promise<void> | null = null;
  private readonly exit: (code: number) => void;
  private alertCoins = new Set<string>();
  private activeByName = new Map<string, Promise<void>>();

  constructor(
    private readonly evaluator: RuntimeEvaluator,
    private readonly stream: Pick<HyperliquidStream, "setCoins" | "start" | "stop">,
    private readonly history: Pick<MarketHistoryRecorder, "record">,
    private readonly bot: RuntimeBot,
    private readonly options: RuntimeOptions,
  ) {
    this.exit = options.exit ?? process.exit;
  }

  async start() {
    if (!await this.acquireLease()) return;
    this.options.health.recordWorkerLease("active");
    this.options.health.start();
    this.leaseTimer = setInterval(() => { void this.renewLease(); }, this.options.leaseHeartbeatMs);
    const alertDeliveryEnabled = this.options.deliveryMode !== "suspended";
    const startup: Promise<void>[] = [];
    if (alertDeliveryEnabled) {
      try {
        this.stopAlertChanges = this.options.subscribeToAlertChanges?.((reason) => this.invalidateAlerts(reason)) ?? null;
      } catch (error) {
        console.warn("alert_realtime_start_failed", { error: privacySafeError(error) });
      }
      startup.push(this.syncAlerts("startup"));
    }
    if (this.options.historyEnabled) startup.push(this.syncMarketHistory());
    await Promise.all(startup);
    if (!this.acceptingWork) return;

    if (alertDeliveryEnabled || this.options.historyEnabled) {
      this.stream.start();
    }
    if (alertDeliveryEnabled) {
      this.alertTimer = setInterval(() => { void this.syncAlerts(); }, this.options.alertSyncIntervalMs);
    }
    if (this.options.historyEnabled) {
      this.historyTimer = setInterval(() => { void this.syncMarketHistory(); }, this.options.historyIntervalMs);
    }
    this.botPolling = this.bot.start({
      allowed_updates: ["message", "callback_query"],
      onStart: () => console.info("telegram_bot_started"),
    }).catch((error) => {
      console.error("telegram_bot_stopped_unexpectedly", { error: privacySafeError(error) });
      if (this.acceptingWork) void this.requestShutdown("BOT_STOPPED");
    });
  }

  private async acquireLease() {
    const startedAt = Date.now();
    let waiting = false;
    while (this.acceptingWork) {
      if (await this.options.lease.acquire()) {
        if (this.acceptingWork) return true;
        await this.options.lease.release();
        return false;
      }
      if (Date.now() - startedAt >= LEASE_ACQUIRE_HANDOFF_MS) throw new Error("worker_lease_unavailable");
      if (!waiting) {
        waiting = true;
        console.info("worker_lease_waiting_for_handoff", { timeoutMs: LEASE_ACQUIRE_HANDOFF_MS });
      }
      await new Promise<void>((resolve) => setTimeout(resolve, LEASE_ACQUIRE_RETRY_MS));
    }
    return false;
  }

  requestShutdown(signal: ShutdownReason) {
    if (!this.shutdownPromise) this.shutdownPromise = this.shutdown(signal);
    return this.shutdownPromise;
  }

  private runTracked(name: string, operation: () => Promise<void>) {
    if (!this.acceptingWork) return Promise.resolve();
    const existing = this.activeByName.get(name);
    if (existing) return existing;
    const task = (async () => {
      try { await operation(); }
      catch (error) {
        this.options.health.recordOperationFailure();
        console.error(`${name}_failed`, { error: privacySafeError(error) });
      }
    })();
    this.activeByName.set(name, task);
    this.activeOperations.add(task);
    void task.finally(() => {
      this.activeOperations.delete(task);
      this.activeByName.delete(name);
    });
    return task;
  }

  private renewLease() {
    return this.runTracked("worker_lease_renew", async () => {
      let renewed = false;
      try { renewed = await this.options.lease.renew(); }
      catch (error) { console.error("worker_lease_renew_failed", { error: privacySafeError(error) }); }
      if (!renewed && this.acceptingWork) {
        this.options.health.recordWorkerLease("lost");
        void this.requestShutdown("LEASE_LOST");
      }
    });
  }

  private invalidateAlerts(reason: AlertSignalReason) {
    if (!this.acceptingWork) return;
    if (this.alertChangePending !== "signal") this.alertChangePending = reason;
    if (this.alertChangeTimer || this.activeByName.has("alert_sync")) return;
    this.alertChangeTimer = setTimeout(() => {
      this.alertChangeTimer = null;
      void this.syncAlerts();
    }, ALERT_CHANGE_BATCH_MS);
  }

  private syncAlerts(source: AlertSyncSource = "poll") {
    return this.runTracked("alert_sync", async () => {
      if (this.alertChangeTimer) clearTimeout(this.alertChangeTimer);
      this.alertChangeTimer = null;
      const reason = this.alertChangePending;
      const syncSource = reason === "signal" ? "realtime" : reason ?? source;
      this.alertChangePending = null;
      const arms: Alert[] = [];
      this.alertCoins = await this.evaluator.refresh((arm) => arms.push(arm), syncSource);
      this.updateStreamCoins();
      if (this.acceptingWork) {
        for (const arm of arms) this.options.onAlertArmed?.(arm);
        if (reason === "signal") console.info("alert_signal_reconciled");
      }
    }).finally(() => {
      if (this.alertChangePending) this.invalidateAlerts(this.alertChangePending);
    });
  }

  private syncMarketHistory() {
    return this.runTracked("market_history", async () => {
      let result: Awaited<ReturnType<MarketHistoryRecorder["record"]>>;
      try {
        result = await this.history.record();
      } catch (error) {
        this.options.health.recordDurableSnapshotPublicationFailure();
        throw error;
      } finally {
        // Catalog validation may have changed the allowed set even if
        // persistence failed after the catalog refresh.
        this.updateStreamCoins();
      }
      if (result.publishedAt) this.options.health.recordDurableSnapshotPublication(result.publishedAt);
      console.info(JSON.stringify({ event: "market_history_recorded", ...result }));
      if (this.acceptingWork && result.inserted > 0 && this.options.radar) {
        // Track for shutdown, but do not hold up WebSocket/polling startup.
        const radar = this.options.radar;
        void this.runTracked("radar_cycle", () => radar.run());
      }
    });
  }

  private updateStreamCoins() {
    if (!this.acceptingWork) return;
    const catalog = this.options.catalogCoins();
    const watched = new Set([...this.alertCoins].filter((coin) => catalog.has(coin)));
    const coins = new Set(watched);
    for (const coin of catalog) coins.add(coin);
    this.stream.setCoins(coins, watched);
  }

  private async shutdown(signal: ShutdownReason) {
    console.info("worker_stopping", { signal, timeoutMs: this.options.shutdownTimeoutMs });
    this.acceptingWork = false;
    if (this.alertTimer) clearInterval(this.alertTimer);
    if (this.alertChangeTimer) clearTimeout(this.alertChangeTimer);
    if (this.historyTimer) clearInterval(this.historyTimer);
    if (this.leaseTimer) clearInterval(this.leaseTimer);
    this.alertTimer = null;
    this.alertChangeTimer = null;
    this.historyTimer = null;
    this.leaseTimer = null;

    this.evaluator.beginShutdown();
    this.options.health.stop();
    this.options.radar?.stop();
    this.stream.stop();

    const stopBot = Promise.resolve()
      .then(() => this.bot.stop())
      .catch((error) => console.error("telegram_bot_stop_failed", { error: privacySafeError(error) }));
    const changeStreamStop = Promise.resolve().then(() => this.stopAlertChanges?.());
    const drain = Promise.allSettled([
      changeStreamStop,
      ...this.activeOperations,
      this.evaluator.drain(),
      stopBot,
      this.botPolling ?? Promise.resolve(),
    ]).then(() => "drained" as const);

    let deadlineTimer: ReturnType<typeof setTimeout> | null = null;
    const deadline = new Promise<"deadline">((resolve) => {
      deadlineTimer = setTimeout(() => resolve("deadline"), this.options.shutdownTimeoutMs);
    });
    const outcome = await Promise.race([drain, deadline]);
    if (deadlineTimer) clearTimeout(deadlineTimer);

    if (outcome === "deadline") {
      console.error("worker_shutdown_deadline_exceeded", {
        activeOperations: this.activeOperations.size,
        timeoutMs: this.options.shutdownTimeoutMs,
      });
    } else {
      console.info("worker_stopped", { signal });
    }
    if (outcome === "drained") {
      try {
        await this.options.lease.release();
        this.options.health.recordWorkerLease("released");
      } catch (error) {
        console.error("worker_lease_release_failed", { error: privacySafeError(error) });
      }
    }
    this.exit(signal === "SIGINT" || signal === "SIGTERM" ? 0 : 1);
  }
}
