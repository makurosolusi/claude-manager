import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { requestsPage, type ChatOf } from "../src/board/requests.host.ts";
import { TIMELINE_SQL, timelineHandlers, timelinePage, timelineProjects } from "../src/board/timeline.host.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { barStateWord } from "../src/web/lib/journey.timeline.words.ts";
import { capture, fileRows } from "../src/tasks/tasks.inbox.ts";
import { addHistory, endRun, upsertRun,upsertTask } from "../src/tasks/tasks.store.ts";
import type { TaskStatus } from "../src/tasks/tasks.types.ts";
import { TIMELINE_OPEN_MAX, TIMELINE_PAGE, TIMELINE_STEPS_MAX } from "../src/tasks/timeline.types.ts";
import { useTempHome } from "./test.home.ts";

const home = useTempHome();
const LIVE = "aaaaaaaa-0000-4000-8000-000000000001"; // test-only
const P = "-p";
const DAY = 86_400_000;
const NOW = Date.parse("2026-12-20T12:00:00Z"); // test-only
const RANGE = { kind: "requests" as const, from: NOW - 30 * DAY, to: NOW + DAY };
const chatOf: ChatOf = () => null;

function setup() {
  const db = openTasksDb(join(home.app, "tasks", "tasks.db"));
  let n = 0;
  const ask = (words: string, when = NOW - DAY, project = P, cwd = "/p") => {
    // A request title has a shortest length and word count.
    const title = words.length < 12 || words.split(" ").length < 3 ? `${words} for the app` : words;
    const id = capture(db, { managerId: LIVE, project, cwd, uuid: `u${++n}`, text: title, channel: "web" }, when).id!;
    return fileRows({ db, now: () => when + 1000 }, { ids: [id], action: "task", title, force: true, by: "manager:test" }).task!;
  };
  const add = (title: string, when = NOW - DAY, extra: Partial<Parameters<typeof upsertTask>[1]> = {}) =>
    upsertTask(db, { project: P, cwd: "/p", title, source: "manager", ...extra }, "test", when).task;
  const move = (id: number, status: TaskStatus, when = NOW - 1000) => {
    const old = db.query<{ status: string }, [number]>("SELECT status FROM tasks WHERE id = ?").get(id)!.status;
    db.run("UPDATE tasks SET status = ?, updated_at = ?, done_at = ? WHERE id = ?", [status, when, status === "done" ? when : null, id]);
    addHistory(db, id, { kind: "status", old, new: status }, "test", when);
  };
  const run = (taskId: number, started: number, ended: number | null, role = "coder") => {
    const runKey = `r${++n}`;
    upsertRun(db, { managerId: LIVE, runKey, taskId, agentId: null, name: null, role, model: null, wstatus: "working", link: "explicit", rid: null, startedAt: started });
    if (ended !== null) endRun(db, LIVE, runKey, { outcome: "verified", endedAt: ended, tokens: null });
  };
  const page = (extra: Record<string, unknown> = {}) => timelinePage(db, chatOf, { project: P, ...RANGE, ...extra }, NOW);
  return { db, ask, add, move, run, page };
}

