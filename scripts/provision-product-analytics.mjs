import { spawn } from 'node:child_process';
import { createHash, createHmac, pbkdf2Sync, randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import pg from 'pg';

const project = 'wycjfjyyxxmubrmiscby';
const role = 'oddsup_analytics_ingest';
const vercelProject = 'prj_t2vrggNK4dSHPENLTGy5JyMnZ8m9';
const vercelScope = 'tjohnsonaces-projects';
const secretName = 'PRODUCT_ANALYTICS_DATABASE_URL';
const auditFile = new URL('./audit-product-analytics-login.sql', import.meta.url);

// PostgreSQL accepts a precomputed SCRAM verifier in ALTER ROLE. The raw
// generated password never enters SQL, including on the operator connection.
export function buildScramVerifier(password, salt = randomBytes(16)) {
  const iterations = 4096;
  const salted = pbkdf2Sync(password, salt, iterations, 32, 'sha256');
  const clientKey = createHmac('sha256', salted).update('Client Key').digest();
  const storedKey = createHash('sha256').update(clientKey).digest('base64');
  const serverKey = createHmac('sha256', salted).update('Server Key').digest('base64');
  salted.fill(0);
  clientKey.fill(0);
  return `SCRAM-SHA-256$${iterations}:${salt.toString('base64')}$${storedKey}:${serverKey}`;
}

async function readOperatorPassword() {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 4096) throw new Error('Invalid password input');
    chunks.push(chunk);
  }
  const password = Buffer.concat(chunks);
  for (const chunk of chunks) chunk.fill(0);
  try {
    if (!password.length || password.includes(0)) throw new Error('Missing operator password');
    return password.toString('utf8');
  } finally {
    password.fill(0);
  }
}

function vercel(script, args, input) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, '--scope', vercelScope, ...args], {
      stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, timeout: 60_000,
    });
    let output = '';
    child.stdout.setEncoding('utf8');
    // Only the names-only Production listing is inspected. Never relay CLI output.
    child.stdout.on('data', (chunk) => { if (input === undefined) output += chunk; });
    child.once('error', reject);
    child.once('close', (code) => {
      if (code === 0) resolve(output);
      else reject(new Error('Vercel command failed'));
    });
    child.stdin.on('error', reject);
    child.stdin.end(input);
  });
}

async function checkSwitch(operator) {
  const { rows } = await operator.query('select enabled from oddsup_analytics.collection');
  if (rows.length !== 1 || rows[0].enabled !== false) throw new Error('Collection is not off');
}

async function audit(operator, expectedLogin) {
  const auditSql = await readFile(auditFile, 'utf8');
  const results = await operator.query(auditSql);
  const report = Object.values(results.find((result) => result.command === 'SELECT').rows[0])[0];
  if (report.ready !== true || report.login_enabled !== expectedLogin) throw new Error('Privilege audit blocked');
}

async function setScopedLogControls(operator) {
  // Supabase's transaction-local controls also protect a verifier if DDL fails.
  // Each command must succeed before any verifier can be sent.
  await operator.query(`set local log_statement = 'none';
    set local log_min_error_statement = 'panic';
    set local log_min_messages = 'fatal';
    set local log_min_duration_statement = -1;
    set local pg_stat_statements.track = 'none';
    set local pgaudit.log = 'none';
    set local auto_explain.log_min_duration = -1;`);
  // Hosted postgres cannot set these two parameters. Require their off values.
  const { rows } = await operator.query(`select current_setting('log_min_duration_sample') = '-1'
    and current_setting('log_transaction_sample_rate')::numeric = 0 as safe`);
  if (rows[0].safe !== true) throw new Error('Statement sampling is enabled');
}

async function expectDenied(client, statement) {
  try {
    await client.query(statement);
  } catch (error) {
    if (error.code === '42501') return;
    throw error;
  }
  throw new Error('Restricted operation succeeded');
}

async function checkPooler(client) {
  await client.connect();
  const { rows } = await client.query(`select current_user as principal,
    oddsup_analytics.collection_enabled() as enabled,
    current_setting('statement_timeout') as statement_timeout,
    current_setting('lock_timeout') as lock_timeout,
    (select rolconnlimit from pg_roles where rolname=current_user) as connection_limit`);
  const status = rows[0];
  if (status.principal !== role || status.enabled !== false || status.connection_limit !== 4
    || status.statement_timeout !== '1200ms' || status.lock_timeout !== '400ms') {
    throw new Error('Unexpected scoped connection attributes');
  }
  const eventId = randomUUID();
  await client.query(`select oddsup_analytics.record_web_event(
    $1::text, $2::uuid, $3::uuid, null::uuid, $4::text, null::text, null::text, null::text, null::timestamptz)`,
  ['landing_viewed', eventId, randomUUID(), 'direct_or_unattributed']);
  await expectDenied(client, 'select 1 from oddsup_analytics.events limit 0');
  await expectDenied(client, 'select 1 from public.alerts limit 0');
  await client.query('begin read only');
  try {
    await expectDenied(client, 'select oddsup_analytics.prune()');
  } finally {
    await client.query('rollback');
  }
  return eventId;
}

