import { afterEach, beforeEach, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { HandlerContext } from "../src/host/host.socket.ts";
import type { HostEvent } from "../src/host/host.types.ts";
import type { TunnelView } from "../src/nodes/nodes.view.types.ts";
import { nodesDir, openNodesDb } from "../src/nodes/nodes.db.ts";
import type { ForwardProxies } from "../src/nodes/forward.proxy.ts";
import { forwardSocket } from "../src/nodes/forward.socket.ts";
import { PUSH_COALESCE_MS, startRemotes } from "../src/nodes/remotes.host.ts";
import type { TunnelChild } from "../src/nodes/remotes.supervisor.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();

class Fake implements TunnelChild {
  pid = 1;
  signals: string[] = [];
  stderr = new ReadableStream<Uint8Array>();
  exited = new Promise<number>(() => {});
  kill(sig: NodeJS.Signals = "SIGTERM") { this.signals.push(sig); }
}

/** No real listeners on the forwards' laptop ports: the proxy has its own test (forward.proxy.test.ts). */
const noProxies = (): ForwardProxies => ({ sync: () => {}, retryPort: () => {}, view: () => undefined, dispose: () => {} });
let db: Database | null, kids: Fake[], host: ReturnType<typeof startRemotes>;
const pushed: HostEvent[] = [];
const ctx = (): HandlerContext => ({ conn: {}, push: (e) => void pushed.push(e), onClose: () => {} });
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const addRemote = (name: string, port: number) => {
  db!.run("INSERT INTO nodes (name, alias, addedAt) VALUES (?, ?, 1)", [name, `${name}-ssh`]);
  db!.run("INSERT INTO remotes (node, localPort, remotePort, addedAt) VALUES (?, ?, 5757, 1)", [name, port]);
};
const start = (withDb = true) => {
  db = withDb ? openNodesDb() : null;
  host = startRemotes({
    log: () => {}, notice: () => {}, withdraw: () => {}, ...(withDb ? { openDb: () => db } : {}),
    supervisor: { spawn: () => { const k = new Fake(); kids.push(k); return k; }, probe: async () => ({ ok: false, error: "refused" }), setTimer: () => () => {} },
  });
};

beforeEach(() => { kids = []; pushed.length = 0; });
afterEach(() => host.dispose());

test("subscribe gets the current tunnels at once", () => {
  start();
  addRemote("a", 5858);
  host.handlers["remotes.kick"]!({}, ctx());
  expect(host.handlers["remotes.subscribe"]!({}, ctx())).toEqual({ subscribed: true });
  expect(pushed).toEqual([{ type: "remotes", remotes: [expect.objectContaining({ name: "a", localPort: 5858, state: "connecting" })], forwards: [] }]);
});

test("changes within the window reach a subscriber as one push", async () => {
  start();
  host.handlers["remotes.subscribe"]!({}, ctx());
  pushed.length = 0;
  addRemote("a", 5858);
  addRemote("b", 5859);
  host.handlers["remotes.kick"]!({}, ctx()); // two tunnels start: two changes
  expect(kids.length).toBe(2);
  expect(pushed).toEqual([]);
  await sleep(PUSH_COALESCE_MS + 50);
  expect(pushed.length).toBe(1);
  expect((pushed[0] as Extract<HostEvent, { type: "remotes" }>).remotes.map((r) => r.name)).toEqual(["a", "b"]);
  expect(host.handlers["remotes.state"]!({}, ctx())).toMatchObject({ remotes: [{ name: "a" }, { name: "b" }] });
});

test("kick before nodes.db exists answers and does not create it", () => {
  start(false);
  expect(host.handlers["remotes.kick"]!({}, ctx())).toEqual({ kicked: true });
  expect(host.handlers["remotes.state"]!({}, ctx())).toEqual({ remotes: [], forwards: [] });
  expect(existsSync(join(nodesDir(), "nodes.db"))).toBe(false);
});

test("dispose stops the supervisor and kills its tunnels", () => {
  start();
  addRemote("a", 5858);
  host.handlers["remotes.kick"]!({}, ctx());
  host.dispose();
  expect(kids[0]!.signals).toEqual(["SIGTERM", "SIGKILL"]);
  expect(host.handlers["remotes.state"]!({}, ctx())).toEqual({ remotes: [], forwards: [] });
});

test("a remote without a label registers it over ssh on connect, stores it and pushes it; a refusal keeps 127.0.0.1", async () => {
  const sshCalls: string[][] = [];
  let code = 0;
  const logs: string[] = [];
  db = openNodesDb();
  host = startRemotes({
    log: (l) => void logs.push(l), notice: () => {}, withdraw: () => {}, openDb: () => db, proxies: noProxies(),
    ssh: async (_alias, remote) => { sshCalls.push(remote); return { code, stdout: "", stderr: code ? "unknown nodes subcommand \"label\"" : "", timedOut: false, authFailed: false }; },
    // test-only: probes answer at once; the 30 s re-probe and the deadline never fire here
    supervisor: { spawn: () => { const k = new Fake(); kids.push(k); return k; }, probe: async () => ({ ok: true, latencyMs: 1 }), checkLabel: async () => false, setTimer: (fn, ms) => { const t = ms <= 1_000 ? setTimeout(fn, 0) : undefined; return () => clearTimeout(t); } },
  });
  addRemote("old", 5858);
  code = 1;
  host.handlers["remotes.kick"]!({}, ctx());
  host.handlers["remotes.subscribe"]!({}, ctx());
  await sleep(PUSH_COALESCE_MS + 50);
  expect(sshCalls).toEqual([["nodes", "label", "old"]]);
  expect(db.query("SELECT label, localhostNames FROM remotes WHERE node='old'").get()).toEqual({ label: "old", localhostNames: 0 });
  expect(logs).toContainEqual(expect.stringMatching(/^debug: old: nodes label failed: nodes label on old-ssh failed \(exit 1\)/));
  expect(host.handlers["remotes.state"]!({}, ctx())).toEqual({ remotes: [expect.objectContaining({ name: "old", state: "connected", label: null })], forwards: [] });

  code = 0;
  addRemote("new", 5859);
  host.handlers["remotes.kick"]!({}, ctx());
  await sleep(PUSH_COALESCE_MS + 50);
  expect(sshCalls).toEqual([["nodes", "label", "old"], ["nodes", "label", "new"]]); // the connected "old" is not asked again
  expect(db.query("SELECT label, localhostNames FROM remotes WHERE node='new'").get()).toEqual({ label: "new", localhostNames: 1 });
  const last = pushed.at(-1) as { remotes: TunnelView[] };
  expect(last.remotes.find((v) => v.name === "new")).toMatchObject({ state: "connected", label: "new" });
});

const addForwardRow = (node: string, local: number, remote: number, host = "127.0.0.1") =>
  db!.run("INSERT INTO forwards (node, localPort, remoteHost, remotePort, addedAt) VALUES (?,?,?,?,1)", [node, local, host, remote]);

test("the socket file of a removed forward is deleted, and a killed orphan makes the proxies retry its port", () => {
  const retried: number[] = [];
  db = openNodesDb();
  host = startRemotes({
    log: () => {}, notice: () => {}, withdraw: () => {}, openDb: () => db,
    proxies: { sync: () => {}, retryPort: (p) => void retried.push(p), view: () => undefined, dispose: () => {} },
    supervisor: { spawn: () => { const k = new Fake(); kids.push(k); return k; }, probe: async () => ({ ok: false, error: "refused" }), setTimer: () => () => {} },
  });
  addRemote("a", 5858);
  addForwardRow("a", 3000, 3001);
  host.handlers["remotes.kick"]!({}, ctx());
  writeFileSync(forwardSocket(3000), "");
  host.handlers["remotes.kick"]!({}, ctx());
  expect(existsSync(forwardSocket(3000))).toBe(true); // still stored: kept
  db.run("DELETE FROM forwards WHERE node='a'");
  host.handlers["remotes.kick"]!({}, ctx());
  expect(existsSync(forwardSocket(3000))).toBe(false);
  expect(retried).toEqual([]); // no orphan pid was recorded, so nothing was killed
});

test("a forward runs as its own ssh -L and is pushed as a ForwardView; the dashboard tunnel keeps its own", () => {
  const argvs: string[][] = [];
  db = openNodesDb();
  host = startRemotes({
    log: () => {}, notice: () => {}, withdraw: () => {}, openDb: () => db, proxies: noProxies(),
    supervisor: { spawn: (argv) => { argvs.push(argv); const k = new Fake(); kids.push(k); return k; }, probe: async () => ({ ok: false, error: "refused" }), setTimer: () => () => {} },
  });
  addRemote("a", 5858);
  addForwardRow("a", 3000, 3001, "db.internal");
  host.handlers["remotes.kick"]!({}, ctx());
  expect(argvs.map((a) => a[a.indexOf("-L") + 1]).sort()).toEqual([`${forwardSocket(3000)}:db.internal:3001`, "127.0.0.1:5858:127.0.0.1:5757"]); // a forward's ssh listens on its socket file, not on the user's port
  const state = host.handlers["remotes.state"]!({}, ctx()) as { remotes: TunnelView[]; forwards: unknown[] };
  expect(state.remotes.map((r) => r.name)).toEqual(["a"]);
  expect(state.forwards).toEqual([{ node: "a", localPort: 3000, remoteHost: "db.internal", remotePort: 3001, label: null, state: "connecting", reason: null, nextRetryAt: null, listening: null, blocked: null, suggested: null, paused: false, stats: null }]);
  expect(db.query("SELECT pid FROM forwards WHERE node='a'").get()).toEqual({ pid: 1 });
  expect(db.query("SELECT pid FROM remotes WHERE node='a'").get()).toEqual({ pid: 1 });
});

test("the live push carries the stored label of a forward", () => {
  db = openNodesDb();
  host = startRemotes({
    log: () => {}, notice: () => {}, withdraw: () => {}, openDb: () => db, proxies: noProxies(),
    supervisor: { spawn: () => { const k = new Fake(); kids.push(k); return k; }, probe: async () => ({ ok: false, error: "refused" }), setTimer: () => () => {} },
  });
  addRemote("a", 5858);
  addForwardRow("a", 3000, 3001);
  db.run("UPDATE forwards SET label='web' WHERE node='a'");
  host.handlers["remotes.kick"]!({}, ctx());
  const state = host.handlers["remotes.state"]!({}, ctx()) as { forwards: { label: string | null }[] };
  expect(state.forwards.map((f) => f.label)).toEqual(["web"]);
});

test("removing a forward and kicking stops only that ssh", () => {
  db = openNodesDb();
  host = startRemotes({
    log: () => {}, notice: () => {}, withdraw: () => {}, openDb: () => db, proxies: noProxies(),
    supervisor: { spawn: () => { const k = new Fake(); kids.push(k); return k; }, probe: async () => ({ ok: false, error: "refused" }), setTimer: () => () => {} },
  });
  addRemote("a", 5858);
  addForwardRow("a", 3000, 3000);
  host.handlers["remotes.kick"]!({}, ctx());
  expect(kids.length).toBe(2);
  db.run("DELETE FROM forwards");
  host.handlers["remotes.kick"]!({}, ctx());
  expect(kids.map((k) => k.signals)).toEqual([[], ["SIGTERM"]]); // the dashboard tunnel (first) is untouched
  expect((host.handlers["remotes.state"]!({}, ctx()) as { forwards: unknown[] }).forwards).toEqual([]);
});

const stats = { since: 1, connections: 2, active: 0, lastAccessAt: 5, bytesIn: 3, bytesOut: 4, errors: 0, refused: 0, lastError: null, clients: [] };

test("a paused forward runs no ssh, is told to the proxies as paused and is pushed as stopped; resuming starts it", () => {
  const synced: unknown[] = [];
  db = openNodesDb();
  host = startRemotes({
    log: () => {}, notice: () => {}, withdraw: () => {}, openDb: () => db,
    proxies: { sync: (rows) => void synced.push(rows), retryPort: () => {}, view: () => ({ stats, blocked: null, suggested: null, nextRetryAt: null }), dispose: () => {} },
    supervisor: { spawn: () => { const k = new Fake(); kids.push(k); return k; }, probe: async () => ({ ok: false, error: "refused" }), setTimer: () => () => {} },
  });
  addRemote("a", 5858);
  addForwardRow("a", 3000, 3001);
  db.run("UPDATE forwards SET paused=1");
  host.handlers["remotes.kick"]!({}, ctx());
  expect(kids.length).toBe(1); // the dashboard tunnel only
  expect(synced.at(-1)).toEqual([{ key: "a:3000", localPort: 3000, paused: true }]);
  expect((host.handlers["remotes.state"]!({}, ctx()) as { forwards: unknown[] }).forwards).toEqual([expect.objectContaining({ localPort: 3000, state: "stopped", paused: true, stats })]);
  db.run("UPDATE forwards SET paused=0");
  host.handlers["remotes.kick"]!({}, ctx());
  expect(kids.length).toBe(2);
  expect(synced.at(-1)).toEqual([{ key: "a:3000", localPort: 3000, paused: false }]);
});

test("a laptop port held by another program shows as blocked with the suggested port, and the host disposes the proxies", () => {
  let disposed = 0;
  db = openNodesDb();
  host = startRemotes({
    log: () => {}, notice: () => {}, withdraw: () => {}, openDb: () => db,
    proxies: { sync: () => {}, retryPort: () => {}, view: () => ({ stats, blocked: "port-in-use", suggested: 3001, nextRetryAt: 99 }), dispose: () => { disposed++; } },
    supervisor: { spawn: () => { const k = new Fake(); kids.push(k); return k; }, probe: async () => ({ ok: false, error: "refused" }), setTimer: () => () => {} },
  });
  addRemote("a", 5858);
  addForwardRow("a", 3000, 3000);
  host.handlers["remotes.kick"]!({}, ctx());
  expect((host.handlers["remotes.state"]!({}, ctx()) as { forwards: unknown[] }).forwards).toEqual([expect.objectContaining({ state: "reconnecting", blocked: "port-in-use", suggested: 3001, nextRetryAt: 99, reason: expect.stringContaining("3000") })]);
  host.dispose();
  expect(disposed).toBe(1);
});
