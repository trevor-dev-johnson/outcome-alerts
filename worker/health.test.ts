import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getSourceCommit, WorkerHealthReporter } from "./health";

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "info").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("worker health reporting", () => {
  it("reports only validated source commit values", () => {
    expect(getSourceCommit({ RAILWAY_GIT_COMMIT_SHA: "F8CF2B7" })).toBe("f8cf2b7");
    expect(getSourceCommit({ SOURCE_COMMIT: "not a commit or secret" })).toBe("unknown");
    expect(getSourceCommit({})).toBe("unknown");
  });

  it("reports privacy-safe process state and counters", () => {
    const now = new Date("2026-12-06T14:26:00.000Z");
    const reporter = new WorkerHealthReporter("f8cf2b7", "suspended", "compatible", 60_000, () => now);
    reporter.start();
    reporter.recordObservation();
    reporter.recordQualifiedObservation();
    reporter.recordDeliveryAttempt();

    expect(reporter.snapshot()).toEqual({
      sourceCommit: "f8cf2b7",
      deliveryMode: "suspended",
      health: "healthy",
      lastObservationTimestamp: now.toISOString(),
      lastQualifiedObservationTimestamp: now.toISOString(),
      deliveryAttemptCount: 1,
      schemaCompatibility: "compatible",
    });
    expect(Object.keys(reporter.snapshot())).not.toContain("userId");
    reporter.stop();
  });

  it("reports degraded health when schema compatibility is unverified", () => {
    const reporter = new WorkerHealthReporter("unknown", "suspended", "unknown");
    reporter.start();
    expect(reporter.snapshot().health).toBe("degraded");
    reporter.stop();
  });
});
