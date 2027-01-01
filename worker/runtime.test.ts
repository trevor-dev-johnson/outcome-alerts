import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AlertSignalReason } from "./alert-signals";
import { WorkerRuntime } from "./runtime";
import type { AlertDeliveryMode } from "./config";

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

type RecordResult = { attempted: number; conflicts: number; inserted: number; cleaned: boolean; publishedAt: string | null };

function healthHarness() {
  return {
    start: vi.fn(), stop: vi.fn(), recordWorkerLease: vi.fn(), recordOperationFailure: vi.fn(),
    recordDurableSnapshotPublication: vi.fn(), recordDurableSnapshotPublicationFailure: vi.fn(),
  };
}

function harness(options: {
  refresh?: () => Promise<Set<string>>;
  record?: () => Promise<RecordResult>;
  drain?: () => Promise<void>;
  radar?: { run: () => Promise<void>; stop: () => void };
  botStart?: () => Promise<void>;
  deliveryMode?: AlertDeliveryMode;
  catalogCoins?: () => ReadonlySet<string>;
  alertSyncIntervalMs?: number;
  subscribeToAlertChanges?: (invalidate: (reason: AlertSignalReason) => void) => () => Promise<void>;
} = {}) {
  const polling = deferred<void>();
  const evaluator = {
    refresh: vi.fn(options.refresh ?? (async () => new Set(["#10"]))),
    beginShutdown: vi.fn(),
    drain: vi.fn(options.drain ?? (async () => undefined)),
  };
  const stream = {
    setCoins: vi.fn(),
    start: vi.fn(),
    stop: vi.fn(),
  };
  const history = {
    record: vi.fn(options.record ?? (async () => ({ attempted: 1, conflicts: 0, inserted: 1, cleaned: false, publishedAt: "2026-12-08T12:00:00.000Z" }))),
  };
  const bot = {
    start: vi.fn(options.botStart ?? (() => polling.promise)),
    stop: vi.fn(async () => { polling.resolve(); }),
  };
  const exit = vi.fn();
  const health = healthHarness();
  const lease = { holderId: "lease-holder", acquire: vi.fn(async () => true), renew: vi.fn(async () => true), release: vi.fn(async () => undefined) };
  const runtime = new WorkerRuntime(evaluator, stream, history, bot, {
    alertSyncIntervalMs: options.alertSyncIntervalMs ?? 30_000,
    historyIntervalMs: 300_000,
    shutdownTimeoutMs: 20_000,
    deliveryMode: options.deliveryMode ?? "active",
    historyEnabled: true,
    catalogCoins: options.catalogCoins ?? (() => new Set(["#10", "#11"])),
    health,
    lease,
    leaseHeartbeatMs: 20_000,
    exit,
    radar: options.radar,
    subscribeToAlertChanges: options.subscribeToAlertChanges,
  });
  return { runtime, evaluator, stream, history, bot, health, lease, exit };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("WorkerRuntime graceful shutdown", () => {
  it("waits through a previous holder’s 60 second lease without starting work", async () => {
    const { runtime, lease, stream, evaluator, history, bot } = harness();
    const availableAt = Date.now() + 60_000;
    lease.acquire.mockImplementation(async () => Date.now() >= availableAt);
    const startup = runtime.start();
    await vi.advanceTimersByTimeAsync(59_999);
    expect(stream.start).not.toHaveBeenCalled();
    expect(evaluator.refresh).not.toHaveBeenCalled();
    expect(history.record).not.toHaveBeenCalled();
    expect(bot.start).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await startup;
    expect(stream.start).toHaveBeenCalledOnce();
    expect(bot.start).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ allowed_updates: ["message", "callback_query"] }));
    await runtime.requestShutdown("SIGTERM");
  });

  it("batches Realtime events, keeps one pending reconciliation, and retains recovery polling", async () => {
    let invalidate: (reason: AlertSignalReason) => void = () => {};
    const stop = vi.fn(async () => undefined);
    const gate = deferred<Set<string>>();
    const { runtime, evaluator } = harness({
      alertSyncIntervalMs: 15_000,
      subscribeToAlertChanges: (callback) => { invalidate = callback; return stop; },
    });
    await runtime.start();
    evaluator.refresh.mockImplementationOnce(() => gate.promise);
    for (let index = 0; index < 20; index++) invalidate("signal");
    await vi.advanceTimersByTimeAsync(99);
    expect(evaluator.refresh).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(evaluator.refresh).toHaveBeenCalledTimes(2);
    invalidate("signal");
    await vi.advanceTimersByTimeAsync(300);
    expect(evaluator.refresh).toHaveBeenCalledTimes(2);
    gate.resolve(new Set(["#10"]));
    await vi.advanceTimersByTimeAsync(100);
    expect(evaluator.refresh).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(14_500);
    expect(evaluator.refresh).toHaveBeenCalledTimes(4);
    await runtime.requestShutdown("SIGTERM");
    expect(stop).toHaveBeenCalledOnce();
    invalidate("signal");
    await vi.advanceTimersByTimeAsync(120);
    expect(evaluator.refresh).toHaveBeenCalledTimes(4);
  });

  it("recognizes newly created alerts on the default 15 second synchronization cadence", async () => {
    const watched = new Set<string>();
    const { runtime, stream, evaluator } = harness({
      refresh: async () => new Set(watched),
      alertSyncIntervalMs: 15_000,
    });
    await runtime.start();
    watched.add("#11");
    await vi.advanceTimersByTimeAsync(14_999);
    expect(evaluator.refresh).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(evaluator.refresh).toHaveBeenCalledTimes(2);
    expect(stream.setCoins).toHaveBeenLastCalledWith(new Set(["#11", "#10"]), watched);
    await runtime.requestShutdown("SIGTERM");
  });

  it("keeps active alert subscriptions inside the authoritative catalog across refreshes", async () => {
    let catalog = new Set(["#10", "#11", "#20", "#21"]);
    const { runtime, evaluator, stream } = harness({
      refresh: async () => new Set(["#20", "#811390", "#811360"]),
      catalogCoins: () => catalog,
    });
    await runtime.start();

    expect(evaluator.refresh).toHaveBeenCalledTimes(1);
    expect([...(stream.setCoins.mock.lastCall?.[0] ?? [])]).toEqual(["#20", "#10", "#11", "#21"]);
    expect(stream.setCoins.mock.lastCall?.[1]).toEqual(new Set(["#20"]));
    expect(stream.setCoins.mock.calls.every(([coins]) => !coins.has("#811390") && !coins.has("#811360"))).toBe(true);

    catalog = new Set(["#10", "#11"]);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(stream.setCoins).toHaveBeenLastCalledWith(catalog, new Set());
    await runtime.requestShutdown("SIGTERM");
  });

  it("drops subscriptions invalidated by catalog refresh even if snapshot publication fails", async () => {
    let catalog = new Set(["#10", "#11"]);
    const { runtime, stream } = harness({
      catalogCoins: () => catalog,
      record: async () => {
        catalog = new Set();
        throw new Error("Snapshot unavailable after the catalog was cleared");
      },
    });
    await runtime.start();
    expect(stream.setCoins).toHaveBeenLastCalledWith(new Set(), new Set());
    await runtime.requestShutdown("SIGTERM");
  });

  it("starts and refreshes the canary evaluator under the worker lease", async () => {
    const { runtime, evaluator, stream, lease } = harness({ deliveryMode: "canary" });
    await runtime.start();
    expect(lease.acquire).toHaveBeenCalledTimes(1);
    expect(evaluator.refresh).toHaveBeenCalledTimes(1);
    expect(stream.start).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(lease.renew).toHaveBeenCalledTimes(1);
    expect(evaluator.refresh).toHaveBeenCalledTimes(2);
    await runtime.requestShutdown("SIGTERM");
  });

  it("starts no process surface when another worker holds the lease", async () => {
    const { runtime, stream, bot, health, lease } = harness();
    lease.acquire.mockResolvedValue(false);
    const failure = expect(runtime.start()).rejects.toThrow("worker_lease_unavailable");
    await vi.advanceTimersByTimeAsync(70_000);
    await failure;
    expect(stream.start).not.toHaveBeenCalled();
    expect(bot.start).not.toHaveBeenCalled();
    expect(health.start).not.toHaveBeenCalled();
  });

  it("stops with failure when lease renewal is lost", async () => {
    const { runtime, stream, bot, lease, health, exit } = harness();
    lease.renew.mockResolvedValue(false);
    await runtime.start();
    await vi.advanceTimersByTimeAsync(20_000);
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1));
    expect(stream.stop).toHaveBeenCalledTimes(1);
    expect(bot.stop).toHaveBeenCalledTimes(1);
    expect(health.recordWorkerLease).toHaveBeenCalledWith("lost");
    expect(lease.release).toHaveBeenCalledTimes(1);
  });

  it("exits for restart when Telegram polling stops unexpectedly", async () => {
    const { runtime, stream, exit } = harness({ botStart: async () => { throw new Error("polling stopped"); } });
    await runtime.start();
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1));
    expect(stream.stop).toHaveBeenCalledTimes(1);
  });

  it("coalesces overlapping scheduled synchronization work", async () => {
    const refresh = deferred<Set<string>>();
    let calls = 0;
    const { runtime, evaluator } = harness({
      refresh: async () => calls++ === 0 ? new Set(["#10"]) : refresh.promise,
    });
    await runtime.start();
    await vi.advanceTimersByTimeAsync(90_000);
    expect(evaluator.refresh).toHaveBeenCalledTimes(2);
    refresh.resolve(new Set(["#10"]));
    await runtime.requestShutdown("SIGTERM");
  });

  it("starts no delivery or history work while suspended", async () => {
    const polling = deferred<void>();
    const evaluator = { refresh: vi.fn(), beginShutdown: vi.fn(), drain: vi.fn(async () => undefined) };
    const stream = { setCoins: vi.fn(), start: vi.fn(), stop: vi.fn() };
    const history = { record: vi.fn() };
    const bot = {
      start: vi.fn(() => polling.promise),
      stop: vi.fn(async () => { polling.resolve(); }),
    };
    const health = healthHarness();
    const lease = { holderId: "lease-holder", acquire: vi.fn(async () => true), renew: vi.fn(async () => true), release: vi.fn(async () => undefined) };
    const runtime = new WorkerRuntime(evaluator, stream, history, bot, {
      alertSyncIntervalMs: 30_000,
      historyIntervalMs: 300_000,
      shutdownTimeoutMs: 20_000,
      deliveryMode: "suspended",
      historyEnabled: false,
      catalogCoins: () => new Set(),
      health,
      lease,
      leaseHeartbeatMs: 20_000,
      exit: vi.fn(),
    });

    await runtime.start();
    await vi.advanceTimersByTimeAsync(600_000);

    expect(evaluator.refresh).not.toHaveBeenCalled();
    expect(stream.setCoins).not.toHaveBeenCalled();
    expect(stream.start).not.toHaveBeenCalled();
    expect(history.record).not.toHaveBeenCalled();
    expect(health.start).toHaveBeenCalledTimes(1);
    await runtime.requestShutdown("SIGTERM");
    expect(health.stop).toHaveBeenCalledTimes(1);
  });

  it("runs qualified history intake while delivery is suspended without refreshing alerts", async () => {
    const polling = deferred<void>();
    const evaluator = { refresh: vi.fn(), beginShutdown: vi.fn(), drain: vi.fn(async () => undefined) };
    const stream = { setCoins: vi.fn(), start: vi.fn(), stop: vi.fn() };
    const history = { record: vi.fn(async () => ({ attempted: 0, conflicts: 0, inserted: 0, cleaned: false, publishedAt: "2026-12-08T12:00:00.000Z" })) };
    const bot = { start: vi.fn(() => polling.promise), stop: vi.fn(async () => { polling.resolve(); }) };
    const runtime = new WorkerRuntime(evaluator, stream, history, bot, {
      alertSyncIntervalMs: 30_000,
      historyIntervalMs: 300_000,
      shutdownTimeoutMs: 20_000,
      deliveryMode: "suspended",
      historyEnabled: true,
      catalogCoins: () => new Set(["#530530", "#530531"]),
      health: healthHarness(),
      lease: { holderId: "lease-holder", acquire: vi.fn(async () => true), renew: vi.fn(async () => true), release: vi.fn(async () => undefined) },
      leaseHeartbeatMs: 20_000,
      exit: vi.fn(),
    });
    await runtime.start();
    expect(evaluator.refresh).not.toHaveBeenCalled();
    expect(history.record).toHaveBeenCalledTimes(1);
    expect(stream.setCoins).toHaveBeenCalledWith(new Set(["#530530", "#530531"]), expect.any(Set));
    expect(stream.start).toHaveBeenCalledTimes(1);
    await runtime.requestShutdown("SIGTERM");
  });

  it("starts WebSocket and polling without awaiting Radar, but drains Radar on shutdown", async () => {
    const pending = deferred();
    const radar = { run: vi.fn(() => pending.promise), stop: vi.fn() };
    const { runtime, stream, bot, exit } = harness({ radar });
    await runtime.start();
    expect(stream.start).toHaveBeenCalledTimes(1);
    expect(bot.start).toHaveBeenCalledTimes(1);
    const stopping = runtime.requestShutdown("SIGTERM");
    expect(radar.stop).toHaveBeenCalledTimes(1);
    expect(exit).not.toHaveBeenCalled();
    pending.resolve();
    await stopping;
    expect(exit).toHaveBeenCalledWith(0);
  });
  it("uses the existing history cadence and bot; Radar failures cannot stop alert intake", async () => {
    const radar = { run: vi.fn(async () => { throw new Error("isolated Radar failure"); }), stop: vi.fn() };
    const { runtime, history, evaluator, bot, stream } = harness({ radar });
    await runtime.start();
    expect(radar.run).toHaveBeenCalledTimes(1);
    expect(bot.start).toHaveBeenCalledTimes(1);
    expect(stream.start).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(history.record).toHaveBeenCalledTimes(2);
    expect(radar.run).toHaveBeenCalledTimes(2);
    expect(evaluator.refresh).toHaveBeenCalledTimes(11);
    await runtime.requestShutdown("SIGTERM");
    expect(radar.stop).toHaveBeenCalledTimes(1);
  });

  it("does not evaluate Radar when history recording fails", async () => {
    const radar = { run: vi.fn(async () => undefined), stop: vi.fn() };
    const { runtime, stream } = harness({ radar, record: async () => { throw new Error("history unavailable"); } });
    await runtime.start();
    expect(radar.run).not.toHaveBeenCalled();
    expect(stream.start).toHaveBeenCalledTimes(1);
    await runtime.requestShutdown("SIGTERM");
  });

  it("records durable publication failure separately and only recovers after a published snapshot", async () => {
    let attempt = 0;
    const { runtime, health } = harness({
      record: async () => {
        attempt += 1;
        if (attempt <= 2) throw new Error("snapshot unavailable");
        return { attempted: 0, conflicts: 0, inserted: 0, cleaned: false, publishedAt: "2026-12-08T12:05:00.000Z" };
      },
    });
    await runtime.start();
    expect(health.recordDurableSnapshotPublicationFailure).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(health.recordDurableSnapshotPublicationFailure).toHaveBeenCalledTimes(2);
    expect(health.recordDurableSnapshotPublication).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(300_000);
    expect(health.recordDurableSnapshotPublication).toHaveBeenCalledWith("2026-12-08T12:05:00.000Z");
    await runtime.requestShutdown("SIGTERM");
  });
  it("stops intake and drains an idle worker", async () => {
    const { runtime, evaluator, stream, bot, exit } = harness();
    await runtime.start();

    await runtime.requestShutdown("SIGTERM");

    expect(evaluator.beginShutdown).toHaveBeenCalledTimes(1);
    expect(evaluator.drain).toHaveBeenCalledTimes(1);
    expect(stream.stop).toHaveBeenCalledTimes(1);
    expect(bot.stop).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("makes repeated SIGTERM and SIGINT requests idempotent", async () => {
    const { runtime, evaluator, stream, bot, exit } = harness();
    await runtime.start();

    const first = runtime.requestShutdown("SIGTERM");
    const second = runtime.requestShutdown("SIGINT");
    expect(second).toBe(first);
    await Promise.all([first, second]);

    expect(evaluator.beginShutdown).toHaveBeenCalledTimes(1);
    expect(stream.stop).toHaveBeenCalledTimes(1);
    expect(bot.stop).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledTimes(1);
  });

  it("accounts for shutdown during initial alert synchronization", async () => {
    const refresh = deferred<Set<string>>();
    const { runtime, stream, exit } = harness({ refresh: () => refresh.promise });
    const starting = runtime.start();

    const stopping = runtime.requestShutdown("SIGTERM");
    refresh.resolve(new Set(["#10"]));
    await Promise.all([starting, stopping]);

    expect(stream.setCoins).not.toHaveBeenCalled();
    expect(stream.start).not.toHaveBeenCalled();
    expect(exit).toHaveBeenCalledWith(0);
  });

  it("accounts for shutdown during initial history recording", async () => {
    const recording = deferred<RecordResult>();
    const { runtime, stream, exit } = harness({ record: () => recording.promise });
    const starting = runtime.start();

    const stopping = runtime.requestShutdown("SIGINT");
    recording.resolve({ attempted: 239, conflicts: 0, inserted: 239, cleaned: false, publishedAt: "2026-12-08T12:00:00.000Z" });
    await Promise.all([starting, stopping]);

    expect(stream.start).not.toHaveBeenCalled();
    expect(exit).toHaveBeenCalledWith(0);
  });

  it("does not start interval work after shutdown begins", async () => {
    const { runtime, evaluator, history } = harness();
    await runtime.start();
    await runtime.requestShutdown("SIGTERM");

    await vi.advanceTimersByTimeAsync(600_000);

    expect(evaluator.refresh).toHaveBeenCalledTimes(1);
    expect(history.record).toHaveBeenCalledTimes(1);
  });

  it("exits cleanly when a hanging operation reaches the deadline", async () => {
    const never = new Promise<void>(() => undefined);
    const { runtime, exit, lease } = harness({ drain: () => never });
    await runtime.start();

    const stopping = runtime.requestShutdown("SIGTERM");
    await vi.advanceTimersByTimeAsync(20_000);
    await stopping;

    expect(console.error).toHaveBeenCalledWith(
      "worker_shutdown_deadline_exceeded",
      expect.objectContaining({ timeoutMs: 20_000 }),
    );
    expect(lease.release).not.toHaveBeenCalled();
    expect(exit).toHaveBeenCalledWith(0);
  });
});
