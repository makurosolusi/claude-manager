import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { childLaunch } from "../src/host/manager.spawn.ts";
import { claudeDir } from "../src/app.paths.ts";
import { explain, resetTestGate, testConnection, TEST_COOLDOWN_MS } from "../src/claude/connection.check.ts";
import { connectionEnv, withConnection } from "../src/claude/connection.env.ts";
import { connectionPath, connectionView, readConnection, saveConnection } from "../src/claude/connection.store.ts";
import { openDb } from "../src/db/db.schema.ts";
import { makeClaudeConnectionModule } from "../src/server/claude.connection.api.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { useTempHome } from "./test.home.ts";
import { expectMode } from "./test.platform.ts";

useTempHome();
beforeEach(resetTestGate);
const SECRET = "sk-test-secret-token-abcd"; // test-only
const URL_OK = "https://proxy.example.test";

describe("store", () => {
  test("unset reads as the Claude account and no file", () => {
    expect(readConnection()).toBeNull();
    expect(connectionView()).toMatchObject({ mode: "account", configured: false, tokenSet: false, etag: "none" });
  });

  test("the file is 0600 and the view never carries the token", () => {
    const v = saveConnection({ mode: "custom", baseUrl: `${URL_OK}/`, token: SECRET }, "none");
    expectMode(connectionPath(), 0o600);
    expect(v).toMatchObject({ mode: "custom", baseUrl: URL_OK, tokenSet: true, tokenLast4: "abcd" });
    expect(JSON.stringify(v)).not.toContain(SECRET);
    expect(JSON.stringify(connectionView())).not.toContain(SECRET);
    expect(readFileSync(connectionPath(), "utf8")).toContain(SECRET); // stored, just never served
  });

  test("a stale etag is refused; an omitted token is kept; null removes it", () => {
    const v1 = saveConnection({ mode: "custom", baseUrl: URL_OK, token: SECRET }, "none");
    expect(() => saveConnection({ mode: "account" }, "none")).toThrow(/changed outside/);
    const v2 = saveConnection({ mode: "account" }, v1.etag);
    expect(readConnection()).toEqual({ mode: "account", baseUrl: URL_OK, token: SECRET });
    expect(() => saveConnection({ mode: "custom", token: null }, v2.etag)).toThrow(/needs both/);
    expect(saveConnection({ mode: "account", token: null }, v2.etag).tokenSet).toBe(false);
  });

  test("URL rules: https only, http for localhost, no credentials", () => {
    const save = (baseUrl: string) => () => saveConnection({ mode: "custom", baseUrl, token: SECRET }, "none");
    expect(save("http://proxy.example.test")).toThrow(/https/);
    expect(save("https://user:pw@proxy.example.test")).toThrow(/not in the URL/);
    expect(save("not a url")).toThrow(/valid URL/);
    expect(save("http://localhost:8080")).not.toThrow();
  });

  test("a bad token is refused without quoting it", () => {
    expect(() => saveConnection({ mode: "custom", baseUrl: URL_OK, token: "has space" }, "none")).toThrow(/spaces/);
    try {
      saveConnection({ mode: "custom", baseUrl: URL_OK, token: "has space" }, "none");
    } catch (err) {
      expect((err as Error).message).not.toContain("has space");
    }
  });
});

