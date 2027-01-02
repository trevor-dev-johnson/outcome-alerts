import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { resolve } from "node:path";
import { AuthClient } from "@supabase/supabase-js";
import { Pool } from "pg";

function localMailSink() {
  const messages: string[] = [];
  const server = createServer((socket) => {
    socket.setEncoding("utf8");
    socket.on("error", () => socket.destroy());
    socket.write("220 localhost test SMTP\r\n");
    let buffer = "";
    let message: string[] | null = null;
    socket.on("data", (chunk) => {
      buffer += chunk;
      for (let eol = buffer.indexOf("\r\n"); eol >= 0; eol = buffer.indexOf("\r\n")) {
        const line = buffer.slice(0, eol);
        buffer = buffer.slice(eol + 2);
        if (message !== null) {
          if (line === ".") {
            messages.push(message.join("\r\n"));
            message = null;
            socket.write("250 queued\r\n");
          } else {
            message.push(line);
          }
        } else if (line === "DATA") {
          message = [];
          socket.write("354 end with a dot\r\n");
        } else if (line === "QUIT") {
          socket.end("221 goodbye\r\n");
        } else {
          socket.write("250 localhost\r\n");
        }
      }
    });
  });
  return { server, messages };
}

async function main() {
  const [authBinary, authMigrations, databasePortArg, apiPortArg] = process.argv.slice(2);
  const [databasePort, apiPort] = [Number(databasePortArg), Number(apiPortArg)];
  if (!authBinary || !authMigrations || [databasePort, apiPort].some(
    (port) => !Number.isInteger(port) || port < 1024 || port > 65535)) {
    throw new Error("Specify the standalone Auth binary, its migrations directory and two local ports");
  }
  const database = `analytics_auth_${randomUUID().replace(/-/g, "")}`;
  const connection = { host: "127.0.0.1", port: databasePort, user: "postgres", max: 1 };
  const admin = new Pool({ ...connection, database: "postgres" });
  const productDb = new Pool({ ...connection, database });
  const { server: smtp, messages } = localMailSink();
  let auth: ChildProcess | undefined;
  let created = false;
  let authOutput = "";
  try {
    const version = await admin.query("show server_version_num");
    assert.equal(version.rows[0].server_version_num, "170006");
    // The fixture HBA trusts this role on loopback only for the disposable server.
    await admin.query(`create database ${database} owner supabase_auth_admin`);
    created = true;
    await productDb.query("create schema auth authorization supabase_auth_admin");
    // Standalone Auth's runtime uses unqualified table names on this connection.
    await productDb.query(`alter role supabase_auth_admin in database ${database} set search_path to auth, public`);
    smtp.listen(0, "127.0.0.1");
    await once(smtp, "listening");
    const smtpAddress = smtp.address();
    if (!smtpAddress || typeof smtpAddress === "string") throw new Error("Local SMTP did not bind");
    const base = `http://127.0.0.1:${apiPort}`;
    const redirect = `${base}/auth/callback`;
    const authProcess = spawn(resolve(authBinary), [], {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        NODE_ENV: "test",
        PATH: process.env.PATH,
        SYSTEMROOT: process.env.SYSTEMROOT,
        GOTRUE_API_HOST: "127.0.0.1",
        PORT: String(apiPort),
        API_EXTERNAL_URL: base,
        GOTRUE_SITE_URL: base,
        GOTRUE_URI_ALLOW_LIST: redirect,
        GOTRUE_DB_DRIVER: "postgres",
        DATABASE_URL: `postgresql://supabase_auth_admin@127.0.0.1:${databasePort}/${database}?sslmode=disable`,
        DB_NAMESPACE: "auth",
        GOTRUE_DB_MIGRATIONS_PATH: resolve(authMigrations),
        GOTRUE_JWT_SECRET: randomBytes(40).toString("hex"),
        GOTRUE_JWT_AUD: "authenticated",
        GOTRUE_JWT_DEFAULT_GROUP_NAME: "authenticated",
        GOTRUE_EXTERNAL_EMAIL_ENABLED: "true",
        GOTRUE_DISABLE_SIGNUP: "false",
        GOTRUE_MAILER_AUTOCONFIRM: "true",
        GOTRUE_SMTP_HOST: "127.0.0.1",
        GOTRUE_SMTP_PORT: String(smtpAddress.port),
        GOTRUE_SMTP_ADMIN_EMAIL: "auth@oddsup.test",
        GOTRUE_SMTP_MAX_FREQUENCY: "0s",
        GOTRUE_MAILER_URLPATHS_MAGIC_LINK: "/verify",
        GOTRUE_LOG_LEVEL: "error",
      },
    });
    auth = authProcess;
    let authStartError: Error | undefined;
    authProcess.on("error", (error) => { authStartError = error; });
    for (const output of [authProcess.stdout, authProcess.stderr]) output.on("data", (chunk) => {
      authOutput = (authOutput + String(chunk)).slice(-5000);
    });
    const healthy = await poll(async () => {
      if (authStartError) throw authStartError;
      if (authProcess.exitCode !== null) {
        // Startup logs are limited to the local fixture and captured before any signup.
        throw new Error(`Local Auth exited during startup: ${authOutput}`);
      }
      return await fetch(`${base}/health`).then((response) => response.ok, () => false) ? true : null;
    });
    assert.equal(healthy, true, "Local Auth did not become healthy");

    // The platform auth.uid helper is part of Supabase Postgres, separate from the standalone Auth server.
    await productDb.query(`create or replace function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
    $$`);
    await productDb.query(await readFile(resolve("supabase/migrations/20260912000000_initial_schema.sql"), "utf8"));
    await productDb.query("grant execute on function public.handle_new_user() to public, anon, authenticated, service_role");
    const getClient = () => {
      const store = new Map<string, string>();
      return new AuthClient({
        url: base, flowType: "pkce", detectSessionInUrl: false, autoRefreshToken: false,
        storage: {
          getItem: (key) => store.get(key) ?? null,
          setItem: (key, value) => { store.set(key, value); },
          removeItem: (key) => { store.delete(key); },
        },
      });
    };
    const password = randomBytes(18).toString("hex");
    const existing = { email: "returning@oddsup.test", password };
    const checkAuth = (error: { message: string } | null, operation: string) => {
      if (!error) return;
      // Report only the database error category from fixture logs.
      const details = authOutput.match(/(?:ERROR: [^\"]{1,180} \(SQLSTATE [0-9A-Z]+\)|SQLSTATE [0-9A-Z]+)/g);
      throw new Error(`${operation}: ${error.message}${details ? ` (${details.at(-1)})` : ""}`);
    };
    const before = await getClient().signUp(existing);
    checkAuth(before.error, "Signup on the original ACL failed");
    const existingId = before.data.user?.id;
    assert.ok(existingId);
    await productDb.query(await readFile(resolve("supabase/migrations/20270101205444_restrict_handle_new_user_execute.sql"), "utf8"));

    const fresh = await getClient().signUp({ email: "new@oddsup.test", password });
    checkAuth(fresh.error, "Signup on the restricted ACL failed");
    const freshId = fresh.data.user?.id;
    assert.ok(freshId);
    const profiles = await productDb.query("select id from public.profiles where id in ($1, $2)", [existingId, freshId]);
    assert.equal(profiles.rowCount, 2, "The installed trigger must create both profiles");

    const login = await getClient().signInWithPassword(existing);
    checkAuth(login.error, "Existing password login failed");
    assert.equal(login.data.user?.id, existingId);

    async function signInByLink(email: string, shouldCreateUser: boolean) {
      const magic = getClient();
      const nextMessage = messages.length;
      const sent = await magic.signInWithOtp({ email, options: { shouldCreateUser, emailRedirectTo: redirect } });
      checkAuth(sent.error, "Magic-link request failed");
      const link = await poll(() => {
        const body = messages[nextMessage]?.replace(/=\r?\n/g, "").replace(/=3D/g, "=").replace(/&amp;/g, "&");
        return body?.match(/https?:\/\/127\.0\.0\.1:\d+\/verify\?[^"\s<>]+/)?.[0] ?? null;
      });
      if (!link) throw new Error("No magic link arrived in the local SMTP sink");
      const verifyUrl = new URL(link);
      if (verifyUrl.origin !== base) throw new Error("Magic link escaped the fixture");
      const response = await fetch(verifyUrl, { redirect: "manual" });
      const location = response.headers.get("location");
      if (!location) throw new Error("Magic-link verification did not redirect");
      const callback = new URL(location);
      const code = callback.searchParams.get("code");
      if (callback.origin !== base || callback.pathname !== "/auth/callback" || !code) {
        throw new Error("Magic-link verification did not return a local PKCE code");
      }
      const exchanged = await magic.exchangeCodeForSession(code);
      checkAuth(exchanged.error, "PKCE code exchange failed under the restricted ACL");
      assert.ok(exchanged.data.session, "PKCE exchange did not establish a session");
      return exchanged.data.user?.id;
    }

    assert.equal(await signInByLink(existing.email, false), existingId);
    const passwordlessId = await signInByLink("passwordless@oddsup.test", true);
    assert.ok(passwordlessId);
    assert.equal((await productDb.query("select id from public.profiles where id=$1", [passwordlessId])).rowCount, 1);
    console.log("Standalone Supabase Auth passed password and PKCE magic-link registration, automatic profiles, and both existing-account login paths.");
  } finally {
    if (auth?.pid && auth.exitCode === null) {
      const exited = once(auth, "exit");
      auth.kill();
      await exited;
    }
    if (smtp.listening) await new Promise<void>((done) => smtp.close(() => done()));
    await productDb.end();
    if (created) await admin.query(`drop database ${database}`);
    await admin.end();
  }
}

async function poll<T>(operation: () => T | Promise<T>) {
  for (let attempts = 0; attempts < 80; attempts++) {
    const result = await operation();
    if (result) return result;
    await new Promise((done) => setTimeout(done, 250));
  }
  return null;
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Local Supabase Auth smoke test failed");
  process.exitCode = 1;
});
