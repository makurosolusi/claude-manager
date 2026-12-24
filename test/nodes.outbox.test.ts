import type { Database } from "bun:sqlite";
import { beforeEach, expect, test } from "bun:test";
import { openNodesDb } from "../src/nodes/nodes.db.ts";
import { handOver, setCentral } from "../src/nodes/nodes.news.ts";
import { appendReport, bodyCutNote, listedAck, readSince, recordSeen } from "../src/nodes/nodes.outbox.ts";
import { BODY_MAX, OUTBOX_ROW_CAP, PROGRESS_GAP_MS, REFS_MAX, REF_MAX, REPORT_BODY_MAX, REPORT_REPEAT_MS, RETENTION_DAYS, TITLE_MAX } from "../src/nodes/nodes.types.ts";
import { joinRole } from "../src/nodes/nodes.role.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const MIN = 60_000;
let db: Database;
beforeEach(() => { db = openNodesDb(); joinRole("n", { id: "p1", name: "P" }); });
/** A progress report; a milestone by default so these tests do not trip the 30-minute progress gap. */
const add = (title: string, over = {}, now?: number) => appendReport(db, { kind: "progress", title, milestone: true, ...over }, now);

test("masks secrets in title and body, and rejects a bad kind", () => {
  const item = add("deploy with password=hunter2hunter2", { body: "token: sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789" });
  expect(item.title).not.toContain("hunter2hunter2");
  expect(item.body).not.toContain("abcdefghijklmnopqrstuvwxyz0123456789");
  expect(item.v).toBe(1);
  expect(item.id).toMatch(/^[0-9a-f-]{36}$/);
  expect(() => appendReport(db, { kind: "nope", title: "x" })).toThrow(/unknown report kind/);
  expect(() => add("   ")).toThrow(/title is required/);
});

test("caps title, body and refs", () => {
  const item = add("status update ".repeat(40), { body: "lorem ipsum ".repeat(1000), refs: Array.from({ length: 30 }, () => "ref/path ".repeat(100)) });
  expect(item.title).toHaveLength(TITLE_MAX);
  expect(item.body).toHaveLength(REPORT_BODY_MAX);
  expect(item.refs).toHaveLength(REFS_MAX);
  expect(item.refs[0]).toHaveLength(REF_MAX);
});

test("an 801-character body is cut to 800 and the note says so; 800 is left alone", () => {
  expect(bodyCutNote("x".repeat(801))).toBe("body cut to 800 characters");
  expect(bodyCutNote("x".repeat(800))).toBeNull();
  expect(bodyCutNote(undefined)).toBeNull();
  expect(add("long", { body: "y".repeat(801) }).body).toHaveLength(800);
  expect(add("fits", { body: "y".repeat(800) }).body).toHaveLength(800);
  expect(REPORT_BODY_MAX).toBeLessThan(BODY_MAX);
});

