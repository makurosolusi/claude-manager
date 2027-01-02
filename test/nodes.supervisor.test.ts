import { afterEach, beforeEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openNodesDb } from "../src/nodes/nodes.db.ts";
import type { LinkFrame, OpenLink } from "../src/messages/messages.apps.ts";
import { AUTH_RETRY_MS, CONNECT_DEADLINE_MS, SILENCE_MS, startSupervisor, STABLE_MS, TICK_MS, WAKE_GAP_MS, type StreamChild } from "../src/nodes/nodes.supervisor.ts";
import { TOOK_REPEAT_MS, type Envelope } from "../src/nodes/nodes.types.ts";

class Fake implements StreamChild {
  written: string[] = [];
  signals: string[] = [];
  stdin = { write: (s: string) => { this.written.push(s); } };
  private so!: ReadableStreamDefaultController<Uint8Array>;
  private se!: ReadableStreamDefaultController<Uint8Array>;
  stdout = new ReadableStream<Uint8Array>({ start: (c) => { this.so = c; } });
  stderr = new ReadableStream<Uint8Array>({ start: (c) => { this.se = c; } });
  private end!: (n: number) => void;
  exited = new Promise<number>((r) => { this.end = r; });
  constructor(public argv: string[]) {}
  kill(sig: NodeJS.Signals = "SIGTERM") { this.signals.push(sig); }
  send(s: string) { this.so.enqueue(new TextEncoder().encode(s)); }
  line(o: unknown) { this.send(`${JSON.stringify(o)}\n`); }
  err(s: string) { this.se.enqueue(new TextEncoder().encode(s)); }
  exit(code: number) { try { this.so.close(); this.se.close(); } catch { /* already closed */ } this.end(code); }
}

const env = (over: Partial<Envelope> = {}): Envelope => ({ protocol: 1, nodeVersion: "3", instanceId: "I1", nodeName: "n1", items: [], ...over });
const item = (rowid: number) => ({ id: `id-${rowid}`, v: 1, kind: "progress", title: "t", body: "", refs: [], createdAt: 1, rowid });
const flush = () => new Promise<void>((r) => setTimeout(r, 5));

let home: string, db: Database, clock: number, timers: { at: number; fn: () => void; dead: boolean }[], kids: Fake[], nodeList: { name: string; alias: string }[], rnd: number, logs: string[], sup: ReturnType<typeof startSupervisor>;
const prev = process.env.CLAUDE_MANAGER_HOME;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "nodes-sup-"));
  process.env.CLAUDE_MANAGER_HOME = home;
  db = openNodesDb();
  db.run("INSERT INTO nodes (name, alias, addedAt) VALUES ('n1','a1',1)");
  clock = 1_000_000; timers = []; kids = []; logs = []; rnd = 0.5;
  nodeList = [{ name: "n1", alias: "a1" }];
  sup = startSupervisor({
    db, nodes: () => nodeList, now: () => clock, random: () => rnd, log: (l) => logs.push(l),
    spawn: (argv) => { const k = new Fake(argv); kids.push(k); return k; },
    setTimer: (fn, ms) => { const t = { at: clock + ms, fn, dead: false }; timers.push(t); return () => { t.dead = true; }; },
  });
});
afterEach(() => {
  sup.dispose();
  db.close();
  if (prev === undefined) delete process.env.CLAUDE_MANAGER_HOME; else process.env.CLAUDE_MANAGER_HOME = prev;
  rmSync(home, { recursive: true, force: true });
});

/** Moves the fake clock forward, firing due timers in order. */
async function advance(ms: number) {
  const target = clock + ms;
  for (;;) {
    const due = timers.filter((t) => !t.dead && t.at <= target).sort((a, b) => a.at - b.at)[0];
    if (!due) break;
    due.dead = true;
    clock = Math.max(clock, due.at);
    due.fn();
    await flush();
  }
  clock = target;
  await flush();
}
const state = (n = "n1") => sup.states().find((s) => s.name === n)?.state;
const dbRow = () => db.query<{ state: string; lastError: string | null; lastSeenAt: number | null; cursor: number }, []>("SELECT * FROM nodes WHERE name='n1'").get()!;
const last = () => kids[kids.length - 1]!;

