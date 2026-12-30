import type { AlertContext } from "./alert-context";
import { createHash } from "node:crypto";
import { Bot, GrammyError } from "grammy";
import type { InlineKeyboardButton } from "grammy/types";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Alert } from "@/lib/types";
import { privacySafeError } from "./logging";
import { formatProbability } from "@/lib/format";
import { SITE_URL } from "@/lib/site";
import { rearmCallbackData, registerTelegramRearm } from "./telegram-rearm";

export function createTelegramBot(token: string, supabase: SupabaseClient, workerLeaseHolderId: string, rearmEnabled = false) {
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
  registerTelegramRearm(bot, supabase, workerLeaseHolderId, rearmEnabled);
  bot.catch((error) => console.error("telegram_bot_error", { error: privacySafeError(error.error) }));
  return bot;
}

export function classifyTelegramSendFailure(error: unknown) {
  return error instanceof GrammyError ? "rejected" as const : "ambiguous" as const;
}

function escapeHtml(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

const crossingProbabilityFormats = [2, 3, 4].map(maximumFractionDigits => new Intl.NumberFormat("en-US", {
  style: "percent", minimumFractionDigits: 1, maximumFractionDigits,
}));

export function renderAlert(alert: Alert, price: number, context?: AlertContext, claimId?: string) {
  const market = context?.market;
  const name = (market?.name || alert.market_name).replace(/\s+/g, " ").trim() || "Market alert";
  const match = market?.category === "Sports" && name.length < 300
    ? /^Will (.+?) beat (.+?) on (.+)\?$/.exec(name) : null;
  const title = match ? match[1] + " vs " + match[2].replace(" in ", " · ") + " · " + match[3] : name;
  const side = match ? match[1] + (alert.outcome === "YES" ? " to win" : " not to win") : alert.outcome;
  const above = alert.operator === "above";
  let threshold = formatProbability(alert.threshold);
  let atCrossing = formatProbability(price);
  if (atCrossing === threshold && price !== alert.threshold && Number.isFinite(price)) {
    for (const format of crossingProbabilityFormats) {
      threshold = format.format(alert.threshold);
      atCrossing = format.format(price);
      if (atCrossing !== threshold) break;
    }
    if (atCrossing === threshold) atCrossing = "≈" + threshold;
  }
  const lines = [
    "<b>" + escapeHtml(Array.from(title).slice(0, 420).join("")) + "</b>",
    "",
    (above ? "📈 " : "📉 ") + "<b>" + escapeHtml(side) + " · " + atCrossing + " at crossing</b>",
    price === alert.threshold ? "Reached the " + threshold + " threshold" : "Crossed " + alert.operator + " " + threshold,
  ];
  const moves: string[] = [];
  for (const period of ["1h", "24h"] as const) {
    const delta = context?.moves[period];
    if (delta == null || !Number.isFinite(delta)) continue;
    const rounded = Number(delta.toFixed(1));
    moves.push(period + " " + (rounded > 0 ? "+" : "") + rounded.toFixed(1) + " pp");
  }
  if (moves.length) lines.push("", moves.join("   ·   "));
  const footer = [market?.venue === "out" ? "Outcome" : "", market?.category, "One-time alert"].filter(Boolean);
  lines.push("", "<i>" + escapeHtml(footer.join(" · ")) + "</i>");
  const buttons: InlineKeyboardButton[][] = [];
  if (/^(0|[1-9]\d*)$/.test(alert.market_id) && Number.isSafeInteger(Number(alert.market_id))) {
    if (context?.url) buttons.push([{ text: "Open on Outcome ↗", url: context.url }]);
    const marketButtons: InlineKeyboardButton[] = [{ text: "View on oddsUp", url: SITE_URL + "/markets/" + alert.market_id }];
    const callback = claimId ? rearmCallbackData(claimId) : undefined;
    if (callback) marketButtons.push({ text: "🔄 Re-arm", callback_data: callback });
    buttons.push(marketButtons);
  }
  return { text: lines.join("\n"), buttons };
}

export async function sendAlert(bot: Bot, chatId: string, alert: Alert, currentPrice: number, context?: AlertContext, claimId?: string) {
  const { text, buttons } = renderAlert(alert, currentPrice, context, claimId);
  return bot.api.sendMessage(chatId, text, {
    parse_mode: "HTML",
    link_preview_options: { is_disabled: true },
    reply_markup: buttons.length ? { inline_keyboard: buttons } : undefined,
  });
}