// Only return fixed literals and known codes. Driver messages, detail, causes,
// stacks and arbitrary error codes can contain credentials or connection data.
export function safeDiagnostic(error) {
  const queue = [error];
  for (let i = 0; i < queue.length && i < 8; i++) {
    const current = queue[i];
    if (!current || typeof current !== 'object') continue;
    if (current.cause) queue.push(current.cause);
    if (Array.isArray(current.errors)) queue.push(...current.errors.slice(0, 6));
    const { code } = current;
    const message = typeof current.message === 'string' ? current.message : '';
    if (['ENOTFOUND', 'EAI_AGAIN', 'ENODATA', 'EAI_FAIL'].includes(code)) return 'DNS_FAILURE/' + code;
    if (['SELF_SIGNED_CERT_IN_CHAIN', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
      'UNABLE_TO_GET_ISSUER_CERT', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'CERT_HAS_EXPIRED',
      'CERT_NOT_YET_VALID', 'ERR_TLS_CERT_ALTNAME_INVALID', 'CERT_REVOKED', 'CERT_UNTRUSTED',
      'ERR_SSL_WRONG_VERSION_NUMBER', 'ERR_SSL_TLSV1_ALERT_UNKNOWN_CA'].includes(code)) return 'TLS_FAILURE/' + code;
    if (code === 'ERR_TLS_HANDSHAKE_TIMEOUT') return 'TIMEOUT/TLS_HANDSHAKE';
    if (/^ERR_(TLS|SSL)_/.test(String(code)) || /SSL connection|support SSL|certificate verify failed/i.test(message))
      return 'TLS_FAILURE/NEGOTIATION';
    if (code === '28P01' || /password authentication failed|invalid password/i.test(message))
      return code === '28P01' ? 'AUTH_REJECTED/28P01' : 'AUTH_REJECTED/PASSWORD';
    if (/tenant or user not found|tenant not found|unknown tenant|invalid tenant/i.test(message))
      return 'POOLER_REJECTED/TENANT_OR_USER';
    if (/circuit breaker|too many authentication failures/i.test(message)) return 'POOLER_REJECTED/CIRCUIT_BREAKER';
    if (code === '53300' || /maxclients|too many clients|max client connections|pool size/i.test(message))
      return 'POOLER_REJECTED/CONNECTION_LIMIT';
    if (code === '28000') return 'AUTH_REJECTED/28000';
    if (code === 'ETIMEDOUT' || /timeout expired|timed out|connection timeout/i.test(message))
      return 'TIMEOUT/CONNECTION';
    if (/query read timeout|statement timeout/i.test(message)) return 'TIMEOUT/QUERY';
    if (['ECONNREFUSED', 'ECONNRESET', 'ENETUNREACH', 'EHOSTUNREACH', 'EPIPE'].includes(code))
      return 'NETWORK_FAILURE/' + code;
    if (code === '42501') return 'DATABASE/PERMISSION_DENIED';
    if (code === '57P03') return 'DATABASE/UNAVAILABLE';
    if (code === 'XX000') return 'DATABASE_OR_POOLER/XX000';
    if (message === 'Operator identity mismatch') return 'SESSION/IDENTITY_MISMATCH';
    if (message === 'Another provisioning run is active') return 'SESSION/LOCK_BUSY';
  }
  return 'UNCLASSIFIED/REDACTED';
}

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    ca: { type: 'string' }, 'verify-only': { type: 'boolean' }, 'check-input': { type: 'boolean' },
  } });
  const [host, vercelScript] = positionals;
  if (positionals.length !== 2 || !/^[a-z0-9][a-z0-9.-]*\.pooler\.supabase\.com$/.test(host)
    || process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0' || process.env.NODE_DEBUG || process.env.NODE_OPTIONS) {
    throw new Error('Invalid options');
  }
  const ca = values.ca ? await readFile(values.ca, 'utf8') : undefined;
  if (ca && !ca.startsWith('-----BEGIN CERTIFICATE-----')) throw new Error('Invalid CA file');
  if (values['check-input']) return;

  const connection = {
    host, database: 'postgres', ssl: { servername: host, rejectUnauthorized: true, minVersion: 'TLSv1.2', ...(ca ? { ca } : {}) },
    connectionTimeoutMillis: 8_000, query_timeout: 15_000, application_name: 'oddsup-analytics-provisioning',
  };
  const operator = new pg.Client({ ...connection, port: 5432, user: `postgres.${project}`, password: await readOperatorPassword() });
  operator.on('error', () => {});
  let pooler;
  let stage = 'Supabase operator connection';
  let roleChangeAttempted = false;
  let secretStored = false;
  let analyticsCaStored = false;
  try {
    await operator.connect();
    stage = 'operator identity and session lock';
    const { rows } = await operator.query(`select current_user as principal, current_database() as database,
      pg_try_advisory_lock(420173, 30017) as locked`);
    if (rows[0].principal !== 'postgres' || rows[0].database !== 'postgres') {
      throw new Error('Operator identity mismatch');
    }
    if (rows[0].locked !== true) throw new Error('Another provisioning run is active');
    stage = 'production baseline and effective privilege audit';
    await checkSwitch(operator);
    const migrations = await operator.query(`select count(*)::int as count from supabase_migrations.schema_migrations
      where version in ('20270101000000', '20270101205444')`);
    if (migrations.rows[0].count !== 2) throw new Error('Required production migrations missing');
    await audit(operator, false);
    await operator.query('begin');
    await setScopedLogControls(operator);
    await operator.query('rollback');
    console.log('Production migrations, disabled collection, ready=true, NOLOGIN, and scoped logging controls verified.');
    if (values['verify-only']) return;

    stage = 'Vercel Production environment preflight';
    const listArgs = ['env', 'ls', '--project', vercelProject];
    const listing = await vercel(vercelScript, listArgs);
    if (!listing.includes('NEXT_PUBLIC_SUPABASE_URL') || listing.includes(secretName)
      || listing.includes('PRODUCT_ANALYTICS_DATABASE_CA')) {
      throw new Error('An analytics environment variable already exists');
    }
    const password = randomBytes(32).toString('base64url');
    const poolerUser = `${role}.${project}`;

    stage = 'scoped login provisioning';
    await audit(operator, false);
    await operator.query('begin');
    await setScopedLogControls(operator);
    await operator.query('lock table oddsup_analytics.collection in share mode nowait');
    await checkSwitch(operator);
    roleChangeAttempted = true;
    await operator.query(`alter role ${role} login password '${buildScramVerifier(password)}'`);
    await operator.query('commit');

    stage = 'hosted transaction pooler TLS and isolation checks';
    pooler = new pg.Client({ ...connection, port: 6543, user: poolerUser, password });
    pooler.on('error', () => {});
    const eventId = await checkPooler(pooler);
    await pooler.end();
    pooler = undefined;
    await audit(operator, true);
    await checkSwitch(operator);
    const result = await operator.query('select exists(select 1 from oddsup_analytics.events where id = $1) as wrote', [eventId]);
    if (result.rows[0].wrote !== false) throw new Error('A disabled collector wrote an event');
    console.log('Hosted transaction pooler verified. Two approved functions work and table reads and cleanup are denied.');

    if (ca) {
      stage = 'Vercel Production CA configuration';
      await vercel(vercelScript, ['env', 'add', 'PRODUCT_ANALYTICS_DATABASE_CA', '--environment', 'production',
        '--type', 'config', '--project', vercelProject, '--yes'], ca);
      analyticsCaStored = true;
    }
    stage = 'Vercel Production-only analytics secret';
    const url = `postgresql://${poolerUser}:${password}@${host}:6543/postgres`;
    await vercel(vercelScript, ['env', 'add', secretName, '--environment', 'production',
      '--type', 'secret', '--project', vercelProject, '--yes'], url);
    const stored = (await vercel(vercelScript, listArgs)).split(/\r?\n/).filter((line) => line.includes(secretName));
    if (stored.length !== 1 || !/\bSecret\s+Production\s/.test(stored[0])) {
      throw new Error('The secret is not verified as Production-only');
    }
    secretStored = true;
    console.log('Production-only analytics secret configured. Collection remains disabled.');
  } catch (error) {
    console.error(`Stopped at ${stage} [${safeDiagnostic(error)}].`);
    if (roleChangeAttempted && !secretStored) {
      try {
        await pooler?.end();
        pooler = undefined;
        await operator.query('rollback');
        await operator.query(`alter role ${role} nologin password null`);
        await audit(operator, false);
        console.error('Scoped role restored to NOLOGIN with no password.');
      } catch {
        console.error('Could not verify role rollback. Use the operator runbook before retrying.');
      }
    }
    if (analyticsCaStored || stage.startsWith('Vercel Production CA') || stage.startsWith('Vercel Production-only')) {
      console.error('Check the Vercel Production variable names before retrying. A timed-out request can still create a variable.');
    }
    process.exitCode = 1;
  } finally {
    await pooler?.end().catch(() => {});
    await operator.end().catch(() => {});
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`Provisioning input or local configuration failed [${safeDiagnostic(error)}].`);
    process.exitCode = 1;
  });
}
