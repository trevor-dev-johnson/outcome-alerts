import type { SupabaseClient } from "@supabase/supabase-js";
import type { Bot } from "grammy";
import { privacySafeError } from "./logging";

const callbackPattern = /^arm:([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/;
const rearmedLabel = "✅ Re-armed";
const pendingLabel = "One-time alert";
const rearmedFooter = "Alert re-armed";

export function rearmCallbackData(claimId: string) {
  const data = "arm:" + claimId;
  return callbackPattern.test(data) ? data : undefined;
}

export async function isTelegramRearmReady(supabase: SupabaseClient) {
  try {
    const { data, error } = await supabase.rpc("worker_telegram_rearm_ready");
    return !error && data === true;
  } catch { return false; }
}

export function registerTelegramRearm(bot: Bot, supabase: SupabaseClient, holderId: string, enabled: boolean) {
  bot.callbackQuery(/^arm:/, async (ctx) => {
    const startedAt = performance.now();
    const answer = async (text: string) => {
      try { await ctx.answerCallbackQuery({ text }); }
      catch (error) { console.warn("telegram_rearm_ack_failed", { code: privacySafeError(error).code }); }
    };
    const callback = ctx.callbackQuery;
    const claimId = callbackPattern.exec(callback.data)?.[1];
    const message = callback.message;
    if (!enabled || !claimId || !message || !("text" in message) || typeof message.text !== "string"
      || message.chat.type !== "private" || message.chat.id !== callback.from.id
      || message.from?.id !== ctx.me.id || message.forward_origin || message.is_automatic_forward) {
      await answer("This re-arm button is unavailable.");
      return;
    }
    const original = message.reply_markup?.inline_keyboard;
    const button = original?.flat().find(button => "callback_data" in button && button.callback_data === callback.data);
    if (!original || !button) {
      await answer("This re-arm button is unavailable.");
      return;
    }

    let outcome;
    try {
      const { data, error } = await supabase.rpc("rearm_telegram_alert_with_worker_lease", {
        p_claim_id: claimId,
        p_message_id: message.message_id,
        p_chat_id: String(message.chat.id),
        p_sender_id: String(callback.from.id),
        p_holder_id: holderId,
      }).abortSignal(AbortSignal.timeout(4_000));
      if (error) throw error;
      outcome = data;
    } catch (error) {
      console.warn("telegram_rearm_request_failed", { code: privacySafeError(error).code });
      await answer("Couldn’t confirm the re-arm. Try tapping again.");
      return;
    }
    if (outcome !== "rearmed" && outcome !== "already_rearmed") {
      await answer("This alert can’t be re-armed from this message.");
      return;
    }

    console.info("telegram_rearm_confirmed", { duplicate: outcome === "already_rearmed", durationMs: Math.round(performance.now() - startedAt) });
    await answer(outcome === "rearmed" ? "Alert re-armed" : "Alert already re-armed");
    if (button.text === rearmedLabel) return;

    const reply_markup = { inline_keyboard: original.map(row =>
      row.map(entry => entry === button ? { ...entry, text: rearmedLabel } : entry),
    ) };
    try {
      if (message.text.endsWith(pendingLabel)) {
        const boundary = message.text.length - pendingLabel.length;
        const entities = message.entities?.map(entity =>
          entity.type === "italic" && entity.offset <= boundary && entity.offset + entity.length === message.text!.length
            ? { ...entity, length: entity.length + rearmedFooter.length - pendingLabel.length }
            : entity,
        );
        await ctx.editMessageText(message.text.slice(0, boundary) + rearmedFooter, {
          entities, reply_markup, link_preview_options: { is_disabled: true },
        });
      } else {
        await ctx.editMessageText(message.text + "\n\n" + rearmedFooter, {
          entities: message.entities, reply_markup, link_preview_options: { is_disabled: true },
        });
      }
      console.info("telegram_rearm_message_updated", { durationMs: Math.round(performance.now() - startedAt) });
    } catch (error) {
      // The database receipt lets a later tap repair this edit without a
      // second mutation. Never retry Telegram sends or create another claim.
      console.warn("telegram_rearm_edit_failed", { code: privacySafeError(error).code });
    }
  });
}
