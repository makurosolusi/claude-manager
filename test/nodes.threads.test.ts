import type { Database } from "bun:sqlite";
import { beforeEach, expect, test } from "bun:test";
import { openNodesDb } from "../src/nodes/nodes.db.ts";
import { countTurn, getThread, recordReply, resetTurns, setLaptopManager, turnsLeft } from "../src/nodes/nodes.threads.ts";
import { NODE_TURNS, RETENTION_DAYS, THREAD_TURNS } from "../src/nodes/nodes.types.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
let db: Database;
beforeEach(() => {
  db = openNodesDb();
  db.run("INSERT INTO nodes (name, alias, addedAt) VALUES ('n1','a1',1), ('n2','a2',1)");
});
const turn = (thread: string, node = "n1", now = 1000) => countTurn(db, node, { thread, title: `t ${thread}` }, now);
const alerts = () => db.query<{ id: string; node: string }, []>("SELECT id, node FROM inbox WHERE id LIKE 'needs-owner:%' ORDER BY id").all();

test("6 turns are allowed, the 7th is refused with exactly one needs-owner row", () => {
  for (let i = 1; i <= THREAD_TURNS; i++) expect(turn("T")).toEqual({ allowed: true, turns: i });
  expect(turnsLeft(db, "n1", "T")).toBe(0);
  expect(turn("T", "n1", 2000)).toEqual({ allowed: false, turns: THREAD_TURNS });
  expect(turn("T", "n1", 3000).allowed).toBe(false);
  expect(alerts()).toEqual([{ id: "needs-owner:T:2000", node: "n1" }]);
  expect(getThread(db, "n1", "T")!.needsOwnerAt).toBe(2000);
});

test("a reset allows turns again and a new hit raises a new alert", () => {
  for (let i = 0; i <= THREAD_TURNS; i++) turn("T");
  expect(resetTurns(db, { node: "n1", thread: "T" })).toBe(1);
  expect(turnsLeft(db, "n1", "T")).toBe(THREAD_TURNS);
  expect(turn("T")).toEqual({ allowed: true, turns: 1 });
  for (let i = 0; i < THREAD_TURNS; i++) turn("T", "n1", 5000);
  expect(alerts().map((a) => a.id)).toEqual(["needs-owner:T:1000", "needs-owner:T:5000"]);
});

test("the node cap of 12 stops new threads, with one node alert", () => {
  for (const t of ["A", "B"]) for (let i = 0; i < THREAD_TURNS; i++) expect(turn(t).allowed).toBe(true);
  expect(turnsLeft(db, "n1", "C")).toBe(NODE_TURNS - 2 * THREAD_TURNS);
  expect(turn("C", "n1", 2000).allowed).toBe(false);
  expect(turn("D", "n1", 3000).allowed).toBe(false);
  expect(alerts().map((a) => a.id)).toEqual(["needs-owner:node:n1:2000"]);
  expect(turn("A", "n2").allowed).toBe(true); // another node is unaffected
});

test("resetting by laptop manager clears its threads and their node counters only", () => {
  turn("A"); turn("B"); turn("X", "n2");
  setLaptopManager(db, "n1", "A", "m1");
  setLaptopManager(db, "n2", "X", "m2");
  expect(resetTurns(db, { laptopManagerId: "m1" })).toBe(1);
  expect(getThread(db, "n1", "A")!.autoTurns).toBe(0);
  expect(getThread(db, "n1", "B")!.autoTurns).toBe(1);
  expect(db.query("SELECT name, autoTurns FROM nodes ORDER BY name").all()).toEqual([{ name: "n1", autoTurns: 0 }, { name: "n2", autoTurns: 1 }]);
  expect(resetTurns(db, { laptopManagerId: "nobody" })).toBe(0);
});

test("countTurn records the thread's managers once and keeps them when later calls omit them", () => {
  countTurn(db, "n1", { thread: "T", title: "hello\nworld", nodeManagerId: "nm", nodeLabel: "mac · app", laptopManagerId: "lm" }, 10);
  turn("T", "n1", 20);
  const th = getThread(db, "n1", "T")!;
  expect(th).toMatchObject({ title: "hello world", nodeManagerId: "nm", nodeLabel: "mac · app", laptopManagerId: "lm", autoTurns: 2, createdAt: 10, lastAt: 20 });
  expect(getThread(db, "n1", "none")).toBeNull();
});

test("recordReply is idempotent per id and prunes replies past retention", () => {
  const r = { id: "r1", node: "n1", thread: "T", fromLabel: "L", machine: "mac", text: "hi", byOwner: true, at: 1_000_000_000_000 };
  recordReply(db, r);
  recordReply(db, r);
  expect(db.query("SELECT id, byOwner FROM replies").all()).toEqual([{ id: "r1", byOwner: 1 }]);
  recordReply(db, { ...r, id: "r2", byOwner: false, at: r.at + (RETENTION_DAYS + 1) * 86_400_000 });
  expect(db.query<{ id: string }, []>("SELECT id FROM replies").all().map((x) => x.id)).toEqual(["r2"]);
});
