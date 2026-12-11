import { beforeEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { join } from "node:path";
import { nodesDir, openNodesDb } from "../src/nodes/nodes.db.ts";
import { nodeRows, removeNode, type NodesCtx } from "../src/nodes/nodes.service.ts";
import type { RunSsh, SshResult } from "../src/nodes/nodes.ssh.ts";
import { addRemote, canBind, insertRemote, pickPort, remoteOf, REMOTE_PORT_COUNT, REMOTE_PORT_FIRST, setTunnel } from "../src/nodes/remotes.service.ts";
import { DEFAULT_DASHBOARD_PORT } from "../src/server/dashboard.api.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const NOW = 1_000_000_000; // test-only
let db: Database;
let calls: string[][];
let answer: (remote: string[]) => Partial<SshResult>;
const ssh: RunSsh = async (_alias, remote) => {
  calls.push(remote);
  return { code: 0, stdout: "", stderr: "", timedOut: false, authFailed: false, ...answer(remote) };
};
const ctx = (): NodesCtx => ({ db, ssh, now: () => NOW, host: "laptop" });
const STATUS = (over: object = {}) => JSON.stringify({ protocol: 1, nodeVersion: "3.1.0", claudeSignedIn: true, dashboard: { port: 5757, running: true }, ...over });
const free = () => true;
const node = (name: string) => db.run("INSERT INTO nodes (name, alias, addedAt) VALUES (?,?,1)", [name, `${name}-ssh`]);

beforeEach(() => { db = openNodesDb(); calls = []; answer = (r) => (r[1] === "status" ? { stdout: STATUS() } : {}); });

describe("ports", () => {
  test("the range starts 101 above the default dashboard port", () => {
    expect(REMOTE_PORT_FIRST).toBe(DEFAULT_DASHBOARD_PORT + 101);
  });

  test("skips ports held by a remote and ports that cannot be bound", () => {
    node("a");
    insertRemote(db, "a", 5757, NOW, free);
    const busy = new Set([REMOTE_PORT_FIRST + 1, REMOTE_PORT_FIRST + 2]);
    expect(pickPort(db, (p) => !busy.has(p))).toBe(REMOTE_PORT_FIRST + 3);
  });

  test("every port taken is a conflict naming the range", () => {
    expect(() => pickPort(db, () => false)).toThrow(new RegExp(`${REMOTE_PORT_FIRST}-${REMOTE_PORT_FIRST + REMOTE_PORT_COUNT - 1}`));
  });

  test("canBind is false for a port something listens on", () => {
    const srv = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
    try {
      expect(canBind(srv.port)).toBe(false);
    } finally {
      srv.stop(true);
    }
  });

  test("canBind: in use or forbidden is false; any other bind error throws with the port and code", () => {
    const fail = (code: string) => () => { throw Object.assign(new Error("Failed to listen at 127.0.0.1"), { code }); };
    expect(canBind(5900, fail("EADDRINUSE"))).toBe(false);
    expect(canBind(5900, fail("EACCES"))).toBe(false);
    expect(() => canBind(5900, fail("EPERM"))).toThrow(/cannot test laptop port 5900 for a tunnel \(EPERM/);
    expect(canBind(5900, () => {})).toBe(true);
  });

  test("a port taken by another process between pick and insert (UNIQUE) moves on to the next", () => {
    node("a"); node("rival");
    let raced = false;
    // The rival stores the port this process is about to take, after the held-port read.
    const bindable = (p: number) => {
      if (!raced) { raced = true; db.run("INSERT INTO remotes (node, localPort, remotePort, addedAt) VALUES ('rival', ?, 1, 1)", [p]); }
      return true;
    };
    expect(insertRemote(db, "a", 5757, NOW, bindable)).toBe(REMOTE_PORT_FIRST + 1);
    expect(remoteOf(db, "rival")!.localPort).toBe(REMOTE_PORT_FIRST);
  });

  test("never picks the remote's own dashboard port; on refresh a clashing local port moves", async () => {
    node("a"); node("b");
    expect(insertRemote(db, "a", REMOTE_PORT_FIRST, NOW, free)).toBe(REMOTE_PORT_FIRST + 1);
    insertRemote(db, "b", 5757, NOW, free); // gets REMOTE_PORT_FIRST
    answer = (r) => (r[1] === "status" ? { stdout: STATUS({ dashboard: { port: REMOTE_PORT_FIRST, running: true } }) } : {});
    expect(await setTunnel(ctx(), "b", true, { bindable: free })).toMatchObject({ localPort: REMOTE_PORT_FIRST + 2, remotePort: REMOTE_PORT_FIRST });
  });

  test("a second tunnel for the same node is a conflict", () => {
    node("a");
    insertRemote(db, "a", 5757, NOW, free);
    expect(() => insertRemote(db, "a", 5757, NOW, free)).toThrow(/already has a tunnel/);
  });

  test("the port persists across reopen", () => {
    node("a");
    const port = insertRemote(db, "a", 5757, NOW, free);
    db.close();
    db = new Database(join(nodesDir(), "nodes.db"));
    db.close();
    db = openNodesDb();
    expect(remoteOf(db, "a")).toMatchObject({ localPort: port, remotePort: 5757, tunnelOn: true, alias: "a-ssh" });
  });
});

describe("addRemote", () => {
  test("a new node is added with one status call and gets a tunnel to its dashboard port", async () => {
    answer = (r) => (r[1] === "status" ? { stdout: STATUS({ dashboard: { port: 6000, running: true } }) } : {});
    const r = await addRemote(ctx(), "box", "box-ssh", { bindable: free });
    expect(calls.map((c) => c[1])).toEqual(["status", "join"]);
    expect(r).toEqual({ remote: { name: "box", alias: "box-ssh", localPort: REMOTE_PORT_FIRST, remotePort: 6000, tunnelOn: true, pid: null }, warning: null });
  });

  test("a new node on an old claude-manager stays added without tunnel, and the warning says upgrade", async () => {
    answer = (r) => (r[1] === "status" ? { stdout: STATUS({ dashboard: undefined }) } : {});
    const r = await addRemote(ctx(), "old", "old-ssh", { bindable: free });
    expect(r.remote).toBeNull();
    expect(r.warning).toMatch(/upgrade claude-manager on old-ssh/);
    expect(nodeRows(db, NOW).find((n) => n.name === "old")!.remote).toBeNull();
  });

  test("an existing node gets a tunnel; an unknown one without alias is refused", async () => {
    node("a");
    expect((await addRemote(ctx(), "a", undefined, { bindable: free })).remote).toMatchObject({ remotePort: 5757 });
    expect(calls.map((c) => c[1])).toEqual(["status"]);
    await expect(addRemote(ctx(), "ghost")).rejects.toThrow(/--ssh/);
  });
});

describe("setTunnel and the node rows", () => {
  test("off keeps the port; on refreshes the remote port; nodeRows shows the tunnel", async () => {
    node("a");
    await setTunnel(ctx(), "a", true, { bindable: free });
    expect((await setTunnel(ctx(), "a", false)).tunnelOn).toBe(false);
    answer = (r) => (r[1] === "status" ? { stdout: STATUS({ dashboard: { port: 7000, running: true } }) } : {});
    const on = await setTunnel(ctx(), "a", true, { bindable: () => false });
    expect(on).toMatchObject({ localPort: REMOTE_PORT_FIRST, remotePort: 7000, tunnelOn: true });
    expect(nodeRows(db, NOW).find((n) => n.name === "a")!.remote).toEqual({ localPort: REMOTE_PORT_FIRST, remotePort: 7000, tunnelOn: true });
  });

  test("off on a node without tunnel is not_found; old claude-manager on is refused", async () => {
    node("a");
    await expect(setTunnel(ctx(), "a", false)).rejects.toThrow(/no tunnel/);
    answer = (r) => (r[1] === "status" ? { stdout: STATUS({ dashboard: undefined }) } : {});
    await expect(setTunnel(ctx(), "a", true, { bindable: free })).rejects.toThrow(/upgrade claude-manager on a-ssh/);
  });

  test("removeNode drops the tunnel row with the node", async () => {
    node("a");
    insertRemote(db, "a", 5757, NOW, free);
    await removeNode(ctx(), "a");
    expect(db.query("SELECT COUNT(*) AS n FROM remotes").get()).toEqual({ n: 0 });
  });
});
