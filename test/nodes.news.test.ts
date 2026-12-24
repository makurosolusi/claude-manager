import { Database } from "bun:sqlite";
import { beforeEach, expect, test } from "bun:test";
import { join } from "node:path";
import { nodesDir, openNodesDb } from "../src/nodes/nodes.db.ts";
import { centralAbove, handOver, markNewsSent, overdueNews, setCentral, takeNews } from "../src/nodes/nodes.news.ts";
import { appendReport, readSince, recordSeen } from "../src/nodes/nodes.outbox.ts";
import { joinRole } from "../src/nodes/nodes.role.ts";
import { RETENTION_DAYS, TITLE_MAX, TOOK_MAX } from "../src/nodes/nodes.types.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const T0 = 1_800_000_000_000;
let db: Database;
beforeEach(() => { db = openNodesDb(); joinRole("n", { id: "p1", name: "P" }); });
const items = () => readSince(db, { since: 0, limit: 100, reader: "p1" }).items;
const speak = () => setCentral(db, "p1", true);
/** p1 says it filed the rows with these titles. */
const take = (...titles: string[]) => takeNews(db, "p1", items().filter((i) => titles.includes(i.title)).map((i) => i.id));

test("only a listed principal's word counts, and false takes it back", () => {
  expect(centralAbove(db)).toBe(false);
  setCentral(db, "stranger", true);
  expect(centralAbove(db)).toBe(false);
  recordSeen(db, "p1", 0, T0);
  setCentral(db, "p1", true);
  expect(centralAbove(db)).toBe(true);
  setCentral(db, "p1", false);
  expect(centralAbove(db)).toBe(false);
});

test("handOver files a quiet progress row: line 1 the title, the rest the body, secrets masked, once per dedupe", () => {
  speak();
  const long = "x".repeat(TITLE_MAX + 5);
  handOver(db, { text: `${long}\nsecond password=hunter2hunter2`, project: "/p", managerId: "m1", dedupe: "k" }, T0);
  handOver(db, { text: "again", dedupe: "k" }, T0 + 1);
  const [one, ...others] = items();
  expect(others).toEqual([]);
  expect(one).toMatchObject({ kind: "progress", tg: "central", title: "x".repeat(TITLE_MAX), project: "/p", managerId: "m1" });
  expect(one!.body).toStartWith("xxxxx\nsecond");
  expect(one!.body).not.toContain("hunter2hunter2");
  expect(one!.id).toMatch(/^news:[0-9a-f]{32}$/);
  expect(() => handOver(db, { text: "  " })).toThrow(/required/);
});

test("handed-over news never blocks or swallows a real progress report", () => {
  handOver(db, { text: "same", managerId: "m1" }, T0);
  const real = appendReport(db, { kind: "progress", title: "same", managerId: "m1" }, T0 + 1);
  expect(real.tg).toBeUndefined();
  expect(items()).toHaveLength(2);
  expect(() => appendReport(db, { kind: "progress", title: "next", managerId: "m1" }, T0 + 2)).toThrow(/progress was reported/);
});

test("overdue gives every unfiled row once the oldest is old enough, and never a taken or sent one", () => {
  speak();
  handOver(db, { text: "a" }, T0);
  handOver(db, { text: "b" }, T0 + 500);
  handOver(db, { text: "c" }, T0 + 900);
  expect(overdueNews(db, T0 + 999, 1000)).toEqual([]);
  take("a");
  expect(overdueNews(db, T0 + 1000, 1000)).toEqual([]); // the oldest left is "b"
  const due = overdueNews(db, T0 + 1500, 1000);
  expect(due.map((i) => i.title)).toEqual(["b", "c"]);
  markNewsSent(db, due.map((i) => i.rowid), T0 + 1500);
  expect(overdueNews(db, T0 + 9999, 1000)).toEqual([]);
  expect(items().map((i) => [i.title, i.tg, i.tgSentAt])).toEqual([["a", undefined, undefined], ["b", "central", T0 + 1500], ["c", "central", T0 + 1500]]);
});

test("two principals that speak: a row is one's only, the first in role.json order, also after the choice changes", () => {
  joinRole("n", { id: "p2", name: "Q" });
  setCentral(db, "p2", true);
  speak();
  handOver(db, { text: "a" }, T0);
  const seenBy = (reader?: string) => readSince(db, { since: 0, limit: 100, reader }).items.map((i) => i.tg);
  expect([seenBy("p1"), seenBy("p2"), seenBy()]).toEqual([["central"], ["node"], ["node"]]);
  setCentral(db, "p1", false);
  handOver(db, { text: "b" }, T0 + 1);
  expect([seenBy("p1"), seenBy("p2")]).toEqual([["central", "node"], ["node", "central"]]);
  const ids = items().map((i) => i.id);
  takeNews(db, "p2", ids); // only what was handed to p2
  expect(overdueNews(db, T0 + 1000, 1000).map((i) => i.title)).toEqual(["a"]);
});

test("a took list off the wire is cut and only its ids count", () => {
  speak();
  handOver(db, { text: "a" }, T0);
  const id = items()[0]!.id;
  takeNews(db, "p1", [...Array<number>(TOOK_MAX).fill(1), id]);
  takeNews(db, "p1", [null, { id }, [id]]);
  expect(items()[0]!.tg).toBe("central");
  takeNews(db, "p1", [id]);
  expect(items()[0]!.tg).toBeUndefined();
});

test("handOver prunes expired rows like a report does", () => {
  speak();
  handOver(db, { text: "old" }, T0);
  take("old");
  handOver(db, { text: "new" }, T0 + (RETENTION_DAYS + 1) * 86_400_000);
  expect(items().filter((i) => i.kind === "progress").map((i) => i.title)).toEqual(["new"]);
});

test("an existing database without the columns opens and keeps its rows", () => {
  appendReport(db, { kind: "done", title: "kept" }, T0);
  recordSeen(db, "p1", 1, T0);
  db.run("ALTER TABLE outbox DROP COLUMN tg");
  db.run("ALTER TABLE outbox DROP COLUMN tgTo");
  db.run("ALTER TABLE inbox DROP COLUMN tookAt");
  db.run("ALTER TABLE followers DROP COLUMN central");
  db.close();
  db = openNodesDb(join(nodesDir(), "nodes.db"));
  expect(items().map((i) => i.title)).toEqual(["kept"]);
  expect(centralAbove(db)).toBe(false);
  expect(db.query<{ ackedRowid: number }, []>("SELECT ackedRowid FROM followers").get()!.ackedRowid).toBe(1);
});
