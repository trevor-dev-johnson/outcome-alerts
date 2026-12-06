import { describe, expect, it } from "vitest";
import { classifyFreshness, oldestTimestamp } from "./freshness";

describe("shared freshness semantics", () => {
  const now = Date.parse("2026-12-06T15:00:00.000Z");

  it("uses an inclusive expiry boundary and rejects future/invalid clocks", () => {
    expect(classifyFreshness(now - 60_000, now, 60_000)).toBe("current");
    expect(classifyFreshness(now - 60_001, now, 60_000)).toBe("expired");
    expect(classifyFreshness(now + 1, now, 60_000)).toBe("future");
    expect(classifyFreshness("invalid", now, 60_000)).toBe("invalid");
  });

  it("anchors a mixed snapshot to its oldest qualified observation", () => {
    expect(oldestTimestamp([
      "2026-12-06T14:59:58.000Z",
      "2026-12-06T14:59:55.000Z",
    ])).toBe("2026-12-06T14:59:55.000Z");
    expect(oldestTimestamp([])).toBeNull();
    expect(oldestTimestamp(["invalid"])).toBeNull();
  });
});
