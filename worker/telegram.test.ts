import { GrammyError, HttpError, type Bot } from "grammy";
import { describe, expect, it, vi } from "vitest";
import type { Alert } from "@/lib/types";
import { classifyTelegramSendFailure, renderAlert, sendAlert } from "./telegram";

function alert(marketId: string, outcome: Alert["outcome"] = "YES"): Alert {
  return {
    id: "alert-1",
    user_id: "user-1",
    market_id: marketId,
    market_name: "Will the test pass?",
    outcome,
    operator: "above",
    threshold: 0.5,
    status: "active",
    arm_generation: 1,
    last_observed_price: 0.4,
    triggered_at: null,
    created_at: new Date(0).toISOString(),
    updated_at: new Date(0).toISOString(),
  };
}

describe("sendAlert", () => {
  it("pairs the re-arm callback with the oddsUp link, below any verified Outcome link", () => {
    const claimId = "2c39911b-0b7d-4b8f-9a47-6d15405f3ed4";
    const market = alert("1473");
    const buttons = renderAlert(market, 0.61, undefined, claimId).buttons;
    expect(buttons).toEqual([[
      { text: "View on oddsUp", url: "https://oddsup.xyz/markets/1473" },
      { text: "🔄 Re-arm", callback_data: "arm:" + claimId },
    ]]);
    const context = { market: { id: market.market_id, name: market.market_name, yesCoin: "#14730", noCoin: "#14731", yesPrice: null, noPrice: null },
      url: "https://outcome.xyz/markets/sports/o1473-game", moves: {} };
    expect(renderAlert(market, 0.61, context, claimId).buttons).toEqual([
      [{ text: "Open on Outcome ↗", url: context.url }], ...buttons,
    ]);
  });
  it("retains enough crossing precision to distinguish it from the threshold", () => {
    const below = { ...alert("79725"), operator: "below" as const, threshold: 0.496 };
    expect(renderAlert(below, 0.4959825).text).toContain("49.598% at crossing");
    expect(renderAlert(below, 0.4959825).text).toContain("Crossed below 49.6%");
    expect(renderAlert(below, 0.496).text).toContain("Reached the 49.6% threshold");
    expect(renderAlert(below, 0.4959).text).toContain("49.59% at crossing");
    expect(renderAlert(below, 0.4959999).text).toContain("≈49.6% at crossing");
    const aboveNo = { ...alert("79725", "NO"), threshold: 0.504 };
    const message = renderAlert(aboveNo, 0.5040175).text;
    expect(message).toContain("NO · 50.402% at crossing");
    expect(message).toContain("Crossed above 50.4%");
  });
  it("links to the oddsUp page for a valid HIP-4 market", async () => {
    const sendMessage = vi.fn(async () => ({ message_id: 1 }));
    const bot = { api: { sendMessage } } as unknown as Bot;

    await sendAlert(bot, "123", alert("1473"), 0.61);

    expect(sendMessage).toHaveBeenCalledWith("123", expect.stringContaining("Will the test pass?"), {
      parse_mode: "HTML", link_preview_options: { is_disabled: true },
      reply_markup: {
        inline_keyboard: [[{
          text: "View on oddsUp",
          url: "https://oddsup.xyz/markets/1473",
        }]],
      },
    });
  });

  it("still sends the alert without a button when the market cannot be mapped", async () => {
    const sendMessage = vi.fn(async () => ({ message_id: 1 }));
    const bot = { api: { sendMessage } } as unknown as Bot;

    await sendAlert(bot, "123", alert("not-a-market"), 0.61);

    expect(sendMessage).toHaveBeenCalledWith("123", expect.stringContaining("Will the test pass?"), expect.objectContaining({ reply_markup: undefined }));
  });

  it("links a NO alert to the same oddsUp market page", async () => {
    const sendMessage = vi.fn(async () => ({ message_id: 1 }));
    const bot = { api: { sendMessage } } as unknown as Bot;

    await sendAlert(bot, "123", alert("1473", "NO"), 0.39);

    expect(sendMessage).toHaveBeenCalledWith("123", expect.any(String), {
      parse_mode: "HTML", link_preview_options: { is_disabled: true },
      reply_markup: {
        inline_keyboard: [[expect.objectContaining({
          url: "https://oddsup.xyz/markets/1473",
        })]],
      },
    });
  });
});

describe("classifyTelegramSendFailure", () => {
  it("classifies a Telegram API rejection as definite", () => {
    const error = new GrammyError(
      "Bad Request",
      { ok: false, error_code: 400, description: "Bad Request" },
      "sendMessage",
      {},
    );

    expect(classifyTelegramSendFailure(error)).toBe("rejected");
  });

  it("classifies transport failures as ambiguous delivery outcomes", () => {
    const error = new HttpError("network failed", new Error("ECONNRESET"));

    expect(classifyTelegramSendFailure(error)).toBe("ambiguous");
    expect(classifyTelegramSendFailure(new Error("timeout"))).toBe("ambiguous");
  });
});

it.each([
  ["xyz:GOLD", "Gold", "Commodities"], ["xyz:CL", "WTI Crude Oil", "Commodities"],
  ["BTC", "Bitcoin", "Crypto"], ["ZEC", "Zcash", "Crypto"],
])("uses the verified %s instrument without changing the contract", (symbol, name, category) => {
  const a = alert("1473", "NO");
  const message = renderAlert(a, .61, {
    market: { id: "1473", name: "Will " + symbol + " be above $3,546.10 on Dec 30, 2026?",
      description: "perp:" + symbol + "|time:20261230-2200", category: "Other", venue: "out",
      closesAt: "2026-12-30T22:00:00Z", yesCoin: "#14730", noCoin: "#14731", yesPrice: null, noPrice: null },
    moves: { "1h": -4.2, "24h": 0 },
  });
  expect(message.text).toContain("Will " + name + " be above $3,546.10 on Dec 30, 2026?");
  expect(message.text).toContain("Outcome · " + category);
  expect(message.text).toContain("1h −4.2 pp · 24h 0.0 pp");
  expect(message.text).not.toMatch(/Closes in|One-time alert/);
});
