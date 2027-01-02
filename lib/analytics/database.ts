import { Pool, type PoolConfig, type QueryConfig } from "pg";

export const collectionStatusSql = "select oddsup_analytics.collection_enabled() as enabled";
export const recordWebEventSql = `select oddsup_analytics.record_web_event(
  $1::text, $2::uuid, $3::uuid, $4::uuid, $5::text, $6::text, $7::text, $8::text, $9::timestamptz
)`;

let pool: Pool | undefined;
let busy = false;

export function analyticsPoolOptions(raw: string, ca?: string): PoolConfig {
  const url = new URL(raw);
  if (url.protocol !== "postgresql:" || !/^[a-z0-9][a-z0-9.-]*\.pooler\.supabase\.com$/.test(url.hostname)
    || url.port !== "6543" || url.pathname !== "/postgres" || url.search || url.hash
    || !/^oddsup_analytics_ingest\.[a-z0-9]{20}$/.test(url.username) || !url.password) {
    throw new Error("Invalid analytics transaction pooler configuration");
  }
  // Build options explicitly so URL options cannot override TLS or pool settings.
  return {
    host: url.hostname,
    port: 6543,
    database: "postgres",
    user: url.username,
    password: decodeURIComponent(url.password),
    ssl: { rejectUnauthorized: true, minVersion: "TLSv1.2", ...(ca ? { ca } : {}) },
    application_name: "oddsup-analytics",
    max: 1,
    connectionTimeoutMillis: 800,
    query_timeout: 1800,
    idleTimeoutMillis: 5000,
    allowExitOnIdle: true,
  };
}

function getPool() {
  if (!pool) {
    const connection = process.env.PRODUCT_ANALYTICS_DATABASE_URL;
    if (!connection) throw new Error("Analytics connection unavailable");
    pool = new Pool(analyticsPoolOptions(connection, process.env.PRODUCT_ANALYTICS_DATABASE_CA));
    pool.on("error", () => console.warn("oddsup_analytics_connection_failed"));
  }
  return pool;
}

async function analyticsQuery(query: QueryConfig) {
  // Admit one operation per warm runtime. Discard excess instead of backing
  // up the request or opening more connections during bursts and outages.
  if (busy) throw new Error("Analytics connection busy");
  busy = true;
  try {
    // No query name, explicit transaction, or session state.
    return await getPool().query(query);
  } finally {
    busy = false;
  }
}

export async function readCollectionSwitch() {
  const { rows } = await analyticsQuery({ text: collectionStatusSql });
  return rows[0]?.enabled === true;
}

export async function insertWebObservation(values: [
  event: string, id: string, visitor: string, user: string | null, source: string | null,
  medium: string | null, campaign: string | null, method: string | null, confirmedAt: string | null,
]) {
  await analyticsQuery({ text: recordWebEventSql, values });
}
