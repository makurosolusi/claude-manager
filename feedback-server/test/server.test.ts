import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config.ts";
import { openDb } from "../src/db.ts";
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
    expect(() => loadConfig({ ...base, PORT: "abc" })).toThrow("PORT");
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
    expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(2);
    expect((db.query("PRAGMA journal_mode").get() as { journal_mode: string }).journal_mode).toBe("wal");
    db.close();
  });
});
