import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync, statSync } from "node:fs";
import { explain, testConnection } from "../src/claude/connection.check.ts";
import { connectionEnv, withConnection } from "../src/claude/connection.env.ts";
import { connectionPath, connectionView, readConnection, saveConnection } from "../src/claude/connection.store.ts";
import { openDb } from "../src/db/db.schema.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const SECRET = "sk-test-secret-token-abcd"; // test-only
const URL_OK = "https://proxy.example.test";

describe("store", () => {
  test("unset reads as the Claude account and no file", () => {
    expect(readConnection()).toBeNull();
    expect(connectionView()).toMatchObject({ mode: "account", configured: false, tokenSet: false, etag: "none" });
  });

  test("the file is 0600 and the view never carries the token", () => {
    const v = saveConnection({ mode: "custom", baseUrl: `${URL_OK}/`, token: SECRET }, "none");
    expect(statSync(connectionPath()).mode & 0o777).toBe(0o600);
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

describe("env builder", () => {
  const base = { PATH: "/bin", ANTHROPIC_API_KEY: "k", ANTHROPIC_AUTH_TOKEN: "t", ANTHROPIC_BASE_URL: "https://old" };

  test("never configured: the environment is passed through untouched", () => {
    expect(connectionEnv(base, null)).toBe(base);
    expect(withConnection(base)).toBe(base);
  });

  test("account drops the three variables", () => {
    expect(connectionEnv(base, { mode: "account", baseUrl: URL_OK, token: SECRET })).toEqual({ PATH: "/bin" });
  });

  test("custom sets URL and token and drops the API key; the input is not modified", () => {
    const out = connectionEnv(base, { mode: "custom", baseUrl: URL_OK, token: SECRET });
    expect(out).toEqual({ PATH: "/bin", ANTHROPIC_BASE_URL: URL_OK, ANTHROPIC_AUTH_TOKEN: SECRET });
    expect(base.ANTHROPIC_API_KEY).toBe("k");
  });

  test("withConnection reads the saved file at every call", () => {
    saveConnection({ mode: "custom", baseUrl: URL_OK, token: SECRET }, "none");
    expect(withConnection(base).ANTHROPIC_AUTH_TOKEN).toBe(SECRET);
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

  test("guards: missing If-Match 428, stale 412, bad input 400, read-only 403", async () => {
    expect((await put({ mode: "account" })).status).toBe(428);
    expect((await put({ mode: "account" }, "stale")).status).toBe(412);
    expect((await put({ mode: "custom", baseUrl: "http://evil.example.test", token: SECRET }, "none")).status).toBe(400);
    expect((await put({ mode: "account" }, "none", { readOnly: true, token: null })).status).toBe(403);
    expect(readConnection()).toBeNull();
  });
});
