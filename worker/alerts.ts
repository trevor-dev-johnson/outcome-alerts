import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Bot } from "grammy";
import { didCrossThreshold } from "@/lib/alerts/evaluate";
import type { Alert } from "@/lib/types";
import { defaultSupabaseRetryOptions, type RetryOptions, withRetry } from "./retry";
import { classifyTelegramSendFailure, sendAlert } from "./telegram";
import { privacySafeError } from "./logging";

const BASELINE_CHECKPOINT_MS = 5 * 60_000;
const BASELINE_RETRY_COOLDOWN_MS = 30_000;

interface AlertEvaluatorOptions {
  retry?: Partial<RetryOptions>;
  baselineCheckpointMs?: number;
  baselineRetryCooldownMs?: number;
  now?: () => number;
  createClaimId?: () => string;
  deliveryEnabled?: () => boolean;
  requireFreshBaseline?: boolean;
  onDeliveryAttempt?: () => void;
  marketIdentityForCoin?: (coin: string) => string | null;
  workerLeaseHolderId?: string;
}
function coinFor(alert: Alert) {
  return alert.outcome === "YES" ? alert.yes_coin : alert.no_coin;
}

function isAtOrPastThreshold(alert: Alert, price: number) {
  return alert.operator === "above" ? price >= alert.threshold : price <= alert.threshold;
}

export class AlertEvaluator {
  private alerts = new Map<string, Alert>();
  private persistedBaselines = new Map<string, number | null>();
  private lastCheckpoint = new Map<string, number>();
  private nextBaselineAttempt = new Map<string, number>();
  private inFlight = new Set<Promise<void>>();
  private shuttingDown = false;
  private readonly retry: RetryOptions;
  private readonly baselineCheckpointMs: number;
  private readonly baselineRetryCooldownMs: number;
  private readonly now: () => number;
  private readonly createClaimId: () => string;
  private readonly deliveryEnabled: () => boolean;
  private readonly requireFreshBaseline: boolean;
  private readonly onDeliveryAttempt: () => void;
  private readonly marketIdentityForCoin: (coin: string) => string | null;
  private readonly workerLeaseHolderId: string | null;

  constructor(
    private readonly supabase: SupabaseClient,
    private readonly bot: Bot,
    options: AlertEvaluatorOptions = {},
  ) {
    this.retry = { ...defaultSupabaseRetryOptions, ...options.retry };
    this.baselineCheckpointMs = options.baselineCheckpointMs ?? BASELINE_CHECKPOINT_MS;
    this.baselineRetryCooldownMs = options.baselineRetryCooldownMs ?? BASELINE_RETRY_COOLDOWN_MS;
    this.now = options.now ?? Date.now;
    this.createClaimId = options.createClaimId ?? randomUUID;
    this.deliveryEnabled = options.deliveryEnabled ?? (() => true);
    this.requireFreshBaseline = options.requireFreshBaseline ?? false;
    this.onDeliveryAttempt = options.onDeliveryAttempt ?? (() => undefined);
    this.marketIdentityForCoin = options.marketIdentityForCoin ?? (() => null);
    this.workerLeaseHolderId = options.workerLeaseHolderId ?? null;
  }

  private async request<T>(name: string, operation: () => PromiseLike<{ data: T; error: unknown }>) {
    return withRetry(async () => {
      const { data, error } = await operation();
      if (error) throw error;
      return data;
    }, {
      ...this.retry,
      onRetry: (error, attempt, delayMs) => {
        this.retry.onRetry?.(error, attempt, delayMs);
        console.warn("supabase_retry", { operation: name, attempt, delayMs });
      },
    });
  }

  async refresh() {
    const data = await this.request("alerts_refresh", () =>
      this.supabase.from("alerts").select("*").eq("status", "active"),
    );
    const alerts = (data ?? []) as Alert[];
    const alertIds = alerts.map((alert) => alert.id);
    const claimedIds = new Set<string>();

    if (alertIds.length > 0) {
      const claims = await this.request("delivery_claims_refresh", () =>
        this.supabase.from("alert_delivery_claims").select("alert_id").in("alert_id", alertIds),
      );
      for (const claim of claims ?? []) claimedIds.add(String(claim.alert_id));
    }

    const next = new Map<string, Alert>();
    const nextPersistedBaselines = new Map<string, number | null>();
    for (const alert of alerts) {
      if (claimedIds.has(alert.id)) continue;
      const existing = this.alerts.get(alert.id);
      const sameGeneration = existing?.arm_generation === alert.arm_generation;
      next.set(alert.id, {
        ...alert,
        last_observed_price: sameGeneration
          ? existing.last_observed_price
          : this.requireFreshBaseline
            ? null
            : alert.last_observed_price,
      });
      nextPersistedBaselines.set(alert.id, alert.last_observed_price);
      if (!sameGeneration) {
        this.lastCheckpoint.set(alert.id, alert.last_observed_price == null ? 0 : this.now());
        this.nextBaselineAttempt.delete(alert.id);
      }
    }

    this.alerts = next;
    this.persistedBaselines = nextPersistedBaselines;
    for (const id of this.lastCheckpoint.keys()) if (!next.has(id)) this.lastCheckpoint.delete(id);
    for (const id of this.nextBaselineAttempt.keys()) if (!next.has(id)) this.nextBaselineAttempt.delete(id);
    return new Set([...next.values()].filter((alert) => alert.market_identity_key)
      .map(coinFor).filter((coin): coin is string => Boolean(coin)));
  }

