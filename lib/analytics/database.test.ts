import { afterEach, describe, expect, it, vi } from "vitest";
import {
  analyticsPoolOptions, collectionStatusSql, insertWebObservation, readCollectionSwitch, recordWebEventSql,
} from "./database";

const mocks = vi.hoisted(() => ({
  pool: vi.fn(),
  on: vi.fn(),
  query: vi.fn(),
}));
vi.mock("pg", () => ({
  Pool: class {
    constructor(config: unknown) { mocks.pool(config); }
    on = mocks.on;
    query = mocks.query;
  },
}));

const url = "postgresql://oddsup_analytics_ingest.abcdefghijklmnopqrst:fixture%3Apassword@aws-0-example.pooler.supabase.com:6543/postgres";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("analytics transaction pooler connection", () => {
  it("uses verified TLS and a small, time-bounded Node pool", () => {
    expect(analyticsPoolOptions(url, "fixture CA")).toMatchObject({
      database: "postgres", user: "oddsup_analytics_ingest.abcdefghijklmnopqrst", password: "fixture:password",
      host: "aws-0-example.pooler.supabase.com", port: 6543, max: 1,
      connectionTimeoutMillis: 800, query_timeout: 1800, idleTimeoutMillis: 5000,
      ssl: { rejectUnauthorized: true, minVersion: "TLSv1.2", ca: "fixture CA" },
    });
  });

  it.each([
    url.replace("oddsup_analytics_ingest", "postgres"),
    url.replace(":6543", ":5432"),
    url.replace(".pooler.supabase.com", ".attacker.example"),
    url.replace(".pooler.supabase.com", ".pooler.supabase.com.attacker.example"),
    url + "?sslmode=disable",
    url + "?options=-c%20search_path%3Dpublic",
  ])("rejects non-analytics roles, non-pooler endpoints and URI option overrides", (candidate) => {
    expect(() => analyticsPoolOptions(candidate)).toThrow("Invalid analytics transaction pooler configuration");
  });

  it("uses only independent, unnamed calls and drops excess work without queuing", async () => {
    vi.stubEnv("PRODUCT_ANALYTICS_DATABASE_URL", url);
    let finish: (result: { rows: { enabled: boolean }[] }) => void = () => {};
    mocks.query.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const status = readCollectionSwitch();
    await expect(readCollectionSwitch()).rejects.toThrow("Analytics connection busy");
    expect(mocks.query).toHaveBeenCalledExactlyOnceWith({ text: collectionStatusSql });
    finish({ rows: [{ enabled: true }] });
    await expect(status).resolves.toBe(true);
    const values = ["landing_viewed", "evt", "browser", null, "x", null, null, null, null] as const;
    mocks.query.mockRejectedValueOnce(new Error("fixture outage"));
    await expect(insertWebObservation([...values])).rejects.toThrow("fixture outage");
    expect(mocks.query).toHaveBeenLastCalledWith({ text: recordWebEventSql, values });
    mocks.query.mockResolvedValueOnce({ rows: [{ enabled: false }] });
    await expect(readCollectionSwitch()).resolves.toBe(false);
    expect(mocks.pool).toHaveBeenCalledTimes(1);
    expect(mocks.on).toHaveBeenCalledWith("error", expect.any(Function));
  });
});