test("spawns the follow stream with cursor, instance and principal", async () => {
  expect(state()).toBe("connecting");
  const cmd = last().argv[last().argv.length - 1]!;
  expect(last().argv[0]).toBe("ssh");
  expect(cmd).toContain("'nodes' 'outbox' '--follow' '--json' '--since' '0'");
  expect(cmd).toContain("'--principal'");
  expect(cmd).not.toContain("--instance");
});

test("first valid envelope streams, ingests, then acks the cursor", async () => {
  const seen: number[] = [];
  sup.dispose();
  sup = startSupervisor({ db, nodes: () => nodeList, now: () => clock, onIngest: (_n, r) => void seen.push(r.cursor), spawn: (a) => { const k = new Fake(a); kids.push(k); return k; }, setTimer: (fn, ms) => { const t = { at: clock + ms, fn, dead: false }; timers.push(t); return () => { t.dead = true; }; } });
  const k = last();
  k.line(env({ items: [item(1), item(2)] as never }));
  await flush();
  expect(state()).toBe("streaming");
  expect(seen).toEqual([2]);
  expect(db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM inbox").get()!.n).toBe(2);
  expect(k.written).toEqual(['{"ack":2}\n']);
  expect(dbRow()).toMatchObject({ state: "streaming", cursor: 2, lastError: null });
});

/** Replaces the supervisor with one whose news list is `onIngest`. */
function withIngest(onIngest: (ids: string[]) => string[] | void) {
  sup.dispose();
  sup = startSupervisor({ db, nodes: () => nodeList, now: () => clock, log: (l) => logs.push(l), onIngest: (_n, r) => onIngest(r.items.map((i) => i.id)), spawn: (a) => { const k = new Fake(a); kids.push(k); return k; }, setTimer: (fn, ms) => { const t = { at: clock + ms, fn, dead: false }; timers.push(t); return () => { t.dead = true; }; } });
}
/** The connection ends and the next one gets its first envelope. */
async function reconnect() {
  last().exit(0);
  await flush();
  await advance(10_000);
  last().line(env());
  await flush();
}

test("filed news is receipted before the ack and again on the next connection, for 3 h", async () => {
  withIngest((ids) => ids.slice(0, 1));
  last().line(env({ items: [item(1), item(2)] as never }));
  await flush();
  expect(last().written).toEqual(['{"took":["id-1"]}\n', '{"ack":2}\n']);
  await reconnect();
  expect(last().written).toEqual(['{"took":["id-1"]}\n', '{"ack":2}\n']);
  clock += TOOK_REPEAT_MS;
  await reconnect();
  expect(last().written).toEqual(['{"ack":2}\n']);
});

test("news nothing filed, or whose filing threw, is acked and never receipted", async () => {
  for (const hook of [() => [], () => undefined, () => { throw new Error("not started"); }]) {
    withIngest(hook);
    last().line(env({ items: [item(1)] as never }));
    await flush();
    expect(last().written).toEqual(['{"ack":1}\n']);
    await reconnect();
    expect(last().written).toEqual(['{"ack":1}\n']);
    db.run("DELETE FROM inbox");
    db.run("UPDATE nodes SET cursor = 0");
  }
});

test("a reconnect resumes from the stored cursor and instance", async () => {
  last().line(env({ items: [item(7)] as never }));
  await flush();
  last().exit(0);
  await flush();
  await advance(10_000);
  const cmd = last().argv[last().argv.length - 1]!;
  expect(cmd).toContain("'--since' '7' '--instance' 'I1'");
});

test("no valid envelope within 20s goes to backoff", async () => {
  await advance(CONNECT_DEADLINE_MS + 1);
  expect(state()).toBe("backoff");
  expect(last().signals).toEqual(["SIGTERM"]);
  expect(dbRow().state).toBe("backoff");
  expect(dbRow().lastError).toContain("no valid envelope");
});

test("45s of silence while streaming goes to backoff; heartbeats keep it alive", async () => {
  last().line(env());
  await flush();
  expect(state()).toBe("streaming");
  await advance(30_000);
  last().line(env());
  await flush();
  await advance(30_000);
  expect(state()).toBe("streaming");
  await advance(SILENCE_MS - 30_000 + 1_000);
  expect(state()).toBe("backoff");
});

test("exit and EOF go to backoff and reconnect after the delay", async () => {
  last().line(env());
  await flush();
  last().exit(1);
  await flush();
  expect(state()).toBe("backoff");
  expect(kids).toHaveLength(1);
  await advance(5_000);
  expect(kids).toHaveLength(2);
  expect(state()).toBe("connecting");
});

test("a bad line (not JSON, or over the cap) goes to backoff", async () => {
  last().send("not json\n");
  await flush();
  expect(state()).toBe("backoff");
  expect(dbRow().lastError).toContain("bad line");
  await advance(10_000);
  last().send("x".repeat(1024 * 1024 + 10));
  await flush();
  expect(state()).toBe("backoff");
  expect(dbRow().lastError).toContain("line over");
});

test("backoff doubles to the 5 min cap, with jitter bounds", async () => {
  const delays: number[] = [];
  for (const r of [0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5]) {
    rnd = r;
    const before = kids.length;
    last().exit(1);
    await flush();
    const t = timers[timers.length - 1]!.at - clock; // the backoff timer is the newest
    delays.push(t);
    await advance(t);
    expect(kids.length).toBe(before + 1);
  }
  expect(delays).toEqual([5000, 10000, 20000, 40000, 80000, 160000, 300000, 300000]);
  rnd = 0;
  last().exit(1);
  await flush();
  const lo = timers[timers.length - 1]!.at - clock;
  expect(lo).toBe(240_000);
  await advance(lo);
  rnd = 0.999999;
  last().exit(1);
  await flush();
  const hi = timers[timers.length - 1]!.at - clock;
  expect(hi).toBeGreaterThanOrEqual(359_000);
  expect(hi).toBeLessThanOrEqual(360_000);
});

test("backoff resets after a stream stayed up 60s, not after a short one", async () => {
  last().exit(1); await flush(); await advance(5_000);
  last().exit(1); await flush(); // attempt now 2 → next 20s
  await advance(10_000);
  last().line(env());
  await flush();
  await advance(STABLE_MS);
  last().line(env());
  await flush();
  last().exit(1);
  await flush();
  const d = timers[timers.length - 1]!.at - clock;
  expect(d).toBe(5_000);
});

test("wake: a tick gap over 30s reconnects every stream at once and resets backoff", async () => {
  last().line(env());
  await flush();
  for (let i = 0; i < 3; i++) { last().exit(1); await flush(); await advance(300_000); }
  expect(sup.states()[0]!.attempt).toBeGreaterThan(0);
  const first = last();
  const n = kids.length;
  clock += WAKE_GAP_MS + 5_000; // laptop slept: timers did not fire
  const tick = timers.filter((t) => !t.dead && t.at <= clock).sort((a, b) => a.at - b.at)[0]!;
  tick.dead = true;
  tick.fn();
  await flush();
  expect(kids.length).toBe(n + 1);
  expect(sup.states()[0]!.attempt).toBe(0);
  expect(state()).toBe("connecting");
  expect(first.signals).toContain("SIGTERM");
});

test("an unsupported protocol marks the node incompatible with no retry", async () => {
  last().line(env({ protocol: 99 }));
  await flush();
  expect(state()).toBe("incompatible");
  expect(dbRow().state).toBe("incompatible");
  await advance(600_000);
  expect(kids).toHaveLength(1);
});

test("a node without the nodes command is incompatible", async () => {
  last().err("claude-manager: unknown command \"nodes\". Run \"claude-manager --help\".\n");
  last().exit(1);
  await flush();
  expect(state()).toBe("incompatible");
  await advance(600_000);
  expect(kids).toHaveLength(1);
  expect(dbRow().lastError).toContain("no nodes command");
});

test("incompatible clears once the node is re-added (row state reset)", async () => {
  last().err("unknown command nodes");
  last().exit(1);
  await flush();
  db.run("UPDATE nodes SET state='new' WHERE name='n1'");
  await advance(TICK_MS);
  expect(kids).toHaveLength(2);
  expect(state()).toBe("connecting");
});

test("ssh auth failure retries every 5 minutes", async () => {
  last().err("a1: Permission denied (publickey).\n");
  last().exit(255);
  await flush();
  expect(state()).toBe("backoff");
  expect(dbRow().lastError).toContain("authentication failed");
  await advance(AUTH_RETRY_MS - 1_000);
  expect(kids).toHaveLength(1);
  await advance(1_000);
  expect(kids).toHaveLength(2);
  last().err("Permission denied\n");
  last().exit(255);
  await flush();
  await advance(AUTH_RETRY_MS);
  expect(kids).toHaveLength(3);
});

test("lastSeenAt is written at most once per 60s", async () => {
  last().line(env());
  await flush();
  const t0 = dbRow().lastSeenAt;
  await advance(15_000);
  last().line(env());
  await advance(15_000);
  last().line(env());
  await advance(0);
  expect(dbRow().lastSeenAt).toBe(t0);
  await advance(30_000);
  last().line(env());
  await flush();
  expect(dbRow().lastSeenAt).toBeGreaterThan(t0!);
});

test("lastError is cleaned of control characters", async () => {
  last().err("boom\x1b[31m red\x07\n");
  last().exit(1);
  await flush();
  expect(dbRow().lastError).toBe("stream ended (exit 1): boom red");
});

test("a node added at runtime is picked up on the next tick, a removed one is killed", async () => {
  db.run("INSERT INTO nodes (name, alias, addedAt) VALUES ('n2','a2',1)");
  nodeList = [...nodeList, { name: "n2", alias: "a2" }];
  await advance(TICK_MS);
  expect(kids).toHaveLength(2);
  expect(state("n2")).toBe("connecting");
  const n1 = kids[0]!;
  nodeList = [{ name: "n2", alias: "a2" }];
  await advance(TICK_MS);
  expect(n1.signals).toContain("SIGTERM");
  expect(sup.states().map((s) => s.name)).toEqual(["n2"]);
});

test("dispose TERMs and KILLs every child at once, and stops all retries", async () => {
  db.run("INSERT INTO nodes (name, alias, addedAt) VALUES ('n2','a2',1)");
  nodeList = [...nodeList, { name: "n2", alias: "a2" }];
  await advance(TICK_MS);
  sup.dispose();
  expect(kids.map((k) => k.signals)).toEqual([["SIGTERM", "SIGKILL"], ["SIGTERM", "SIGKILL"]]);
  await advance(2_000);
  expect(kids.map((k) => k.signals)).toEqual([["SIGTERM", "SIGKILL"], ["SIGTERM", "SIGKILL"]]);
  await advance(600_000);
  expect(kids).toHaveLength(2);
  expect(sup.states()).toEqual([]);
});

/** Restarts the supervisor with a centralSpeaks the test controls. */
function speaking(say: () => boolean | null) {
  sup.dispose();
  sup = startSupervisor({ db, nodes: () => nodeList, now: () => clock, centralSpeaks: say, log: (l) => logs.push(l), spawn: (a) => { const k = new Fake(a); kids.push(k); return k; }, setTimer: (fn, ms) => { const t = { at: clock + ms, fn, dead: false }; timers.push(t); return () => { t.dead = true; }; } });
}

test("central goes before the first ack, then only on change, also on heartbeats, and again after a reconnect", async () => {
  let say: boolean | null = null;
  speaking(() => say);
  const k = last();
  k.line(env({ items: [item(1)] as never }));
  await flush();
  expect(k.written).toEqual(['{"central":null}\n', '{"ack":1}\n']);
  k.line(env());
  await flush();
  expect(k.written).toHaveLength(2);
  say = true;
  k.line(env());
  await flush();
  expect(k.written.slice(2)).toEqual(['{"central":true}\n']);
  say = false;
  k.line(env({ items: [item(2)] as never }));
  await flush();
  expect(k.written.slice(3)).toEqual(['{"central":false}\n', '{"ack":2}\n']);
  k.exit(0);
  await flush();
  await advance(10_000);
  expect(last()).not.toBe(k);
  last().line(env({ items: [item(3)] as never }));
  await flush();
  expect(last().written).toEqual(['{"central":false}\n', '{"ack":3}\n']);
});

test("without centralSpeaks only acks are written, none on a heartbeat", async () => {
  const k = last();
  k.line(env({ items: [item(1)] as never }));
  k.line(env());
  k.line(env({ items: [item(2)] as never }));
  await flush();
  expect(k.written).toEqual(['{"ack":1}\n', '{"ack":2}\n']);
});

/** Replaces the supervisor with one that has a hub. */
function withLink(link: OpenLink) {
  sup.dispose();
  sup = startSupervisor({ db, nodes: () => nodeList, now: () => clock, log: (l) => logs.push(l), link, spawn: (a) => { const k = new Fake(a); kids.push(k); return k; }, setTimer: (fn, ms) => { const t = { at: clock + ms, fn, dead: false }; timers.push(t); return () => { t.dead = true; }; } });
}

test("a link opens after the first answer, carries frames both ways and closes once per connection", async () => {
  const peers: { who: string; heard: unknown[]; closed: number; tell: (f: LinkFrame) => void }[] = [];
  withLink((who, tell) => {
    const p = { who, heard: [] as unknown[], closed: 0, tell };
    peers.push(p);
    tell({ watch: true });
    return { hear: (f) => void p.heard.push(f), close: () => void p.closed++ };
  });
  const k = last();
  await flush();
  expect(peers).toHaveLength(0);
  k.line(env());
  k.line(env());
  await flush();
  expect(peers).toHaveLength(1);
  expect(peers[0]!.who).toBe("n1");
  expect(peers[0]!.heard).toEqual([]);
  expect(k.written).toContain('{"watch":true}\n');
  k.line({ ...env(), watch: "yes", badges: [] });
  k.line({ ...env({ items: [item(1)] as never }), watch: false });
  await flush();
  expect(peers[0]!.heard).toEqual([{ watch: "yes", badges: [] }, { watch: false, badges: undefined }]);
  await reconnect();
  expect(peers.map((p) => p.closed)).toEqual([1, 0]);
  peers[0]!.tell({ watch: false });
  expect(last().written).not.toContain('{"watch":false}\n');
  sup.dispose();
  expect(peers.map((p) => p.closed)).toEqual([1, 1]);
});

test("ears frames go both ways on the same line", async () => {
  const heard: unknown[] = [];
  let tell!: (f: LinkFrame) => void;
  withLink((_who, t) => { tell = t; return { hear: (f) => void heard.push(f), close: () => {} }; });
  const k = last();
  k.line(env());
  await flush();
  k.line({ ...env(), ears: { ask: true } });
  await flush();
  tell({ ears: { screens: ["100.64.0.8"] } });
  expect(heard).toEqual([{ watch: undefined, badges: undefined, ears: { ask: true } }]);
  expect(k.written).toContain('{"ears":{"screens":["100.64.0.8"]}}\n');
});

test("a throwing link, hear, close or write never ends the stream, and no value is logged", async () => {
  const boom = () => { throw new Error("secret-badge"); };
  let tell!: (f: LinkFrame) => void;
  for (const link of [boom as OpenLink, ((_w, t) => { tell = t; return { hear: boom, close: boom }; }) as OpenLink]) {
    withLink(link);
    const k = last();
    k.line({ ...env({ items: [item(1)] as never }), watch: true });
    await flush();
    expect(state()).toBe("streaming");
  }
  last().stdin.write = () => { throw new Error("EPIPE"); };
  tell({ watch: true });
  sup.dispose();
  expect(logs.join("\n")).toContain("link write failed: EPIPE");
  expect(logs.join("\n")).toContain("link close failed");
  expect(logs.join("\n")).not.toContain("secret-badge");
});

test("a failing centralSpeaks is logged and the ack still goes", async () => {
  speaking(() => { throw new Error("boom"); });
  last().line(env({ items: [item(1)] as never }));
  await flush();
  expect(last().written).toEqual(['{"ack":1}\n']);
  expect(logs.join("\n")).toContain("boom");
});