describe("tasks.timeline", () => {
  test("the last state equals the card's", () => {
    const s = setup();
    const ids = Object.fromEntries(["next", "later", "kept", "waiting", "stuck", "checking", "working", "done", "cancelled"].map((k) => [k, s.ask(`make it ${k}`).id]));
    for (const [key, until] of [["later", NOW + DAY], ["kept", null]] as const) {
      s.move(ids[key]!, "backlog");
      s.db.run("INSERT INTO task_holds (task_id, until, from_status, by, at) VALUES (?,?,'todo','owner',?)", [ids[key]!, until, NOW - 500]);
      addHistory(s.db, ids[key]!, { kind: "field", field: "decision", new: key === "kept" ? "keep" : "later" }, "owner", NOW - 500);
    }
    s.db.run("UPDATE tasks SET assignee_name = 'owner' WHERE id = ?", [ids.waiting!]);
    s.move(ids.stuck!, "blocked");
    s.move(ids.checking!, "review");
    s.move(ids.working!, "in_progress");
    s.run(ids.working!, NOW - 500, null);
    s.move(ids.done!, "done");
    s.move(ids.cancelled!, "cancelled");

    const cards = requestsPage(s.db, chatOf, { project: P, tz: "UTC" }, NOW).days.flatMap((d) => d.rows);
    const expected = Object.fromEntries(cards.map((r) => [r.id!, r.state]));
    expect(new Set(Object.values(expected)).size).toBeGreaterThanOrEqual(8);
    for (const kind of ["requests", "tasks"]) {
      const { rows } = s.page({ kind });
      expect(Object.fromEntries(rows.map((r) => [r.id, r.state]))).toEqual(expected);
      for (const r of rows) {
        const last = r.pieces.at(-1)!;
        if (r.closedAt === null) expect([r.id, last.state, last.to]).toEqual([r.id, r.state, null]);
        else expect(last.to).not.toBeNull();
      }
    }
  });

  test("a row holds his first message, its steps and the history's start", () => {
    const s = setup();
    const request = s.ask("add the export button (T-9)", NOW - DAY);
    const steps = Array.from({ length: TIMELINE_STEPS_MAX + 2 }, (_, i) => s.add(`step ${i}`, NOW - DAY + 2000 + i, { parentId: request.id }));
    s.move(steps.at(-1)!.id, "blocked");
    s.move(steps[0]!.id, "done");
    const p = s.page();
    const row = p.rows[0]!;
    expect(row).toMatchObject({ title: "add the export button", askedAt: NOW - DAY, managerId: LIVE, moreSteps: 2 });
    expect(row.pieces[0]).toEqual({ from: NOW - DAY, to: NOW - DAY + 1000, state: "received" });
    // The stuck step is past the sent ones and still counts in the request's replay.
    expect(row.pieces.map((x) => x.state)).toContain("stuck");
    expect(row.steps.map((b) => b.id)).toEqual(steps.slice(0, TIMELINE_STEPS_MAX).map((t) => t.id));
    expect(row.steps[0]).toMatchObject({ state: "done", closedAt: NOW - 1000 });
    expect(row.steps[1]).toMatchObject({ state: "next", closedAt: null });
    expect(p.knownFrom).toBe(NOW - DAY + 1000);
    expect(p.place).toEqual({ root: "/p", name: "p" });
  });

  test("progress counts every step that is not cancelled, also those not sent", () => {
    const s = setup();
    const row = s.add("the whole job");
    const steps = Array.from({ length: 25 }, (_, i) => s.add(`step ${i}`, NOW - DAY + i, { parentId: row.id }));
    s.move(steps[0]!.id, "done");
    s.move(steps.at(-1)!.id, "done");
    s.move(steps[1]!.id, "cancelled");
    const sent = s.page({ kind: "tasks" }).rows[0]!;
    expect(sent.progress).toEqual({ done: 2, total: 24 });
    expect(sent.steps[0]!.progress).toBeUndefined();
  });

  test("no progress without steps, or with one step that repeats the title", () => {
    const s = setup();
    const bare = s.add("no steps");
    const same = s.add("one and the same");
    s.add("one and the same", NOW - DAY + 1, { parentId: same.id });
    const other = s.add("one other step");
    s.add("its only step", NOW - DAY + 1, { parentId: other.id });
    const dropped = s.add("all dropped");
    s.move(s.add("dropped step", NOW - DAY + 1, { parentId: dropped.id }).id, "cancelled");
    const rows = new Map(s.page({ kind: "tasks" }).rows.map((r) => [r.id, r.progress]));
    expect([bare, same, other, dropped].map((t) => rows.get(t.id))).toEqual([undefined, undefined, { done: 0, total: 1 }, undefined]);
  });

  test("who is the newest live run, else the newest run, else the assigned role", () => {
    const s = setup();
    const busy = s.add("a live one");
    const step = s.add("its step", NOW - DAY + 1, { parentId: busy.id });
    const ended = s.add("only ended");
    const assigned = s.add("assigned only");
    const nobody = s.add("nobody");
    s.run(step.id, NOW - 900, null, "coder");
    s.run(busy.id, NOW - 500, NOW - 400, "reviewer");
    s.run(ended.id, NOW - 900, NOW - 800, "coder");
    s.run(ended.id, NOW - 500, NOW - 400, "tester");
    s.db.run("UPDATE tasks SET assignee_role = 'writer' WHERE id IN (?, ?)", [assigned.id, busy.id]);
    const rows = new Map(s.page({ kind: "tasks" }).rows.map((r) => [r.id, r]));
    expect([busy, ended, assigned, nobody].map((t) => rows.get(t.id)!.who)).toEqual([{ role: "coder" }, { role: "tester" }, { role: "writer" }, undefined]);
    expect(rows.get(busy.id)!.steps[0]!.who).toEqual({ role: "coder" });
  });

  test("chatOpen is set only while the row's chat still exists", () => {
    const s = setup();
    s.ask("mine");
    s.add("nobody's");
    const read = (chat: ChatOf) => timelinePage(s.db, chat, { project: P, ...RANGE, kind: "tasks" }, NOW).rows.map((r) => [r.managerId, r.chatOpen]);
    const open: ChatOf = (id) => (id === LIVE ? { view: { state: "idle", reason: "ready", since: null, workers: 0, asks: 0 }, turnOpen: false, approvals: [] } : null);
    expect(read(open)).toEqual([[null, undefined], [LIVE, true]]);
    expect(read(chatOf)).toEqual([[null, undefined], [LIVE, undefined]]);
  });

  test("tasks leaves out research, plans and steps, and requests only holds his own", () => {
    const s = setup();
    const own = s.ask("mine");
    const plain = s.add("the team's");
    s.add("a study", NOW - DAY, { kind: "research" });
    s.add("a plan", NOW - DAY, { kind: "plan" });
    s.add("a step", NOW - DAY, { parentId: plain.id });
    expect(s.page({ kind: "tasks" }).rows.map((r) => r.id)).toEqual([plain.id, own.id]);
    expect(s.page().rows.map((r) => r.id)).toEqual([own.id]);
  });

  test("the range keeps unfinished rows from before it", () => {
    const s = setup();
    const old = s.add("still open", NOW - 200 * DAY);
    const longGone = s.add("closed long ago", NOW - 200 * DAY);
    s.move(longGone.id, "done", NOW - 100 * DAY);
    const closedInside = s.add("closed inside", NOW - 200 * DAY);
    s.move(closedInside.id, "cancelled", NOW - DAY);
    s.add("made after the range", NOW + 2 * DAY);
    expect(s.page({ kind: "tasks" }).rows.map((r) => r.id)).toEqual([old.id, closedInside.id]);
  });

  test("pages do not repeat or skip", () => {
    const s = setup();
    const total = TIMELINE_PAGE * 2 + 30;
    s.db.transaction(() => {
      for (let i = 0; i < total; i++) {
        const t = s.add(`task ${i}`);
        if (i % 2) s.move(t.id, "done");
      }
    })();
    const seen: number[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const p = s.page({ kind: "tasks", cursor });
      seen.push(...p.rows.map((r) => r.id));
      cursor = p.next ?? undefined;
      pages++;
    } while (cursor);
    expect(pages).toBe(3);
    expect(new Set(seen).size).toBe(total);
    const open = seen.slice(0, total / 2);
    const closed = seen.slice(total / 2);
    for (const part of [open, closed]) expect(part).toEqual([...part].sort((a, b) => b - a));
    expect(open.every((id) => (id - 1) % 2 === 0)).toBe(true);
  });

  test("counts cover every row whatever the state and cursor, and a state reads only its rows", () => {
    const s = setup();
    s.db.transaction(() => {
      for (let i = 0; i < TIMELINE_PAGE + 20; i++) s.move(s.add(`done ${i}`).id, "done");
      for (let i = 0; i < 3; i++) s.move(s.add(`dropped ${i}`).id, "cancelled");
      for (let i = 0; i < 2; i++) s.add(`open ${i}`);
    })();
    const counts = { open: 2, done: TIMELINE_PAGE + 20, cancelled: 3 };
    const first = s.page({ kind: "tasks", state: "done" });
    expect(first.counts).toEqual(counts);
    expect(first.rows).toHaveLength(TIMELINE_PAGE);
    expect(first.rows.every((r) => r.status === "done")).toBe(true);
    const rest = s.page({ kind: "tasks", state: "done", cursor: first.next! });
    expect([rest.rows.length, rest.next, rest.counts]).toEqual([20, null, counts]);
    expect(s.page({ kind: "tasks", state: "cancelled" }).rows.map((r) => r.status)).toEqual(["cancelled", "cancelled", "cancelled"]);
    expect(s.page({ kind: "tasks", state: "open" }).rows.map((r) => r.status)).toEqual(["todo", "todo"]);
    expect(s.page({ kind: "tasks" }).counts).toEqual(counts);
  });

  test("the first page holds every open row up to 500, and the cursor carries on", () => {
    const s = setup();
    s.db.transaction(() => {
      for (let i = 0; i < TIMELINE_OPEN_MAX + 5; i++) s.add(`open ${i}`);
    })();
    const first = s.page({ kind: "tasks" });
    expect(first.rows).toHaveLength(TIMELINE_OPEN_MAX);
    expect(s.page({ kind: "tasks", cursor: first.next! }).rows).toHaveLength(5);
  });

  test("an open task whose history starts too late reads its real state from now on", () => {
    const s = setup();
    const ids = ["next", "stuck", "checking", "waiting", "working"].map((k) => s.add(`task ${k}`).id);
    const [next, stuck, checking, waiting, working] = ids as [number, number, number, number, number];
    // Records from before the history began: none at all for these.
    s.db.run("DROP TRIGGER task_history_no_delete");
    s.db.run("DELETE FROM task_history");
    s.db.run("UPDATE tasks SET status = 'blocked' WHERE id = ?", [stuck]);
    s.db.run("UPDATE tasks SET status = 'review' WHERE id = ?", [checking]);
    s.db.run("UPDATE tasks SET assignee_name = 'owner' WHERE id = ?", [waiting]);
    s.run(working, NOW - 500, null);
    const rows = new Map(s.page({ kind: "tasks" }).rows.map((r) => [r.id, r]));
    expect([next, stuck, checking, waiting, working].map((id) => rows.get(id)!.state)).toEqual(["next", "stuck", "checking", "waiting", "working"]);
    expect(rows.get(stuck)!.pieces).toEqual([{ from: NOW - DAY, to: NOW, state: "unknown" }, { from: NOW, to: null, state: "stuck" }]);
  });

  test("bad arguments are refused and an absent database is not_found", async () => {
    expect(() => setup().page({ state: "all" })).toThrow("state must be open, done or cancelled");
    const s = setup();
    for (const bad of [{ project: "" }, { kind: "all" }, { from: NOW, to: NOW }, { from: "1" }, { to: Infinity }, { from: NOW - 1101 * DAY }, { cursor: "2:1" }]) {
      expect(() => s.page(bad)).toThrow();
    }
    // RANGE ends a day after NOW, so these are 1100 days (above: 1102).
    expect(s.page({ from: NOW - 1099 * DAY }).rows).toEqual([]);
    await expect(timelineHandlers(null, chatOf, () => NOW)["tasks.timeline"]({ project: P })).rejects.toMatchObject({ reason: "not_found" });
  });

  test("rows and steps say what they wait for; cancelled ones neither wait nor are waited for", () => {
    const s = setup();
    const first = s.add("first");
    const dropped = s.add("dropped");
    const then = s.add("then");
    const step = s.add("its step", NOW - DAY, { parentId: then.id });
    const link = (task: number, before: number) => s.db.run("INSERT INTO task_links (task_id, waits_for, at) VALUES (?,?,?)", [task, before, NOW]);
    link(then.id, first.id);
    link(then.id, dropped.id);
    link(step.id, first.id);
    link(dropped.id, first.id);
    s.move(dropped.id, "cancelled");
    const rows = new Map(s.page({ kind: "tasks" }).rows.map((r) => [r.id, r]));
    expect(rows.get(then.id)!.waitsFor).toEqual([first.id]);
    expect(rows.get(then.id)!.steps[0]!.waitsFor).toEqual([first.id]);
    expect(rows.get(first.id)!.waitsFor).toBeUndefined();
    expect(rows.get(dropped.id)!.waitsFor).toBeUndefined();
  });

  test("still waiting on is only what is true: an open task and awaited ones not done, on the page or not", () => {
    const s = setup();
    // Done before the range, so it is on no page of it.
    const away = s.add("away", NOW - 90 * DAY);
    s.move(away.id, "done", NOW - 60 * DAY);
    const far = s.add("far but open", NOW - 90 * DAY, { project: "-q", cwd: "/q" });
    const first = s.add("first");
    const second = s.add("second");
    const then = s.add("then");
    const over = s.add("over");
    const link = (task: number, before: number) => s.db.run("INSERT INTO task_links (task_id, waits_for, at) VALUES (?,?,?)", [task, before, NOW]);
    for (const before of [away, far, first, second]) link(then.id, before.id);
    link(over.id, second.id);
    s.move(first.id, "done");
    s.move(over.id, "done");
    const rows = new Map(s.page({ kind: "tasks" }).rows.map((r) => [r.id, r]));
    expect(rows.has(away.id) || rows.has(far.id)).toBe(false);
    expect(rows.get(then.id)).toMatchObject({ waitsFor: [away.id, far.id, first.id, second.id], waitingOn: [far.id, second.id] });
    expect(rows.get(over.id)!.waitsFor).toEqual([second.id]);
    expect(rows.get(over.id)!.waitingOn).toBeUndefined();
    s.move(second.id, "done");
    s.move(far.id, "done");
    expect(s.page({ kind: "tasks" }).rows.find((r) => r.id === then.id)!.waitingOn).toBeUndefined();
  });

  test("100 requests with 8 steps each answer within a second", () => {
    const s = setup();
    s.db.transaction(() => {
      for (let i = 0; i < TIMELINE_PAGE; i++) {
        const request = s.ask(`request ${i}`);
        for (let k = 0; k < 8; k++) {
          const step = s.add(`step ${i} ${k}`, NOW - DAY + 2000, { parentId: request.id });
          s.move(step.id, "in_progress", NOW - 50_000);
          s.run(step.id, NOW - 50_000, NOW - 40_000);
          s.move(step.id, k % 2 ? "done" : "review", NOW - 40_000);
        }
      }
    })();
    const start = performance.now();
    const p = s.page();
    const ms = performance.now() - start;
    console.log(`timeline of 100 requests x 8 steps: ${ms.toFixed(0)} ms`);
    expect(p.rows).toHaveLength(TIMELINE_PAGE);
    expect(p.rows[0]!.steps).toHaveLength(8);
    expect(ms).toBeLessThan(1000);
  });

  test("the batched reads use indexes", () => {
    const { db } = setup();
    for (const sql of Object.values(TIMELINE_SQL)) {
      const plan = db.query<{ detail: string }, [string]>(`EXPLAIN QUERY PLAN ${sql}`).all("[1]").map((r) => r.detail).join("\n");
      expect(plan).toMatch(/SEARCH (task_history|task_runs|owner_questions|h|l) /);
      expect(plan).not.toMatch(/SCAN (task_history|task_runs|owner_questions|h|l)\b/);
    }
    const cancelled = db.query<{ detail: string }, [string]>(`EXPLAIN QUERY PLAN ${TIMELINE_SQL.closedAt}`).all("[1]").map((r) => r.detail).join("\n");
    expect(cancelled).toContain("SEARCH h USING INDEX task_history_task (task_id=?)");
  });
});

