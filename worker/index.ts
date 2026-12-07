import { createClient } from "@supabase/supabase-js";
import { requireServerEnv } from "@/lib/env";
import { AlertEvaluator } from "./alerts";
import { getAlertDeliveryMode, getAlertSyncInterval, getRadarDeliveryConfig, getWorkerShutdownTimeout } from "./config";
import { getSourceCommit, WorkerHealthReporter } from "./health";
import { HyperliquidStream } from "./hyperliquid";
import { MarketHistoryRecorder, createSupabaseMarketHistoryStore } from "./history";
import { WorkerRuntime } from "./runtime";
import { createTelegramBot } from "./telegram";
import type { Market } from "@/lib/types";
import { RadarEngine, createRadarStore } from "./radar";
import { checkWorkerSchemaCompatibility } from "./schema";
import { QualifiedMarketPipeline } from "./price-pipeline";

const QUALIFIED_SNAPSHOT_INTERVAL_MS = 30_000;

async function main() {
  const supabase = createClient(requireServerEnv("NEXT_PUBLIC_SUPABASE_URL"), requireServerEnv("SUPABASE_SERVICE_ROLE_KEY"), { auth:{ persistSession:false, autoRefreshToken:false } });
  const configuredMode = getAlertDeliveryMode();
  const schemaCompatibility = await checkWorkerSchemaCompatibility(supabase);
  const deliveryMode = configuredMode === "active" && schemaCompatibility === "compatible"
    ? "active"
    : "suspended";
  const health = new WorkerHealthReporter(getSourceCommit(), deliveryMode, schemaCompatibility);
  const bot = createTelegramBot(requireServerEnv("TELEGRAM_BOT_TOKEN"), supabase);
  const evaluator = new AlertEvaluator(supabase, bot, {
    deliveryEnabled: () => deliveryMode === "active",
    requireFreshBaseline: true,
    onDeliveryAttempt: () => health.recordDeliveryAttempt(),
  });
  const radarConfig = getRadarDeliveryConfig();
  const radarOn = deliveryMode === "active" && radarConfig.enabled;
  let recordedMarkets: Market[] = [];
  const prices = new QualifiedMarketPipeline();
  const radar = radarOn ? new RadarEngine(createRadarStore(supabase),
    (chat, text, signal) => bot.api.sendMessage(chat, text, { link_preview_options: { is_disabled: true } },
      signal as unknown as Parameters<typeof bot.api.sendMessage>[3]), true, Date.now, {},
    radarConfig.mode === "canary" ? { mode: "canary", userIds: radarConfig.userIds } : { mode: "global" }) : null;
  const loadQualifiedMarkets = async () => {
    await prices.refreshCatalog();
    recordedMarkets = prices.qualifiedMarkets();
    return recordedMarkets;
  };
  const history = new MarketHistoryRecorder(createSupabaseMarketHistoryStore(supabase), loadQualifiedMarkets);
  const stream = new HyperliquidStream(process.env.HYPERLIQUID_WS_URL ?? "wss://api.hyperliquid.xyz/ws", async (quote) => {
    health.recordObservation();
    const update = prices.updateQuote(quote);
    if (!update) return;
    health.recordQualifiedObservation();
    await Promise.all([
      evaluator.onPrice(update.market.yesCoin, update.price.yesProbability, { allowCrossing: update.continuous, marketIdentityKey: update.market.identityKey }),
      evaluator.onPrice(update.market.noCoin, update.price.noProbability, { allowCrossing: update.continuous, marketIdentityKey: update.market.identityKey }),
    ]);
  });
  const runtime = new WorkerRuntime(evaluator, stream, history, bot, {
    alertSyncIntervalMs: getAlertSyncInterval(),
    historyIntervalMs: QUALIFIED_SNAPSHOT_INTERVAL_MS,
    shutdownTimeoutMs: getWorkerShutdownTimeout(),
    deliveryMode,
    historyEnabled: schemaCompatibility === "compatible",
    additionalCoins: () => prices.coins(),
    health,
    radar: radar ? { run: () => radar.run(recordedMarkets), stop: () => radar.stop() } : undefined,
  });
  process.once("SIGINT", () => { void runtime.requestShutdown("SIGINT"); });
  process.once("SIGTERM", () => { void runtime.requestShutdown("SIGTERM"); });
  await runtime.start();
}

main().catch((error) => {
  console.error("worker_start_failed", { error:error instanceof Error ? error.message : String(error) });
  process.exit(1);
});
