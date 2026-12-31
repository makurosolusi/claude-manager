import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { openDb } from "../src/db/db.schema.ts";
import { makeTasksModule } from "../src/server/tasks.api.ts";
import { capture, fileRows } from "../src/tasks/tasks.inbox.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { upsertRun } from "../src/tasks/tasks.store.ts";
import { workedMs } from "../src/tasks/tasks.size.ts";
import { usualSamples } from "../src/tasks/tasks.usual.ts";
import { requestKind, usualOf, type UsualSample } from "../src/tasks/tasks.usual.kind.ts";
import { usualLine, usualWords } from "../src/web/lib/request.usual.ts";
import { useTempHome } from "./test.home.ts";

// S8: "Usually 20 to 40 min, $3 to $6", from measured requests of the same kind, or nothing.

const home = useTempHome();
const MIN = 60_000;
const T0 = Date.parse("2026-12-01T10:00:00.000Z"); // test-only
const some = (minutes: number[], usd: (number | undefined)[] = [], kind: UsualSample["kind"] = "build"): UsualSample[] => minutes.map((m, i) => ({ kind, ms: m * MIN, ...(usd[i] === undefined ? {} : { usd: usd[i] }) }));

describe("the range", () => {
  test("the middle half of five or more; the odd one out does not stretch it", () => {
    expect(usualOf(some([20, 25, 30, 40, 200], [3, 4, 5, 6, 30]))).toEqual({ build: { min: [25, 40], usd: [4, 6] } });
  });
  test("quiet with four, with a range too wide, and for small work", () => {
    expect(usualOf(some([20, 25, 30, 40]))).toEqual({});
    expect(usualOf(some([12, 15, 40, 90, 120]))).toEqual({});
    expect(usualOf(some([2, 3, 3, 4, 5]))).toEqual({});
  });
  test("the cost is left out when too few have one or it is all over the place", () => {
    expect(usualOf(some([20, 25, 30, 40, 40], [3, 4]))).toEqual({ build: { min: [25, 40] } });
    expect(usualOf(some([20, 25, 30, 40, 40], [0.1, 0.5, 4, 9, 30]))).toEqual({ build: { min: [25, 40] } });
  });
  test("kinds do not mix", () => {
    expect(usualOf([...some([20, 25, 30]), ...some([20, 25, 30], [], "fix")])).toEqual({});
  });
});

test("what kind it is, in both his languages; the first word decides; else nothing", () => {
  expect(["Fix the login bug", "tolong perbaiki halaman masuk", "Tambahkan tombol ekspor", "review the budget code", "tulis panduan pasang", "the weather is nice"].map(requestKind))
    .toEqual(["fix", "fix", "build", "look", "write", null]);
});

test("the words, rounded; a question, a command and a nudge get none", () => {
  expect(usualWords({ min: [21, 38], usd: [2.9, 6.2] })).toBe("Usually 20 to 40 min, $3 to $6");
  expect(usualWords({ min: [28, 31] })).toBe("Usually 30 min");
  expect(usualWords({ min: [55, 130], usd: [0.4, 0.9] })).toBe("Usually 1 to 2 hours, $0.40 to $0.90");
  const usual = { build: { min: [21, 38] as [number, number] } };
  expect(usualLine("build the export page please", usual)).toBe("Usually 20 to 40 min");
  for (const t of ["did you build the export page?", "/build the export page", "build it now", "fix the export page please"]) expect([t, usualLine(t, usual)]).toEqual([t, null]);
});

test("time worked: short pauses count, waiting does not, two helpers at once count once", () => {
  const run = (from: number, to: number) => ({ startedAt: T0 + from * MIN, endedAt: T0 + to * MIN });
  expect(workedMs([run(5, 15), run(10, 20), run(25, 30), run(300, 310)], T0) / MIN).toBe(40);
});

test("from the task list and the recorded prices to the page, without where the prices are", async () => {
  const db = openTasksDb(join(home.app, "tasks", "tasks.db"));
  const usage = openDb(join(home.app, "data.db"));
  for (let i = 0; i < 6; i++) {
    const at = T0 + i * 24 * 60 * MIN;
    const uuid = `u${i}`, agentId = `a${i}`;
    const row = capture(db, { managerId: "m-1", project: "pk", cwd: "/w", uuid, text: `build page number ${i}`, channel: "web" }, at).id!;
    const t = fileRows({ db, now: () => at }, { ids: [row], action: "task", title: `Build page number ${i}`, force: true, by: "manager:1" }).task!;
    upsertRun(db, { managerId: "m-1", runKey: `k${i}`, taskId: t.id, agentId, name: null, role: "coder", model: null, wstatus: "completed", link: "explicit", rid: null, commits: [], evidence: null, startedAt: at });
    db.run("UPDATE task_runs SET ended_at = ? WHERE run_key = ?", [at + 30 * MIN, `k${i}`]);
    db.run("UPDATE tasks SET status = 'done', done_at = ? WHERE id = ?", [at + 31 * MIN, t.id]);
    usage.run("INSERT INTO prompts (uuid, session_id, ts, source) VALUES (?,?,?,'sdk')", [uuid, "m-1", new Date(at).toISOString()]);
    for (const [n, who] of [["m", null], ["h", agentId]] as const) usage.run(`INSERT INTO requests (message_id, session_id, agent_id, ts, model, input, cache_5m, cache_1h, cache_read, output, thinking, web_search, cost_usd, pricing_version, is_sidechain)
      VALUES (?,?,?,?,'m',0,0,0,0,0,0,0,2,'v',0)`, [`${n}${i}`, "m-1", who, new Date(at + MIN).toISOString()]);
  }
  const now = T0 + 7 * 24 * 60 * MIN;
  expect(usualSamples(db, "pk", now)).toHaveLength(6);
  expect(usualSamples(db, "other", now)).toEqual([]);
  const mod = makeTasksModule(async (req) => ({ samples: usualSamples(db, (req.args as { project: string }).project, now) }));
  const url = "http://127.0.0.1:5759/api/tasks/usual";
  const read = (q: string) => mod.read(usage, new URL(url + q), new Request(url + q, { headers: { "x-cm-token": "t" } }), { readOnly: false, token: "t" })!;
  expect(await (await read("?project=pk")).json()).toEqual({ usual: { build: { min: [30, 30], usd: [4, 4] } } });
  expect((await read("")).status).toBe(400);
  db.close();
  usage.close();
});