describe("tasks.timeline.projects", () => {
  test("counts each project, latest activity first, and leaves out the idle ones", () => {
    const s = setup();
    s.ask("asked and open", NOW - 3 * DAY);
    const done = s.ask("finished", NOW - 60 * DAY);
    s.move(done.id, "done", NOW - 2 * DAY);
    s.ask("newer elsewhere", NOW - DAY, "-q", "/q");
    const idle = s.ask("long over", NOW - 90 * DAY, "-idle", "/idle");
    s.move(idle.id, "done", NOW - 80 * DAY);
    s.ask("open from before", NOW - 90 * DAY, "-old", "/old");
    expect(timelineProjects(s.db, RANGE, []).projects).toEqual([
      { place: { root: "/q", name: "q" }, asked: 1, finished: 0, open: 1 },
      { place: { root: "/p", name: "p" }, asked: 1, finished: 1, open: 1 },
      { place: { root: "/old", name: "old" }, asked: 0, finished: 0, open: 1 },
    ]);
  });

  test("hidden project never appears", () => {
    const s = setup();
    s.ask("shown");
    s.ask("secret work", NOW - DAY, "-secret", "/secret");
    expect(timelineProjects(s.db, RANGE, ["/secret"]).projects.map((p) => p.place.name)).toEqual(["p"]);
  });

  test("still open counts only what existed in the range", () => {
    const s = setup();
    s.add("in the range", NOW - DAY);
    s.add("made after it", NOW + 2 * DAY);
    expect(timelineProjects(s.db, { ...RANGE, kind: "tasks" }, []).projects).toMatchObject([{ open: 1 }]);
    expect(s.page({ kind: "tasks" }).counts.open).toBe(1);
  });

  test("a project whose timeline has rows is never left out", () => {
    const s = setup();
    const range = { kind: "tasks" as const, from: NOW - 30 * DAY, to: NOW - 10 * DAY };
    const dropped = s.add("dropped inside", NOW - 60 * DAY, { project: "-a", cwd: "/a" });
    s.move(dropped.id, "cancelled", NOW - 20 * DAY);
    const through = s.add("closed after", NOW - 60 * DAY, { project: "-b", cwd: "/b" });
    s.move(through.id, "done", NOW - DAY);
    const gone = s.add("closed before", NOW - 60 * DAY, { project: "-c", cwd: "/c" });
    s.move(gone.id, "cancelled", NOW - 40 * DAY);
    expect(timelineProjects(s.db, range, []).projects).toEqual([
      { place: { root: "/a", name: "a" }, asked: 0, finished: 0, open: 0 },
      { place: { root: "/b", name: "b" }, asked: 0, finished: 0, open: 0 },
    ]);
  });

  test("a cancelled row keeps its cancel time after a later edit", () => {
    const s = setup();
    const t = s.add("dropped early", NOW - 90 * DAY);
    s.move(t.id, "cancelled", NOW - 60 * DAY);
    s.db.run("UPDATE tasks SET updated_at = ? WHERE id = ?", [NOW - DAY, t.id]);
    expect(s.page({ kind: "tasks" })).toMatchObject({ rows: [], counts: { cancelled: 0 } });
    expect(timelineProjects(s.db, { ...RANGE, kind: "tasks" }, []).projects).toEqual([]);
    const then = s.page({ kind: "tasks", from: NOW - 70 * DAY, to: NOW - 50 * DAY });
    expect(then.rows.map((r) => r.closedAt)).toEqual([NOW - 60 * DAY]);
  });

  test("done rows say whether the work was double-checked", () => {
    const s = setup();
    const unchecked = s.add("unchecked");
    const checked = s.add("checked");
    const step = s.add("its step", NOW - DAY, { parentId: checked.id });
    const bare = s.add("bare");
    s.run(step.id, NOW - 500, NOW - 400);
    for (const t of [unchecked, checked, step, bare]) s.move(t.id, "done");
    s.db.run("UPDATE tasks SET unverified = 1 WHERE id = ?", [unchecked.id]);
    const rows = new Map(s.page({ kind: "tasks" }).rows.map((r) => [r.id, r]));
    const said = (b: { unverified?: true; checked?: true }) => [b.unverified, b.checked];
    expect([unchecked, checked, bare].map((t) => said(rows.get(t.id)!))).toEqual([[true, undefined], [undefined, true], [undefined, undefined]]);
    expect(said(rows.get(checked.id)!.steps[0]!)).toEqual([undefined, true]);
  });

  test("a search looks in the list's own fields and pages over the matches", () => {
    const s = setup();
    const labelled = s.ask("one");
    s.db.run("UPDATE tasks SET label = 'spreadsheet' WHERE id = ?", [labelled.id]);
    const old = Array.from({ length: TIMELINE_PAGE }, (_, i) => s.ask(`spreadsheet work ${i}`).id);
    for (const id of [labelled.id, ...old]) s.move(id, "done");
    for (let i = 0; i < 5; i++) s.move(s.ask(`other work ${i}`).id, "done");
    const first = s.page({ q: "SPREADSHEET" });
    expect(first).toMatchObject({ matched: TIMELINE_PAGE + 1, counts: { done: TIMELINE_PAGE + 6 } });
    expect(first.rows).toHaveLength(TIMELINE_PAGE);
    expect(s.page({ q: "spreadsheet", cursor: first.next! }).rows.map((r) => r.id)).toEqual([labelled.id]);
    expect(s.page({}).matched).toBeUndefined();

    const task = s.add("fix the header");
    s.db.run("UPDATE tasks SET body = 'the logo overlaps' WHERE id = ?", [task.id]);
    const found = (q: string) => s.page({ kind: "tasks", q }).rows.map((r) => r.id);
    expect([found("overlaps"), found(`T-${task.id}`), found("nowhere")]).toEqual([[task.id], [task.id], []]);
  });

  test.if(process.platform === "darwin" || process.platform === "win32")("two spellings of one folder are one project", () => {
    const s = setup();
    s.ask("one", NOW - DAY, "-Work-App", "/Work/App");
    s.ask("two", NOW - DAY, "-work-app", "/work/app");
    expect(timelineProjects(s.db, RANGE, []).projects).toMatchObject([{ asked: 2, open: 2 }]);
    expect(s.page({ project: "-work-app" }).rows).toHaveLength(2);
  });

  test("case 14: a bar in review says whose check it is in its row's words", () => {
    const s = setup();
    const here: ChatOf = () => ({ view: { state: "idle", reason: "ready", since: null, workers: 0, asks: 0 }, turnOpen: false, approvals: [] });
    const fresh = s.ask("tidy the page", NOW - 3_600_000);
    const old = s.ask("tidy the footer", NOW - 25 * 3_600_000);
    const step = s.add("tidy the links", NOW - DAY, { parentId: old.id });
    const plainTask = s.add("tidy the icons");
    for (const t of [fresh, old]) s.db.run("UPDATE tasks SET status = 'review' WHERE id = ?", [t.id]);
    for (const t of [step, plainTask]) s.db.run("UPDATE tasks SET status = 'review' WHERE id = ?", [t.id]);
    const { rows } = timelinePage(s.db, here, { project: P, ...RANGE, kind: "tasks" }, NOW);
    const bar = (id: number) => rows.find((r) => r.id === id)!;
    expect([bar(fresh.id).yourCheck, bar(old.id).yourCheck]).toEqual([false, true]);
    expect(bar(plainTask.id)).not.toHaveProperty("yourCheck");
    expect(bar(old.id).steps[0]).not.toHaveProperty("yourCheck");
    try {
      for (const [lang, theirs, his] of [["en", "Being checked", "Finished, for you to check"], ["id", "Sedang diperiksa", "Selesai, tinggal Anda cek"]] as const) {
        setCurrentLang(lang);
        expect([barStateWord(bar(fresh.id)), barStateWord(bar(old.id))]).toEqual([theirs, his]);
      }
    } finally {
      setCurrentLang("en");
    }
  });
});
