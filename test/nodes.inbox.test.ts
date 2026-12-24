import { afterEach, beforeEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openNodesDb } from "../src/nodes/nodes.db.ts";
import { ack, ingest, INBOX_UNACKED_MAX, takeSend, unacked } from "../src/nodes/nodes.inbox.ts";
import { BODY_MAX, type Envelope, type OutboxItem } from "../src/nodes/nodes.types.ts";

let home: string, db: Database;
const prev = process.env.CLAUDE_MANAGER_HOME;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "nodes-inbox-"));
  process.env.CLAUDE_MANAGER_HOME = home;
  db = openNodesDb();
  db.run("INSERT INTO nodes (name, alias, addedAt) VALUES ('n1','a1',1), ('n2','a2',1)");
});
afterEach(() => {
  db.close();
  if (prev === undefined) delete process.env.CLAUDE_MANAGER_HOME; else process.env.CLAUDE_MANAGER_HOME = prev;
  rmSync(home, { recursive: true, force: true });
});

const item = (rowid: number): OutboxItem => ({ id: `id-${rowid}`, v: 1, kind: "blocker", title: `t${rowid}`, body: "", refs: [], createdAt: 10 + rowid, rowid });
const env = (items: OutboxItem[], over: Partial<Envelope> = {}): Envelope => ({ protocol: 1, nodeVersion: "3.0.0", instanceId: "I1", nodeName: "n1", items, ...over });
const cursor = (n = "n1") => db.query<{ cursor: number }, [string]>("SELECT cursor FROM nodes WHERE name=?").get(n)!.cursor;

test("dedupes by id and advances the cursor to the batch max", () => {
  expect(ingest(db, "n1", env([item(1), item(2)])).added).toBe(2);
  expect(ingest(db, "n1", env([item(2), item(3)])).added).toBe(1);
  expect(unacked(db, "n1")).toHaveLength(3);
  expect(cursor()).toBe(3);
});

test("items lists only the newly stored reports, with a node's tgSentAt kept and a bad one dropped", () => {
  const sent = { ...item(1), tgSentAt: 99 };
  const bad = { ...item(2), tgSentAt: "x" } as unknown as OutboxItem;
  const r = ingest(db, "n1", env([sent, bad]));
  expect(r.items.map((i) => [i.id, i.tgSentAt])).toEqual([["id-1", 99], ["id-2", undefined]]);
  expect(ingest(db, "n1", env([sent, item(3)])).items.map((i) => i.id)).toEqual(["id-3"]);
});

test("the receive path still keeps a 4000-character body from an older node and cuts past it", () => {
  ingest(db, "n1", env([{ ...item(1), body: "o".repeat(BODY_MAX) }, { ...item(2), body: "o".repeat(BODY_MAX + 50) }]));
  expect(unacked(db, "n1").map((r) => r.body.length)).toEqual([BODY_MAX, BODY_MAX]);
});

test("cursor never goes backwards", () => {
  ingest(db, "n1", env([item(5)]));
  ingest(db, "n1", env([item(2)]));
  ingest(db, "n1", env([]));
  expect(cursor()).toBe(5);
});

test("a new instanceId resets the cursor; overlap is absorbed by dedupe", () => {
  ingest(db, "n1", env([item(1), item(2), item(3)]));
  const r = ingest(db, "n1", env([item(1), item(2)], { instanceId: "I2", reset: true }));
  expect(r.reset).toBe(true);
  expect(r.added).toBe(0);
  expect(cursor()).toBe(2);
  expect(db.query<{ instanceId: string }, []>("SELECT instanceId FROM nodes WHERE name='n1'").get()!.instanceId).toBe("I2");
  // mismatch without the reset flag also resets
  expect(ingest(db, "n1", env([], { instanceId: "I3" })).reset).toBe(true);
  expect(cursor()).toBe(0);
});

test("a gap becomes a visible alert once", () => {
  const e = env([item(10)], { gap: { after: 3, before: 8 } });
  ingest(db, "n1", e);
  ingest(db, "n1", e);
  const alerts = unacked(db, "n1").filter((r) => r.kind === "alert");
  expect(alerts).toHaveLength(1);
  expect(alerts[0]!.title).toBe("4 reports expired before delivery");
});

test("an unsupported protocol marks the node incompatible and stores nothing", () => {
  expect(() => ingest(db, "n1", env([item(1)], { protocol: 99 }))).toThrow(/protocol 99/);
  const n = db.query<{ state: string; lastError: string }, []>("SELECT state, lastError FROM nodes WHERE name='n1'").get()!;
  expect(n.state).toBe("incompatible");
  expect(n.lastError).toContain("Upgrade");
  expect(unacked(db)).toHaveLength(0);
});

test("ack by ids, all, and all for one node", () => {
  ingest(db, "n1", env([item(1), item(2)]));
  ingest(db, "n2", env([{ ...item(1), id: "x-1" }], { nodeName: "n2" }));
  expect(ack(db, ["id-1", "nope"])).toBe(1);
  expect(ack(db, { all: true, node: "n2" })).toBe(1);
  expect(unacked(db).map((r) => r.id)).toEqual(["id-2"]);
  expect(ack(db, { all: true })).toBe(1);
  expect(unacked(db)).toHaveLength(0);
});

