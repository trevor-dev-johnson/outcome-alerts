import type { HyperliquidStream } from "./hyperliquid";
import type { MarketHistoryRecorder } from "./history";
import type { AlertDeliveryMode } from "./config";

type CoverageReader = () => {
  recovery: ReturnType<HyperliquidStream["recoveryMetrics"]>;
  history: ReturnType<MarketHistoryRecorder["recordingMetrics"]>;
};

export type SchemaCompatibilityStatus = "compatible" | "incompatible" | "unknown";
export type WorkerHealthStatus = "starting" | "healthy" | "stopping" | "degraded";
export type UpstreamAvailability = "starting" | "available" | "unavailable" | "stopped";
export type WorkerLeaseStatus = "unacquired" | "active" | "lost" | "released";

const COMMIT_PATTERN = /^[0-9a-f]{40}$/i;

export function getSourceCommit(environment: Record<string, string | undefined> = process.env) {
  const candidate = environment.SOURCE_COMMIT
    ?? environment.RAILWAY_GIT_COMMIT_SHA
    ?? environment.VERCEL_GIT_COMMIT_SHA;
  return candidate && COMMIT_PATTERN.test(candidate) ? candidate.toLowerCase() : "unknown";
}

export class WorkerHealthReporter {
  private readCoverage?: CoverageReader;
  observeCoverage(read: CoverageReader) { this.readCoverage = read; }

