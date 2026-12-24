import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../src/db/db.schema.ts";
import { HostDownError } from "../src/host/host.client.ts";
import { setPrivacy } from "../src/server/privacy.state.ts";
import { makeWorkModule, type WorkDeps } from "../src/server/work.api.ts";
import { appendWork, readWork } from "../src/work/work.log.ts";
import type { WorkResponse, WorkStepsResponse } from "../src/work/work.types.ts";

const dirs: string[] = [];
afterEach(() => {
  setPrivacy(false);
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = () => {
  const dir = mkdtempSync(join(tmpdir(), "cm-workapi-"));
  dirs.push(dir);
  return dir;
};
const at = (day: number, hour: number) => new Date(2026, 11, day, hour).toISOString();

/** `columns` false = a schema without `detail` and `failed`. */
function seed(days = 1, columns = true) {
  const db = openDb(join(tmp(), "data.db"));
  const has = (name: string) => db.query("SELECT 1 FROM pragma_table_info('tool_calls') WHERE name = ?").get(name) !== null;
  for (const [name, type] of [["detail", "TEXT"], ["failed", "INTEGER"]] as const) {
    if (columns && !has(name)) db.run(`ALTER TABLE tool_calls ADD COLUMN ${name} ${type}`);
    else if (!columns && has(name)) db.run(`ALTER TABLE tool_calls DROP COLUMN ${name}`);
  }
  db.run("INSERT INTO sessions (id, project_cwd, title) VALUES ('s1', '/srv/secretclient/shop', 'fix /srv/secretclient/shop/a.ts')");
  db.run("INSERT INTO agents (id, session_id, agent_type, description) VALUES ('h1', 's1', 'coder', 'Fix the cart')");
  for (let i = 0; i < days; i++) {
    db.run(`INSERT INTO requests (message_id, session_id, agent_id, ts, model, input, cache_5m, cache_1h, cache_read, output, thinking, web_search, cost_usd, pricing_version, is_sidechain)
      VALUES (?, 's1', 'h1', ?, 'm', 0,0,0,0,0,0,0, 1, '1', 1)`, [`r${i}`, at(20 - i, 10)]);
    db.run("INSERT INTO tool_calls (tool_use_id, message_id, session_id, agent_id, ts, name) VALUES (?, ?, 's1', 'h1', ?, 'Bash')", [`t${i}`, `r${i}`, at(20 - i, 10)]);
  }
  if (columns) db.run("UPDATE tool_calls SET detail = ?", [JSON.stringify({ command: "cat /srv/secretclient/shop/a.ts", target: "a.ts" })]);
  return db;
}

const deps = (over: Partial<WorkDeps> = {}): Partial<WorkDeps> => ({
  call: async () => ({ items: [{ id: 7, agentIds: ["h1"] }] }), sessions: () => [{ id: "s1", manager: "m1" }], managers: () => [], log: () => [], level: () => "full", ...over,
});
const get = async <T>(db: ReturnType<typeof seed>, path: string, over?: Partial<WorkDeps>) => {
  const res = await makeWorkModule(deps(over)).read(db, new URL(`http://x${path}`))!;
  return { status: res.status, body: (await res.json()) as T };
};

test("lists a helper's day with its title, task and cost; with the host down the title stands alone", async () => {
  const db = seed();
  const up = await get<WorkResponse>(db, "/api/work");
  expect(up.body.items[0]).toMatchObject({ kind: "work", who: "coder", title: "Fix the cart", task: "T-7", managerId: "m1", project: "shop", costUsd: 1, counts: { commands: 1 } });
  const down = await get<WorkResponse>(db, "/api/work", { call: async () => { throw new HostDownError("down"); } });
  expect(down.status).toBe(200);
  expect(down.body.items[0]).toMatchObject({ title: "Fix the cart" });
  expect(down.body.items[0]).not.toHaveProperty("task");
});

test("a manager's own row carries its call name; a helper's row and an unknown manager's do not", async () => {
  const db = seed();
  db.run("INSERT INTO requests (message_id, session_id, ts, model, input, cache_5m, cache_1h, cache_read, output, thinking, web_search, cost_usd, pricing_version, is_sidechain) VALUES ('own', 's1', ?, 'm', 0,0,0,0,0,0,0, 1, '1', 0)", [at(20, 11)]);
  db.run("INSERT INTO tool_calls (tool_use_id, message_id, session_id, ts, name) VALUES ('own-t', 'own', 's1', ?, 'Read')", [at(20, 11)]);
  const rows = async (managers: WorkDeps["managers"]) => (await get<WorkResponse>(db, "/api/work", { managers })).body.items;
  const [mine, helper] = await rows(() => [{ id: "m1", callName: "parrot", agent: "manager" }]);
  expect(mine).toMatchObject({ who: "manager", managerId: "m1", callName: "parrot" });
  expect(helper).toMatchObject({ who: "coder" });
  expect(helper).not.toHaveProperty("callName");
  expect((await rows(() => []))[0]).not.toHaveProperty("callName");
});

test("pages by cursor without repeating or losing a row, and merges the log in by time", async () => {
  const db = seed(5);
  const log = () => [{ kind: "problem" as const, id: "p1", at: at(18, 23), where: "host" as const, text: "disk slow", times: 3 }];
  const seen: string[] = [];
  let before = "";
  for (;;) {
    const { body } = await get<WorkResponse>(db, `/api/work?limit=2${before && `&before=${encodeURIComponent(before)}`}`, { log });
    seen.push(...body.items.map((i) => i.at));
    if (!body.next) break;
    before = body.next;
  }
  expect(seen).toEqual([at(20, 10), at(19, 10), at(18, 23), at(18, 10), at(17, 10), at(16, 10)]);
  expect((await get(db, "/api/work?before=nope")).status).toBe(400);
});

test("privacy mode masks paths in the list and in the steps", async () => {
  const db = seed();
  setPrivacy(true);
  const list = await get<WorkResponse>(db, "/api/work");
  const steps = await get<WorkStepsResponse>(db, `/api/work/steps?session=s1&agent=h1&day=2026-12-20`);
  expect(steps.body.steps[0]).toMatchObject({ tool: "Bash", target: "a.ts" });
  expect(JSON.stringify([list.body, steps.body])).not.toContain("secretclient");
});

test("works without the detail and failed columns, and with damaged or failed ones", async () => {
  const path = "/api/work/steps?session=s1&agent=h1&day=2026-12-20";
  const bare = seed(1, false);
  expect((await get<WorkStepsResponse>(bare, path)).body.steps).toEqual([{ id: "t0", at: at(20, 10), tool: "Bash" }]);
  expect((await get<WorkResponse>(bare, "/api/work")).body.items[0]).not.toHaveProperty("failed");
  const db = seed();
  db.run("UPDATE tool_calls SET detail = 'null', failed = 1");
  expect((await get<WorkStepsResponse>(db, path)).body.steps).toEqual([{ id: "t0", at: at(20, 10), tool: "Bash", failed: true }]);
  expect((await get<WorkResponse>(db, "/api/work")).body.items[0]).toMatchObject({ failed: 1 });
  db.run("UPDATE tool_calls SET detail = '{broken', failed = 0");
  expect((await get<WorkStepsResponse>(db, path)).body.steps).toEqual([{ id: "t0", at: at(20, 10), tool: "Bash" }]);
});

test("the owner's detail level applies to what is shown", async () => {
  const db = seed();
  const path = "/api/work/steps?session=s1&agent=h1&day=2026-12-20";
  const off = await get<WorkStepsResponse>(db, path, { level: () => "off" });
  expect(off.body.steps[0]).not.toHaveProperty("command");
  expect(off.body.steps[0]).not.toHaveProperty("target");
  const basic = await get<WorkStepsResponse>(db, path, { level: () => "basic" });
  expect(basic.body.steps[0]).not.toHaveProperty("command");
  expect((await get(db, "/api/work/steps?session=s1&day=x")).status).toBe(400);
});

test("the log merges a call's lines, never says running after its timeout, prunes old lines and stays private", () => {
  const path = join(tmp(), "work.jsonl");
  const now = Date.parse(at(20, 12));
  appendWork({ id: "old", kind: "problem", at: "2025-01-01T00:00:00.000Z" }, path, Date.parse("2025-01-01T00:00:00.000Z"));
  appendWork({ id: "a", kind: "model", at: at(20, 11), state: "running", purpose: "summary" } as never, path, now);
  appendWork({ id: "a", kind: "model", at: at(20, 12), state: "ok", costUsd: 0.1 } as never, path, now);
  appendWork({ id: "b", kind: "model", at: at(20, 9), state: "running" } as never, path, now);
  const items = new Map(readWork(path, now).map((i) => [i.id, i]));
  expect(items.get("a")).toMatchObject({ state: "ok", at: at(20, 11), purpose: "summary", costUsd: 0.1 });
  expect(items.get("b")).toMatchObject({ state: "unknown", costUsd: null });
  expect(items.has("old")).toBe(false);
  expect(statSync(path).mode & 0o777).toBe(0o600);
});
