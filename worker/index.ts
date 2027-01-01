import { AlertContextCache } from "./alert-context";
import { createDailyAlertHistoryReader, DailyAlertHistory } from "./daily-alert-history";
import { createClient } from "@supabase/supabase-js";
import { requireServerEnv } from "@/lib/env";
import { subscribeToAlertSignals } from "./alert-signals";
import { AlertEvaluator } from "./alerts";
import { getAlertDeliveryConfig, getAlertSyncInterval, getRadarDeliveryConfig, getWorkerShutdownTimeout } from "./config";
import { getSourceCommit, WorkerHealthReporter } from "./health";
import { HyperliquidStream } from "./hyperliquid";
import { MarketHistoryRecorder, createSupabaseMarketHistoryStore } from "./history";
import { WorkerRuntime } from "./runtime";
import { createTelegramBot } from "./telegram";
import { isTelegramRearmReady } from "./telegram-rearm";
import type { Market } from "@/lib/types";
import { RadarEngine, createRadarStore } from "./radar";
import { checkWorkerSchemaCompatibility } from "./schema";
import { QualifiedMarketPipeline } from "./price-pipeline";
import { createSupabaseWorkerLease, WORKER_LEASE_HEARTBEAT_MS } from "./lease";
import { isMarketMetadataIntegrityError } from "@/lib/market-identity";
import { privacySafeError } from "./logging";

const QUALIFIED_SNAPSHOT_INTERVAL_MS = 30_000;

