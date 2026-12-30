import type { SupabaseClient } from "@supabase/supabase-js";
import type { Bot } from "grammy";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Alert } from "@/lib/types";
import { AlertEvaluator } from "./alerts";
import type { AlertDeliveryConfig } from "./config";
import { QualifiedMarketPipeline } from "./price-pipeline";

type QueryResult<T> = { data: T; error: unknown };
type Claim = { claimId: string; armGeneration: number; chatId: string; crossingPrice: number; completed: boolean };

class FakeQuery implements PromiseLike<QueryResult<unknown>> {
  private action: "select" | "update" = "select";
  private values: Record<string, unknown> = {};
  private filters = new Map<string, unknown>();
  private inFilter: { column: string; values: unknown[] } | null = null;

  constructor(private readonly database: FakeSupabase, private readonly table: string) {}

  select() { this.action = "select"; return this; }
  update(values: Record<string, unknown>) { this.action = "update"; this.values = values; return this; }
  eq(column: string, value: unknown) { this.filters.set(column, value); return this; }
  in(column: string, values: unknown[]) { this.inFilter = { column, values }; return this; }

  private async execute(): Promise<QueryResult<unknown>> {
    if (this.table === "alerts" && this.action === "select") {
      const alerts = this.database.alerts.filter((alert) => this.database.ignoreAlertReadFilters
        || [...this.filters].every(([column, value]) => alert[column as keyof Alert] === value));
      return { data: alerts.map((alert) => ({ ...alert })), error: null };
    }

    if (this.table === "alert_delivery_claims" && this.action === "select") {
      const ids = new Set(this.inFilter?.values.map(String) ?? []);
      return {
        data: [...this.database.claims.keys()].filter((id) => ids.has(id)).map((alert_id) => ({ alert_id })),
        error: null,
      };
    }

    if (this.table === "alerts" && this.action === "update") {
      this.database.baselineUpdateCalls += 1;
      this.database.beforeAlertUpdate?.();
      this.database.beforeAlertUpdate = null;
      for (const alert of this.database.alerts) {
        if ([...this.filters].every(([column, value]) => alert[column as keyof Alert] === value)) {
          Object.assign(alert, this.values);
        }
      }
      return { data: null, error: null };
    }

    throw new Error(`Unsupported fake query: ${this.table} ${this.action}`);
  }

