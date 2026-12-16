import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config.ts";
import { Database } from "bun:sqlite";
import { openDb } from "../src/db.ts";
import { addFeedback, findByClientId, getFeedback } from "../src/items.store.ts";

const who = (scope: string) => ({ scope, machine: scope, senderHash: "", ipHash: "" });
import { ADMIN, DEV_A } from "./helpers.ts";

const ENTRY = join(import.meta.dir, "../src/index.ts");
const dirs: string[] = [];
const procs: Bun.Subprocess[] = [];
afterEach(() => {
  for (const p of procs.splice(0)) p.kill("SIGKILL");
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

// Random high port, never 5757 or 3000.
const randomPort = () => 20000 + Math.floor(Math.random() * 20000);

/** Starts the real entry in a temp cwd (no FEEDBACK_DATA_DIR, so it must use ./data) and waits for /health. */
async function start(env: Record<string, string> = {}) {
  const cwd = mkdtempSync(join(tmpdir(), "fb-run-"));
  dirs.push(cwd);
  const port = randomPort();
  const proc = Bun.spawn(["bun", ENTRY], {
    cwd,
    env: { PATH: process.env.PATH!, PORT: String(port), FEEDBACK_ADMIN_TOKEN: ADMIN, FEEDBACK_DEVICE_TOKENS: `phone:${DEV_A}`, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  procs.push(proc);
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) return { cwd, port, proc };
    } catch { /* not up yet */ }
    await Bun.sleep(50);
  }
  throw new Error("server did not start");
}

describe("process", () => {
  test("SIGTERM exits 0 quickly and the database lives only under ./data", async () => {
    const { cwd, port, proc } = await start();
    await fetch(`http://127.0.0.1:${port}/v1/feedback`, { method: "POST", headers: { authorization: `Bearer ${DEV_A}` }, body: JSON.stringify({ kind: "idea", title: "hello" }) });
    const t0 = Date.now();
    proc.kill("SIGTERM");
    expect(await proc.exited).toBe(0);
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(readdirSync(cwd)).toEqual(["data"]);
    expect(existsSync(join(cwd, "data", "feedback.db"))).toBe(true);
    const out = await new Response(proc.stdout).text();
    expect(out).toContain("SIGTERM");
    expect(out).not.toContain(ADMIN);
    expect(out).not.toContain(DEV_A);
  });
  test("an oversized request body is refused", async () => {
    const { port } = await start();
    const r = await fetch(`http://127.0.0.1:${port}/v1/feedback`, { method: "POST", headers: { authorization: `Bearer ${DEV_A}` }, body: "x".repeat(200_000) });
    expect(r.status).toBe(413);
  });
  test("a missing admin token stops the start without echoing secrets", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "fb-run-"));
    dirs.push(cwd);
    const p = Bun.spawn(["bun", ENTRY], { cwd, env: { PATH: process.env.PATH!, FEEDBACK_DEVICE_TOKENS: `phone:${DEV_A}` }, stdout: "pipe", stderr: "pipe" });
    expect(await p.exited).toBe(1);
    const err = await new Response(p.stderr).text();
    expect(err).toContain("FEEDBACK_ADMIN_TOKEN");
    expect(err).not.toContain(DEV_A);
  });
});

describe("config", () => {
  const base = { FEEDBACK_ADMIN_TOKEN: ADMIN };
  test("rejects malformed device tokens", () => {
    expect(() => loadConfig({ ...base, FEEDBACK_DEVICE_TOKENS: "no-colon" })).toThrow("name:token");
    expect(() => loadConfig({ ...base, FEEDBACK_DEVICE_TOKENS: "a:short" })).toThrow("shorter");
    expect(() => loadConfig({ ...base, FEEDBACK_DEVICE_TOKENS: `a:${ADMIN}` })).toThrow("unique");
    for (const PORT of ["abc", "", "0", "70000", "-1", "30.5"]) expect(() => loadConfig({ ...base, PORT })).toThrow("PORT");
    expect(() => loadConfig({ ...base, FEEDBACK_PAGE_TOKEN: "short" })).toThrow("FEEDBACK_PAGE_TOKEN");
    expect(loadConfig({ ...base, FEEDBACK_PAGE_TOKEN: "p".repeat(24) }).pageToken).toHaveLength(24);
  });
  test("binds IPv4 loopback", () => {
    expect(loadConfig(base).host).toBe("127.0.0.1");
  });
});

describe("migrations", () => {
  test("are idempotent and set user_version", () => {
    const dir = mkdtempSync(join(tmpdir(), "fb-mig-"));
    dirs.push(dir);
    openDb(dir).close();
    const db = openDb(dir);
    expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(6);
    expect((db.query("PRAGMA journal_mode").get() as { journal_mode: string }).journal_mode).toBe("wal");
    db.close();
  });
});

describe("migration v1 to v2", () => {
  const V1 = `CREATE TABLE feedback (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, cm_version TEXT NOT NULL, os TEXT NOT NULL, device TEXT NOT NULL, fingerprint TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'new', note TEXT, count INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
    CREATE TABLE occurrence (id INTEGER PRIMARY KEY AUTOINCREMENT, feedback_id INTEGER NOT NULL REFERENCES feedback(id) ON DELETE CASCADE, body TEXT NOT NULL, cm_version TEXT NOT NULL, os TEXT NOT NULL, device TEXT NOT NULL, created_at INTEGER NOT NULL);
    INSERT INTO feedback (kind,title,body,cm_version,os,device,fingerprint,created_at,updated_at) VALUES ('bug','old','b','1','x','phone','fp-old-12345',1,1);
    PRAGMA user_version = 1;`;
  const f = (clientId: string | null) => ({ kind: "bug" as const, title: "new", body: "n", cmVersion: "1", os: "x", fingerprint: "fp-new-12345", clientId, project: "", projectName: "", machine: "", sender: "" });

  test("keeps the row, adds clientId dedupe, and reopening is safe", () => {
    const dir = mkdtempSync(join(tmpdir(), "fb-mig-"));
    dirs.push(dir);
    const raw = new Database(join(dir, "feedback.db"));
    raw.run("PRAGMA journal_mode = WAL");
    raw.exec(V1);
    raw.close();

    const db = openDb(dir);
    expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(6);
    expect(getFeedback(db, 1)).toMatchObject({ title: "old", device: "phone", count: 1, status: "new" });
    const first = addFeedback(db, f("cid-1"), who("phone"));
    expect(addFeedback(db, f("cid-1"), who("phone"))).toEqual(first);
    expect(findByClientId(db, "phone", "cid-1")).toEqual(first);
    db.close();

    const again = openDb(dir);
    expect((again.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(6);
    expect(getFeedback(again, 1)).toMatchObject({ title: "old" });
    expect(findByClientId(again, "phone", "cid-1")).toEqual(first);
    again.close();
  });
});
