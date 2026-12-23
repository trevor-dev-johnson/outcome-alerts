import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getProfile: vi.fn(),
  getViewer: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ getProfile: mocks.getProfile, getViewer: mocks.getViewer }));
vi.mock("./actions", () => ({
  connectTelegram: vi.fn(),
  disconnectTelegram: vi.fn(),
  signOut: vi.fn(),
}));

import SettingsPage from "./page";

describe("SettingsPage UI states", () => {
  const originalBot = process.env.TELEGRAM_BOT_USERNAME;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.TELEGRAM_BOT_USERNAME = "oddsup_test_bot";
    mocks.getViewer.mockResolvedValue({ id: "user-1", email: "owner@example.com", preview: false });
    mocks.getProfile.mockResolvedValue({ telegram_chat_id: null, telegram_username: null });
  });

  afterEach(() => {
    if (originalBot === undefined) delete process.env.TELEGRAM_BOT_USERNAME;
    else process.env.TELEGRAM_BOT_USERNAME = originalBot;
  });

  it("renders the disconnected production state without Lab-only simulation controls", async () => {
    const html = renderToStaticMarkup(await SettingsPage({ searchParams: Promise.resolve({}) }));
    expect(html).toContain("Not connected");
    expect(html).toContain("Connect Telegram");
    expect(html).toContain("owner@example.com");
    expect(html).not.toContain("Simulate test notification");
    expect(html).not.toContain("Appearance");
  });

  it("renders genuine connected account information", async () => {
    mocks.getProfile.mockResolvedValue({ telegram_chat_id: "chat-1", telegram_username: "marketwatcher" });
    const html = renderToStaticMarkup(await SettingsPage({ searchParams: Promise.resolve({}) }));
    expect(html).toContain("Connected");
    expect(html).toContain("@marketwatcher");
    expect(html).toContain("Disconnect");
  });

  it("renders safe Telegram error and post-alert connection states", async () => {
    const errorHtml = renderToStaticMarkup(await SettingsPage({ searchParams: Promise.resolve({ error: "telegram-disconnect" }) }));
    expect(errorHtml).toContain("Could not disconnect Telegram. Please try again.");
    expect(errorHtml).toContain('role="alert"');
    const connectHtml = renderToStaticMarkup(await SettingsPage({ searchParams: Promise.resolve({ connect: "telegram" }) }));
    expect(connectHtml).toContain("Your alert is saved. You may connect Telegram, but delivery remains suspended.");
    expect(connectHtml).toContain('role="status"');
    expect(connectHtml).toContain("settings-row-focus");
  });

  it("keeps mutation-capable controls disabled in isolated preview mode", async () => {
    mocks.getViewer.mockResolvedValue({ id: "preview-user", email: "preview@oddsup.local", preview: true });
    const html = renderToStaticMarkup(await SettingsPage({ searchParams: Promise.resolve({}) }));
    expect(html).toContain("Local preview account");
    expect(html).toContain("Telegram connection is disabled in preview mode");
    expect(html).toContain("disabled");
  });
});