describe("store hardening", () => {
  test("a saved token is not reused for another host, but is for the same host", () => {
    const v = saveConnection({ mode: "custom", baseUrl: URL_OK, token: SECRET }, "none");
    expect(() => saveConnection({ mode: "custom", baseUrl: "https://other.example.test" }, v.etag)).toThrow(/host changed/);
    expect(saveConnection({ mode: "custom", baseUrl: `${URL_OK}/v1` }, v.etag).tokenSet).toBe(true);
    const moved = saveConnection({ mode: "custom", baseUrl: "https://other.example.test", token: "fresh-token-value-1" }, connectionView().etag);
    expect(moved.tokenLast4).toBe("ue-1");
  });

  test("a trailing ? or # is dropped from the URL", () => {
    expect(saveConnection({ mode: "custom", baseUrl: `${URL_OK}/?`, token: SECRET }, "none").baseUrl).toBe(URL_OK);
  });

  test("a stale .tmp from a crashed write is swept on the next save; a fresh one stays", () => {
    mkdirSync(dirname(connectionPath()), { recursive: true });
    const old = `${connectionPath()}.1.old.tmp`;
    const fresh = `${connectionPath()}.2.new.tmp`;
    writeFileSync(old, "x");
    writeFileSync(fresh, "x");
    utimesSync(old, new Date(0), new Date(0));
    saveConnection({ mode: "account" }, "none");
    expect(() => statSync(old)).toThrow();
    expect(statSync(fresh).isFile()).toBe(true);
  });

  test("the view names settings.json env overrides and an API key in the environment, never their values", () => {
    mkdirSync(claudeDir(), { recursive: true });
    writeFileSync(`${claudeDir()}/settings.json`, JSON.stringify({ env: { ANTHROPIC_BASE_URL: "https://secret-host.example.test", FOO: "1" } }));
    const saved = process.env.ANTHROPIC_API_KEY;
    process.env.ANTHROPIC_API_KEY = "k-test"; // test-only
    try {
      const v = connectionView();
      expect(v.settingsEnv).toEqual(["ANTHROPIC_BASE_URL"]);
      expect(v.envApiKey).toBe(true);
      expect(JSON.stringify(v)).not.toContain("secret-host");
    } finally {
      if (saved === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = saved;
    }
  });
});

describe("env builder", () => {
  const base = { PATH: "/bin", ANTHROPIC_API_KEY: "k", ANTHROPIC_AUTH_TOKEN: "t", ANTHROPIC_BASE_URL: "https://old" };

  test("never configured: the environment is passed through untouched", () => {
    expect(connectionEnv(base, null)).toBe(base);
    expect(withConnection(base)).toBe(base);
  });

  test("account drops the routing variables and keeps ANTHROPIC_API_KEY", () => {
    const more = { ...base, ANTHROPIC_CUSTOM_HEADERS: "x: y", CLAUDE_CODE_USE_BEDROCK: "1", CLAUDE_CODE_USE_VERTEX: "1" };
    expect(connectionEnv(more, { mode: "account", baseUrl: URL_OK, token: SECRET })).toEqual({ PATH: "/bin", ANTHROPIC_API_KEY: "k" });
  });

  test("custom sets URL and token and drops the API key, headers, Bedrock and Vertex; the input is not modified", () => {
    const more = { ...base, ANTHROPIC_CUSTOM_HEADERS: "x: y", CLAUDE_CODE_USE_BEDROCK: "1", CLAUDE_CODE_USE_VERTEX: "1" };
    const out = connectionEnv(more, { mode: "custom", baseUrl: URL_OK, token: SECRET });
    expect(out).toEqual({ PATH: "/bin", ANTHROPIC_BASE_URL: URL_OK, ANTHROPIC_AUTH_TOKEN: SECRET });
    expect(base.ANTHROPIC_API_KEY).toBe("k");
  });

  test("withConnection reads the saved file at every call", () => {
    saveConnection({ mode: "custom", baseUrl: URL_OK, token: SECRET }, "none");
    expect(withConnection(base).ANTHROPIC_AUTH_TOKEN).toBe(SECRET);
  });

  test("a saved connection reaches the spawn through childLaunch, and a later save applies to the next spawn", () => {
    const launch = () => childLaunch({ claudeBin: ["claude"], id: "m1", agent: "a", mode: "new", mcpConfig: "/x.json", env: { PATH: "/bin", ANTHROPIC_API_KEY: "k" } }).env;
    expect(launch().ANTHROPIC_API_KEY).toBe("k"); // never configured: untouched
    const v = saveConnection({ mode: "custom", baseUrl: URL_OK, token: SECRET }, "none");
    expect(launch()).toMatchObject({ ANTHROPIC_BASE_URL: URL_OK, ANTHROPIC_AUTH_TOKEN: SECRET });
    expect(launch().ANTHROPIC_API_KEY).toBeUndefined();
    saveConnection({ mode: "account" }, v.etag);
    expect(launch().ANTHROPIC_AUTH_TOKEN).toBeUndefined();
  });

  test("an incomplete custom file fails closed with a message that names the fix", () => {
    expect(() => connectionEnv(base, { mode: "custom", baseUrl: URL_OK })).toThrow(/Claude page/);
  });
});

describe("test connection", () => {
  const ok = JSON.stringify({ is_error: false, result: "pong" });
  test("runs claude with the draft env and reports success", async () => {
    let seen: Record<string, string> = {};
    const r = await testConnection({ baseUrl: URL_OK, token: SECRET }, { claudeBin: "claude-x", run: async (argv, o) => { seen = o.env; expect(argv[0]).toBe("claude-x"); return { code: 0, stdout: ok, stderr: "" }; } });
    expect(r.ok).toBe(true);
    expect(seen.ANTHROPIC_BASE_URL).toBe(URL_OK);
    expect(seen.ANTHROPIC_AUTH_TOKEN).toBe(SECRET);
  });

  test("a rejected token is explained in plain words and never echoed", async () => {
    const r = await testConnection({ baseUrl: URL_OK, token: SECRET }, { run: async () => ({ code: 1, stdout: JSON.stringify({ is_error: true, result: `401 invalid token ${SECRET}` }), stderr: "" }) });
    expect(r.ok).toBe(false);
    expect(r.message).toContain("rejected the token");
    expect(JSON.stringify(r)).not.toContain(SECRET);
  });

  test("a spawn failure is reported without the token; explain covers the usual causes", async () => {
    const r = await testConnection({ baseUrl: URL_OK, token: SECRET }, { run: async () => { throw new Error(`boom ${SECRET}`); } });
    expect(JSON.stringify(r)).not.toContain(SECRET);
    expect(explain("getaddrinfo ENOTFOUND x")).toContain("Could not reach");
    expect(explain("timed out after 45000 ms")).toContain("No answer");
  });

  test("remote text is never echoed: unmatched failures get a fixed message", async () => {
    const r = await testConnection({ baseUrl: URL_OK, token: SECRET }, { run: async () => ({ code: 1, stdout: "", stderr: `<script>alert(1)</script> ${Buffer.from(SECRET).toString("base64")} ${SECRET.slice(-8)}` }) });
    expect(r).toEqual({ ok: false, message: "Claude Code could not complete a test request. Check the base URL and the token." });
  });

  test("the saved token is not sent to a different host", async () => {
    saveConnection({ mode: "custom", baseUrl: URL_OK, token: SECRET }, "none");
    let ran = false;
    await expect(testConnection({ baseUrl: "https://other.example.test" }, { run: async () => { ran = true; return { code: 0, stdout: ok, stderr: "" }; } })).rejects.toThrow(/host changed/);
    expect(ran).toBe(false);
  });

  test("one test at a time, and a cooldown after each", async () => {
    let release = () => {};
    const slow = () => new Promise<{ code: number; stdout: string; stderr: string }>((r) => { release = () => r({ code: 0, stdout: ok, stderr: "" }); });
    const first = testConnection({ baseUrl: URL_OK, token: SECRET }, { run: slow });
    await expect(testConnection({ baseUrl: URL_OK, token: SECRET }, { run: slow })).rejects.toThrow(/just ran/);
    release();
    expect((await first).ok).toBe(true);
    await expect(testConnection({ baseUrl: URL_OK, token: SECRET }, { run: slow })).rejects.toThrow(/just ran/);
    expect(TEST_COOLDOWN_MS).toBeGreaterThan(0);
  });

  test("falls back to the saved token when the draft omits it", async () => {
    saveConnection({ mode: "custom", baseUrl: URL_OK, token: SECRET }, "none");
    let tok = "";
    await testConnection({}, { run: async (_a, o) => { tok = o.env.ANTHROPIC_AUTH_TOKEN!; return { code: 0, stdout: ok, stderr: "" }; } });
    expect(tok).toBe(SECRET);
  });
});

describe("api", () => {
  const PORT = 5791;
  const BASE = `http://127.0.0.1:${PORT}`;
  const TOKEN = "t".repeat(64); // test-only
  const RW: WriteSession = { readOnly: false, token: TOKEN };
  let db: Database;
  beforeEach(() => { db = openDb(); });
  afterEach(() => db.close());
  const call = async (path: string, init?: RequestInit, session: WriteSession = RW) => (await handleRequest(new Request(`${BASE}${path}`, init), db, PORT, undefined, session))!;
  const put = (body: unknown, etag?: string, session?: WriteSession) =>
    call("/api/claude/connection", { method: "PUT", headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json", ...(etag ? { "if-match": etag } : {}) }, body: JSON.stringify(body) }, session);

  test("PUT saves, GET answers masked, and no response contains the token", async () => {
    const res = await put({ mode: "custom", baseUrl: URL_OK, token: SECRET }, "none");
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain(SECRET);
    const got = await (await call("/api/claude/connection")).text();
    expect(got).not.toContain(SECRET);
    expect(JSON.parse(got)).toMatchObject({ mode: "custom", tokenSet: true, tokenLast4: "abcd" });
  });

  const post = (body: unknown, etag?: string, session?: WriteSession) =>
    call("/api/claude/connection/test", { method: "POST", headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json", ...(etag ? { "if-match": etag } : {}) }, body: JSON.stringify(body) }, session);

  test("/test is guarded like a write: 403 read-only, 428 without If-Match, 412 when stale, 400 for a bad URL", async () => {
    expect((await post({ baseUrl: URL_OK, token: SECRET }, "none", { readOnly: true, token: null })).status).toBe(403);
    expect((await post({ baseUrl: URL_OK, token: SECRET })).status).toBe(428);
    expect((await post({ baseUrl: URL_OK, token: SECRET }, "stale")).status).toBe(412);
    expect((await post({ baseUrl: "http://evil.example.test", token: SECRET }, "none")).status).toBe(400);
  });

  test("/test answers 429 with a plain message while the cooldown runs", async () => {
    const mod = makeClaudeConnectionModule({ run: async () => ({ code: 0, stdout: JSON.stringify({ is_error: false }), stderr: "" }) });
    const req = () => new Request(`${BASE}/api/claude/connection/test`, { method: "POST", headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json", "if-match": "none" }, body: JSON.stringify({ baseUrl: URL_OK, token: SECRET }) });
    expect((await mod.write(req(), db, "/api/claude/connection/test", RW, PORT)).status).toBe(200);
    const res = await mod.write(req(), db, "/api/claude/connection/test", RW, PORT);
    expect(res.status).toBe(429);
    expect(((await res.json()) as { error: string }).error).toContain("Wait a few seconds");
  });

  test("PUT refuses a saved token for a new host with 400", async () => {
    const v = (await (await put({ mode: "custom", baseUrl: URL_OK, token: SECRET }, "none")).json()) as { etag: string };
    expect((await put({ mode: "custom", baseUrl: "https://other.example.test" }, v.etag)).status).toBe(400);
  });

  test("guards: missing If-Match 428, stale 412, bad input 400, read-only 403", async () => {
    expect((await put({ mode: "account" })).status).toBe(428);
    expect((await put({ mode: "account" }, "stale")).status).toBe(412);
    expect((await put({ mode: "custom", baseUrl: "http://evil.example.test", token: SECRET }, "none")).status).toBe(400);
    expect((await put({ mode: "account" }, "none", { readOnly: true, token: null })).status).toBe(403);
    expect(readConnection()).toBeNull();
  });
});
