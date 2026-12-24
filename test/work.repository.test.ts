import { afterEach, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../src/db/db.schema.ts";
import { dayOf, newestRequest, stepRows, workGroups } from "../src/db/work.repository.ts";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const at = (day: number, hour: number) => new Date(2026, 11, day, hour).toISOString();

function seed(): Database {
  const dir = mkdtempSync(join(tmpdir(), "cm-work-"));
  dirs.push(dir);
  const db = openDb(join(dir, "data.db"));
  const req = (id: string, session: string, agent: string | null, ts: string, cost: number | null) => db.run(
    `INSERT INTO requests (message_id, session_id, agent_id, ts, model, input, cache_5m, cache_1h, cache_read, output, thinking, web_search, cost_usd, pricing_version, is_sidechain)
     VALUES (?,?,?,?,'m',0,0,0,0,0,0,0,?,'1',0)`, [id, session, agent, ts, cost]);
  const call = (id: string, message: string, session: string, agent: string | null, ts: string, name: string) => db.run(
    "INSERT INTO tool_calls (tool_use_id, message_id, session_id, agent_id, ts, name) VALUES (?,?,?,?,?,?)", [id, message, session, agent, ts, name]);
  req("r1", "s1", null, at(20, 9), 1);
  req("r2", "s2", null, at(20, 11), 2);
  req("r3", "s1", "helper1", at(20, 10), 0.5);
  req("r4", "s1", "helper1", at(19, 10), null);
  call("t1", "r3", "s1", "helper1", at(20, 10), "Bash");
  call("t2", "r3", "s1", "helper1", at(20, 10), "Read");
  call("t3", "r3", "s1", "helper1", at(20, 10), "WebFetch");
  call("t4", "r1", "s1", null, at(20, 9), "Agent");
  return db;
}

const managerOf = (id: string) => (id === "s1" || id === "s2" ? "m1" : undefined);

test("groups a day by helper and by manager, without multiplying the cost by the calls", () => {
  const db = seed();
  const groups = workGroups(db, dayOf(at(20, 12)), managerOf);
  expect(groups.map((g) => [g.key, g.costUsd, g.at])).toEqual([["m:m1", 3, at(20, 11)], ["a:helper1", 0.5, at(20, 10)]]);
  expect(groups[1]!.counts).toEqual({ commands: 1, files: 1, web: 1, helpers: 0, other: 0 });
  expect(groups[0]!.counts.helpers).toBe(1);
  expect(groups[1]!.failed).toBe(0);
});

test("an unpriced group has no cost, and the newest request walks back day by day", () => {
  const db = seed();
  expect(workGroups(db, dayOf(at(19, 12)), managerOf)[0]!.costUsd).toBeNull();
  expect(newestRequest(db)).toBe(at(20, 11));
  expect(newestRequest(db, at(20, 0))).toBe(at(19, 10));
  expect(newestRequest(db, at(19, 0))).toBeNull();
});

test("columns added later are read as they appear", () => {
  const db = seed();
  for (const column of ["detail TEXT", "failed INTEGER"]) {
    const name = column.split(" ")[0]!;
    if (!db.query("SELECT 1 FROM pragma_table_info('tool_calls') WHERE name = ?").get(name)) db.run(`ALTER TABLE tool_calls ADD COLUMN ${column}`);
  }
  db.run("UPDATE tool_calls SET failed = 1, detail = '{}' WHERE tool_use_id = 't1'");
  const day = dayOf(at(20, 12));
  expect(workGroups(db, day, managerOf)[1]!.failed).toBe(1);
  expect(stepRows(db, { sessionIds: ["s1"], agentId: "helper1", day, limit: 10 }).find((r) => r.tool_use_id === "t1")).toMatchObject({ failed: 1, detail: "{}" });
});

test("steps page newest first with a cursor, and the manager's own steps leave the helper's out", () => {
  const db = seed();
  const q = { sessionIds: ["s1"], day: dayOf(at(20, 12)) };
  const first = stepRows(db, { ...q, agentId: "helper1", limit: 2 });
  expect(first.map((r) => r.tool_use_id)).toEqual(["t3", "t2"]);
  expect(stepRows(db, { ...q, agentId: "helper1", limit: 2, before: { ts: first[1]!.ts, id: "t2" } }).map((r) => r.tool_use_id)).toEqual(["t1"]);
  expect(stepRows(db, { ...q, agentId: null, limit: 10 }).map((r) => r.tool_use_id)).toEqual(["t4"]);
});