  then<TResult1 = QueryResult<unknown>, TResult2 = never>(
    onfulfilled?: ((value: QueryResult<unknown>) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2> {
    return this.execute().then(onfulfilled, onrejected);
  }
}

class FakeSupabase {
  ignoreAlertReadFilters = false;
  readonly claims = new Map<string, Claim>();
  claimCalls = 0;
  completeCalls = 0;
  baselineUpdateCalls = 0;
  claimResponseTimeoutsRemaining = 0;
  completionFailuresRemaining = 0;
  claimResponseGate: Promise<void> | null = null;
  completionGate: Promise<void> | null = null;
  telegramChatId: string | null = "123456";
  beforeAlertUpdate: (() => void) | null = null;

  constructor(readonly alerts: Alert[]) {}

  from(table: string) { return new FakeQuery(this, table); }

  async rpc(name: string, params: Record<string, unknown>): Promise<QueryResult<unknown>> {
    if (name === "checkpoint_alert_baseline_with_worker_lease") {
      if (params.p_holder_id !== "11111111-1111-4111-8111-111111111111") {
        return { data: false, error: null };
      }
      this.baselineUpdateCalls += 1;
      this.beforeAlertUpdate?.();
      this.beforeAlertUpdate = null;
      const target = this.alerts.find((candidate) =>
        candidate.id === String(params.p_alert_id)
        && candidate.market_identity_key === String(params.p_market_identity_key)
        && candidate.status === "active"
        && candidate.arm_generation === Number(params.p_arm_generation),
      );
      if (!target) return { data: false, error: null };
      target.last_observed_price = Number(params.p_current_price);
      return { data: true, error: null };
    }

    if (name === "claim_alert_delivery_with_worker_lease") {
      this.claimCalls += 1;
      if (params.p_holder_id !== "11111111-1111-4111-8111-111111111111") {
        return { data: null, error: null };
      }
      const alertId = String(params.p_alert_id);
      const armGeneration = Number(params.p_arm_generation);
      const claimId = String(params.p_claim_id);
      const existing = this.claims.get(alertId);
      if (existing) {
        return {
          data: existing.claimId === claimId && existing.armGeneration === armGeneration
            ? existing.chatId
            : null,
          error: null,
        };
      }
      const alert = this.alerts.find((candidate) =>
        candidate.id === alertId
        && candidate.status === "active"
        && candidate.arm_generation === armGeneration,
      );
      if (!alert || !this.telegramChatId) return { data: null, error: null };
      this.claims.set(alertId, {
        claimId,
        armGeneration,
        chatId: this.telegramChatId,
        crossingPrice: Number(params.p_current_price),
        completed: false,
      });
      if (this.claimResponseGate) await this.claimResponseGate;
      if (this.claimResponseTimeoutsRemaining > 0) {
        this.claimResponseTimeoutsRemaining -= 1;
        return { data: null, error: { status: 504, message: "Gateway Timeout" } };
      }
      return { data: this.telegramChatId, error: null };
    }

    if (name === "complete_alert_delivery_with_worker_lease" || name === "complete_telegram_alert_with_worker_lease") {
      this.completeCalls += 1;
      if (params.p_holder_id !== "11111111-1111-4111-8111-111111111111") {
        return { data: false, error: null };
      }
      if (this.completionGate) await this.completionGate;
      if (this.completionFailuresRemaining > 0) {
        this.completionFailuresRemaining -= 1;
        return { data: null, error: { status: 504, message: "Gateway Timeout" } };
      }
      const alertId = String(params.p_alert_id);
      const armGeneration = Number(params.p_arm_generation);
      const claim = this.claims.get(alertId);
      if (
        !claim
        || claim.claimId !== String(params.p_claim_id)
        || claim.armGeneration !== armGeneration
      ) return { data: false, error: null };
      if (!claim.completed) {
        const alert = this.alerts.find((candidate) =>
          candidate.id === alertId && candidate.arm_generation === armGeneration,
        );
        if (!alert || alert.status !== "active") return { data: false, error: null };
        alert.status = "triggered";
        alert.triggered_at = new Date().toISOString();
        alert.last_observed_price = claim.crossingPrice;
        claim.completed = true;
      }
      return { data: true, error: null };
    }

    throw new Error(`Unsupported fake RPC: ${name}`);
  }

  rearmAlert(id = "alert-1") {
    const target = this.alerts.find((candidate) => candidate.id === id);
    if (!target) throw new Error(`Missing alert ${id}`);
    target.status = "active";
    target.arm_generation += 1;
    target.triggered_at = null;
    target.last_observed_price = null;
    this.claims.delete(id);
  }
}

function alert(overrides: Partial<Alert> = {}): Alert {
  return {
    id: "alert-1",
    user_id: "user-1",
    market_id: "1",
    market_identity_key: `hip4:1:${"a".repeat(64)}`,
    yes_coin: "#10",
    no_coin: "#11",
    market_name: "Will the test pass?",
    outcome: "YES",
    operator: "above",
    threshold: 0.5,
    status: "active",
    arm_generation: 1,
    last_observed_price: 0.4,
    triggered_at: null,
    created_at: new Date(0).toISOString(),
    updated_at: new Date(0).toISOString(),
    ...overrides,
  };
}

function setup(database: FakeSupabase, options: {
  now?: () => number;
  maxAttempts?: number;
  sendMessage?: () => Promise<unknown>;
  delivery?: AlertDeliveryConfig;
  requireFreshBaseline?: boolean;
  telegramRearmEnabled?: boolean;
  onDeliveryAttempt?: () => void;
} = {}) {
  const sendMessage = vi.fn(options.sendMessage ?? (async () => ({ message_id: 1 })));
  let claimNumber = 0;
  const evaluator = new AlertEvaluator(
    database as unknown as SupabaseClient,
    { api: { sendMessage } } as unknown as Bot,
    {
      now: options.now,
      createClaimId: () => options.telegramRearmEnabled ? "2c39911b-0b7d-4b8f-9a47-6d15405f3ed4" : `claim-${++claimNumber}`,
      marketIdentityForCoin: () => `hip4:1:${"a".repeat(64)}`,
      delivery: options.delivery ?? { mode: "active" },
      requireFreshBaseline: options.requireFreshBaseline,
      telegramRearmEnabled: options.telegramRearmEnabled,
      onDeliveryAttempt: options.onDeliveryAttempt,
      workerLeaseHolderId: "11111111-1111-4111-8111-111111111111",
      retry: {
        maxAttempts: options.maxAttempts ?? 4,
        baseDelayMs: 1,
        maxDelayMs: 4,
        sleep: async () => undefined,
      },
    },
  );
  return { evaluator, sendMessage };
}

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((resolvePromise) => { resolve = resolvePromise; });
  return { promise, resolve };
}

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "info").mockImplementation(() => undefined);
});

afterEach(() => vi.restoreAllMocks());