  async onPrice(coin: string, currentPrice: number, options: { allowCrossing?: boolean; marketIdentityKey?: string } = {}) {
    if (this.shuttingDown || !this.deliveryEnabled()) return;
    const marketIdentityKey = options.marketIdentityKey ?? this.marketIdentityForCoin(coin);
    if (!marketIdentityKey) return;
    const matching = [...this.alerts.values()].filter((alert) =>
      alert.market_identity_key === marketIdentityKey && coinFor(alert) === coin);
    if (options.allowCrossing === false) {
      for (const alert of matching) alert.last_observed_price = null;
    }
    const operation = Promise.allSettled(
      matching.map((alert) => this.evaluateOne(alert, currentPrice)),
    ).then(() => undefined);
    this.inFlight.add(operation);
    try { await operation; }
    finally { this.inFlight.delete(operation); }
  }

  beginShutdown() {
    this.shuttingDown = true;
  }

  async drain() {
    await Promise.allSettled([...this.inFlight]);
  }

  private async evaluateOne(alert: Alert, currentPrice: number) {
    if (this.shuttingDown || !this.deliveryEnabled()) return;
    const previousPrice = alert.last_observed_price;
    const crossed = didCrossThreshold({ operator: alert.operator, previousPrice, currentPrice, threshold: alert.threshold });

    if (crossed) {
      const claimId = this.createClaimId();
      let phase: "claim" | "telegram" | "completion" = "claim";
      try {
        const chatId = await this.request("alert_delivery_claim", () =>
          this.supabase.rpc("claim_alert_delivery_with_worker_lease", {
            p_alert_id: alert.id,
            p_arm_generation: alert.arm_generation,
            p_claim_id: claimId,
            p_current_price: currentPrice,
            p_market_identity_key: alert.market_identity_key,
            p_holder_id: this.workerLeaseHolderId,
          }),
        );

        if (chatId != null) {
          this.alerts.delete(alert.id);
          console.info("alert_delivery_claimed");
          phase = "telegram";
          this.onDeliveryAttempt();
          await sendAlert(this.bot, String(chatId), alert, currentPrice);
          phase = "completion";
          const completed = await this.request("alert_delivery_complete", () =>
            this.supabase.rpc("complete_alert_delivery_with_worker_lease", {
              p_alert_id: alert.id,
              p_arm_generation: alert.arm_generation,
              p_claim_id: claimId,
              p_holder_id: this.workerLeaseHolderId,
            }),
          );
          if (!completed) throw new Error("The delivery claim could not be completed.");
          console.info("alert_triggered");
          return;
        }
      } catch (error) {
        this.alerts.delete(alert.id);
        const telegramFailure = phase === "telegram"
          ? classifyTelegramSendFailure(error)
          : null;
        const deliveryState = phase === "claim"
          ? "claim_outcome_unknown"
          : phase === "completion"
            ? "telegram_sent_completion_unknown"
            : telegramFailure === "rejected"
              ? "telegram_rejected"
              : "telegram_outcome_unknown";
        console.error(
          deliveryState === "telegram_rejected"
            ? "alert_delivery_failed"
            : "alert_delivery_uncertain",
          {
            deliveryState,
            telegramAttempted: phase !== "claim",
            automaticRetry: false,
            error: privacySafeError(error),
          },
        );
        return;
      }
    }

    alert.last_observed_price = currentPrice;
    const now = this.now();
    if (now < (this.nextBaselineAttempt.get(alert.id) ?? 0)) return;

    const persisted = this.persistedBaselines.get(alert.id) ?? null;
    const changedSide = persisted == null || isAtOrPastThreshold(alert, persisted) !== isAtOrPastThreshold(alert, currentPrice);
    const checkpointDue = now - (this.lastCheckpoint.get(alert.id) ?? 0) >= this.baselineCheckpointMs;
    if (!changedSide && !checkpointDue) return;

    if (!changedSide && persisted === currentPrice) {
      this.lastCheckpoint.set(alert.id, now);
      return;
    }

    try {
      const updated = await this.request("alert_baseline_update", () =>
        this.supabase.rpc("checkpoint_alert_baseline_with_worker_lease", {
          p_alert_id: alert.id,
          p_arm_generation: alert.arm_generation,
          p_market_identity_key: alert.market_identity_key,
          p_current_price: currentPrice,
          p_holder_id: this.workerLeaseHolderId,
        }),
      );
      if (!updated) throw new Error("The alert baseline could not be fenced.");
      this.persistedBaselines.set(alert.id, currentPrice);
      this.lastCheckpoint.set(alert.id, now);
      this.nextBaselineAttempt.delete(alert.id);
    } catch (error) {
      this.nextBaselineAttempt.set(alert.id, now + this.baselineRetryCooldownMs);
      console.error("alert_baseline_update_failed", { error: privacySafeError(error) });
    }
  }
}
