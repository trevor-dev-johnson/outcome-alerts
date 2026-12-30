import type { AlertContextCache } from "./alert-context";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Bot } from "grammy";
import { didCrossThreshold } from "@/lib/alerts/evaluate";
import type { Alert, Market } from "@/lib/types";
import { defaultSupabaseRetryOptions, type RetryOptions, withRetry } from "./retry";
import { classifyTelegramSendFailure, sendAlert } from "./telegram";
import { privacySafeError } from "./logging";
import type { AlertDeliveryConfig } from "./config";
import type { AlertContinuityBreak } from "./price-pipeline";

const BASELINE_CHECKPOINT_MS = 5 * 60_000;
const BASELINE_RETRY_COOLDOWN_MS = 30_000;

export type AlertSyncSource = "startup" | "poll" | "realtime" | "reconnect";

interface AlertEvaluatorOptions {
  alertContext?: AlertContextCache;
  telegramRearmEnabled?: boolean;
  retry?: Partial<RetryOptions>;
  baselineCheckpointMs?: number;
  baselineRetryCooldownMs?: number;
  now?: () => number;
  createClaimId?: () => string;
  delivery?: AlertDeliveryConfig;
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
  private awaitingBaselineSince = new Map<string, number>();
  private persistedBaselines = new Map<string, number | null>();
  private lastCheckpoint = new Map<string, number>();
  private nextBaselineAttempt = new Map<string, number>();
  private inFlight = new Set<Promise<void>>();
  private readonly claiming = new Set<string>();
  private readonly checkpointing = new Set<string>();
  private deliverySequence = 0;
  private shuttingDown = false;
  private readonly alertContext?: AlertContextCache;
  private readonly telegramRearmEnabled: boolean;
  private readonly retry: RetryOptions;
  private readonly baselineCheckpointMs: number;
  private readonly baselineRetryCooldownMs: number;
  private readonly now: () => number;
  private readonly createClaimId: () => string;
  private readonly delivery: AlertDeliveryConfig;
  private readonly requireFreshBaseline: boolean;
  private readonly onDeliveryAttempt: () => void;
  private readonly marketIdentityForCoin: (coin: string) => string | null;
  private readonly workerLeaseHolderId: string | null;

