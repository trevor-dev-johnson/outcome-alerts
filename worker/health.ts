import type { AlertDeliveryMode } from "./config";

export type SchemaCompatibilityStatus = "compatible" | "incompatible" | "unknown";
export type WorkerHealthStatus = "starting" | "healthy" | "stopping" | "degraded";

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
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly sourceCommit: string,
    private readonly deliveryMode: AlertDeliveryMode,
    private readonly schemaCompatibility: SchemaCompatibilityStatus,
    private readonly intervalMs = 60_000,
    private readonly now: () => Date = () => new Date(),
  ) {}

  start() {
    this.status = this.schemaCompatibility === "compatible" ? "healthy" : "degraded";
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
  }

  recordDeliveryAttempt() {
    this.deliveryAttemptCount += 1;
  }

  snapshot() {
    return {
      sourceCommit: this.sourceCommit,
      deliveryMode: this.deliveryMode,
      health: this.status,
      lastObservationTimestamp: this.lastObservationAt,
      lastQualifiedObservationTimestamp: this.lastQualifiedObservationAt,
      deliveryAttemptCount: this.deliveryAttemptCount,
      schemaCompatibility: this.schemaCompatibility,
    };
  }

  private report() {
    console.info("worker_health", this.snapshot());
  }
}