test("takeSend caps per node per hour and frees up after an hour", () => {
  const t = 1_000_000_000;
  expect([1, 2, 3].map(() => takeSend(db, "n1", 2, t))).toEqual([true, true, false]);
  expect(takeSend(db, "n2", 2, t)).toBe(true);
  expect(takeSend(db, "n1", 2, t + 3_600_001)).toBe(true);
});

test("malformed items are skipped and counted without blocking the rest or moving the cursor", () => {
  const bad = [{ ...item(1), rowid: undefined }, { ...item(2), rowid: -1 }, { ...item(3), id: "bad id!" }, { ...item(4), kind: "weird" }] as unknown as OutboxItem[];
  const r = ingest(db, "n1", env([...bad, item(7)]));
  expect(r).toMatchObject({ added: 1, skipped: 4, cursor: 7 });
  expect(db.query<{ lastError: string }, []>("SELECT lastError FROM nodes WHERE name='n1'").get()!.lastError).toContain("4 malformed");
});

test("a fabricated gap is ignored", () => {
  ingest(db, "n1", env([], { gap: { after: 10, before: 3 } }));
  expect(unacked(db, "n1")).toHaveLength(0);
});

test("unacked rows per node are capped; one alert marks the overflow and other nodes are unaffected", () => {
  db.run("INSERT INTO inbox (id,node,rowid,kind,title,createdAt,receivedAt) WITH RECURSIVE s(v) AS (SELECT 1 UNION ALL SELECT v + 1 FROM s WHERE v < ?) SELECT 'f' || v, 'n1', v, 'progress', 't', 1, 1 FROM s", [INBOX_UNACKED_MAX]);
  const r = ingest(db, "n1", env([item(5001), item(5002)]), 100);
  expect(r.added).toBe(0);
  ingest(db, "n1", env([item(5003)]), 101);
  expect(db.query<{ c: number }, []>("SELECT COUNT(*) AS c FROM inbox WHERE node='n1' AND id LIKE 'overflow:%'").get()!.c).toBe(1);
  expect(cursor()).toBe(5003);
  expect(ingest(db, "n2", env([item(1)], { nodeName: "n2" })).added).toBe(1);
  ack(db, { all: true, node: "n1" });
  expect(ingest(db, "n1", env([item(5004)]), 102).added).toBe(1);
});

test("progress and done arrive read; blocker, ask, approval and alert stay unread", () => {
  const kinds = ["progress", "done", "blocker", "ask", "approval", "alert"] as const;
  ingest(db, "n1", env(kinds.map((kind, i) => ({ ...item(i + 1), kind }))), 500);
  const acked = db.query<{ kind: string; ackedAt: number | null }, []>("SELECT kind, ackedAt FROM inbox ORDER BY rowid").all();
  expect(acked.map((r) => [r.kind, r.ackedAt])).toEqual([["progress", 500], ["done", 500], ["blocker", null], ["ask", null], ["approval", null], ["alert", null]]);
  expect(unacked(db, "n1").map((r) => r.kind)).toEqual(["blocker", "ask", "approval", "alert"]);
});

test("handled reports are deleted after 30 days; unread ones and other nodes' stay", () => {
  const DAY = 86_400_000;
  const old = (id: string, node: string, ackedAt: number | null, receivedAt: number) =>
    db.run("INSERT INTO inbox (id,node,kind,title,createdAt,receivedAt,ackedAt) VALUES (?,?,'done','t',1,?,?)", [id, node, receivedAt, ackedAt]);
  const now = 100 * DAY;
  old("old-read", "n1", 1, now - 31 * DAY);
  old("new-read", "n1", 1, now - 29 * DAY);
  old("old-unread", "n1", null, now - 31 * DAY);
  old("other-node", "n2", 1, now - 31 * DAY);
  ingest(db, "n1", env([]), now);
  const ids = db.query<{ id: string }, []>("SELECT id FROM inbox ORDER BY id").all().map((r) => r.id);
  expect(ids).toEqual(["new-read", "old-unread", "other-node"]);
});

test("a report's thread is kept, and a malformed thread is dropped", () => {
  ingest(db, "n1", env([{ ...item(1), thread: "th-1" }, { ...item(2), thread: "bad thread!" }, item(3)]));
  const threads = db.query<{ id: string; thread: string | null }, []>("SELECT id, thread FROM inbox ORDER BY rowid").all();
  expect(threads).toEqual([{ id: "id-1", thread: "th-1" }, { id: "id-2", thread: null }, { id: "id-3", thread: null }]);
});

test("a node's tg mark is kept when known and dropped when not", () => {
  const marked = (n: number, tg: string) => ({ ...item(n), tg }) as unknown as OutboxItem;
  const r = ingest(db, "n1", env([marked(1, "central"), marked(2, "node"), marked(3, "taken")]));
  expect(r.items.map((i) => i.tg)).toEqual(["central", "node", undefined]);
});
