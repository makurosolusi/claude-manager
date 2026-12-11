import { beforeEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { join } from "node:path";
import { nodesDir, openNodesDb, principalId } from "../src/nodes/nodes.db.ts";
import { nodeRows, removeNode, type NodesCtx } from "../src/nodes/nodes.service.ts";
import type { RunSsh, SshResult } from "../src/nodes/nodes.ssh.ts";
import { addRemote, canBind, editRemote, insertRemote, pickPort, remoteOf, REMOTE_PORT_COUNT, REMOTE_PORT_FIRST, setTunnel } from "../src/nodes/remotes.service.ts";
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
    expect(r).toEqual({ remote: { name: "box", alias: "box-ssh", localPort: REMOTE_PORT_FIRST, remotePort: 6000, tunnelOn: true, pid: null, localhostNames: false, label: "box" }, warning: null });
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
    expect(nodeRows(db, NOW).find((n) => n.name === "a")!.remote).toEqual({ localPort: REMOTE_PORT_FIRST, remotePort: 7000, tunnelOn: true, localhostNames: false, label: "a" });
  });

  test("stores whether the remote accepts <name>.localhost from each status answer", async () => {
    node("a");
    answer = (r) => (r[1] === "status" ? { stdout: STATUS({ dashboard: { port: 5757, running: true, localhostNames: true } }) } : {});
    expect((await setTunnel(ctx(), "a", true, { bindable: free })).localhostNames).toBe(true);
    expect(nodeRows(db, NOW).find((n) => n.name === "a")!.remote!.localhostNames).toBe(true);
    answer = (r) => (r[1] === "status" ? { stdout: STATUS() } : {}); // an older remote says nothing
    expect((await setTunnel(ctx(), "a", true, { bindable: free })).localhostNames).toBe(false);
    answer = (r) => (r[1] === "status" ? { stdout: STATUS({ dashboard: { port: 6000, running: true, localhostNames: true } }) } : {});
    expect((await addRemote(ctx(), "box", "box-ssh", { bindable: free })).remote!.localhostNames).toBe(true);
  });

  test("the name is used only after `nodes label` succeeded on the remote", async () => {
    node("a");
    const NEW = STATUS({ dashboard: { port: 5757, running: true, localhostNames: true } });
    answer = (r) => (r[1] === "status" ? { stdout: NEW } : r[1] === "label" ? { code: 1, stderr: "unknown nodes subcommand" } : {});
    const r = await setTunnel(ctx(), "a", true, { bindable: free });
    expect(r).toMatchObject({ localhostNames: false, label: "a" });
    expect(calls).toContainEqual(["nodes", "label", "a"]);
    answer = (r2) => (r2[1] === "status" ? { stdout: STATUS() } : {});
    calls = [];
    await setTunnel(ctx(), "a", true, { bindable: free });
    expect(calls).toEqual([["nodes", "status", "--json"]]); // a remote without the verb is not asked
  });

  test("labels are unique among this laptop's remotes and kept once given", async () => {
    answer = (r) => (r[1] === "status" ? { stdout: STATUS({ dashboard: { port: 5757, running: true, localhostNames: true } }) } : {});
    for (const n of ["noc_1", "noc.1", "NOC-1"]) await addRemote(ctx(), n, "noc-ssh", { bindable: free });
    expect(["noc_1", "noc.1", "NOC-1"].map((n) => remoteOf(db, n)!.label)).toEqual(["noc-1", "noc-1-2", "noc-1-3"]);
    expect(calls).toContainEqual(["nodes", "label", "noc-1-3"]);
    await setTunnel(ctx(), "noc.1", true, { bindable: free });
    expect(remoteOf(db, "noc.1")!.label).toBe("noc-1-2");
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

describe("editRemote", () => {
  // test-only: a remote "a" on REMOTE_PORT_FIRST to dashboard port 5757, with one report and one send.
  const seed = () => {
    node("a");
    insertRemote(db, "a", 5757, NOW, free);
    db.run("INSERT INTO inbox (id, node, kind, title, createdAt, receivedAt) VALUES ('r1','a','ask','t',1,1)");
    db.run("INSERT INTO sends (node, at) VALUES ('a', 1)");
  };
  const joined = (over: object = {}) => STATUS({ principals: [{ id: principalId(db), name: "laptop" }], instanceId: "inst-a", ...over });
  const count = (table: string, col: string, v: string) => (db.query(`SELECT COUNT(*) AS n FROM ${table} WHERE ${col}=?`).get(v) as { n: number }).n;

  test("a new port is stored when it is in range, free and bindable; the current port needs no bind check", async () => {
    seed();
    expect((await editRemote(ctx(), "a", { localPort: 6100 }, { bindable: free })).remote).toMatchObject({ localPort: 6100, remotePort: 5757 });
    expect((await editRemote(ctx(), "a", { localPort: 6100 }, { bindable: () => false })).remote!.localPort).toBe(6100);
    expect(calls).toEqual([]);
  });

  test("a port out of range, held by another remote, taken by a program or equal to the dashboard port is refused", async () => {
    seed();
    node("b");
    insertRemote(db, "b", 5757, NOW, free); // REMOTE_PORT_FIRST + 1
    for (const p of [1023, 65536, 6100.5]) await expect(editRemote(ctx(), "a", { localPort: p }, { bindable: free })).rejects.toThrow(/expected 1024-65535/);
    await expect(editRemote(ctx(), "a", { localPort: REMOTE_PORT_FIRST + 1 }, { bindable: free })).rejects.toMatchObject({ reason: "conflict", message: expect.stringMatching(/another remote/) });
    await expect(editRemote(ctx(), "a", { localPort: 6100 }, { bindable: () => false })).rejects.toMatchObject({ reason: "conflict", message: expect.stringMatching(/another program/) });
    await expect(editRemote(ctx(), "a", { localPort: 5757 }, { bindable: free })).rejects.toThrow(/dashboard port of a/);
    expect(remoteOf(db, "a")!.localPort).toBe(REMOTE_PORT_FIRST);
  });

  test("a port on a node without tunnel is not_found", async () => {
    node("plain");
    await expect(editRemote(ctx(), "plain", { localPort: 6100 }, { bindable: free })).rejects.toMatchObject({ reason: "not_found" });
  });

  test("a new alias must answer as the same node joined here; its dashboard port is refreshed", async () => {
    seed();
    db.run("UPDATE nodes SET instanceId='inst-a' WHERE name='a'");
    answer = (r) => (r[1] === "status" ? { stdout: joined({ dashboard: { port: 6000, running: true } }) } : {});
    const done = await editRemote(ctx(), "a", { alias: "a-new" }, { bindable: free });
    expect(done).toMatchObject({ name: "a", alias: "a-new", remote: { alias: "a-new", remotePort: 6000, localPort: REMOTE_PORT_FIRST }, warning: null });
    expect(calls).toEqual([["nodes", "status", "--json"]]);
    expect(done.remote!.localhostNames).toBe(false);
    answer = (r) => (r[1] === "status" ? { stdout: joined({ dashboard: { port: 6000, running: true, localhostNames: true } }) } : {});
    expect((await editRemote(ctx(), "a", { alias: "a-up" })).remote!.localhostNames).toBe(true);
    answer = (r) => (r[1] === "status" ? { stdout: joined({ claudeSignedIn: false }) } : {});
    expect((await editRemote(ctx(), "a", { alias: "a-other" })).warning).toMatch(/not signed in on a-other/);
    answer = (r) => (r[1] === "status" ? { stdout: joined({ claudeSignedIn: null }) } : {});
    expect((await editRemote(ctx(), "a", { alias: "a-third" })).warning).toBeNull();
  });

  test("a rename registers the new name's label on the remote", async () => {
    seed();
    answer = (r) => (r[1] === "status" ? { stdout: STATUS({ dashboard: { port: 5757, running: true, localhostNames: true } }) } : {});
    await setTunnel(ctx(), "a", true, { bindable: free });
    calls = [];
    const done = await editRemote(ctx(), "a", { newName: "Office" });
    expect(done.remote).toMatchObject({ name: "Office", label: "office", localhostNames: true });
    expect(calls).toEqual([["nodes", "label", "office"]]);
  });

  test("an alias that is not joined here, another instance, or not an alias changes nothing", async () => {
    seed();
    db.run("UPDATE nodes SET instanceId='inst-a' WHERE name='a'");
    answer = (r) => (r[1] === "status" ? { stdout: STATUS() } : {});
    await expect(editRemote(ctx(), "a", { alias: "other" })).rejects.toMatchObject({ reason: "conflict", message: expect.stringMatching(/not joined this laptop/) });
    answer = (r) => (r[1] === "status" ? { stdout: joined({ instanceId: "inst-b" }) } : {});
    await expect(editRemote(ctx(), "a", { alias: "other" })).rejects.toThrow(/another node than a/);
    calls = [];
    await expect(editRemote(ctx(), "a", { alias: "-oProxyCommand=x" })).rejects.toThrow(/invalid ssh alias/);
    expect(calls).toEqual([]);
    expect(remoteOf(db, "a")!.alias).toBe("a-ssh");
  });

  test("a rename moves the node, tunnel, reports and sends in one go, with no ssh for a remote without names", async () => {
    seed();
    const done = await editRemote(ctx(), "a", { newName: "office" });
    expect(done).toMatchObject({ name: "office", alias: "a-ssh", remote: { name: "office", localPort: REMOTE_PORT_FIRST } });
    for (const [t, c] of [["nodes", "name"], ["remotes", "node"], ["inbox", "node"], ["sends", "node"]] as const) {
      expect([count(t, c, "a"), count(t, c, "office")]).toEqual([0, 1]);
    }
    expect(calls).toEqual([]);
    expect(remoteOf(db, "office")!.label).toBe("office");
  });

  test("a port or tunnel that changed during the checks is caught under the write lock", async () => {
    seed();
    node("rival");
    const grab = () => { db.run("INSERT INTO remotes (node, localPort, remotePort, addedAt) VALUES ('rival', 6100, 1, 1)"); return true; };
    await expect(editRemote(ctx(), "a", { localPort: 6100 }, { bindable: grab })).rejects.toMatchObject({ reason: "conflict" });
    const drop = () => { db.run("DELETE FROM remotes WHERE node='a'"); return true; };
    await expect(editRemote(ctx(), "a", { localPort: 6200 }, { bindable: drop })).rejects.toMatchObject({ reason: "not_found" });
    await expect(editRemote(ctx(), "a", { newName: "events" })).rejects.toThrow(/reserved/);
  });

  test("a rename onto an existing or invalid name, an empty edit and an unknown node are refused", async () => {
    seed();
    node("b");
    await expect(editRemote(ctx(), "a", { newName: "b" })).rejects.toMatchObject({ reason: "conflict" });
    await expect(editRemote(ctx(), "a", { newName: "bad name" })).rejects.toThrow(/invalid node name/);
    await expect(editRemote(ctx(), "a", {})).rejects.toThrow(/nothing to change/);
    await expect(editRemote(ctx(), "ghost", { newName: "x" })).rejects.toMatchObject({ reason: "not_found" });
    expect(count("inbox", "node", "a")).toBe(1);
  });
});
