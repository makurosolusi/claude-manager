import { beforeEach, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { openNodesDb } from "../src/nodes/nodes.db.ts";
import { BATCH_MAX } from "../src/nodes/nodes.types.ts";
import { startSupervisor, TICK_MS, type StreamChild } from "../src/nodes/nodes.supervisor.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();

class Fake implements StreamChild {
  stdin = { write: (_s: string) => {} };
  private so!: ReadableStreamDefaultController<Uint8Array>;
  private se!: ReadableStreamDefaultController<Uint8Array>;
  stdout = new ReadableStream<Uint8Array>({ start: (c) => { this.so = c; } });
  stderr = new ReadableStream<Uint8Array>({ start: (c) => { this.se = c; } });
  private end!: (n: number) => void;
  exited = new Promise<number>((r) => { this.end = r; });
  kill() {}
  line(o: unknown) { this.so.enqueue(new TextEncoder().encode(`${JSON.stringify(o)}\n`)); }
  exit(code: number, err = "") { try { if (err) this.se.enqueue(new TextEncoder().encode(err)); this.so.close(); this.se.close(); } catch { /* closed */ } this.end(code); }
}

let db: Database, clock: number, timers: { at: number; fn: () => void; dead: boolean }[], kids: Fake[], logs: string[], broken: boolean;
const flush = () => new Promise<void>((r) => setTimeout(r, 5));
async function advance(ms: number) {
  const target = clock + ms;
  for (;;) {
    const due = timers.filter((t) => !t.dead && t.at <= target).sort((a, b) => a.at - b.at)[0];
    if (!due) break;
    due.dead = true; clock = due.at; due.fn(); await flush();
  }
  clock = target;
}
/** A db whose reads and writes throw while `broken` (a busy or locked file). */
const flaky = (real: Database): Database => new Proxy(real, {
  get(t, k) {
    const v = Reflect.get(t, k, t) as unknown;
    if (broken && (k === "run" || k === "query")) return () => { throw new Error("SQLITE_BUSY: database is locked"); };
    return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(t) : v;
  },
});

function start() {
  return startSupervisor({
    db: flaky(db), nodes: () => db.query<{ name: string; alias: string }, []>("SELECT name, alias FROM nodes").all(), now: () => clock, random: () => 0.5, log: (l) => logs.push(l),
    spawn: () => { const k = new Fake(); kids.push(k); return k; },
    setTimer: (fn, ms) => { const t = { at: clock + ms, fn, dead: false }; timers.push(t); return () => { t.dead = true; }; },
  });
}
const state = () => db.query<{ state: string; lastError: string | null }, []>("SELECT state, lastError FROM nodes").get()!;

beforeEach(() => {
  db = openNodesDb();
  db.run("INSERT INTO nodes (name, alias, addedAt) VALUES ('n1','a1',1)");
  clock = 1_000_000; timers = []; kids = []; logs = []; broken = false;
});

test("a throwing db is logged and the tick keeps rescheduling", async () => {
  const sup = start();
  await flush();
  expect(kids).toHaveLength(1);
  broken = true;
  await advance(TICK_MS);
  expect(logs.some((l) => l.includes("SQLITE_BUSY"))).toBe(true);
  broken = false;
  db.run("INSERT INTO nodes (name, alias, addedAt) VALUES ('n2','a2',1)");
  await advance(TICK_MS);
  expect(kids).toHaveLength(2); // the next tick still ran and found the new node
  sup.dispose();
});

test("a db error while failing a stream does not lose the reconnect", async () => {
  const sup = start();
  await flush();
  broken = true;
  kids[0]!.exit(1, "boom");
  await flush();
  broken = false;
  await advance(10 * 60_000);
  expect(kids.length).toBeGreaterThan(1);
  sup.dispose();
});

test("an envelope over the batch cap is a bad line: backoff with the reason", async () => {
  const sup = start();
  await flush();
  const items = Array.from({ length: BATCH_MAX + 1 }, (_, i) => ({ id: `i${i}`, v: 1, kind: "progress", title: "t", body: "", refs: [], createdAt: 1, rowid: i + 1 }));
  kids[0]!.line({ protocol: 1, nodeVersion: "3", instanceId: "I", nodeName: "n1", items });
  await flush();
  expect(state().state).toBe("backoff");
  expect(state().lastError).toContain(`max ${BATCH_MAX}`);
  expect(db.query<{ c: number }, []>("SELECT COUNT(*) AS c FROM inbox").get()!.c).toBe(0);
  sup.dispose();
});

test("only a missing command marks a node incompatible, not any 'not found'", async () => {
  const sup = start();
  await flush();
  kids[0]!.exit(1, "Warning: identity file /x/key not found");
  await flush();
  expect(state().state).toBe("backoff");
  sup.dispose();
});
