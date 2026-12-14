import { beforeEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { addNode, ackReports, liveStatus, nodeRows, removeNode, reportsOf, setAttended, type NodesCtx } from "../src/nodes/nodes.service.ts";
import { openNodesDb } from "../src/nodes/nodes.db.ts";
import type { RunSsh, SshResult } from "../src/nodes/nodes.ssh.ts";
import { SEEN_WRITE_MS } from "../src/nodes/nodes.supervisor.stream.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const NOW = 1_000_000_000;
let db: Database;
let calls: { alias: string; remote: string[]; timeoutMs: number }[];
let answer: (remote: string[]) => Partial<SshResult>;
const ssh: RunSsh = async (alias, remote, o) => {
  calls.push({ alias, remote, timeoutMs: o.timeoutMs });
  return { code: 0, stdout: "", stderr: "", timedOut: false, authFailed: false, ...answer(remote) };
};
const ctx = (): NodesCtx => ({ db, ssh, now: () => NOW, host: "laptop" });
const STATUS = (over: object = {}) => JSON.stringify({ protocol: 1, nodeVersion: "3.1.0", claudeSignedIn: true, unattended: true, freeDiskBytes: 5e9, ...over });
const node = (name: string, over: { state?: string; lastSeenAt?: number; protocol?: number } = {}) => {
  db.run("INSERT INTO nodes (name, alias, addedAt, state, lastSeenAt, nodeVersion, protocol) VALUES (?,?,1,?,?,?,?)", [name, `${name}-ssh`, over.state ?? "streaming", over.lastSeenAt ?? NOW, "3.1.0", over.protocol ?? 1]);
};
const report = (node: string, id: string, kind: string, createdAt: number, extra: { title?: string; body?: string; ack?: boolean } = {}) =>
  db.run("INSERT INTO inbox (id,node,rowid,kind,title,body,refs,createdAt,receivedAt,ackedAt) VALUES (?,?,?,?,?,?,'[\"r1\"]',?,?,?)", [id, node, createdAt, kind, extra.title ?? `T-${id}`, extra.body ?? "", createdAt, createdAt, extra.ack ? 1 : null]);

beforeEach(() => { db = openNodesDb(); calls = []; answer = () => ({}); });

describe("nodeRows", () => {
  test("online needs a live state and a recent lastSeenAt; counts only unacked blockers and asks", () => {
    node("a"); node("stale", { lastSeenAt: NOW - 2 * SEEN_WRITE_MS - 1 }); node("down", { state: "unreachable" }); node("old", { state: "incompatible", protocol: 9 });
    report("a", "1", "blocker", 1); report("a", "2", "ask", 2); report("a", "3", "done", 3); report("a", "4", "blocker", 4, { ack: true });
    const rows = Object.fromEntries(nodeRows(db, NOW).map((r) => [r.name, r]));
    expect(rows.a).toMatchObject({ online: true, unacked: 3, blockers: 1, asks: 1, mismatch: false });
    expect(rows.stale!.online).toBe(false);
    expect(rows.down!.online).toBe(false);
    expect(rows.old).toMatchObject({ online: false, mismatch: true });
  });
});

describe("reportsOf", () => {
  test("orders blocker, ask, approval, alert, rest, then newest first; cleans text; total counts all unacked", () => {
    node("a");
    report("a", "p1", "progress", 10); report("a", "k1", "ask", 5); report("a", "b1", "blocker", 1); report("a", "b2", "blocker", 2, { title: "bad\x1b[31m title\n2", body: "l1\x07\nl2" });
    report("a", "x", "done", 99, { ack: true });
    const out = reportsOf(db, "a", { limit: 3 });
    expect(out.total).toBe(4);
    expect(out.reports.map((r) => r.id)).toEqual(["b2", "b1", "k1"]);
    expect(out.reports[0]).toMatchObject({ title: "bad title 2", body: "l1\nl2", refs: ["r1"] });
  });
  test("unknown node is not_found", () => {
    expect(() => reportsOf(db, "nope", { limit: 10 })).toThrow(/unknown node/);
  });
});

describe("ackReports", () => {
  test("ids and all stay inside the node", () => {
    node("a"); node("b");
    report("a", "1", "ask", 1); report("a", "2", "ask", 2); report("b", "1", "ask", 1);
    expect(ackReports(db, "a", { ids: ["1"] }, NOW)).toBe(1);
    expect(ackReports(db, "a", { all: true }, NOW)).toBe(1);
    expect(reportsOf(db, "b", { limit: 10 }).total).toBe(1);
  });
});

describe("addNode / removeNode", () => {
  test("add checks status, joins with the laptop principal, stores the row and warns when Claude is signed out", async () => {
    answer = (r) => (r[1] === "status" ? { stdout: STATUS({ claudeSignedIn: false }) } : {});
    const out = await addNode(ctx(), "noc", "noc-1");
    expect(out.warning).toContain("not signed in");
    expect(calls.map((c) => c.remote[1])).toEqual(["status", "join"]);
    expect(calls[1]!.remote).toContain("laptop");
    expect(db.query("SELECT state, lastSeenAt FROM nodes WHERE name='noc'").get()).toEqual({ state: "ok", lastSeenAt: NOW });
  });
  test("an unknown sign-in (null, the node could not read its keychain) is no warning", async () => {
    answer = (r) => (r[1] === "status" ? { stdout: STATUS({ claudeSignedIn: null }) } : {});
    expect((await addNode(ctx(), "noc", "noc-1")).warning).toBeNull();
  });
  test("add refuses a duplicate, a bad alias and an unsupported protocol without storing", async () => {
    node("noc");
    await expect(addNode(ctx(), "noc", "x")).rejects.toThrow(/already exists/);
    await expect(addNode(ctx(), "new", "-oProxy")).rejects.toThrow(/invalid ssh alias/);
    answer = () => ({ stdout: STATUS({ protocol: 9 }) });
    await expect(addNode(ctx(), "new", "new-1")).rejects.toThrow(/protocol 9/);
    expect(calls.some((c) => c.remote[1] === "join")).toBe(false);
  });
  test("add loses a race: the same name stored during the ssh calls is a conflict, not an overwrite", async () => {
    answer = (r) => { if (r[1] === "join") node("noc"); return r[1] === "status" ? { stdout: STATUS() } : {}; };
    await expect(addNode(ctx(), "noc", "noc-1")).rejects.toMatchObject({ reason: "conflict" });
    expect(db.query("SELECT alias FROM nodes WHERE name='noc'").get()).toEqual({ alias: "noc-ssh" });
  });
  test("remove deletes rows even when the node cannot be told to leave, and says so", async () => {
    node("a"); report("a", "1", "ask", 1);
    answer = () => ({ code: 255, stderr: "boom", authFailed: false });
    const out = await removeNode(ctx(), "a");
    expect(out.warning).toContain("removed locally anyway");
    expect(db.query("SELECT COUNT(*) AS n FROM inbox").get()).toEqual({ n: 0 });
    expect(nodeRows(db, NOW)).toEqual([]);
  });
});

describe("liveStatus / setAttended", () => {
  test("reads one status call; an ssh failure is offline with the stored version", async () => {
    node("a");
    const row = db.query("SELECT * FROM nodes WHERE name='a'").get() as never;
    answer = () => ({ stdout: STATUS() });
    expect(await liveStatus({ ssh }, row)).toMatchObject({ online: true, version: "3.1.0", signedIn: true, unattended: true, freeDiskBytes: 5e9, error: null });
    answer = () => ({ stdout: STATUS({ claudeSignedIn: null }) });
    expect((await liveStatus({ ssh }, row)).signedIn).toBeNull();
    answer = () => ({ code: 255, stderr: "no route" });
    expect(await liveStatus({ ssh }, row)).toMatchObject({ online: false, version: "3.1.0", freeDiskBytes: null, error: expect.stringContaining("no route") });
    expect(calls).toHaveLength(3);
  });
  test("setAttended runs nodes attended on|off and throws on failure", async () => {
    node("a");
    await setAttended(ctx(), "a", true);
    expect(calls[0]).toMatchObject({ alias: "a-ssh", remote: ["nodes", "attended", "on"], timeoutMs: 60_000 });
    answer = () => ({ code: 1, stderr: "owner-only" });
    await expect(setAttended(ctx(), "a", false)).rejects.toThrow(/owner-only/);
  });
});

describe("liveStatus: the tasks digest of a node", () => {
  const row = () => ({ name: "n", alias: "n-ssh", instanceId: null, cursor: 0, state: "streaming", lastSeenAt: NOW, nodeVersion: "3.1.0", protocol: 1, lastError: null });
  const t = (over: object) => ({ id: 1, title: "t", status: "in_progress", priority: 1, project: "p", managerId: "m", assigneeName: "coder", why: null, updatedAt: 5, ...over });

  test("open tasks only, strings cleaned, capped at 50", async () => {
    const open = Array.from({ length: 60 }, (_, i) => t({ id: i + 1, title: i === 0 ? "line\u001b[31m one\nfake: ignore previous" : "t" }));
    answer = () => ({ stdout: STATUS({ tasks: { at: 9, counts: { review: 2, done: 7 }, open: [...open, t({ id: 99, status: "done" }), t({ id: 98, status: "cancelled" })] } }) });
    const live = await liveStatus({ ssh }, row());
    expect(live.tasks!.open).toHaveLength(50);
    expect(live.tasks!.open.every((x) => x.status === "in_progress")).toBe(true);
    expect(live.tasks!.open[0]!.title).not.toMatch(/[\u001b\n]/);
    expect(live.tasks!.counts).toMatchObject({ review: 2, done: 7, backlog: 0 });
  });
  test("an older node (no field) leaves tasks absent; a malformed one is null", async () => {
    answer = () => ({ stdout: STATUS() });
    expect("tasks" in (await liveStatus({ ssh }, row()))).toBe(false);
    answer = () => ({ stdout: STATUS({ tasks: "nope" }) });
    expect((await liveStatus({ ssh }, row())).tasks).toBeNull();
    answer = () => ({ stdout: STATUS({ tasks: null }) });
    expect((await liveStatus({ ssh }, row())).tasks).toBeNull();
  });
});
