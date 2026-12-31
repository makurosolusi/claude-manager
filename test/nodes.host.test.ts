import { beforeEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { nodesDir, openNodesDb } from "../src/nodes/nodes.db.ts";
import { ack } from "../src/nodes/nodes.inbox.ts";
import { startNodes } from "../src/nodes/nodes.host.ts";
import { getThread } from "../src/nodes/nodes.threads.ts";
import type { ManagerRecord } from "../src/host/manager.record.ts";
import type { StreamChild } from "../src/nodes/nodes.supervisor.ts";
import { writeRole } from "./nodes.test.fixture.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();

class Fake implements StreamChild {
  signals: string[] = [];
  stdin = { write: (_s: string) => {} };
  private so!: ReadableStreamDefaultController<Uint8Array>;
  stdout = new ReadableStream<Uint8Array>({ start: (c) => { this.so = c; } });
  private se!: ReadableStreamDefaultController<Uint8Array>;
  stderr = new ReadableStream<Uint8Array>({ start: (c) => { this.se = c; } });
  private end!: (n: number) => void;
  exited = new Promise<number>((r) => { this.end = r; });
  kill(sig: NodeJS.Signals = "SIGTERM") { this.signals.push(sig); }
  line(o: unknown) { this.so.enqueue(new TextEncoder().encode(`${JSON.stringify(o)}\n`)); }
  exit(code: number, err = "") { try { if (err) this.se.enqueue(new TextEncoder().encode(err)); this.so.close(); this.se.close(); } catch { /* closed */ } this.end(code); }
}

let kids: Fake[];
let shown: Map<string, string>;
let logs: string[];
const spawn = () => { const k = new Fake(); kids.push(k); return k; };
const start = () => startNodes({ notifyCommand: null, log: (l) => logs.push(l), spawn, notice: (c, m) => shown.set(c, m), withdraw: (c) => void shown.delete(c) });
const flush = () => new Promise<void>((r) => setTimeout(r, 20));
const env = (items: unknown[]) => ({ protocol: 1, nodeVersion: "3", instanceId: "I1", nodeName: "n1", items });
const item = (rowid: number, kind: string) => ({ id: `id-${rowid}`, v: 1, kind, title: "SECRET-TITLE", body: "SECRET-BODY", refs: [], createdAt: 1, rowid });

beforeEach(() => { kids = []; shown = new Map(); logs = []; });

function addNode(name = "n1") {
  const db = openNodesDb();
  db.run("INSERT INTO nodes (name, alias, addedAt, state) VALUES (?, 'a1', 1, 'ok')", [name]);
  return db;
}

test("neither role nor nodes: nothing starts and nodes.db is not created", async () => {
  const h = start();
  await flush();
  expect(kids.length).toBe(0);
  expect(shown.size).toBe(0);
  expect(existsSync(join(nodesDir(), "nodes.db"))).toBe(false);
  h.dispose();
});

test("notice carries counts only and is withdrawn once acked", async () => {
  const db = addNode();
  const h = start();
  await flush();
  expect(kids.length).toBe(1);
  kids[0]!.line(env([item(1, "blocker"), item(2, "approval"), item(3, "approval")]));
  await flush();
  const msg = shown.get("nodes.reports")!;
  expect(msg).toBe("n1: 3 new reports (1 blocker). Run `claude-manager nodes digest`");
  expect(msg).not.toContain("SECRET");
  ack(db, { all: true });
  kids[0]!.exit(1); // a state change recomputes the notice
  await flush();
  expect(shown.has("nodes.reports")).toBe(false);
  h.dispose();
});

test("onReports gets only newly stored reports, and a throwing hook is logged without stopping the notice", async () => {
  addNode();
  const got: [string, string[], (number | undefined)[]][] = [];
  let fail = false;
  const h = startNodes({
    notifyCommand: null, log: (l) => logs.push(l), spawn, notice: (c, m) => shown.set(c, m), withdraw: (c) => void shown.delete(c),
    onReports: (node, items) => {
      if (fail) throw new Error("relay down");
      got.push([node, items.map((i) => i.id), items.map((i) => i.tgSentAt)]);
    },
  });
  await flush();
  kids[0]!.line(env([item(1, "blocker"), { ...item(2, "alert"), tgSentAt: 7 }]));
  await flush();
  kids[0]!.line(env([item(2, "alert")])); // already stored: no hook call
  await flush();
  expect(got).toEqual([["n1", ["id-1", "id-2"], [undefined, 7]]]);
  fail = true;
  kids[0]!.line(env([item(3, "blocker")]));
  await new Promise((r) => setTimeout(r, 1100));
  expect(logs.join("\n")).toContain("report hook failed for n1: relay down");
  expect(shown.get("nodes.reports")).toBe("n1: 3 new reports (2 blockers). Run `claude-manager nodes digest`");
  h.dispose();
});

test("the ids onReports files are receipted to the node", async () => {
  addNode();
  const h = startNodes({ notifyCommand: null, log: (l) => logs.push(l), spawn, notice: () => {}, withdraw: () => {}, onReports: (_node, items) => items.map((i) => i.id) });
  await flush();
  const written: string[] = [];
  kids[0]!.stdin.write = (s: string) => void written.push(s);
  kids[0]!.line(env([item(1, "progress")]));
  await flush();
  expect(written).toContain('{"took":["id-1"]}\n');
  h.dispose();
});

test("the link option reaches the supervisor, and dispose closes the peer", async () => {
  addNode();
  const opened: string[] = [];
  let closed = 0;
  const h = startNodes({ notifyCommand: null, log: (l) => logs.push(l), spawn, notice: () => {}, withdraw: () => {},
    link: (who) => { opened.push(who); return { hear: () => {}, close: () => void closed++ }; } });
  await flush();
  kids[0]!.line(env([]));
  await flush();
  expect(opened).toEqual(["n1"]);
  h.dispose();
  expect(closed).toBe(1);
});

test("an incompatible node gets a notice with the fix", async () => {
  addNode();
  const h = start();
  await flush();
  kids[0]!.exit(127, "claude-manager: command not found");
  await flush();
  expect(shown.get("nodes.incompatible")).toContain("claude-manager nodes rm n1");
  h.dispose();
});

test("an ssh auth failure gets a notice with the fix", async () => {
  addNode();
  const h = start();
  await flush();
  kids[0]!.exit(255, "Permission denied (publickey).");
  await flush();
  expect(shown.get("nodes.auth")).toContain("ssh-add");
  h.dispose();
});

test("a node (role.json) starts without a supervisor and opens no streams", async () => {
  writeRole("box");
  const h = start();
  await flush();
  expect(kids.length).toBe(0);
  expect(existsSync(join(nodesDir(), "nodes.db"))).toBe(true);
  h.dispose();
});

test("dispose kills the ssh children at once and withdraws notices", async () => {
  addNode();
  const h = start();
  await flush();
  kids[0]!.line(env([item(1, "blocker")]));
  await flush();
  expect(shown.size).toBe(1);
  h.dispose();
  expect(kids[0]!.signals).toContain("SIGKILL");
  expect(shown.size).toBe(0);
});

test("ingest-driven recomputes are throttled to one per second, with a trailing one", async () => {
  addNode();
  const h = start();
  await flush();
  const calls: string[] = [];
  shown = new Map();
  const set = shown.set.bind(shown);
  shown.set = (k, v) => { calls.push(v); return set(k, v); };
  kids[0]!.line(env([item(1, "approval")]));
  await flush();
  kids[0]!.line(env([item(2, "approval")]));
  kids[0]!.line(env([item(3, "approval")]));
  await flush();
  expect(calls).toEqual(["n1: 1 new report. Run `claude-manager nodes digest`"]);
  await new Promise((r) => setTimeout(r, 1100));
  expect(calls.at(-1)).toBe("n1: 3 new reports. Run `claude-manager nodes digest`");
  expect(calls).toHaveLength(2);
  h.dispose();
});

test("a registered node is handed to the auto-linker with its name and alias", async () => {
  addNode();
  const seen: { name: string; alias: string }[][] = [];
  const h = startNodes({ notifyCommand: null, log: (l) => logs.push(l), spawn, notice: () => {}, withdraw: () => {}, autoLink: { link: async (nodes) => void seen.push(nodes) } });
  await flush();
  expect(seen[0]).toEqual([{ name: "n1", alias: "a1" }]);
  h.dispose();
});

test("the wake runner: an ingested ask is queued for the default target, and an owner message resets its thread", async () => {
  const db = addNode();
  const h = startNodes({ notifyCommand: null, log: (l) => logs.push(l), spawn, notice: () => {}, withdraw: () => {},
    peers: { paused: () => false, reg: { list: () => [{ id: "lap1", mode: "chat", createdAt: "2026-12-01T00:00:00Z", lastEventAt: null } as ManagerRecord],
      managerIdle: () => true, send: async () => {}, workerControl: () => ({ note: async () => {} }) } } });
  await flush();
  kids[0]!.line(env([item(1, "ask"), item(2, "progress")]));
  await flush();
  const row = db.query<{ target: string; pending: string }, []>("SELECT target, pending FROM wakes WHERE peer='node:n1'").get()!;
  expect(row.target).toBe("lap1");
  expect((JSON.parse(row.pending) as { id: string }[]).map((i) => i.id)).toEqual(["id-1"]);
  expect(getThread(db, "n1", "id-1")!.autoTurns).toBe(1);
  h.onHostEvent({ type: "ev", managerId: "lap1", ev: { type: "user", uuid: "u", text: "carry on" } });
  expect(getThread(db, "n1", "id-1")!.autoTurns).toBe(0);
  h.dispose();
});