  constructor(
    private readonly supabase: SupabaseClient,
    private readonly bot: Bot,
    options: AlertEvaluatorOptions = {},
  ) {
    this.alertContext = options.alertContext;
    this.telegramRearmEnabled = options.telegramRearmEnabled === true && options.delivery?.mode === "active";
    this.retry = { ...defaultSupabaseRetryOptions, ...options.retry };
    this.baselineCheckpointMs = options.baselineCheckpointMs ?? BASELINE_CHECKPOINT_MS;
    this.baselineRetryCooldownMs = options.baselineRetryCooldownMs ?? BASELINE_RETRY_COOLDOWN_MS;
    this.now = options.now ?? Date.now;
    this.createClaimId = options.createClaimId ?? randomUUID;
    this.delivery = options.delivery ? { ...options.delivery } : { mode: "suspended" };
    this.requireFreshBaseline = this.delivery.mode === "canary" || options.requireFreshBaseline === true;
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

  private canEvaluate(alert: Alert) {
    if (this.delivery.mode === "active") return true;
    // Re-arming clears the old claim. The canary is limited to one initial arm
    // even if the selected alert is edited, re-armed, or the worker restarts.
    return this.delivery.mode === "canary"
      && alert.user_id === this.delivery.userId && alert.id === this.delivery.alertId
      && alert.arm_generation === 1 && Boolean(alert.market_identity_key);
  }

  private async canaryTargetIsCurrent(alert: Alert) {
    if (this.delivery.mode !== "canary") return true;
    if (!this.canEvaluate(alert) || this.shuttingDown) return false;
    const { userId, alertId } = this.delivery;
    const matches = await this.request("alert_canary_target_check", () =>
      this.supabase.from("alerts").select("id,user_id,status,arm_generation,market_identity_key")
        .eq("id", alertId).eq("user_id", userId).eq("status", "active")
        .eq("arm_generation", alert.arm_generation).eq("market_identity_key", alert.market_identity_key),
    );
    const row = matches?.[0];
    return !this.shuttingDown && matches?.length === 1
      && row?.id === alertId && row.user_id === userId && row.status === "active"
      && row.arm_generation === alert.arm_generation && row.market_identity_key === alert.market_identity_key;
  }

  async refresh(onNewArm?: (alert: Alert) => void, syncSource: AlertSyncSource = "poll") {
    if (this.delivery.mode === "suspended") return new Set<string>();
    const data = await this.request("alerts_refresh", () => {
      const query = this.supabase.from("alerts").select("*").eq("status", "active");
      return this.delivery.mode === "canary"
        ? query.eq("user_id", this.delivery.userId).eq("id", this.delivery.alertId).eq("arm_generation", 1)
        : query;
    });
    const alerts = ((data ?? []) as Alert[]).filter((alert) => this.canEvaluate(alert));
    const alertIds = alerts.map((alert) => alert.id);
    const claimedIds = new Set<string>();

    if (alertIds.length > 0) {
      const claims = await this.request("delivery_claims_refresh", () =>
        this.supabase.from("alert_delivery_claims").select("alert_id").in("alert_id", alertIds),
      );
      for (const claim of claims ?? []) claimedIds.add(String(claim.alert_id));
    }

    const next = new Map<string, Alert>();
    const newArms: Alert[] = [];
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
        if (this.requireFreshBaseline || alert.last_observed_price == null) {
          const loadedAt = this.now();
          this.awaitingBaselineSince.set(alert.id, loadedAt);
          if (alert.market_identity_key) newArms.push(alert);
          // updated_at may also reflect a checkpoint. Only report creation
          // lag for the initial arm, never infer re-arm time from it.
          const createdAt = Date.parse(alert.created_at);
          const updatedAt = Date.parse(alert.updated_at);
          console.info("alert_loaded", {
            marketId: alert.market_id,
            syncSource,
            createdToLoadMs: alert.arm_generation === 1 && Number.isFinite(createdAt) ? loadedAt - createdAt : null,
            ...(alert.arm_generation > 1 && alert.last_observed_price == null && Number.isFinite(updatedAt)
              ? { armedToLoadMs: loadedAt - updatedAt } : {}),
          });
        } else {
          this.awaitingBaselineSince.delete(alert.id);
        }
        this.lastCheckpoint.set(alert.id, alert.last_observed_price == null ? 0 : this.now());
        this.nextBaselineAttempt.delete(alert.id);
      }
    }

