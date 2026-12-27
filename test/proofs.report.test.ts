import { describe, expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { UiEvent } from "../src/host/chat.events.ts";
import { projectKeyOf } from "../src/host/pins.ts";
import { takeMarks } from "../src/managers/topic.mark.ts";
import { addProof } from "../src/proofs/proofs.host.ts";
import { pairUp, picturesIn, reportProofs } from "../src/proofs/proofs.report.ts";
import { proofsOf } from "../src/proofs/proofs.store.ts";
import { startTasks } from "../src/tasks/tasks.host.ts";
import { requestTools } from "../src/tasks/tasks.mcp.ts";
import { endRun, upsertRun, upsertTask } from "../src/tasks/tasks.store.ts";
import type { TasksVerbs } from "../src/tasks/tasks.verbs.types.ts";
import { writeRecord } from "../src/verify/verify.store.ts";
import type { ReportRecord } from "../src/verify/verify.types.ts";
import { fakeReg, MID } from "./tasks.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const PNG = Uint8Array.fromBase64("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGP4z8DAwPAfAAcAAf+HxvgvAAAAAElFTkSuQmCC");

function rig() {
  const root = realpathSync(ctx.home);
  const proj = join(root, "proj");
  const outside = join(root, "outside");
  mkdirSync(proj, { recursive: true });
  mkdirSync(outside, { recursive: true });
  // Bytes after the PNG's end make each picture its own file and still decode.
  const shot = (name: string, dir = proj) => {
    const path = join(dir, name);
    writeFileSync(path, new Uint8Array([...PNG, ...new TextEncoder().encode(name)]));
    return path;
  };
  const reg = fakeReg([{ id: MID, cwd: proj, projectKey: "p1", brainKey: "p1", transcriptPath: null }]);
  const tasks = startTasks({ reg, log: () => undefined, budgetPaused: () => false, dbPath: join(ctx.app, "tasks", "tasks.db"), now: () => 5000, everyMs: 3_600_000 });
  tasks.dispose();
  const db = tasks.db!;
  const add = (project = "p1", title = "Fix the login page", parentId?: number) =>
    upsertTask(db, { source: "owner", project, cwd: proj, title, ...(parentId === undefined ? {} : { parentId }) }, "owner:loopback", 1000).task.id;
  const logs: string[] = [];
  let message = false;
  const reports = reportProofs({ db, host: reg, now: () => 5000, log: (l) => logs.push(l), otherDevice: () => message });
  const ev = (e: unknown) => reports.onEvent({ type: "ev", managerId: MID, ev: e as UiEvent });
  const say = async (text: string) => {
    ev({ type: "message", msgId: "a", toolUses: [], ...takeMarks(text) });
    ev({ type: "turn_end" });
    await reports.settled();
  };
  const of = (id: number) => proofsOf(db, [id], 50).items.toReversed();
  return { proj, outside, shot, reg, tasks, db, add, logs, say, of, peer: () => (message = true) };
}

describe("pictures of a report", () => {
  test("two blocks keep their own pictures, with title and explanation as the caption", async () => {
    const r = rig();
    const [a, b] = [r.add(), r.add("p1", "Fix the sleep report")];
    await r.say([
      `## [T-${a}] Login`, `Form - new button: ${r.shot("form.png")}`, "",
      `## [T-${b}] Sleep`, `Report - week view: ${r.shot("week.png")}`, `Card - month view: ${r.shot("month.png")}`,
    ].join("\n"));
    expect(r.of(a).map((p) => p.caption)).toEqual(["Form - New button"]);
    expect(r.of(b).map((p) => p.caption)).toEqual(["Report - Week view", "Card - Month view"]);
  });

  test("a before and after pair is one proof; a picture without words takes the block's name; at most 6 a block", async () => {
    const r = rig();
    const [a, b] = [r.add(), r.add("p1", "Fix the list")];
    await r.say([`## [T-${a}] Login`, `Sebelum - tombol lama: ${r.shot("old.png")}`, `Sesudah - tombol baru: ${r.shot("new.png")}`].join("\n"));
    expect(r.of(a)).toHaveLength(1);
    expect(r.of(a)[0]).toMatchObject({ caption: "Tombol baru", before: expect.anything() });
    await r.say([`## [T-${b}] The list`, ...Array.from({ length: 8 }, (_, i) => r.shot(`n${i}.png`))].join("\n"));
    expect(r.of(b)).toHaveLength(6);
    expect(r.of(b)[0]!.caption).toBe("The list");
  });

  test('a lone "Before" picture is handed in with no earlier one searched for it', async () => {
    const r = rig();
    const a = r.add();
    await r.say([`## [T-${a}] Login`, `Before - old button: ${r.shot("old.png")}`, `Form - new button: ${r.shot("new.png")}`].join("\n"));
    const sources = r.db.query<{ source: string }, []>("SELECT source FROM task_proofs ORDER BY id").all().map((x) => x.source.endsWith(":none"));
    expect(sources).toEqual([true, false]);
    // Only the other picture was looked for.
    expect(r.logs.filter((l) => l.includes("no earlier picture found"))).toHaveLength(1);
  });

  test("the same message twice, and a picture already shared, add nothing", async () => {
    const r = rig();
    const a = r.add();
    const [shared, fresh] = [r.shot("shared.png"), r.shot("fresh.png")];
    await addProof({ db: r.db, host: r.reg, now: () => 5000, log: () => undefined }, { managerId: MID, task: a, after: shared, caption: "Shared in the turn" });
    const report = [`## [T-${a}] Login`, `One: ${shared}`, `Two: ${fresh}`, ...Array.from({ length: 6 }, (_, i) => r.shot(`m${i}.png`))].join("\n");
    await r.say(report);
    const first = r.of(a).length;
    await r.say(report);
    expect([first, r.of(a).length]).toEqual([6, 6]);
  });

  test("a pair keeps its before even when an earlier proof used that picture; the same pair is not kept twice", async () => {
    const r = rig();
    const a = r.add();
    const [old, first, second] = [r.shot("old.png"), r.shot("first.png"), r.shot("second.png")];
    const report = (after: string) => [`## [T-${a}] Login`, `Before - form: ${old}`, `After - form: ${after}`].join("\n");
    await r.say(report(first));
    await r.say(report(second));
    await r.say(report(second));
    await r.say(`## [T-${a}] Login\nOld form: ${old}`);
    expect(r.of(a)).toHaveLength(2);
    expect(r.of(a)[1]).toMatchObject({ before: expect.anything() });
  });

  test.each(["paired first", "alone first"])("the same after, once paired and once alone (%s): read twice adds nothing", async (order) => {
    const r = rig();
    const a = r.add();
    const [old, fresh, copy] = [r.shot("old.png"), r.shot("new.png"), join(r.proj, "copy.png")];
    copyFileSync(fresh, copy);
    const pair = [`Before - form: ${old}`, `After - form: ${fresh}`];
    const alone = [`Card - again: ${copy}`];
    const report = [`## [T-${a}] Login`, ...(order === "paired first" ? [...pair, ...alone] : [...alone, ...pair])].join("\n");
    await r.say(report);
    const first = r.of(a).length;
    await r.say(report);
    expect([first, r.of(a).length]).toEqual(order === "paired first" ? [1, 1] : [2, 2]);
  });

  // Two spellings are one folder only on a disk that folds letter case.
  test.skipIf(!existsSync(process.cwd().toUpperCase()))("a chat whose key is spelled the other way keeps the picture on its project's task", async () => {
    const r = rig();
    const a = r.add(projectKeyOf(r.proj));
    const cwd = join(dirname(r.proj), "PROJ");
    Object.assign(r.reg.managers[0]!, { cwd, projectKey: projectKeyOf(cwd) });
    await r.say(`## [T-${a}] Login\nForm - new button: ${r.shot("form.png")}`);
    expect(r.of(a).map((p) => p.caption)).toEqual(["Form - New button"]);
  });

  test("keeps nothing for a text without a task, another project's task, a refused path or a message turn", async () => {
    const r = rig();
    const [mine, other] = [r.add(), r.add("p2", "Their page")];
    const ok = r.shot("ok.png");
    await r.say(`Done. Page: ${ok}`);
    await r.say(`## [T-${other}] Theirs\nPage: ${ok}`);
    await r.say(`## [T-${mine}] Login\nSecret: ${r.shot("a.png", r.outside)}\nGone: ${join(r.proj, "gone.png")}`);
    expect(r.logs).toHaveLength(3);
    r.peer();
    await r.say(`## [T-${mine}] Login\nPage: ${ok}`);
    expect([r.of(mine), r.of(other)]).toEqual([[], []]);
  });

  test("quoted and fenced paths are not the report's pictures; pairs match by subject", () => {
    const shots = picturesIn(["> Old: /p/quoted.png", "```", "/p/fenced.png", "```", "Home before: /p/a.png", "List before: /p/b.png", "List after: /p/c.png", "Home after: /p/d.png"].join("\n"));
    expect(shots.map((s) => s.path)).toEqual(["/p/a.png", "/p/b.png", "/p/c.png", "/p/d.png"]);
    expect(pairUp(shots).map((p) => [p.before?.path, p.after.path])).toEqual([["/p/b.png", "/p/c.png"], ["/p/a.png", "/p/d.png"]]);
  });
});

describe("tasks_close on a screen change without a picture", () => {
  const record = (rid: string): ReportRecord => ({
    v: 1, rid, key: MID, agentId: rid.slice(2), role: "coder", model: "sonnet", cwd: "/tmp/proj", at: "2026-01-01T00:00:00Z", status: "DONE", briefHash: "x", files: [], commits: [],
    risk: { level: "low", reasons: [] }, checks: [], shape: { chars: 1, reshaped: false }, need: "none", spot: false, screen: true, blocks: 0, mgrOffset: 0, label: "l",
  });

  function close() {
    const r = rig();
    const run = (task: number, rid: string) => {
      writeRecord(record(rid));
      upsertRun(r.db, { managerId: MID, runKey: rid, taskId: task, agentId: null, name: null, role: "coder", model: null, wstatus: "completed", link: "explicit", rid, startedAt: 1 });
      endRun(r.db, MID, rid, { outcome: "verified", endedAt: 2, tokens: null });
      r.db.run("UPDATE tasks SET status = 'review' WHERE id = ?", [task]);
    };
    const call = async ({ verb, args }: { verb: string; args?: unknown }) => (r.tasks.handlers as Record<string, (a: unknown, c: unknown) => unknown>)[verb]!(args, {});
    const tool = requestTools({ managerId: MID, call: call as never }).find((t) => t.name === "tasks_close")!;
    const done = async (id: number) => (await tool.handler({ ids: [id], as: "done", reason: "merged", evidence: "a1b2c3d", result: "The page works" })).content[0]!;
    const reopen = (id: number) => r.db.run("UPDATE tasks SET status = 'todo' WHERE id = ?", [id]);
    return { ...r, run, done, reopen };
  }

  test("closes and names the request once", async () => {
    const r = close();
    const a = r.add();
    r.run(r.add("p1", "Draw the form", a), "r-11111111");
    expect(await r.done(a)).toMatchObject({ text: expect.stringContaining(`No picture yet of a changed screen for T-${a}`) });
    r.reopen(a);
    expect(await r.done(a)).toMatchObject({ text: `Closed as done: T-${a}.` });
  });

  test("says nothing when the request has a proof or changed no screen", async () => {
    const r = close();
    const [a, b] = [r.add(), r.add("p1", "Fix the job runner")];
    r.run(a, "r-22222222");
    await r.say(`## [T-${a}] Login\nPage: ${r.shot("p.png")}`);
    expect(await r.done(a)).toMatchObject({ text: `Closed as done: T-${a}.` });
    expect(await r.done(b)).toMatchObject({ text: `Closed as done: T-${b}.` });
    expect((r.tasks.handlers["tasks.close"] as unknown as (a: TasksVerbs["tasks.close"]["args"], c: unknown) => TasksVerbs["tasks.close"]["result"])(
      { managerId: MID, ids: [r.add("p1", "Another one")], as: "cancelled", reason: "dropped" }, {}).unpictured).toBeUndefined();
  });
});
