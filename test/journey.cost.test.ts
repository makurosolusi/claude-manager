import { describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startBoard, type BoardReg } from "../src/board/board.host.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { upsertTask } from "../src/tasks/tasks.store.ts";
import { useTempHome } from "./test.home.ts";

const home = useTempHome();
const MID = "aaaaaaaa-0000-4000-8000-000000000002"; // test-only
const T0 = Date.parse("2026-12-01T10:00:00.000Z"); // test-only

/** A board with one request whose message was filed; reads of SQL containing `broken` throw. */
async function boardWith(broken: string) {
  const cwd = mkdtempSync(join(tmpdir(), "cm-cost-"));
  const rec = { id: MID, cwd, brainKey: "bk", projectKey: "pk", status: "waiting", exit: null, lastEventAt: new Date(T0).toISOString() } as ManagerRecord;
  const db = openTasksDb(join(home.app, "tasks", `${crypto.randomUUID()}.db`));
  const task = upsertTask(db, { project: "pk", cwd, title: "Add login", kind: "request", source: "owner", managerId: MID, status: "todo", extId: "x1" }, "test", T0).task;
  db.run("INSERT INTO task_inbox (manager_id, project, cwd, channel, msg_uuid, text, at, state, task_id) VALUES (?, 'pk', ?, 'web', 'u1', 'do it', ?, 'filed', ?)", [MID, cwd, T0, task.id]);
  const logs: string[] = [];
  const reg: BoardReg = { list: () => [rec], workerList: () => [], approvalsOf: () => [], workNow: () => ({ working: false, last: "", shells: [] }) };
  const board = startBoard({ reg, db, log: (l) => logs.push(l), now: () => T0 });
  const query = db.query.bind(db);
  const spy = spyOn(db, "query").mockImplementation(((sql: string) => {
    if (sql.includes(broken)) throw new Error("disk I/O error");
    return query(sql);
  }) as typeof db.query);
  const view = await board.handlers.board!({ managerId: MID }, undefined as never);
  spy.mockRestore();
  return { view, logs: logs.filter((l) => l.includes("disk I/O error")), id: task.id };
}

describe("one failed read", () => {
  test("cost: the cards and fates still come, only without the cost", async () => {
    const { view, logs, id } = await boardWith("AS elsewhere");
    expect(view.journeys?.map((j) => j.title)).toEqual(["Add login"]);
    expect(view.journeys![0]!.costRefs).toBeUndefined();
    expect(logs).toEqual([`board: no cost for request T-${id} of manager ${MID}: disk I/O error`]);
  });

  test("journeys: fates and topics still come", async () => {
    const { view, logs } = await boardWith("source = 'owner' AND status IN");
    expect(view.journeys).toBeUndefined();
    expect(view.fates).toHaveLength(1);
    expect(logs).toEqual([`board: no journeys for manager ${MID}: disk I/O error`]);
  });

  test("fates: the journeys still come", async () => {
    const { view, logs } = await boardWith("msg_uuid AS uuid, at, state, task_id");
    expect(view.journeys).toHaveLength(1);
    expect(view.fates).toBeUndefined();
    expect(logs).toEqual([`board: no fates for manager ${MID}: disk I/O error`]);
  });
});

const BINDING_CALL = /\.(?:all|get|run|values|iterate)(?:<[^()]*>)?\(/g;
/** `$name` as an object key, written out or shorthand. */
const DOLLAR_KEY = /[{,]\s*(?:\.\.\.\s*\{\s*)?["']?\$\w+["']?\s*[:,}]/;

/** `file:line` of every binding call whose arguments hold an object with a `$` key: a `strict` database rejects it. */
function dollarBindings(file: string, code: string): string[] {
  return [...code.matchAll(BINDING_CALL)].flatMap((call) => {
    const from = call.index + call[0].length;
    let end = from;
    for (let depth = 1; end < code.length && depth > 0; end++) depth += code[end] === "(" ? 1 : code[end] === ")" ? -1 : 0;
    return DOLLAR_KEY.test(code.slice(from, end)) ? [`${file}:${code.slice(0, from).split("\n").length}`] : [];
  });
}

test("no binding call in src passes a `$` key", () => {
  expect(dollarBindings("a.ts", `q.all({ $id });\nq.get<Row>({ ...{ "$m": 1 } });\nq.run({ id: $id, sql: \`\${x}\` });`)).toEqual(["a.ts:1", "a.ts:2"]);
  const root = join(import.meta.dir, "..");
  const files = [...new Bun.Glob("src/**/*.{ts,tsx}").scanSync({ cwd: root })];
  expect(files.length).toBeGreaterThan(100);
  expect(files.flatMap((f) => dollarBindings(f, readFileSync(join(root, f), "utf8")))).toEqual([]);
});