async function main() {
  const supabase = createClient(requireServerEnv("NEXT_PUBLIC_SUPABASE_URL"), requireServerEnv("SUPABASE_SERVICE_ROLE_KEY"), { auth:{ persistSession:false, autoRefreshToken:false } });
  const delivery = getAlertDeliveryConfig();
  const schemaCompatibility = await checkWorkerSchemaCompatibility(supabase);
  const deliveryMode = schemaCompatibility === "compatible" ? delivery.mode : "suspended";
  const health = new WorkerHealthReporter(getSourceCommit(), deliveryMode, schemaCompatibility);
  if (schemaCompatibility !== "compatible") throw new Error("worker_schema_incompatible");
  const lease = createSupabaseWorkerLease(supabase);
  const telegramRearmEnabled = deliveryMode === "active" && await isTelegramRearmReady(supabase);
  console.info("telegram_rearm_capability", { enabled: telegramRearmEnabled });
  const bot = createTelegramBot(requireServerEnv("TELEGRAM_BOT_TOKEN"), supabase, lease.holderId, telegramRearmEnabled);
  const prices = new QualifiedMarketPipeline();
  const dailyHistory = new DailyAlertHistory(createDailyAlertHistoryReader(supabase));
  const alertContext = new AlertContextCache(dailyHistory);
  const evaluator = new AlertEvaluator(supabase, bot, {
    delivery, alertContext, telegramRearmEnabled,
    requireFreshBaseline: true,
    onDeliveryAttempt: () => health.recordDeliveryAttempt(),
    workerLeaseHolderId: lease.holderId,
  });
  const radarConfig = getRadarDeliveryConfig();
  const radarOn = deliveryMode === "active" && radarConfig.enabled;
  let recordedMarkets: Market[] = [];
  const radar = radarOn ? new RadarEngine(createRadarStore(supabase, lease.holderId),
    (chat, text, signal) => bot.api.sendMessage(chat, text, { link_preview_options: { is_disabled: true } },
      signal as unknown as Parameters<typeof bot.api.sendMessage>[3]), true, Date.now, {},
    radarConfig.mode === "canary" ? { mode: "canary", userIds: radarConfig.userIds } : { mode: "global" }) : null;
  const loadQualifiedMarkets = async () => {
    try { await prices.refreshCatalog(); }
    catch (error) {
      if (isMarketMetadataIntegrityError(error)) health.recordIdentityConflict();
      throw error;
    }
    const markets = prices.snapshotMarkets();
    if (radar) recordedMarkets = markets.filter(market => market.priceQuality === "qualified");
    if (deliveryMode !== "suspended") {
      alertContext.refresh(markets);
      const watched = evaluator.activeMarketIdentities();
      void dailyHistory.warm(
        markets.flatMap(market => market.identityKey && watched.has(market.identityKey) ? [market.identityKey] : []),
        Date.now(),
      );
    }
    return markets;
  };
  const history = new MarketHistoryRecorder(
    createSupabaseMarketHistoryStore(supabase, lease.holderId,
      deliveryMode !== "suspended" ? rows => alertContext.record(rows) : undefined),
    loadQualifiedMarkets,
  );
  const stream = new HyperliquidStream(process.env.HYPERLIQUID_WS_URL ?? "wss://api.hyperliquid.xyz/ws", (quote) => {
    const receivedAt = Date.now();
    health.recordObservation();
    const update = prices.updateQuote(quote);
    if (!update) { health.recordRejectedObservation(); return; }
    health.recordQualifiedObservation();
    if (update.historyContinuityStarted) health.recordContinuityReset();
    const alertOptions = {
      alertContinuityBreak: update.alertContinuityBreak,
      marketIdentityKey: update.market.identityKey,
      market: update.market,
      quoteObservedAt: quote.observedAt,
      quoteReceivedAt: receivedAt,
    };
    // Evaluate every qualified update in receive order. The evaluator tracks
    // its own database and Telegram work for graceful shutdown.
    void evaluator.onPrice(update.market.yesCoin, update.price.yesProbability, alertOptions);
    void evaluator.onPrice(update.market.noCoin, update.price.noProbability, alertOptions);
  }, (status) => health.recordUpstreamAvailability(
    status === "connected" ? "available" : status === "stopped" ? "stopped" : "unavailable",
  ), (coverage) => {
    prices.setMonitoredCoins(coverage.acknowledgedCoins);
    health.recordSubscriptionCoverage({ ...coverage, ...prices.monitoringCoverage() });
  });
  health.observeCoverage(() => ({ recovery: stream.recoveryMetrics(), history: history.recordingMetrics() }));
  const runtime = new WorkerRuntime(evaluator, stream, history, bot, {
    alertSyncIntervalMs: getAlertSyncInterval(),
    historyIntervalMs: QUALIFIED_SNAPSHOT_INTERVAL_MS,
    shutdownTimeoutMs: getWorkerShutdownTimeout(),
    deliveryMode,
    historyEnabled: schemaCompatibility === "compatible",
    catalogCoins: () => {
      stream.setCoinPairs(prices.coinPairs());
      return prices.coins();
    },
    health,
    lease,
    leaseHeartbeatMs: WORKER_LEASE_HEARTBEAT_MS,
    onAlertArmed: (arm) => {
      const coin = arm.outcome === "YES" ? arm.yes_coin : arm.no_coin;
      if (!coin || !arm.market_identity_key) return;
      const armedAt = Date.parse(arm.arm_generation === 1 ? arm.created_at : arm.updated_at);
      const observation = prices.activationBaseline(coin, arm.market_identity_key, armedAt);
      if (!observation) return;
      if (observation.probability == null) stream.primeAlertBaseline(coin);
      else evaluator.seedActivationBaseline(arm, observation.probability);
    },
    subscribeToAlertChanges: (invalidate) => subscribeToAlertSignals(supabase, invalidate),
    radar: radar ? { run: () => radar.run(recordedMarkets), stop: () => radar.stop() } : undefined,
  });
  process.once("SIGINT", () => { void runtime.requestShutdown("SIGINT"); });
  process.once("SIGTERM", () => { void runtime.requestShutdown("SIGTERM"); });
  await runtime.start();
}

main().catch((error) => {
  console.error("worker_start_failed", { error: privacySafeError(error) });
  process.exit(1);
});
