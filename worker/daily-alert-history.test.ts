import { describe, expect, it, vi } from "vitest";
import { DailyAlertHistory } from "./daily-alert-history";

const t = Date.parse("2026-12-30T12:00:00Z");
const key = (n: number) => `hip4:${n}:${"a".repeat(64)}`;
const row = {
  market_id: "1", market_identity_key: key(1), yes_probability: 0.4,
  bucket_at: "2026-12-29T12:00:00.000Z", observed_at: "2026-12-29T12:00:00.000Z",
  ingested_at: "2026-12-29T12:00:01.000Z", continuity_started_at: "2026-12-29T11:00:00.000Z",
};

describe("durable 24-hour alert history cache", () => {
  it("batches bounded canonical reads for the full rolling comparison window", async () => {
    const read = vi.fn().mockResolvedValueOnce([row]).mockResolvedValueOnce([]);
    const cache = new DailyAlertHistory(read);
    const identities = Array.from({ length: 76 }, (_, index) => key(index + 1));
    await cache.warm([...identities, key(1), "bad-key"], t);
    expect(read).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenNthCalledWith(1, identities.slice(0, 75),
      "2026-12-29T11:50:00.000Z", "2026-12-29T12:16:00.000Z");
    expect(cache.rows(key(1), t)).toEqual([row]);
    await cache.warm(identities, t + 60_000);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("does not publish an incomplete refresh and expires a failed refresh safely", async () => {
    const read = vi.fn().mockResolvedValueOnce([row]).mockRejectedValue(new Error("offline"));
    const cache = new DailyAlertHistory(read);
    await cache.warm([key(1)], t);
    await cache.warm([key(1)], t + 300_000);
    expect(cache.rows(key(1), t + 300_000)).toEqual([row]);
    expect(cache.rows(key(1), t + 360_001)).toEqual([]);
    expect(cache.rows(key(99), t)).toEqual([]);
    expect(read).toHaveBeenCalledTimes(2);
  });
});