    for (const id of this.awaitingBaselineSince.keys()) if (!next.has(id)) this.awaitingBaselineSince.delete(id);
    this.alerts = next;
    this.persistedBaselines = nextPersistedBaselines;
    for (const id of this.lastCheckpoint.keys()) if (!next.has(id)) this.lastCheckpoint.delete(id);
    for (const id of this.nextBaselineAttempt.keys()) if (!next.has(id)) this.nextBaselineAttempt.delete(id);
    for (const arm of newArms) onNewArm?.(arm);
    return new Set([...next.values()].filter((alert) => alert.market_identity_key)
      .map(coinFor).filter((coin): coin is string => Boolean(coin)));
  }

  activeMarketIdentities() {
    return new Set([...this.alerts.values()].flatMap(alert => alert.market_identity_key ? [alert.market_identity_key] : []));
  }

  seedActivationBaseline(arm: Alert, price: number) {
    const active = this.alerts.get(arm.id);
    if (active?.arm_generation !== arm.arm_generation || active.last_observed_price != null
      || active.market_identity_key !== arm.market_identity_key) return;
    const operation = this.evaluateOne(active, price, "new-qualified-segment");
    this.inFlight.add(operation);
    void operation.finally(() => this.inFlight.delete(operation));
  }

  async onPrice(coin: string, currentPrice: number, options: {
    market?: Market;
    quoteObservedAt?: number;
    quoteReceivedAt?: number;
    allowCrossing?: boolean;
    alertContinuityBreak?: AlertContinuityBreak | null;
    marketIdentityKey?: string;
  } = {}) {
    if (this.shuttingDown || this.delivery.mode === "suspended") return;
    const marketIdentityKey = options.marketIdentityKey ?? this.marketIdentityForCoin(coin);
    if (!marketIdentityKey) return;
    const matching = [...this.alerts.values()].filter((alert) =>
      this.canEvaluate(alert) && alert.market_identity_key === marketIdentityKey && coinFor(alert) === coin);
    const operation = Promise.allSettled(
      matching.map((alert) => this.evaluateOne(alert, currentPrice,
        options.alertContinuityBreak ?? (options.allowCrossing === false ? "continuity-break" : null),
        options.quoteObservedAt, options.quoteReceivedAt, options.market)),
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

  private async evaluateOne(
    alert: Alert,
    currentPrice: number,
    continuityBreak: AlertContinuityBreak | "continuity-break" | null,
    quoteObservedAt?: number,
    quoteReceivedAt?: number,
    market?: Market,
  ) {
    if (this.shuttingDown || !this.canEvaluate(alert)) return;
    const arm = `${alert.id}:${alert.arm_generation}`;
    if (this.claiming.has(arm)) return;
    const previousPrice = alert.last_observed_price;
    const loadedAt = this.awaitingBaselineSince.get(alert.id);
    if (previousPrice == null && loadedAt != null) {
      const armedAt = Date.parse(alert.arm_generation === 1 ? alert.created_at : alert.updated_at);
      if (quoteObservedAt != null && Number.isFinite(armedAt) && quoteObservedAt < armedAt) return;
      this.awaitingBaselineSince.delete(alert.id);
      console.info("alert_baseline_observed", {
        marketId: alert.market_id,
        loadToBaselineMs: this.now() - loadedAt,
        alreadyAtThreshold: isAtOrPastThreshold(alert, currentPrice),
      });
    }
    const crossed = didCrossThreshold({ operator: alert.operator, previousPrice, currentPrice, threshold: alert.threshold });

    if (continuityBreak && crossed) {
      console.info("alert_crossing_rejected", { marketId: alert.market_id, reason: continuityBreak });
    } else if (previousPrice == null && isAtOrPastThreshold(alert, currentPrice)) {
      console.info("alert_crossing_rejected", { marketId: alert.market_id, reason: continuityBreak ?? "fresh-baseline-required" });
    }

    if (crossed && !continuityBreak) {
      this.claiming.add(arm);
      const sequence = ++this.deliverySequence;
      const detectedAt = this.now();
      const quoteAgeMs = quoteObservedAt != null && Number.isFinite(quoteObservedAt)
        ? detectedAt - quoteObservedAt : null;
      const receiptToDetectionMs = quoteReceivedAt == null ? null : detectedAt - quoteReceivedAt;
      const claimId = this.createClaimId();
      let phase: "claim" | "telegram" | "completion" = "claim";
      try {
        let canaryTargetChanged = false;
        const chatId = await this.request("alert_delivery_claim", async () => {
          if (this.delivery.mode === "canary" && !await this.canaryTargetIsCurrent(alert)) {
            canaryTargetChanged = true;
            return { data: null, error: null };
          }
          return this.supabase.rpc("claim_alert_delivery_with_worker_lease", {
            p_alert_id: alert.id,
            p_arm_generation: alert.arm_generation,
            p_claim_id: claimId,
            p_current_price: currentPrice,
            p_market_identity_key: alert.market_identity_key,
            p_holder_id: this.workerLeaseHolderId,
          });
        });

        if (chatId != null) {
          this.removeCurrentArm(alert);
          const claimedAt = this.now();
          console.info("alert_delivery_claimed", { sequence, marketId: alert.market_id, quoteAgeMs, claimMs: claimedAt - detectedAt });
          if (this.delivery.mode === "canary") {
            try {
              if (!await this.canaryTargetIsCurrent(alert)) {
                console.warn("alert_canary_send_blocked", { marketId: alert.market_id, reason: "canary-target-no-longer-eligible" });
                return;
              }
            } catch (error) {
              // Retain the claim and never retry Telegram if authorization
              // cannot be re-established after the claim.
              console.warn("alert_canary_send_blocked", {
                marketId: alert.market_id, reason: "canary-target-check-failed", error: privacySafeError(error),
              });
              return;
            }
          }
          let context;
          try {
            if (market) context = this.alertContext?.lookup(alert, market, currentPrice, detectedAt);
          } catch { console.warn("alert_context_unavailable"); }
          phase = "telegram";
          this.onDeliveryAttempt();
          const sendingAt = this.now();
          const telegramMessage = await sendAlert(this.bot, String(chatId), alert, currentPrice, context,
            this.telegramRearmEnabled ? claimId : undefined);
          phase = "completion";
          const acceptedAt = this.now();
          // Telegram API success is observable. Device delivery is not.
          console.info("alert_telegram_accepted", {
            marketId: alert.market_id,
            sequence,
            quoteAgeMs,
            receiptToDetectionMs,
            claimMs: claimedAt - detectedAt,
            preSendMs: sendingAt - claimedAt,
            outcomeLink: Boolean(context?.url),
            movementWindows: Object.keys(context?.moves ?? {}),
            telegramMs: acceptedAt - sendingAt,
            detectionToAcceptanceMs: acceptedAt - detectedAt,
          });
          const completion = {
            p_alert_id: alert.id, p_arm_generation: alert.arm_generation,
            p_claim_id: claimId, p_holder_id: this.workerLeaseHolderId,
          };
          const messageId = telegramMessage?.message_id;
          const completed = await this.request("alert_delivery_complete", () =>
            this.telegramRearmEnabled && Number.isSafeInteger(messageId) && messageId > 0
              ? this.supabase.rpc("complete_telegram_alert_with_worker_lease", { ...completion, p_message_id: messageId })
              : this.supabase.rpc("complete_alert_delivery_with_worker_lease", completion),
          );
          if (!completed) throw new Error("The delivery claim could not be completed.");
          console.info("alert_triggered", { sequence, marketId: alert.market_id, completionMs: this.now() - acceptedAt });
          return;
        }
        console.info("alert_crossing_rejected", {
          marketId: alert.market_id,
          reason: canaryTargetChanged ? "canary-target-no-longer-eligible" : "claim-not-granted",
        });
      } catch (error) {
        this.removeCurrentArm(alert);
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
            sequence,
            marketId: alert.market_id,
            quoteAgeMs,
            elapsedMs: this.now() - detectedAt,
            telegramAttempted: phase !== "claim",
            automaticRetry: false,
            error: privacySafeError(error),
          },
        );
        return;
      } finally {
        this.claiming.delete(arm);
      }
    }

    const currentAlert = this.alerts.get(alert.id);
    if (currentAlert?.arm_generation !== alert.arm_generation) return;
    currentAlert.last_observed_price = currentPrice;
    if (this.checkpointing.has(arm)) return;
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

    this.checkpointing.add(arm);
    try {
      if (this.delivery.mode === "canary" && !await this.canaryTargetIsCurrent(alert)) return;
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
      if (this.alerts.get(alert.id)?.arm_generation !== alert.arm_generation) return;
      this.persistedBaselines.set(alert.id, currentPrice);
      this.lastCheckpoint.set(alert.id, now);
      this.nextBaselineAttempt.delete(alert.id);
    } catch (error) {
      if (this.alerts.get(alert.id)?.arm_generation === alert.arm_generation) {
        this.nextBaselineAttempt.set(alert.id, now + this.baselineRetryCooldownMs);
      }
      console.error("alert_baseline_update_failed", { error: privacySafeError(error) });
    } finally {
      this.checkpointing.delete(arm);
    }
  }

  private removeCurrentArm(alert: Alert) {
    if (this.alerts.get(alert.id)?.arm_generation === alert.arm_generation) this.alerts.delete(alert.id);
  }
}
