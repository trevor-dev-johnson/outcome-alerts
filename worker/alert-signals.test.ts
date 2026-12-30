import type { SupabaseClient } from "@supabase/supabase-js";
import { expect, it, vi } from "vitest";
import { subscribeToAlertSignals } from "./alert-signals";

it("subscribes privately and keeps channel readiness distinct from received signals", async () => {
  let publish = () => {};
  let statusChange: (status: string) => void = () => {};
  const channel = {
    on: vi.fn((_type, _filter, handler: () => void) => {
      publish = handler;
      return channel;
    }),
    subscribe: vi.fn((handler: (status: string) => void) => {
      statusChange = handler;
      return channel;
    }),
  };
  const db = { channel: vi.fn(() => channel), removeChannel: vi.fn(async () => "ok") };
  const invalidate = vi.fn();
  const logger = vi.spyOn(console, "info").mockImplementation(() => undefined);
  try {
    const stop = subscribeToAlertSignals(db as unknown as SupabaseClient, invalidate);
    expect(db.channel).toHaveBeenCalledWith("oddsup:worker:alerts:v1", { config: { private: true } });
    expect(channel.on).toHaveBeenCalledWith("broadcast", { event: "changed" }, expect.any(Function));
    statusChange("CHANNEL_ERROR");
    expect(invalidate).not.toHaveBeenCalled();
    statusChange("SUBSCRIBED");
    publish();
    statusChange("SUBSCRIBED");
    expect(invalidate.mock.calls).toEqual([["reconnect"], ["signal"], ["reconnect"]]);
    await stop();
    expect(db.removeChannel).toHaveBeenCalledWith(channel);
  } finally {
    logger.mockRestore();
  }
});