describe("AlertEvaluator canary isolation", () => {
  const delivery = {
    mode: "canary",
    userId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    alertId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  } as const;
  const otherUserId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const target = () => alert({ id: delivery.alertId, user_id: delivery.userId });

  it.each([
    { mode: "verified quiet feed", interrupted: false },
    { mode: "confirmed feed interruption", interrupted: true },
  ])("replays a crossing above 23.7% after a $mode", async ({ interrupted }) => {
    const selected = { ...target(), threshold: 0.237 };
    const database = new FakeSupabase([selected]);
    const start = Date.parse("2026-12-27T19:41:00Z");
    let now = start;
    const { evaluator, sendMessage } = setup(database, { delivery, now: () => now });
    const pipeline = new QualifiedMarketPipeline(async () => [{
      id: selected.market_id,
      identityKey: selected.market_identity_key!,
      name: selected.market_name,
      yesCoin: "#10",
      noCoin: "#11",
      yesPrice: null,
      noPrice: null,
    }], () => now);
    const coins = await pipeline.refreshCatalog();
    pipeline.setMonitoredCoins(coins);
    await evaluator.refresh();

    async function book(coin: string, seconds: number, midpoint: number) {
      now = start + seconds * 1_000;
      const update = pipeline.updateQuote({
        coin, observedAt: now, bestBid: midpoint - 0.001, bestAsk: midpoint + 0.001,
      });
      if (!update) throw new Error("Expected a qualified L2 update");
      await evaluator.onPrice(update.market.yesCoin, update.price.yesProbability, {
        alertContinuityBreak: update.alertContinuityBreak, marketIdentityKey: update.market.identityKey,
      });
      return update;
    }

    await book("#10", 0, 0.235);
    await book("#11", 0, 0.765);
    if (interrupted) {
      pipeline.setMonitoredCoins([]);
      expect(pipeline.qualifiedMarkets()).toEqual([]);
      pipeline.setMonitoredCoins(coins);
    }
    const prior = await book("#10", 80, 0.236);
    const crossing = await book("#11", 81, 0.76);
    expect(prior.price.yesProbability).toBeLessThan(0.237);
    expect(crossing.price.yesProbability).toBeCloseTo(0.238);
    expect(crossing.continuous).toBe(!interrupted);
    expect(crossing.alertContinuityBreak).toBe(interrupted ? "qualified-book-basis-changed" : null);
    await book("#11", 82, 0.76);

    expect(sendMessage).toHaveBeenCalledTimes(interrupted ? 0 : 1);
    expect(database.completeCalls).toBe(interrupted ? 0 : 1);
    if (interrupted) {
      expect(console.info).toHaveBeenCalledWith("alert_crossing_rejected", {
        marketId: selected.market_id, reason: "qualified-book-basis-changed",
      });
      await book("#11", 83, 0.765);
      await book("#11", 84, 0.76);
      expect(sendMessage).toHaveBeenCalledTimes(1);
      expect(database.completeCalls).toBe(1);
    } else {
      expect(console.info).not.toHaveBeenCalledWith("alert_crossing_rejected", expect.anything());
    }
  });

  it("delivers once on a continuous crossing to the selected alert and never touches other alerts", async () => {
    const unrelated = [
      alert({ id: "same-owner-other-alert", user_id: delivery.userId }),
      alert({ id: "other-owner", user_id: otherUserId }),
    ];
    const original = unrelated.map((row) => ({ ...row }));
    const selected = target();
    const database = new FakeSupabase([selected, ...unrelated]);
    const { evaluator, sendMessage } = setup(database, { delivery });
    // Defense in depth if the read returns more rows than requested.
    database.ignoreAlertReadFilters = true;
    expect(await evaluator.refresh()).toEqual(new Set(["#10"]));
    database.ignoreAlertReadFilters = false;

    await evaluator.onPrice("#10", 0.55);
    await evaluator.onPrice("#10", 0.45);
    await evaluator.onPrice("#10", 0.55, { allowCrossing: false });
    expect(database.claimCalls).toBe(0);
    expect(sendMessage).not.toHaveBeenCalled();

    await evaluator.onPrice("#10", 0.45);
    await Promise.all([evaluator.onPrice("#10", 0.55), evaluator.onPrice("#10", 0.6)]);

    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(database.completeCalls).toBe(1);
    expect([...database.claims.keys()]).toEqual([delivery.alertId]);
    expect(selected.status).toBe("triggered");
    expect(unrelated).toEqual(original);

    const restarted = setup(database, { delivery });
    database.rearmAlert(delivery.alertId);
    expect(await restarted.evaluator.refresh()).toEqual(new Set());
    const claimCalls = database.claimCalls;
    await restarted.evaluator.onPrice("#10", 0.45);
    await restarted.evaluator.onPrice("#10", 0.55);
    expect(database.claimCalls).toBe(claimCalls);
    expect(restarted.sendMessage).not.toHaveBeenCalled();
  });

  it("cannot load a matching alert ID owned by another account", async () => {
    const selected = { ...target(), user_id: otherUserId };
    const database = new FakeSupabase([selected]);
    database.ignoreAlertReadFilters = true;
    const { evaluator, sendMessage } = setup(database, { delivery });
    expect(await evaluator.refresh()).toEqual(new Set());
    await evaluator.onPrice("#10", 0.45);
    await evaluator.onPrice("#10", 0.55);
    expect(database.baselineUpdateCalls).toBe(0);
    expect(database.claimCalls).toBe(0);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("checks the current owner before claiming or checkpointing an in-memory alert", async () => {
    const selected = target();
    const database = new FakeSupabase([selected]);
    const { evaluator, sendMessage } = setup(database, { delivery });
    await evaluator.refresh();
    await evaluator.onPrice("#10", 0.45);
    const checkpointCalls = database.baselineUpdateCalls;

    selected.user_id = otherUserId;
    await evaluator.onPrice("#10", 0.55);

    expect(database.baselineUpdateCalls).toBe(checkpointCalls);
    expect(database.claimCalls).toBe(0);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it.each(["owner changed", "shutdown"] as const)("retains a claim without sending if %s before Telegram", async (event) => {
    const selected = target();
    const database = new FakeSupabase([selected]);
    const gate = deferred();
    database.claimResponseGate = gate.promise;
    const onDeliveryAttempt = vi.fn();
    const { evaluator, sendMessage } = setup(database, { delivery, onDeliveryAttempt });
    await evaluator.refresh();
    await evaluator.onPrice("#10", 0.45);

    const crossing = evaluator.onPrice("#10", 0.55);
    await vi.waitFor(() => expect(database.claims.has(delivery.alertId)).toBe(true));
    if (event === "owner changed") selected.user_id = otherUserId;
    else evaluator.beginShutdown();
    gate.resolve();
    await crossing;

    expect(database.claims.get(delivery.alertId)?.completed).toBe(false);
    expect(database.completeCalls).toBe(0);
    expect(onDeliveryAttempt).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
  });
});

describe("AlertEvaluator delivery claims", () => {
  it("binds a successful Telegram send to its message and original delivery claim", async () => {
    const database = new FakeSupabase([alert()]);
    const rpc = vi.spyOn(database, "rpc");
    const { evaluator, sendMessage } = setup(database, {
      telegramRearmEnabled: true, sendMessage: async () => ({ message_id: 91 }),
    });
    await evaluator.refresh();
    await evaluator.onPrice("#10", 0.6);
    expect(sendMessage).toHaveBeenCalledExactlyOnceWith("123456", expect.any(String), expect.objectContaining({
      reply_markup: { inline_keyboard: [[
        { text: "View on oddsUp", url: "https://oddsup.xyz/markets/1" },
        { text: "🔄 Re-arm", callback_data: "arm:2c39911b-0b7d-4b8f-9a47-6d15405f3ed4" },
      ]] },
    }));
    expect(rpc).toHaveBeenCalledWith("complete_telegram_alert_with_worker_lease", {
      p_alert_id: "alert-1", p_arm_generation: 1, p_claim_id: "2c39911b-0b7d-4b8f-9a47-6d15405f3ed4",
      p_message_id: 91, p_holder_id: "11111111-1111-4111-8111-111111111111",
    });
    expect(database.alerts[0].status).toBe("triggered");
  });
  it("does not seed a new arm from a bootstrap observation before creation", async () => {
    const current = alert({ created_at: new Date(1000).toISOString() });
    const { evaluator, sendMessage } = setup(new FakeSupabase([current]), { requireFreshBaseline: true });
    await evaluator.refresh();
    await evaluator.onPrice("#10", .4, { quoteObservedAt: 999 });
    await evaluator.onPrice("#10", .6, { quoteObservedAt: 1001 });
    expect(sendMessage).not.toHaveBeenCalled();
    await evaluator.onPrice("#10", .4, { quoteObservedAt: 1002 });
    await evaluator.onPrice("#10", .6, { quoteObservedAt: 1003 });
    expect(sendMessage).toHaveBeenCalledOnce();
  });

  it("seeds only the new arm and never delivers for a historical crossing", async () => {
    const current = alert();
    const { evaluator, sendMessage } = setup(new FakeSupabase([current]), { requireFreshBaseline: true });
    const onArm = vi.fn();
    await evaluator.refresh(onArm);
    expect(onArm).toHaveBeenCalledOnce();
    evaluator.seedActivationBaseline(current, 0.6);
    await evaluator.drain();
    expect(sendMessage).not.toHaveBeenCalled();
    await evaluator.onPrice("#10", .4);
    await evaluator.onPrice("#10", .6);
    expect(sendMessage).toHaveBeenCalledOnce();
  });

  it("detects a brief crossing for simultaneous alerts while baseline writes are blocked", async () => {
    const gate = deferred();
    const database = new FakeSupabase([
      alert({ last_observed_price: null }),
      alert({ id: "alert-2", last_observed_price: null }),
    ]);
    const rpc = database.rpc.bind(database);
    vi.spyOn(database, "rpc").mockImplementation(async (name, params) => {
      if (name === "checkpoint_alert_baseline_with_worker_lease") await gate.promise;
      return rpc(name, params);
    });
    const { evaluator, sendMessage } = setup(database, { requireFreshBaseline: true });
    await evaluator.refresh();
    const baseline = evaluator.onPrice("#10", 0.4);
    const crossing = evaluator.onPrice("#10", 0.6);
    const reversal = evaluator.onPrice("#10", 0.4);
    const nextCrossing = evaluator.onPrice("#10", 0.62);
    await Promise.all([crossing, reversal, nextCrossing]);

    expect(sendMessage).toHaveBeenCalledTimes(2);
    expect(database.claimCalls).toBe(2);
    expect([...database.claims.values()].map((claim) => claim.crossingPrice)).toEqual([0.6, 0.6]);
    expect([...database.claims.values()].every((claim) => claim.completed)).toBe(true);
    gate.resolve();
    await baseline;
    expect(database.alerts.every((item) => item.status === "triggered")).toBe(true);
  });

  it("measures time to the first qualified baseline across refreshes without firing retroactively", async () => {
    let clock = 20_000;
    const { evaluator, sendMessage } = setup(new FakeSupabase([alert()]), {
      now: () => clock, requireFreshBaseline: true,
    });
    await evaluator.refresh();
    clock += 30_000;
    await evaluator.refresh();
    clock += 500;
    await evaluator.onPrice("#10", 0.6);
    expect(console.info).toHaveBeenCalledWith("alert_loaded", { marketId: "1", syncSource: "poll", createdToLoadMs: 20_000 });
    expect(console.info).toHaveBeenCalledWith("alert_baseline_observed", {
      marketId: "1", loadToBaselineMs: 30_500, alreadyAtThreshold: true,
    });
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("separates quote age, claim time and Telegram acceptance from database completion", async () => {
    let clock = 100_000;
    const database = new FakeSupabase([alert()]);
    const rpc = database.rpc.bind(database);
    vi.spyOn(database, "rpc").mockImplementation(async (name, params) => {
      clock += name.startsWith("claim_") ? 120 : 900;
      return rpc(name, params);
    });
    const { evaluator } = setup(database, {
      now: () => clock,
      sendMessage: async () => { clock += 260; return { message_id: 1 }; },
    });
    await evaluator.refresh();
    await evaluator.onPrice("#10", 0.6, { quoteObservedAt: clock - 45, quoteReceivedAt: clock - 3 });
    expect(console.info).toHaveBeenCalledWith("alert_telegram_accepted", {
      marketId: "1", sequence: 1, quoteAgeMs: 45, receiptToDetectionMs: 3, claimMs: 120,
      preSendMs: 0, outcomeLink: false, movementWindows: [], telegramMs: 260, detectionToAcceptanceMs: 380,
    });
    expect(console.info).toHaveBeenCalledWith("alert_triggered", { sequence: 1, marketId: "1", completionMs: 900 });
  });

  it("ignores legacy alerts and observations for a different recurring-market identity", async () => {
    const database = new FakeSupabase([
      alert({ id: "legacy", market_identity_key: null, yes_coin: null, no_coin: null }),
      alert({ id: "replacement", market_identity_key: `hip4:1:${"b".repeat(64)}` }),
    ]);
    const { evaluator, sendMessage } = setup(database);
    expect(await evaluator.refresh()).toEqual(new Set(["#10"]));

    await evaluator.onPrice("#10", 0.6, { marketIdentityKey: `hip4:1:${"a".repeat(64)}` });

    expect(database.claimCalls).toBe(0);
    expect(database.baselineUpdateCalls).toBe(0);
    expect(sendMessage).not.toHaveBeenCalled();
    expect(database.alerts.every((candidate) => candidate.status === "active")).toBe(true);
  });

  it("produces zero delivery side effects while suspended", async () => {
    const database = new FakeSupabase([alert()]);
    const onDeliveryAttempt = vi.fn();
    const { evaluator, sendMessage } = setup(database, {
      delivery: { mode: "suspended" },
      onDeliveryAttempt,
    });
    await evaluator.refresh();

    await evaluator.onPrice("#10", 0.6);

    expect(database.claimCalls).toBe(0);
    expect(database.completeCalls).toBe(0);
    expect(database.baselineUpdateCalls).toBe(0);
    expect(database.alerts[0].status).toBe("active");
    expect(database.alerts[0].last_observed_price).toBe(0.4);
    expect(sendMessage).not.toHaveBeenCalled();
    expect(onDeliveryAttempt).not.toHaveBeenCalled();
  });

  it("allows only one Telegram delivery for concurrent crossing events", async () => {
    const database = new FakeSupabase([alert()]);
    const { evaluator, sendMessage } = setup(database);
    await evaluator.refresh();

    await Promise.all([
      evaluator.onPrice("#10", 0.6),
      evaluator.onPrice("#10", 0.61),
      evaluator.onPrice("#10", 0.62),
    ]);

    expect(database.claimCalls).toBe(1);
    expect(database.claims.size).toBe(1);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledWith("123456", expect.any(String), {
      parse_mode: "HTML", link_preview_options: { is_disabled: true },
      reply_markup: {
        inline_keyboard: [[{
          text: "View on oddsUp",
          url: "https://oddsup.xyz/markets/1",
        }]],
      },
    });
    expect(database.completeCalls).toBe(1);
    expect(database.alerts[0].status).toBe("triggered");
  });

  it("retries idempotent completion without sending Telegram again", async () => {
    const database = new FakeSupabase([alert()]);
    database.completionFailuresRemaining = 2;
    const { evaluator, sendMessage } = setup(database);
    await evaluator.refresh();

    await evaluator.onPrice("#10", 0.6);

    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(database.completeCalls).toBe(3);
    expect(database.alerts[0].status).toBe("triggered");
    expect(database.claims.get("alert-1")?.completed).toBe(true);
  });

  it("reuses the same claim after an ambiguous claim response timeout", async () => {
    const database = new FakeSupabase([alert()]);
    database.claimResponseTimeoutsRemaining = 1;
    const { evaluator, sendMessage } = setup(database);
    await evaluator.refresh();

    await evaluator.onPrice("#10", 0.6);

    expect(database.claimCalls).toBe(2);
    expect(database.claims.size).toBe(1);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(database.alerts[0].status).toBe("triggered");
  });

  it("never redelivers after Telegram succeeds when every completion attempt times out", async () => {
    const database = new FakeSupabase([alert()]);
    database.completionFailuresRemaining = 10;
    const { evaluator, sendMessage } = setup(database, { maxAttempts: 3 });
    await evaluator.refresh();

    await evaluator.onPrice("#10", 0.6);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(database.completeCalls).toBe(3);
    expect(database.alerts[0].status).toBe("active");

    expect(await evaluator.refresh()).toHaveLength(0);
    await evaluator.onPrice("#10", 0.7);
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it("does not acquire a new claim after shutdown begins", async () => {
    const database = new FakeSupabase([alert()]);
    const { evaluator, sendMessage } = setup(database);
    await evaluator.refresh();

    evaluator.beginShutdown();
    await evaluator.onPrice("#10", 0.6);

    expect(database.claimCalls).toBe(0);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("finishes a delivery whose claim committed before shutdown", async () => {
    const gate = deferred();
    const database = new FakeSupabase([alert()]);
    database.claimResponseGate = gate.promise;
    const { evaluator, sendMessage } = setup(database);
    await evaluator.refresh();

    const delivery = evaluator.onPrice("#10", 0.6);
    await vi.waitFor(() => expect(database.claims.size).toBe(1));
    evaluator.beginShutdown();
    const draining = evaluator.drain();
    gate.resolve();
    await Promise.all([delivery, draining]);

    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(database.completeCalls).toBe(1);
    expect(database.alerts[0].status).toBe("triggered");
  });

  it("waits for an in-progress Telegram send and database completion", async () => {
    const telegram = deferred<unknown>();
    const database = new FakeSupabase([alert()]);
    const { evaluator, sendMessage } = setup(database, {
      sendMessage: () => telegram.promise,
    });
    await evaluator.refresh();

    const delivery = evaluator.onPrice("#10", 0.6);
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    evaluator.beginShutdown();
    const draining = evaluator.drain();
    telegram.resolve({ message_id: 1 });
    await Promise.all([delivery, draining]);

    expect(database.completeCalls).toBe(1);
    expect(database.alerts[0].status).toBe("triggered");
  });

  it("waits when Telegram succeeded but database completion is pending", async () => {
    const completion = deferred();
    const database = new FakeSupabase([alert()]);
    database.completionGate = completion.promise;
    const { evaluator, sendMessage } = setup(database);
    await evaluator.refresh();

    const delivery = evaluator.onPrice("#10", 0.6);
    await vi.waitFor(() => expect(database.completeCalls).toBe(1));
    evaluator.beginShutdown();
    const draining = evaluator.drain();
    completion.resolve();
    await Promise.all([delivery, draining]);

    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(database.alerts[0].status).toBe("triggered");
  });

  it("keeps an unresolved claim suppressed after worker restart", async () => {
    const database = new FakeSupabase([alert()]);
    database.claims.set("alert-1", {
      claimId: "prior-worker-claim",
      armGeneration: 1,
      chatId: "123456",
      crossingPrice: 0.6,
      completed: false,
    });
    const { evaluator, sendMessage } = setup(database);

    expect(await evaluator.refresh()).toHaveLength(0);
    await evaluator.onPrice("#10", 0.7);

    expect(database.claimCalls).toBe(0);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("does not act on a concurrent re-arm after shutdown starts", async () => {
    const database = new FakeSupabase([alert()]);
    const { evaluator, sendMessage } = setup(database);
    await evaluator.refresh();

    database.rearmAlert();
    evaluator.beginShutdown();
    await evaluator.onPrice("#10", 0.6);

    expect(database.claimCalls).toBe(0);
    expect(database.alerts[0].last_observed_price).toBeNull();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("labels an unknown Telegram outcome and never retries automatically", async () => {
    const database = new FakeSupabase([alert()]);
    const { evaluator, sendMessage } = setup(database, {
      sendMessage: async () => { throw new Error("socket closed"); },
    });
    await evaluator.refresh();

    await evaluator.onPrice("#10", 0.6);

    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(database.completeCalls).toBe(0);
    expect(console.error).toHaveBeenCalledWith(
      "alert_delivery_uncertain",
      expect.objectContaining({
        deliveryState: "telegram_outcome_unknown",
        automaticRetry: false,
      }),
    );
  });

  it("labels completion failure after Telegram success without redelivery", async () => {
    const database = new FakeSupabase([alert()]);
    database.completionFailuresRemaining = 10;
    const { evaluator, sendMessage } = setup(database, { maxAttempts: 2 });
    await evaluator.refresh();

    await evaluator.onPrice("#10", 0.6);

    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(console.error).toHaveBeenCalledWith(
      "alert_delivery_uncertain",
      expect.objectContaining({
        deliveryState: "telegram_sent_completion_unknown",
        automaticRetry: false,
      }),
    );
  });
});

describe("AlertEvaluator baseline persistence", () => {
  it.each([
    ["YES", "above", "#10", 0.4, 0.6],
    ["NO", "above", "#11", 0.4, 0.6],
    ["YES", "below", "#10", 0.6, 0.4],
    ["NO", "below", "#11", 0.6, 0.4],
  ] as const)("requires a fresh baseline and a genuine recross after re-arming %s %s", async (outcome, operator, coin, before, after) => {
    const database = new FakeSupabase([alert({ outcome, operator })]);
    const first = setup(database, { requireFreshBaseline: true });
    await first.evaluator.refresh(undefined, "realtime");
    await first.evaluator.onPrice(coin, before);
    await first.evaluator.onPrice(coin, after);
    expect(first.sendMessage).toHaveBeenCalledTimes(1);

    database.rearmAlert();
    database.alerts[0].updated_at = new Date(100).toISOString();
    const replacement = setup(database, { requireFreshBaseline: true });
    await replacement.evaluator.refresh(undefined, "poll");
    await replacement.evaluator.onPrice(coin, before, { quoteObservedAt: 99 });
    expect(database.alerts[0].last_observed_price).toBeNull();
    await replacement.evaluator.onPrice(coin, after, { quoteObservedAt: 100 });
    await replacement.evaluator.onPrice(coin, after, { quoteObservedAt: 101 });
    expect(replacement.sendMessage).not.toHaveBeenCalled();

    await replacement.evaluator.onPrice(coin, before, { quoteObservedAt: 102 });
    await replacement.evaluator.onPrice(coin, after, { quoteObservedAt: 103 });
    await replacement.evaluator.onPrice(coin, after, { quoteObservedAt: 104 });
    expect(replacement.sendMessage).toHaveBeenCalledTimes(1);
    expect(database.alerts[0]).toMatchObject({ arm_generation: 2, status: "triggered" });
    expect(database.claims.size).toBe(1);
  });
  it("seeds a new baseline without delivery after a qualified-price continuity gap", async () => {
    const database = new FakeSupabase([alert({ last_observed_price: 0.4 })]);
    const { evaluator, sendMessage } = setup(database);
    await evaluator.refresh();

    await evaluator.onPrice("#10", 0.6, { allowCrossing: false });

    expect(database.claimCalls).toBe(0);
    expect(sendMessage).not.toHaveBeenCalled();
    expect(database.alerts[0].last_observed_price).toBe(0.6);
    await evaluator.onPrice("#10", 0.4);
    await evaluator.onPrice("#10", 0.6);
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it("seeds a fresh baseline before evaluating after resumption", async () => {
    const database = new FakeSupabase([alert({ last_observed_price: 0.4 })]);
    const { evaluator, sendMessage } = setup(database, { requireFreshBaseline: true });
    await evaluator.refresh();

    await evaluator.onPrice("#10", 0.6);

    expect(database.claimCalls).toBe(0);
    expect(sendMessage).not.toHaveBeenCalled();
    expect(database.alerts[0].last_observed_price).toBe(0.6);

    await evaluator.onPrice("#10", 0.4);
    await evaluator.onPrice("#10", 0.6);
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it("resets its in-memory baseline when disable and re-enable happen between syncs", async () => {
    const database = new FakeSupabase([alert()]);
    const { evaluator, sendMessage } = setup(database);
    await evaluator.refresh();

    database.alerts[0].status = "disabled";
    database.rearmAlert();
    await evaluator.refresh();
    await evaluator.onPrice("#10", 0.6);

    expect(sendMessage).not.toHaveBeenCalled();
    expect(database.claimCalls).toBe(0);
    expect(database.alerts[0].last_observed_price).toBe(0.6);

    await evaluator.onPrice("#10", 0.4);
    await evaluator.onPrice("#10", 0.6);
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it("rejects stale-generation claims before the next worker synchronization", async () => {
    const database = new FakeSupabase([alert()]);
    const { evaluator, sendMessage } = setup(database);
    await evaluator.refresh();

    database.rearmAlert();
    await evaluator.onPrice("#10", 0.6);

    expect(database.claimCalls).toBe(1);
    expect(database.claims.size).toBe(0);
    expect(database.alerts[0].last_observed_price).toBeNull();
    expect(sendMessage).not.toHaveBeenCalled();

    await evaluator.refresh();
    await evaluator.onPrice("#10", 0.6);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("does not let a concurrent stale baseline write overwrite a newly armed generation", async () => {
    const database = new FakeSupabase([alert({ threshold: 0.7 })]);
    database.telegramChatId = null;
    const { evaluator } = setup(database);
    await evaluator.refresh();
    database.beforeAlertUpdate = () => database.rearmAlert();

    await evaluator.onPrice("#10", 0.8);

    expect(database.alerts[0].arm_generation).toBe(2);
    expect(database.alerts[0].last_observed_price).toBeNull();
  });

  it("writes on threshold-side changes and periodic checkpoints, not every price tick", async () => {
    let now = 0;
    const database = new FakeSupabase([alert({ threshold: 0.7 })]);
    database.telegramChatId = null;
    const { evaluator } = setup(database, { now: () => now });
    await evaluator.refresh();

    await evaluator.onPrice("#10", 0.41);
    await evaluator.onPrice("#10", 0.42);
    await evaluator.onPrice("#10", 0.43);
    expect(database.baselineUpdateCalls).toBe(0);

    await evaluator.onPrice("#10", 0.8);
    await evaluator.onPrice("#10", 0.81);
    expect(database.baselineUpdateCalls).toBe(1);

    now = 5 * 60_000;
    await evaluator.onPrice("#10", 0.82);
    expect(database.baselineUpdateCalls).toBe(2);
  });

  it("persists the armed side for a below alert so a restart still detects the crossing", async () => {
    const database = new FakeSupabase([alert({ operator: "below", threshold: 0.5, last_observed_price: 0.5 })]);
    database.telegramChatId = null;
    const firstWorker = setup(database).evaluator;
    await firstWorker.refresh();

    await firstWorker.onPrice("#10", 0.6);
    expect(database.baselineUpdateCalls).toBe(1);
    expect(database.alerts[0].last_observed_price).toBe(0.6);

    database.telegramChatId = "123456";
    const { evaluator: restartedWorker, sendMessage } = setup(database);
    await restartedWorker.refresh();
    await restartedWorker.onPrice("#10", 0.5);

    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(database.alerts[0].status).toBe("triggered");
  });
});
