import type { AlertDeliveryMode } from "./config";

export type SchemaCompatibilityStatus = "compatible" | "incompatible" | "unknown";
export type WorkerHealthStatus = "starting" | "healthy" | "stopping" | "degraded";
export type UpstreamAvailability = "starting" | "available" | "unavailable" | "stopped";
export type WorkerLeaseStatus = "unacquired" | "active" | "lost" | "released";

const COMMIT_PATTERN = /^[0-9a-f]{7,40}$/i;

export function getSourceCommit(environment: Record<string, string | undefined> = process.env) {
  const candidate = environment.RAILWAY_GIT_COMMIT_SHA
    ?? environment.VERCEL_GIT_COMMIT_SHA
    ?? environment.SOURCE_COMMIT;
  return candidate && COMMIT_PATTERN.test(candidate) ? candidate.toLowerCase() : "unknown";
}

export class WorkerHealthReporter {
  private status: WorkerHealthStatus = "starting";
  private lastObservationAt: string | null = null;
  private lastQualifiedObservationAt: string | null = null;
  private deliveryAttemptCount = 0;
  private qualifiedObservationCount = 0;
  private rejectedObservationCount = 0;
  private identityConflictCount = 0;
  private historyContinuityResetCount = 0;
  private operationFailureCount = 0;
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
    this.status = this.schemaCompatibility === "compatible"
      && this.sourceCommit !== "unknown"
      && this.workerLease === "active"
      ? "healthy"
      : "degraded";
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
    if (value === "unavailable" && this.status === "healthy") this.status = "degraded";
    if (value === "available" && this.schemaCompatibility === "compatible"
      && this.sourceCommit !== "unknown" && this.workerLease === "active"
      && this.status !== "stopping") this.status = "healthy";
  }
  recordWorkerLease(value: WorkerLeaseStatus) {
    this.workerLease = value;
    if (value === "lost") this.status = "degraded";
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
      sourceCommit: this.sourceCommit,
      deliveryMode: this.deliveryMode,
      health: this.status,
      lastObservationTimestamp: this.lastObservationAt,
      lastQualifiedObservationTimestamp: this.lastQualifiedObservationAt,
      observationFreshness: {
        upstream: freshness(this.lastObservationAt),
        qualified: freshness(this.lastQualifiedObservationAt),
      },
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
    console.info("worker_health", this.snapshot());
  }
}
