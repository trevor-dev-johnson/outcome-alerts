import { createHash } from "node:crypto";
import { Bot, GrammyError } from "grammy";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Alert } from "@/lib/types";
import { privacySafeError } from "./logging";
import { formatProbability } from "@/lib/format";
import { getHyperliquidMarketUrl } from "@/lib/hyperliquid/market-url";

export function createTelegramBot(token: string, supabase: SupabaseClient, workerLeaseHolderId: string) {
  const bot = new Bot(token);
  bot.command("start", async (ctx) => {
    const sender = ctx.from;
    if (!sender) { await ctx.reply("Telegram could not identify this account. Please try again."); return; }
    const connectionToken = ctx.match?.trim();
    if (!connectionToken) { await ctx.reply("Open oddsup settings first, then tap Connect Telegram."); return; }
    const tokenHash = createHash("sha256").update(connectionToken).digest("hex");
    const { data, error } = await supabase.rpc("consume_telegram_connection_token_with_worker_lease", {
      p_token_hash: tokenHash, p_telegram_user_id: String(sender.id), p_telegram_chat_id: String(ctx.chat.id), p_telegram_username: sender.username ?? null,
      p_holder_id: workerLeaseHolderId,
    });
    if (error || !data) { console.warn("telegram_connection_rejected", { error: privacySafeError(error) }); await ctx.reply("This connection link is invalid or expired. Create a new one in oddsup settings."); return; }
    await ctx.reply("✅ Telegram connected. Your oddsup alerts will arrive here.");
  });
  bot.catch((error) => console.error("telegram_bot_error", { error: privacySafeError(error.error) }));
  return bot;
}

export function classifyTelegramSendFailure(error: unknown) {
  return error instanceof GrammyError ? "rejected" as const : "ambiguous" as const;
}

export async function sendAlert(bot: Bot, chatId: string, alert: Alert, currentPrice: number) {
  const direction = alert.operator === "above" ? "above" : "below";
  const text = ["🚨 oddsup alert", "", alert.market_name, "", `${alert.outcome} crossed ${direction} ${formatProbability(alert.threshold)}.`, `Current probability: ${formatProbability(currentPrice)}`].join("\n");
  const tradeUrl = getHyperliquidMarketUrl({ id: alert.market_id }, alert.outcome);
  if (!tradeUrl) {
    await bot.api.sendMessage(chatId, text);
    return;
  }

  await bot.api.sendMessage(chatId, text, {
    reply_markup: {
      inline_keyboard: [[{ text: "Trade on Hyperliquid", url: tradeUrl }]],
    },
  });
}
