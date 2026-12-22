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
    expect(getSourceCommit({ RAILWAY_GIT_COMMIT_SHA: "F8CF2B7" })).toBe("unknown");
    expect(getSourceCommit({ RAILWAY_GIT_COMMIT_SHA: "F8CF2B7FF16C2FC40FBFFFFB9A3A79207A08FE05" }))
      .toBe("f8cf2b7ff16c2fc40fbffffb9a3a79207a08fe05");
    expect(getSourceCommit({ SOURCE_COMMIT: "not a commit or secret" })).toBe("unknown");
    expect(getSourceCommit({})).toBe("unknown");
  });

  it("prefers explicitly verified deployment metadata over provider metadata", () => {
    expect(getSourceCommit({
      SOURCE_COMMIT: "628F42C9228DC3ED9D42B0D5D3C7A5A36343A41D",
      RAILWAY_GIT_COMMIT_SHA: "F8CF2B7FF16C2FC40FBFFFFB9A3A79207A08FE05",
    })).toBe("628f42c9228dc3ed9d42b0d5d3c7a5a36343a41d");
  });

  it("reports privacy-safe process state and counters", () => {
    const now = new Date("2026-12-06T14:26:00.000Z");
    const reporter = new WorkerHealthReporter("f8cf2b7ff16c2fc40fbffffb9a3a79207a08fe05", "suspended", "compatible", 60_000, () => now);
    reporter.recordWorkerLease("active");
    reporter.recordUpstreamAvailability("available");
    reporter.recordDurableSnapshotPublication(now.toISOString());
    reporter.start();
    reporter.recordObservation();
    reporter.recordQualifiedObservation();
    reporter.recordDeliveryAttempt();

    expect(reporter.snapshot()).toEqual({
      sourceCommit: "f8cf2b7ff16c2fc40fbffffb9a3a79207a08fe05",
      deliveryMode: "suspended",
      health: "healthy",
      lastObservationTimestamp: now.toISOString(),
      lastQualifiedObservationTimestamp: now.toISOString(),
      observationFreshness: {
        upstream: { status: "fresh", ageSeconds: 0 },
        qualified: { status: "fresh", ageSeconds: 0 },
      },
      durableSnapshotPublication: {
        state: "healthy",
        lastSuccessfulAt: now.toISOString(),
        freshness: { status: "fresh", ageSeconds: 0 },
        consecutiveFailures: 0,
      },
      subscriptionCoverage: {
        requested: 0, selected: 0, acknowledged: 0, rejected: 0, pending: 0, disconnected: 0,
        catalogMarkets: 0, monitoredMarkets: 0, unmonitoredMarkets: 0,
      },
      deliveryAttemptCount: 1,
      schemaCompatibility: "compatible",
      databaseCompatibility: "compatible",
      upstreamAvailability: "available",
      priceQualification: { qualifiedObservationCount: 1, rejectedObservationCount: 0 },
      identityConflictCount: 0,
      historyContinuityResetCount: 0,
      operationFailureCount: 0,
      workerLease: "active",
      deliverySuspended: true,
    });
    expect(Object.keys(reporter.snapshot())).not.toContain("userId");
    reporter.stop();
  });

  it("does not recover durable health from reconnection alone", () => {
    const now = new Date("2026-12-06T14:26:00.000Z");
    const reporter = new WorkerHealthReporter("f8cf2b7ff16c2fc40fbffffb9a3a79207a08fe05", "suspended", "compatible", 60_000, () => now);
    reporter.recordWorkerLease("active");
    reporter.recordUpstreamAvailability("available");
    reporter.recordDurableSnapshotPublication(now.toISOString());
    reporter.recordDurableSnapshotPublicationFailure();
    reporter.recordDurableSnapshotPublicationFailure();
    expect(reporter.snapshot().health).toBe("degraded");
    reporter.recordUpstreamAvailability("unavailable");
    reporter.recordUpstreamAvailability("available");
    expect(reporter.snapshot().health).toBe("degraded");
    reporter.recordDurableSnapshotPublication(now.toISOString());
    expect(reporter.snapshot().health).toBe("healthy");
  });

  it("reports market-level monitoring gaps instead of hiding aggregate capacity rejection", () => {
    const reporter = new WorkerHealthReporter("f8cf2b7ff16c2fc40fbffffb9a3a79207a08fe05", "suspended", "compatible");
    reporter.recordSubscriptionCoverage({
      requested: 1_800, selected: 1_000, acknowledged: 1_000, rejected: 800, pending: 0, disconnected: 0,
      catalogMarkets: 900, monitoredMarkets: 500, unmonitoredMarkets: 400,
    });
    expect(reporter.snapshot().subscriptionCoverage).toEqual({
      requested: 1_800, selected: 1_000, acknowledged: 1_000, rejected: 800, pending: 0, disconnected: 0,
      catalogMarkets: 900, monitoredMarkets: 500, unmonitoredMarkets: 400,
    });
    expect(reporter.snapshot().health).toBe("degraded");
  });

  it("reports degraded health when schema compatibility is unverified", () => {
    const reporter = new WorkerHealthReporter("unknown", "suspended", "unknown");
    reporter.start();
    expect(reporter.snapshot().health).toBe("degraded");
    reporter.stop();
  });

  it("reports degraded health when the release commit is unavailable", () => {
    const reporter = new WorkerHealthReporter("unknown", "suspended", "compatible");
    reporter.recordWorkerLease("active");
    reporter.start();
    expect(reporter.snapshot().health).toBe("degraded");
    reporter.stop();
  });
});
