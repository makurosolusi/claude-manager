import { beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { readWork, workLogPath } from "../src/work/work.log.ts";
import { backupsDir, CONNECTION_BACKUPS } from "../src/claude/connection.backup.ts";
import { explain, probeConnection, resetTestGate, testConnection, TEST_COOLDOWN_MS } from "../src/claude/connection.check.ts";
import { entryEnv } from "../src/claude/connection.env.ts";
import { fingerprint } from "../src/claude/connection.fingerprint.ts";
import { connectionPath, loadList, readConnection, readList, StaleConnectionError, writeList } from "../src/claude/connection.store.ts";
import { markFailure } from "../src/claude/connections.state.ts";
import { spawnEnv } from "../src/claude/connections.spawn.ts";
import type { ConnEntry, ConnList } from "../src/claude/connections.types.ts";
import { backupsView, restoreBackup } from "../src/claude/connections.view.ts";
import { useTempHome } from "./test.home.ts";
import { expectMode } from "./test.platform.ts";

useTempHome();
beforeEach(resetTestGate);
const SECRET = "sk-test-secret-token-abcd"; // test-only
const URL_OK = "https://proxy.example.test"; // test-only
const tok = (id: string, token = `${SECRET}-${id}`): ConnEntry => ({ id, name: id.toUpperCase(), kind: "token", baseUrl: URL_OK, token, tokenSetAt: "2026-12-01T00:00:00.000Z" });
const listOf = (...entries: ConnEntry[]): ConnList => ({ version: 2, mode: "auto", setAt: "2026-12-01T00:00:00.000Z", source: "ui", entries });
const writeV1 = (o: unknown) => {
  mkdirSync(dirname(connectionPath()), { recursive: true });
  writeFileSync(connectionPath(), JSON.stringify(o));
};
const backups = () => { try { return readdirSync(backupsDir()).sort(); } catch { return []; } };

describe("fingerprint", () => {
  test("last 4 plus 8 hex of sha256, no tail for short tokens, never the token", () => {
    expect(fingerprint(SECRET)).toMatch(/^…abcd·[0-9a-f]{8}$/);
    expect(fingerprint("short-tok")).toMatch(/^·[0-9a-f]{8}$/);
    expect(fingerprint(SECRET)).not.toContain(SECRET.slice(0, 8));
    expect(fingerprint(`${SECRET}x`)).not.toBe(fingerprint(SECRET));
  });
});

describe("migration from v1", () => {
  test("a custom file reads as one token entry 'Default' and is not rewritten by reading", () => {
    writeV1({ mode: "custom", baseUrl: URL_OK, token: SECRET });
    const before = readFileSync(connectionPath(), "utf8");
    const a = readList();
    expect(a).toMatchObject({ version: 2, mode: "auto", source: "migrated", entries: [{ id: "default", name: "Default", kind: "token", baseUrl: URL_OK, token: SECRET }] });
    expect(readList()).toEqual(a); // idempotent
    expect(readFileSync(connectionPath(), "utf8")).toBe(before);
    expect(backups()).toEqual([]);
  });

  test("an account file reads as one login entry", () => {
    writeV1({ mode: "account", baseUrl: URL_OK, token: SECRET });
    expect(readList().entries).toEqual([expect.objectContaining({ id: "login", kind: "login" })]);
    expect(JSON.stringify(readList())).not.toContain(SECRET);
  });

  test("the first save writes v2 and keeps the v1 text as a backup", () => {
    writeV1({ mode: "custom", baseUrl: URL_OK, token: SECRET });
    const v1 = readFileSync(connectionPath(), "utf8");
    const { list, etag } = loadList();
    writeList({ ...list, source: "ui", entries: [...list.entries, tok("b")] }, etag);
    expect(JSON.parse(readFileSync(connectionPath(), "utf8"))).toMatchObject({ version: 2, entries: [{ id: "default" }, { id: "b" }] });
    expect(backups()).toHaveLength(1);
    expect(readFileSync(join(backupsDir(), backups()[0]!), "utf8")).toBe(v1);
  });

  test("a malformed file is a conflict that names the file, never its content", () => {
    writeV1({ version: 2, mode: "auto", entries: [{ id: "x", name: "X", kind: "token", baseUrl: URL_OK }] });
    expect(() => readList()).toThrow(/needs baseUrl and token/);
    writeFileSync(connectionPath(), `{"token":"${SECRET}"`);
    let msg = "";
    try { readList(); } catch (err) { msg = (err as Error).message; }
    expect(msg).toContain("not valid JSON");
    expect(msg).not.toContain(SECRET);
  });
});

describe("store, backups and restore", () => {
  test("files are 0600 and folders 0700; a stale etag is refused", () => {
    const e1 = writeList(listOf(tok("a")), "none");
    writeList(listOf(tok("a"), tok("b")), e1);
    expectMode(connectionPath(), 0o600);
    expectMode(backupsDir(), 0o700);
    expectMode(join(backupsDir(), backups()[0]!), 0o600);
    expect(() => writeList(listOf(), e1)).toThrow(StaleConnectionError);
  });

  test("every write backs up the previous version; only the last 5 are kept", () => {
    let etag = "none";
    for (let i = 0; i < CONNECTION_BACKUPS + 3; i++) etag = writeList(listOf(tok(`e${i}`)), etag);
    expect(backups()).toHaveLength(CONNECTION_BACKUPS);
    const names = backupsView().map((b) => b.names[0]);
    expect(names).toEqual(["E6", "E5", "E4", "E3", "E2"]); // newest first: the versions before the current E7
  });

  test("the backups view shows names and fingerprints only", () => {
    const e = writeList(listOf(tok("a", SECRET)), "none");
    writeList(listOf(), e);
    const v = backupsView();
    expect(v[0]).toMatchObject({ names: ["A"], fingerprints: [fingerprint(SECRET)] });
    expect(JSON.stringify(v)).not.toContain(SECRET);
  });

  test("restore brings a backup back, backs up the current list first, and refuses a bad id or stale etag", () => {
    const e1 = writeList(listOf(tok("a", SECRET)), "none");
    const e2 = writeList(listOf(tok("broken", "agent-wrote-this-token")), e1);
    const id = backupsView()[0]!.id;
    expect(() => restoreBackup(id, "stale")).toThrow(StaleConnectionError);
    expect(() => restoreBackup("../../etc/passwd", e2)).toThrow(/backup id/);
    restoreBackup(id, e2);
    expect(readList()).toMatchObject({ source: "restore", entries: [{ id: "a", token: SECRET }] });
    expect(backupsView()[0]!.names).toEqual(["BROKEN"]);
  });

  test("a stale .tmp from a crashed write is swept on the next save; a fresh one stays", () => {
    mkdirSync(dirname(connectionPath()), { recursive: true });
    const old = `${connectionPath()}.1.old.tmp`;
    const fresh = `${connectionPath()}.2.new.tmp`;
    writeFileSync(old, "x");
    writeFileSync(fresh, "x");
    utimesSync(old, new Date(0), new Date(0));
    writeList(listOf(), "none");
    expect(() => statSync(old)).toThrow();
    expect(statSync(fresh).isFile()).toBe(true);
  });
});

describe("env builder", () => {
  const base = { PATH: "/bin", ANTHROPIC_API_KEY: "k", ANTHROPIC_AUTH_TOKEN: "t", ANTHROPIC_BASE_URL: "https://old", ANTHROPIC_CUSTOM_HEADERS: "x: y", CLAUDE_CODE_USE_BEDROCK: "1" };

  test("inherited credentials go, other settings stay; a token entry sets its URL and token; the input is not modified", () => {
    const kept = { PATH: "/bin", ANTHROPIC_CUSTOM_HEADERS: "x: y", CLAUDE_CODE_USE_BEDROCK: "1" };
    expect(entryEnv(base, tok("a", SECRET))).toEqual({ ...kept, ANTHROPIC_BASE_URL: URL_OK, ANTHROPIC_AUTH_TOKEN: SECRET });
    expect(entryEnv(base, { id: "l", name: "L", kind: "login", tokenSetAt: "" })).toEqual(kept);
    expect(base.ANTHROPIC_AUTH_TOKEN).toBe("t");
  });

  test("spawnEnv (one-shot, auth): empty list = bare env; the picked entry; a dead entry is never used", () => {
    expect(spawnEnv(base)).toEqual(entryEnv(base, { id: "l", name: "L", kind: "login", tokenSetAt: "" }));
    expect(readConnection()).toBeNull();
    const e = writeList(listOf(tok("a", SECRET), tok("b", "sk-second-token-wxyz")), "none");
    expect(spawnEnv(base)).toMatchObject({ ANTHROPIC_BASE_URL: URL_OK, ANTHROPIC_AUTH_TOKEN: SECRET });
    markFailure(tok("a", SECRET), { kind: "rejected" });
    expect(spawnEnv(base).ANTHROPIC_AUTH_TOKEN).toBe("sk-second-token-wxyz");
    markFailure(tok("b", "sk-second-token-wxyz"), { kind: "rejected" });
    expect(() => spawnEnv(base)).toThrow(/no Claude connection is usable/);
    expect(() => readConnection()).toThrow(/no Claude connection is usable/);
    expect(e).not.toBe("none");
  });
});

describe("test connection", () => {
  const ok = JSON.stringify({ is_error: false, result: "pong" });
  beforeEach(() => { writeList(listOf(tok("a", SECRET), { id: "l", name: "L", kind: "login", tokenSetAt: "" }), "none"); });

  test("runs claude with the saved entry's env and reports success", async () => {
    let seen: Record<string, string> = {};
    const r = await testConnection({ id: "a" }, { claudeBin: "claude-x", run: async (argv, o) => { seen = o.env; expect(argv[0]).toBe("claude-x"); return { code: 0, stdout: ok, stderr: "" }; } });
    expect(r.ok).toBe(true);
    expect(seen).toMatchObject({ ANTHROPIC_BASE_URL: URL_OK, ANTHROPIC_AUTH_TOKEN: SECRET });
  });

  test("a rejected token or a spawn failure is explained without echoing the token or remote text", async () => {
    const r = await testConnection({ id: "a" }, { run: async () => ({ code: 1, stdout: JSON.stringify({ is_error: true, result: `401 invalid token ${SECRET}` }), stderr: "" }) });
    expect(r).toMatchObject({ ok: false, message: "The endpoint rejected the token. Check the token and try again.", errorClass: "auth", fp: fingerprint(SECRET) });
    expect(r.latencyMs).toBeGreaterThanOrEqual(0);
    resetTestGate();
    const r2 = await testConnection({ id: "a" }, { run: async () => { throw new Error(`boom ${SECRET}`); } });
    expect(JSON.stringify(r2)).not.toContain(SECRET);
    expect(explain("getaddrinfo ENOTFOUND x")).toContain("Could not reach");
  });

  test("unknown ids, login entries and a second test inside the cooldown are refused", async () => {
    await expect(testConnection({ id: "nope" })).rejects.toThrow(/not found/);
    await expect(testConnection({ id: "l" })).rejects.toThrow(/only token connections/);
    await testConnection({ id: "a" }, { run: async () => ({ code: 0, stdout: ok, stderr: "" }) });
    await expect(testConnection({ id: "a" }, { run: async () => ({ code: 0, stdout: ok, stderr: "" }) })).rejects.toThrow(/just ran/);
    expect(TEST_COOLDOWN_MS).toBeGreaterThan(0);
  });

  test("the host's probe checks a login entry too, and never touches the owner's Test cooldown", async () => {
    const login = { id: "l", name: "L", kind: "login" as const, tokenSetAt: "" };
    let seen: Record<string, string> = {};
    expect((await probeConnection(login, { run: async (_argv, o) => ((seen = o.env), { code: 0, stdout: ok, stderr: "" }) })).ok).toBe(true);
    expect(seen.ANTHROPIC_AUTH_TOKEN).toBeUndefined(); // the login's own credentials, no list token
    const denied = await probeConnection(login, { run: async () => ({ code: 1, stdout: JSON.stringify({ is_error: true, result: "401 unauthorized" }), stderr: "" }) });
    expect(denied).toMatchObject({ ok: false, errorClass: "auth" });
    rmSync(workLogPath(), { force: true });
    await probeConnection(tok("a", SECRET), { run: async () => ({ code: 0, stdout: ok, stderr: "" }) });
    await probeConnection(login, { run: async () => ({ code: 1, stdout: "", stderr: `429 ${SECRET}` }) });
    expect(readWork().map((i) => i.kind === "model" && [i.purpose, i.state, i.why, i.costUsd])).toEqual([
      ["connection_check", "ok", undefined, null], ["connection_check", "failed", "limit", null],
    ]);
    expect(readFileSync(workLogPath(), "utf8")).not.toContain(SECRET);
    expect((await testConnection({ id: "a" }, { run: async () => ({ code: 0, stdout: ok, stderr: "" }) })).ok).toBe(true); // not refused
  });
});
