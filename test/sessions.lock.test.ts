import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { openDb } from "../src/db/db.schema.ts";
import { archiveSessions, forgottenIds } from "../src/db/sessions.archive.repository.ts";
import { withWriteLock } from "../src/ingest/ingest.lock.ts";
import { sync } from "../src/ingest/ingest.service.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import { useTempHome } from "./test.home.ts";

// test-only fixtures: synthetic transcripts and a fake write token, never real logs or secrets.
const ctx = useTempHome();
const PORT = 5757;
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "t".repeat(64);
const KEEP = "aaaaaaaa-0000-0000-0000-000000000001";
const GONE = "bbbbbbbb-0000-0000-0000-000000000002";
const TABLES = ["sessions", "requests", "agents", "tool_calls", "prompts", "compactions"] as const;
const POLL_LIMIT = 10_000;
let db: Database | undefined;
afterEach(() => {
  db?.close();
  db = undefined;
});

const dir = () => join(ctx.claude, "projects", "-work-app");
const agentLog = () => join(dir(), GONE, "subagents", "agent-x1.jsonl");
let seq = 0;
const entry = (sid: string, o: Record<string, unknown>) => ({ sessionId: sid, timestamp: new Date(Date.UTC(2026, 10, 20, 10, 0, seq++)).toISOString(), uuid: `u-${sid}-${seq}`, cwd: "/work/app", ...o });
const assistant = (sid: string, id: string) => entry(sid, { type: "assistant", message: { id, model: "claude-sonnet-5-5", usage: { input_tokens: 1, output_tokens: 1 } } });
function write(path: string, text: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}
function seed() {
  for (const sid of [KEEP, GONE]) write(join(dir(), `${sid}.jsonl`), `${JSON.stringify(entry(sid, { type: "user", message: { role: "user", content: "hi" } }))}\n${JSON.stringify(assistant(sid, `msg-${sid}`))}\n`);
  write(agentLog(), `${JSON.stringify(assistant(GONE, "msg-agent"))}\n`);
}
const rowsFor = (sid: string) => TABLES.reduce((n, t) => n + db!.query<{ n: number }, [string]>(`SELECT COUNT(*) AS n FROM ${t} WHERE ${t === "sessions" ? "id" : "session_id"} = ?`).get(sid)!.n, 0);
const forgetCall = () =>
  handleRequest(
    new Request(`${BASE}/api/sessions/forget`, { method: "POST", headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json" }, body: JSON.stringify({ ids: [GONE], confirm: true }) }),
    db!, PORT, undefined, { readOnly: false, token: TOKEN },
  )!;

/** Resolves once sync has a file transaction open (it awaits file reads between BEGIN and COMMIT). */
async function untilInTransaction() {
  for (let i = 0; i < POLL_LIMIT && !db!.inTransaction; i++) await new Promise((r) => setImmediate(r));
  expect(db!.inTransaction).toBe(true);
}

async function synced() {
  seed();
  db = openDb();
  await sync(db);
  archiveSessions(db, [GONE]);
}

describe("bun:sqlite nesting", () => {
  test("a second BEGIN throws; db.transaction inside BEGIN becomes a savepoint that the outer ROLLBACK undoes", () => {
    const mem = new Database(":memory:");
    mem.run("CREATE TABLE t (x)");
    mem.run("BEGIN");
    expect(() => mem.run("BEGIN")).toThrow("within a transaction");
    mem.transaction(() => mem.run("INSERT INTO t VALUES (1)"))();
    expect(mem.inTransaction).toBe(true);
    mem.run("ROLLBACK");
    expect(mem.query("SELECT COUNT(*) AS n FROM t").get()).toEqual({ n: 0 });
    mem.close();
  });
});

describe("session writes vs the background sync", () => {
  test("writes queue in order and an error reaches only its own caller", async () => {
    const mem = new Database(":memory:");
    const order: number[] = [];
    const slow = withWriteLock(mem, async () => {
      await Bun.sleep(5);
      order.push(1);
    });
    const failing = withWriteLock(mem, () => {
      throw new Error("boom");
    });
    const after = withWriteLock(mem, () => order.push(2));
    await slow;
    await expect(failing).rejects.toThrow("boom");
    await after;
    expect(order).toEqual([1, 2]);
    mem.close();
  });

  test("a forget arriving while a file ingest is open waits for it, so that file's rollback cannot undo it", async () => {
    await synced();
    write(agentLog().replace(/\.jsonl$/, ".meta.json"), "{broken"); // saveAgent throws after the lines are read -> ROLLBACK
    db!.run("UPDATE files SET ino = -1 WHERE path = ?", [agentLog()]);
    const syncing = sync(db!);
    await untilInTransaction();
    const res = forgetCall();
    await expect(syncing).rejects.toThrow("invalid JSON");
    expect([(await res).status, await (await res).json()]).toEqual([200, { forgotten: 1 }]);
    expect([...forgottenIds(db!)]).toEqual([GONE]);
    expect(rowsFor(GONE)).toBe(0);
  });

  test("a forget mid-sync on a forced re-read survives and no rows of the session come back", async () => {
    await synced();
    db!.run("UPDATE files SET ino = -1"); // every file is re-read from byte 0
    const syncing = sync(db!);
    await untilInTransaction();
    const res = await Promise.all([forgetCall(), syncing]).then(([r]) => r);
    expect(await res.json()).toEqual({ forgotten: 1 });
    expect(rowsFor(GONE)).toBe(0);
    expect(rowsFor(KEEP)).toBeGreaterThan(0);
    db!.run("UPDATE files SET ino = -1");
    await sync(db!);
    expect(rowsFor(GONE)).toBe(0);
    expect([...forgottenIds(db!)]).toEqual([GONE]);
  });
});