  private status: WorkerHealthStatus = "starting";
  private lastObservationAt: string | null = null;
  private lastQualifiedObservationAt: string | null = null;
  private deliveryAttemptCount = 0;
  private qualifiedObservationCount = 0;
  private rejectedObservationCount = 0;
  private identityConflictCount = 0;
  private historyContinuityResetCount = 0;
  private operationFailureCount = 0;
  private lastDurableSnapshotPublicationAt: string | null = null;
  private durablePublicationState: "pending" | "healthy" | "degraded" = "pending";
  private consecutiveDurablePublicationFailures = 0;
  private subscriptionCoverage = {
    requested: 0, selected: 0, acknowledged: 0, rejected: 0, pending: 0, disconnected: 0,
    catalogMarkets: 0, monitoredMarkets: 0, unmonitoredMarkets: 0,
  };
  private upstreamAvailability: UpstreamAvailability = "starting";
  private workerLease: WorkerLeaseStatus = "unacquired";
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly sourceCommit: string,
    private readonly deliveryMode: AlertDeliveryMode,
    private readonly schemaCompatibility: SchemaCompatibilityStatus,
    private readonly intervalMs = 60_000,
    private readonly now: () => Date = () => new Date(),
  ) {}

  start() {
    this.recomputeStatus();
    this.report();
    this.timer = setInterval(() => this.report(), this.intervalMs);
  }

  stop() {
    this.status = "stopping";
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.report();
  }

  recordObservation() {
    this.lastObservationAt = this.now().toISOString();
  }

  recordQualifiedObservation() {
    this.lastQualifiedObservationAt = this.now().toISOString();
    this.qualifiedObservationCount += 1;
  }

  recordRejectedObservation() { this.rejectedObservationCount += 1; }
  recordIdentityConflict() { this.identityConflictCount += 1; this.status = "degraded"; }
  recordContinuityReset() { this.historyContinuityResetCount += 1; }
  recordOperationFailure() { this.operationFailureCount += 1; }
  recordUpstreamAvailability(value: UpstreamAvailability) {
    this.upstreamAvailability = value;
    this.recomputeStatus();
  }
  recordWorkerLease(value: WorkerLeaseStatus) {
    this.workerLease = value;
    this.recomputeStatus();
  }

  recordDurableSnapshotPublication(timestamp: string) {
    this.lastDurableSnapshotPublicationAt = timestamp;
    this.consecutiveDurablePublicationFailures = 0;
    this.durablePublicationState = "healthy";
    this.recomputeStatus();
  }

  recordDurableSnapshotPublicationFailure() {
    this.consecutiveDurablePublicationFailures += 1;
    if (this.consecutiveDurablePublicationFailures >= 2) this.durablePublicationState = "degraded";
    this.recomputeStatus();
  }

  recordSubscriptionCoverage(coverage: {
    requested: number; selected: number; acknowledged: number;
    rejected: number; pending: number; disconnected: number;
    catalogMarkets?: number; monitoredMarkets?: number; unmonitoredMarkets?: number;
  }) {
    this.subscriptionCoverage = {
      requested: coverage.requested,
      selected: coverage.selected,
      acknowledged: coverage.acknowledged,
      rejected: coverage.rejected,
      pending: coverage.pending,
      disconnected: coverage.disconnected,
      catalogMarkets: coverage.catalogMarkets ?? 0,
      monitoredMarkets: coverage.monitoredMarkets ?? 0,
      unmonitoredMarkets: coverage.unmonitoredMarkets ?? 0,
    };
    this.recomputeStatus();
  }

  recordDeliveryAttempt() {
    this.deliveryAttemptCount += 1;
  }

  snapshot() {
    const freshness = (timestamp: string | null) => {
      if (!timestamp) return { status: "unavailable" as const, ageSeconds: null };
      const ageSeconds = Math.max(0, (this.now().getTime() - Date.parse(timestamp)) / 1_000);
      return { status: ageSeconds <= 60 ? "fresh" as const : "stale" as const, ageSeconds };
    };
    return {
      ...this.readCoverage?.(),
      sourceCommit: this.sourceCommit,
      deliveryMode: this.deliveryMode,
      health: this.status,
      lastObservationTimestamp: this.lastObservationAt,
      lastQualifiedObservationTimestamp: this.lastQualifiedObservationAt,
      observationFreshness: {
        upstream: freshness(this.lastObservationAt),
        qualified: freshness(this.lastQualifiedObservationAt),
      },
      durableSnapshotPublication: {
        state: this.durablePublicationState,
        lastSuccessfulAt: this.lastDurableSnapshotPublicationAt,
        freshness: freshness(this.lastDurableSnapshotPublicationAt),
        consecutiveFailures: this.consecutiveDurablePublicationFailures,
      },
      subscriptionCoverage: { ...this.subscriptionCoverage },
      deliveryAttemptCount: this.deliveryAttemptCount,
      schemaCompatibility: this.schemaCompatibility,
      databaseCompatibility: this.schemaCompatibility,
      upstreamAvailability: this.upstreamAvailability,
      priceQualification: {
        qualifiedObservationCount: this.qualifiedObservationCount,
        rejectedObservationCount: this.rejectedObservationCount,
      },
      identityConflictCount: this.identityConflictCount,
      historyContinuityResetCount: this.historyContinuityResetCount,
      operationFailureCount: this.operationFailureCount,
      workerLease: this.workerLease,
      deliverySuspended: this.deliveryMode === "suspended",
    };
  }

  private report() {
    const health = this.snapshot();
    console.info(JSON.stringify({ event: "worker_health", ...health }));
    if (health.recovery && health.recovery.degradedMs >= 15_000 && this.status !== "stopping") {
      console.warn(JSON.stringify({ event: "hyperliquid_coverage_degraded", ...health.subscriptionCoverage, ...health.recovery }));
    }
  }

  private recomputeStatus() {
    if (this.status === "stopping") return;
    const coverageHealthy = this.subscriptionCoverage.requested === 0
      || (this.subscriptionCoverage.rejected === 0
        && this.subscriptionCoverage.pending === 0
        && this.subscriptionCoverage.disconnected === 0
        && this.subscriptionCoverage.acknowledged === this.subscriptionCoverage.selected);
    this.status = this.schemaCompatibility === "compatible"
      && this.sourceCommit !== "unknown"
      && this.workerLease === "active"
      && this.upstreamAvailability === "available"
      && this.durablePublicationState === "healthy"
      && coverageHealthy
      && this.identityConflictCount === 0
      ? "healthy"
      : "degraded";
  }
}
