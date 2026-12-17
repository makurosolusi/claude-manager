import { beforeEach, describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { nodeRows, reportsOf, removeNode, type NodesCtx } from "../src/nodes/nodes.service.ts";
import { openNodesDb } from "../src/nodes/nodes.db.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
let db: Database;
const NOW = 1_000_000;
const node = (name: string, version: string | null = "3.1.0") => db.run("INSERT INTO nodes (name, alias, addedAt, state, lastSeenAt, nodeVersion, protocol) VALUES (?,?,1,'ok',?,?,1)", [name, `${name}-ssh`, NOW, version]);
const report = (id: string, kind: string, at: number, ack = false, n = "a") =>
  db.run("INSERT INTO inbox (id,node,rowid,kind,title,body,refs,createdAt,receivedAt,ackedAt) VALUES (?,?,?,?,?,'','[]',?,?,?)", [id, n, at, kind, `T${id}`, at, at, ack ? 5 : null]);
const ids = (q: Parameters<typeof reportsOf>[2]) => reportsOf(db, "a", q).reports.map((r) => r.id);

beforeEach(() => { db = openNodesDb(); node("a"); });

describe("reportsOf paging", () => {
  beforeEach(() => {
    report("p1", "progress", 10); report("k1", "ask", 5); report("b1", "blocker", 1); report("b2", "blocker", 2); report("d1", "done", 20, true); report("b3", "blocker", 3, true);
  });
  test("unread view: kind rank then newest first; counts and next", () => {
    const first = reportsOf(db, "a", { limit: 2 });
    expect(first.reports.map((r) => r.id)).toEqual(["b2", "b1"]);
    expect(first).toMatchObject({ total: 4, unread: 4, next: 2, byKind: { blocker: 2, ask: 1, progress: 1 } });
    const second = reportsOf(db, "a", { limit: 2, offset: 2 });
    expect(second.reports.map((r) => r.id)).toEqual(["k1", "p1"]);
    expect(second.next).toBeNull();
  });
  test("status all lists unread first by kind, then handled ones newest first whatever their kind", () => {
    expect(ids({ limit: 10, status: "all" })).toEqual(["b2", "b1", "k1", "p1", "d1", "b3"]);
    expect(reportsOf(db, "a", { limit: 10, status: "all" })).toMatchObject({ total: 6, unread: 4 });
    expect(reportsOf(db, "a", { limit: 10, status: "all" }).reports.at(-1)!.ackedAt).toBe(5);
  });
  test("kind filter narrows the list and total, not byKind", () => {
    const r = reportsOf(db, "a", { limit: 10, kind: "blocker" });
    expect(r.reports.map((x) => x.id)).toEqual(["b2", "b1"]);
    expect(r.total).toBe(2);
    expect(r.byKind).toEqual({ blocker: 2, ask: 1, progress: 1 });
  });
  test("offset past the end is an empty page", () => {
    expect(reportsOf(db, "a", { limit: 5, offset: 99 })).toMatchObject({ reports: [], next: null, total: 4 });
  });
});

describe("nodeRows drift and forwards", () => {
  test("drift is behind, ahead, or null for same or unknown versions; forwards counted per node", () => {
    node("old", "3.0.0"); node("new", "9.0.0"); node("same", "3.1.0"); node("odd", "dev"); node("none", null);
    db.run("INSERT INTO forwards (node, localPort, remotePort, addedAt) VALUES ('old', 4001, 80, 1), ('old', 4002, 81, 1), ('new', 4003, 82, 1)");
    const rows = Object.fromEntries(nodeRows(db, NOW, "3.1.0").map((r) => [r.name, r]));
    expect(rows.old).toMatchObject({ drift: "behind", forwards: 2 });
    expect(rows.new).toMatchObject({ drift: "ahead", forwards: 1 });
    for (const n of ["same", "odd", "none"]) expect(rows[n]).toMatchObject({ drift: null, forwards: 0 });
  });
  test("removeNode also deletes the node's forwards", async () => {
    db.run("INSERT INTO forwards (node, localPort, remotePort, addedAt) VALUES ('a', 4001, 80, 1)");
    const c: NodesCtx = { db, ssh: async () => ({ code: 0, stdout: "", stderr: "", timedOut: false, authFailed: false }), now: () => NOW, host: "h" };
    await removeNode(c, "a");
    expect(db.query("SELECT COUNT(*) AS n FROM forwards").get()).toEqual({ n: 0 });
  });
});
