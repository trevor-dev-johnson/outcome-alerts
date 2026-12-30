import type { SupabaseClient } from "@supabase/supabase-js";
import type { Bot, Context } from "grammy";
import { describe, expect, it, vi } from "vitest";
import { isTelegramRearmReady, registerTelegramRearm } from "./telegram-rearm";

const claim = "2c39911b-0b7d-4b8f-9a47-6d15405f3ed4";
const callback = "arm:" + claim;
const text = "🏀 Original crossing\n\nSports · One-time alert";
const links = [
  [{ text: "Open on Outcome ↗", url: "https://outcome.xyz/markets/sports/o1234-game" }],
  [{ text: "View on oddsUp", url: "https://oddsup.xyz/markets/1234" }, { text: "🔄 Re-arm", callback_data: callback }],
];

function harness(enabled = true) {
  const answerCallbackQuery = vi.fn().mockResolvedValue(true);
  const editMessageText = vi.fn().mockResolvedValue(true);
  const editMessageReplyMarkup = vi.fn().mockResolvedValue(true);
  const message = {
    text, from: { id: 7 }, chat: { type: "private", id: 88 }, message_id: 19,
    reply_markup: { inline_keyboard: links },
    entities: [{ type: "italic", offset: text.indexOf("Sports"), length: "Sports · One-time alert".length }],
  };
  const ctx = {
    me: { id: 7 }, callbackQuery: { data: callback, from: { id: 88 }, message },
    answerCallbackQuery, editMessageText, editMessageReplyMarkup,
  };
  const result = vi.fn().mockResolvedValue({ data: "rearmed", error: null });
  const rpc = vi.fn(() => ({ abortSignal: result }));
  const supabase = { rpc } as unknown as SupabaseClient;
  const callbackQuery = vi.fn<(pattern: RegExp, handle: (ctx: Context) => Promise<void>) => void>();
  registerTelegramRearm({ callbackQuery } as unknown as Bot, supabase, "holder", enabled);
  const handler = callbackQuery.mock.calls[0][1];
  return {
    handle: (patch: object = {}) => handler({ ...ctx, ...patch } as unknown as Context),
    message, ctx, rpc, result, answerCallbackQuery, editMessageText, editMessageReplyMarkup,
  };
}

describe("Telegram threshold re-arm", () => {
  it("binds the request to the original private message and preserves the crossing, styling and links", async () => {
    const h = harness();
    await h.handle();
    expect(h.rpc).toHaveBeenCalledExactlyOnceWith("rearm_telegram_alert_with_worker_lease", {
      p_claim_id: claim, p_message_id: 19, p_chat_id: "88", p_sender_id: "88", p_holder_id: "holder",
    });
    expect(h.answerCallbackQuery).toHaveBeenCalledExactlyOnceWith({ text: "Alert re-armed" });
    expect(h.editMessageText).toHaveBeenCalledExactlyOnceWith("🏀 Original crossing\n\nSports · Alert re-armed", {
      entities: [{ type: "italic", offset: text.indexOf("Sports"), length: "Sports · Alert re-armed".length }],
      reply_markup: { inline_keyboard: [links[0], [links[1][0], { text: "✅ Re-armed", callback_data: callback }]] },
      link_preview_options: { is_disabled: true },
    });
  });

  it.each([
    { data: "arm:forged" },
    { from: { id: 89 } },
    { message: undefined },
    { message: { ...harness().message, chat: { type: "group", id: 88 } } },
    { message: { ...harness().message, forward_origin: {} } },
    { message: { ...harness().message, from: { id: 99 } } },
    { message: { ...harness().message, reply_markup: undefined } },
  ])("rejects forged and forwarded callback metadata before the RPC", async (patch) => {
    const h = harness();
    await h.handle({ callbackQuery: { ...h.ctx.callbackQuery, ...patch } });
    expect(h.rpc).not.toHaveBeenCalled();
    expect(h.editMessageText).not.toHaveBeenCalled();
    expect(h.answerCallbackQuery).toHaveBeenCalledOnce();
  });

  it("leaves the original message alone when the database rejects the callback", async () => {
    const h = harness();
    h.result.mockResolvedValue({ data: "unavailable", error: null });
    await h.handle();
    expect(h.answerCallbackQuery).toHaveBeenCalledExactlyOnceWith({ text: "This alert can’t be re-armed from this message." });
    expect(h.editMessageText).not.toHaveBeenCalled();
  });

  it("uses a duplicate acknowledgement to repair a failed edit", async () => {
    const h = harness();
    h.editMessageText.mockRejectedValueOnce(new Error("network disconnect"));
    await h.handle();
    h.result.mockResolvedValue({ data: "already_rearmed", error: null });
    await h.handle();
    expect(h.editMessageText).toHaveBeenCalledTimes(2);
    expect(h.answerCallbackQuery).toHaveBeenLastCalledWith({ text: "Alert already re-armed" });
  });

  it("leaves toggled-off and legacy deployments compatible", async () => {
    const h = harness(false);
    await h.handle();
    expect(h.rpc).not.toHaveBeenCalled();
    const db = { rpc: vi.fn().mockResolvedValue({ data: null, error: { code: "PGRST202" } }) };
    await expect(isTelegramRearmReady(db as unknown as SupabaseClient)).resolves.toBe(false);
  });
});