test("the same kind and title within 10 minutes is stored once, later or other senders are not merged", () => {
  const t0 = 1_800_000_000_000;
  const a = add("same", { managerId: "m1" }, t0);
  expect(add("same", { managerId: "m1" }, t0 + REPORT_REPEAT_MS - 1).id).toBe(a.id);
  expect(db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM outbox").get()!.n).toBe(1);
  expect(add("same", { managerId: "m2" }, t0 + 1).id).not.toBe(a.id);
  expect(appendReport(db, { kind: "done", title: "same", managerId: "m1" }, t0 + 2).id).not.toBe(a.id);
  expect(add("same", { managerId: "m1" }, t0 + REPORT_REPEAT_MS + 1).id).not.toBe(a.id);
});

test("without a manager the repeat is per project", () => {
  const t0 = 1_800_000_000_000;
  const a = add("same", { project: "/p1" }, t0);
  expect(add("same", { project: "/p1" }, t0 + 5).id).toBe(a.id);
  expect(add("same", { project: "/p2" }, t0 + 5).id).not.toBe(a.id);
});

test("progress is limited to one per 30 minutes unless it is a milestone, another manager or the gap passed", () => {
  const t0 = 1_800_000_000_000;
  add("first", { managerId: "m1" }, t0);
  expect(() => add("second", { managerId: "m1", milestone: false }, t0 + 5 * MIN)).toThrow(/progress was reported 5 min ago; next at \d\d:\d\d, or use --milestone/);
  expect(add("second", { managerId: "m1", milestone: true }, t0 + 5 * MIN).title).toBe("second");
  expect(add("other", { managerId: "m2", milestone: false }, t0 + 5 * MIN).title).toBe("other");
  expect(add("later", { managerId: "m1", milestone: false }, t0 + 5 * MIN + PROGRESS_GAP_MS).title).toBe("later");
});

test("blocker, ask, approval, alert and done are never throttled", () => {
  const t0 = 1_800_000_000_000;
  add("p", { managerId: "m1" }, t0);
  for (const kind of ["blocker", "ask", "approval", "alert", "done"] as const) {
    expect(appendReport(db, { kind, title: `${kind} 1`, managerId: "m1" }, t0 + 1).kind).toBe(kind);
    expect(appendReport(db, { kind, title: `${kind} 2`, managerId: "m1" }, t0 + 2).kind).toBe(kind);
  }
});

test("prunes past retention and past the row cap, alerting when undelivered rows are dropped", () => {
  const now = 1_800_000_000_000;
  add("old", {}, now - (RETENTION_DAYS + 1) * 86_400_000);
  add("fresh", {}, now); // prunes "old", which no follower acked
  const titles = () => db.query<{ title: string }, []>("SELECT title FROM outbox ORDER BY rowid").all().map((r) => r.title);
  expect(titles()).toEqual(["fresh", "outbox full: 1 undelivered reports dropped"]);
  // a delivered row is dropped silently
  recordSeen(db, "p1", 99);
  add("later", {}, now + (RETENTION_DAYS + 1) * 86_400_000);
  expect(titles()).toEqual(["later"]);
});

test("the row cap drops the oldest rows", () => {
  const ins = db.prepare("INSERT INTO outbox (id, v, kind, title, createdAt) VALUES (?, 1, 'progress', 't', ?)");
  db.transaction(() => { for (let n = 1; n <= OUTBOX_ROW_CAP; n++) ins.run(`id${n}`, Date.now()); })();
  recordSeen(db, "p1", OUTBOX_ROW_CAP);
  add("one more");
  expect(db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM outbox").get()!.n).toBe(OUTBOX_ROW_CAP);
  expect(db.query<{ m: number }, []>("SELECT MIN(rowid) AS m FROM outbox").get()!.m).toBe(2);
});

test("AUTOINCREMENT never reuses a rowid after the newest row is deleted", () => {
  const a = add("a");
  db.run("DELETE FROM outbox");
  expect(add("b").rowid).toBe(a.rowid + 1);
});

test("readSince returns items after the cursor and records the principal's ack", () => {
  const [a, b] = [add("a"), add("b")];
  const env = readSince(db, { since: a.rowid, principalId: "p1", limit: 10 });
  expect(env.items.map((i) => i.id)).toEqual([b.id]);
  expect(env.protocol).toBe(1);
  expect(env.reset).toBeUndefined();
  expect(db.query("SELECT ackedRowid FROM followers WHERE principalId = 'p1'").get()).toEqual({ ackedRowid: a.rowid });
  readSince(db, { since: 0, principalId: "p1", limit: 10 }); // an ack never moves back
  expect(db.query("SELECT ackedRowid FROM followers WHERE principalId = 'p1'").get()).toEqual({ ackedRowid: a.rowid });
});

test("an unlisted principal leaves no followers row, and an ack is clamped to the newest rowid", () => {
  const a = add("a");
  readSince(db, { since: 999_999, principalId: "forged", limit: 10 });
  expect(db.query("SELECT COUNT(*) AS n FROM followers").get()).toEqual({ n: 0 });
  readSince(db, { since: 999_999, principalId: "p1", limit: 10 });
  expect(db.query("SELECT ackedRowid FROM followers WHERE principalId = 'p1'").get()).toEqual({ ackedRowid: a.rowid });
  recordSeen(db, "stranger", a.rowid); // even a direct row from an unlisted id never counts as delivered
  expect(listedAck(db)).toBe(a.rowid);
});

test("refs are masked like title and body", () => {
  expect(add("x", { refs: ["https://u:hunter2hunter2@host/x"] }).refs[0]).not.toContain("hunter2hunter2");
});

test("a foreign instance resets to 0; expired rows give a gap", () => {
  add("a"); add("b");
  const reset = readSince(db, { since: 1, instance: "other", limit: 10, principalId: "p1" });
  expect(reset.reset).toBe(true);
  expect(reset.items).toHaveLength(2);
  expect(db.query("SELECT COUNT(*) AS n FROM followers").get()).toEqual({ n: 0 }); // a foreign cursor is no ack
  db.run("DELETE FROM outbox WHERE rowid = 1");
  db.run("INSERT INTO outbox (id, v, kind, title, createdAt) VALUES ('x', 1, 'progress', 't', 1), ('y', 1, 'progress', 't', 1)");
  db.run("DELETE FROM outbox WHERE rowid = 2");
  expect(readSince(db, { since: 0, limit: 10 }).gap).toEqual({ after: 0, before: 3 });
  expect(readSince(db, { since: 2, limit: 10 }).gap).toBeUndefined();
});

test("a report keeps its thread through the outbox and an invalid thread is refused", () => {
  const item = add("asking", { thread: "abc-123" });
  expect(item.thread).toBe("abc-123");
  expect(readSince(db, { since: 0, limit: 10 }).items[0]!.thread).toBe("abc-123");
  expect(add("plain").thread).toBeUndefined();
  expect(() => add("bad", { thread: "has space" })).toThrow(/thread must be/);
});

test("only a handed-over row goes out with tg central", () => {
  add("plain");
  joinRole("n", { id: "p1", name: "P" });
  setCentral(db, "p1", true);
  handOver(db, { text: "news" });
  expect(readSince(db, { since: 0, limit: 10, reader: "p1" }).items.map((i) => i.tg)).toEqual([undefined, "central"]);
  expect(readSince(db, { since: 0, limit: 10, principalId: "p1" }).items[1]!.tg).toBe("central");
  expect(readSince(db, { since: 0, limit: 10 }).items[1]!.tg).toBe("node");
});
