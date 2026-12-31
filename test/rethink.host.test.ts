import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WorkerView } from "../src/host/workers.types.ts";
import { rethinkHandlers } from "../src/rethink/rethink.host.ts";
import { HELD_MAX } from "../src/rethink/rethink.note.ts";
import { startTasks } from "../src/tasks/tasks.host.ts";
import { capture } from "../src/tasks/tasks.inbox.ts";
import { upsertRun, upsertTask } from "../src/tasks/tasks.store.ts";
import { appendTrack } from "../src/verify/verify.track.ts";
import { loopedRequest, noteText } from "./rethink.fixture.ts";
import { callLine, fakeReg, MID, resultLine, worker } from "./tasks.fixture.ts";

const dirs: string[] = [];
const stops: (() => void)[] = [];
const savedHome = process.env.CLAUDE_MANAGER_HOME;
beforeAll(() => { process.env.CLAUDE_MANAGER_HOME = temp(); }); // the track record is read from here: there is none
afterEach(() => stops.splice(0).forEach((s) => s()));
afterAll(() => {
  dirs.forEach((d) => rmSync(d, { recursive: true, force: true }));
  if (savedHome === undefined) delete process.env.CLAUDE_MANAGER_HOME;
  else process.env.CLAUDE_MANAGER_HOME = savedHome;
});
const temp = () => { const d = mkdtempSync(join(tmpdir(), "rethink-host-")); dirs.push(d); return d; };
const BY = "manager:m1";

function setup() {
  const dir = temp();
  const transcript = join(dir, "t.jsonl");
  writeFileSync(transcript, "");
  const reg = fakeReg([{ id: MID, cwd: "/tmp/proj", projectKey: "-tmp-proj", brainKey: "-tmp-proj", transcriptPath: transcript }]);
  const logs: string[] = [];
  const log = (l: string) => void logs.push(l);
  const t = startTasks({ reg, log, budgetPaused: () => false, dbPath: join(dir, "tasks.db"), everyMs: 3_600_000 });
  stops.push(t.dispose);
  let tick = 0; // never the same moment twice: a skip has to come after the note
  const h = rethinkHandlers({ db: t.db, mirror: t.mirror, workers: (id) => reg.workerList(id), log, now: () => (tick = Math.max(Date.now(), tick + 1)) });
  const ids = loopedRequest(t.db!, Date.now());
  const launch = (role: string, brief: string, description = "draw it") => h["rethink.check"]({ managerId: MID, role, brief, description });
  const message = (to: string, text = "go on") => h["rethink.check"]({ managerId: MID, to, message: text });
  const create = (n: number, subject: string, description: string) =>
    appendFileSync(transcript, `${callLine(`tc-${n}`, "TaskCreate", { subject, description })}\n${resultLine(`tc-${n}`, `Task #${n} created successfully: ${subject}`)}\n`);
  const save = () => h["rethink.save"]({ taskId: ids.step, text: noteText(Date.now()), linksUnchecked: false, by: BY });
  return { ...t, db: t.db!, reg, h, logs, launch, message, create, save, ...ids };
}

describe("a launch", () => {
  test("of a coder on a stuck request is held; every other role starts", async () => {
    const s = setup();
    const held = (await s.launch("coder", `Task: T-${s.step}\nGoal: draw the page`)).held!;
    expect(held).toContain(`Not started: T-${s.top} is going round in circles.`);
    expect(held).toContain("tetap tidak muncul juga");
    expect(held).toContain(`claude-manager rethink new --task T-${s.top}`);
    expect(held).not.toMatch(/opus/i);
    for (const role of ["researcher", "architect", "debugger", "reviewer"]) expect(await s.launch(role, `Task: T-${s.step}\nGoal: look`)).toEqual({});
  });

  test("with the number of a step made a moment ago, before any tick, is held too", async () => {
    const s = setup();
    s.create(7, "Draw it again", `parent: T-${s.top}`);
    expect((await s.launch("coder", "Task: #7\nGoal: draw it")).held).toContain(`T-${s.top}`);
  });

  test("a check and a tick at the same moment read the transcript once", async () => {
    const s = setup();
    s.create(1, "Draw it again", `parent: T-${s.top}`);
    const [, a, b] = await Promise.all([s.tick(), s.launch("coder", "Task: #1\nGoal: draw it"), s.launch("coder", "Task: #1\nGoal: draw it")]);
    expect([!!a.held, !!b.held]).toEqual([true, true]);
    expect(s.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM tasks WHERE title = 'Draw it again'").get()!.n).toBe(1);
  });

  test("a failure put on the track record after the last check counts at the next one", async () => {
    const s = setup();
    const fresh = upsertTask(s.db, { project: "-tmp-proj", cwd: "/tmp/proj", managerId: MID, title: "New", source: "owner" }, BY, Date.now()).task.id;
    const brief = `Task: T-${fresh}\nGoal: build the parser for the long table format`;
    const fail = (rid: string) => {
      const at = Date.now() - 60_000;
      upsertRun(s.db, { managerId: MID, runKey: rid, taskId: fresh, agentId: null, name: null, role: "coder", model: "opus", wstatus: "done", link: "explicit", rid, startedAt: at });
      appendTrack({ at: new Date(at).toISOString(), role: "coder", model: "opus", rid, briefHash: "h", outcome: "wrong", source: "review", key: MID, brief });
    };
    fail("r1");
    expect(await s.launch("coder", brief)).toEqual({});
    fail("r2");
    expect((await s.launch("coder", brief)).held).toContain(`T-${fresh}`);
  });

  test("without a known task, or of another project or manager, is not held", async () => {
    const s = setup();
    const other = upsertTask(s.db, { project: "-other", cwd: "/o", title: "x", source: "owner" }, BY, Date.now()).task.id;
    for (const brief of ["Goal: draw", "Task: T-99999", "Task: #42", `Task: T-${other}`, ""]) expect(await s.launch("coder", brief)).toEqual({});
    expect(await s.h["rethink.check"]({ managerId: "nobody", role: "coder", brief: `Task: T-${s.step}`, description: "" })).toEqual({});
  });

  test("odd input and a failure inside answer {} and log no words", async () => {
    const s = setup();
    for (const a of [null, 1, {}, { managerId: 5 }, { managerId: MID }, { managerId: MID, to: 3, message: 4 }, { managerId: MID, role: 1, brief: {}, description: [] }]) expect(await s.h["rethink.check"](a as never)).toEqual({});
    const broken = rethinkHandlers({ db: s.db, mirror: async () => { throw new TypeError("masih rusak"); }, workers: () => [], log: (l) => void s.logs.push(l) });
    expect(await broken["rethink.check"]({ managerId: MID, role: "coder", brief: `Task: T-${s.step}`, description: "" })).toEqual({});
    expect(s.logs).toEqual(["rethink: a check was skipped (TypeError)"]);
  });

  test("a very long brief is still judged", async () => {
    const s = setup();
    expect((await s.launch("coder", `Task: T-${s.step}\nGoal: draw\n${"more words ".repeat(9_000)}`)).held).toBeDefined();
  });
});

describe("a message", () => {
  const run = async (s: ReturnType<typeof setup>, status: WorkerView["status"], type = "coder") => {
    const w = worker({ taskId: "w1", name: "wkr-coder-01", type, description: `task: T-${s.step}`, startedAt: new Date().toISOString() });
    s.reg.briefs.set("w1", `Task: T-${s.step}\nGoal: draw`);
    s.reg.workers.set(MID, [w]);
    await s.tick();
    s.reg.workers.set(MID, [{ ...w, status }]);
    await s.tick();
    return w;
  };
  test("to an ended coder is held, by its id and by its name", async () => {
    const s = setup();
    const w = await run(s, "completed");
    expect((await s.message(w.agentId!)).held).toContain(`T-${s.top}`);
    expect((await s.message("wkr-coder-01")).held).toContain(`T-${s.top}`);
    s.reg.workers.set(MID, []); // the host restarted: only the run is known
    expect((await s.message("wkr-coder-01")).held).toContain(`T-${s.top}`);
    expect(await s.message("nobody", `Task: T-${s.step}`)).toEqual({});
  });
  test("to a running coder, or to an ended reviewer, goes through", async () => {
    const s = setup();
    const w = await run(s, "running");
    expect(await s.message(w.agentId!)).toEqual({});
    const t = setup();
    const r = await run(t, "completed", "reviewer");
    expect(await t.message(r.agentId!)).toEqual({});
  });
  test("that names another task is judged on that one", async () => {
    const s = setup();
    const w = await run(s, "completed");
    const fresh = upsertTask(s.db, { project: "-tmp-proj", cwd: "/tmp/proj", managerId: MID, title: "New", source: "owner" }, BY, Date.now()).task.id;
    expect(await s.message(w.agentId!, `Task: T-${fresh}\ndo this`)).toEqual({});
    s.save();
    expect(await s.message(w.agentId!)).toEqual({}); // never a "tell": it is no start
  });
});

describe("light work first", () => {
  const request = (s: ReturnType<typeof setup>, title: string, estMin: number | null, o: { managerId?: string; parentId?: number; priority?: 0 | 2 } = {}) =>
    upsertTask(s.db, { project: "-tmp-proj", cwd: "/tmp/proj", managerId: MID, title, source: "owner", kind: "request", status: "todo", ...(estMin === null ? {} : { estMin }), ...o }, BY, Date.now()).task.id;
  const both = () => {
    const s = setup();
    const hard = request(s, "Rebuild the mail page", 240);
    return { ...s, hard, step: request(s, "Draw the mail list", null, { parentId: hard }), light: request(s, "Rename the button", 15) };
  };
  const run = (s: ReturnType<typeof setup>, taskId: number) =>
    upsertRun(s.db, { managerId: MID, runKey: "live", taskId, agentId: null, name: null, role: "coder", model: null, wstatus: "running", link: "explicit", rid: null, startedAt: Date.now() });

  test("a coder for a hard request or a step of it is held, with each light one and the ways on", async () => {
    const s = both();
    const second = request(s, "Fix the date", 5);
    for (const id of [s.hard, s.step]) {
      const answer = await s.launch("coder", `Task: T-${id}\nGoal: draw`);
      expect(answer.rule).toBe("light.first");
      for (const part of [`T-${s.hard} is hard, ~4 h`, `T-${s.light} "Rename the button" (light, ~15 min)`, `T-${second} "Fix the date" (light, ~5 min)`, "1. Start or finish", "2. Put one off: request_decide"]) expect(answer.held).toContain(part);
    }
  });

  const cleared: [string, (s: ReturnType<typeof both>) => unknown][] = [
    ["a helper works on the light one", (s) => run(s, s.light)],
    ["it is done", (s) => s.db.run("UPDATE tasks SET status = 'done' WHERE id = ?", [s.light])],
    ["it is put off", (s) => { s.db.run("UPDATE tasks SET status = 'backlog' WHERE id = ?", [s.light]); s.db.run("INSERT INTO task_holds (task_id, until, from_status, by, at) VALUES (?,?,'todo','owner',?)", [s.light, Date.now() + 86_400_000, Date.now()]); }],
    ["it waits on the owner", (s) => s.db.run("UPDATE tasks SET assignee_name = 'owner' WHERE id = ?", [s.light])],
    ["its only step is a question to the owner", (s) => s.db.run("INSERT INTO owner_questions (manager_id, project, task_id, text, asked_at) VALUES (?,'-tmp-proj',?,'Which name?',1)", [MID, request(s, "Pick the name", null, { parentId: s.light })])],
    ["a helper works two steps below it", (s) => run(s, request(s, "Below", null, { parentId: request(s, "Between", null, { parentId: s.light }) }))],
    ["it belongs to another chat", (s) => s.db.run("UPDATE tasks SET manager_id = 'other' WHERE id = ?", [s.light])],
    ["the hard one is urgent", (s) => s.db.run("UPDATE tasks SET priority = 0 WHERE id = ?", [s.hard])],
    ["the asked one is only medium", (s) => s.db.run("UPDATE tasks SET est_min = 60 WHERE id = ?", [s.hard])],
  ];
  test.each(cleared)("the same start goes once %s", async (_name, change) => {
    const s = both();
    const brief = `Task: T-${s.step}\nGoal: draw`;
    expect((await s.launch("coder", brief)).held).toBeDefined();
    change(s);
    expect(await s.launch("coder", brief)).toEqual({});
  });

  test("a light one with a question on one step and another step to do still goes first", async () => {
    const s = both();
    const asked = request(s, "Pick the name", null, { parentId: s.light });
    request(s, "Change the button", null, { parentId: s.light });
    s.db.run("INSERT INTO owner_questions (manager_id, project, task_id, text, asked_at) VALUES (?,'-tmp-proj',?,'Which name?',1)", [MID, asked]);
    expect((await s.launch("coder", `Task: T-${s.hard}`)).held).toContain(`T-${s.light} `);
  });

  test("other roles, a light request and a message to an ended coder go", async () => {
    const s = both();
    for (const role of ["reviewer", "debugger", "tester", "researcher"]) expect(await s.launch(role, `Task: T-${s.hard}`)).toEqual({});
    expect(await s.launch("coder", `Task: T-${s.light}`)).toEqual({});
    const w = worker({ taskId: "w1", name: "wkr-coder-01", type: "coder", description: `task: T-${s.step}`, startedAt: new Date().toISOString() });
    s.reg.briefs.set("w1", `Task: T-${s.step}\nGoal: draw`);
    s.reg.workers.set(MID, [w]);
    await s.tick();
    s.reg.workers.set(MID, [{ ...w, status: "completed" }]);
    await s.tick();
    expect(await s.message(w.agentId!)).toEqual({});
  });

  test("many light ones with long titles leave the ways on in the text", async () => {
    const s = both();
    for (let i = 0; i < 12; i++) request(s, `${i} ${"a very long title ".repeat(10)}`, 10);
    const held = (await s.launch("coder", `Task: T-${s.hard}`)).held!;
    expect(held.length).toBeLessThanOrEqual(HELD_MAX);
    expect(held).toContain("- and 5 more (requests_pending lists them)");
    expect(held).toContain("1. Start or finish");
    expect(held).toContain("the owner sees it.");
    expect(held).toEndWith("3. Only he can move one on: owner_question with its task number.");
  });

  test("a read that breaks holds nothing and logs one line without his words", async () => {
    const s = both();
    s.db.run("DROP TABLE task_holds");
    expect(await s.launch("coder", `Task: T-${s.hard}`)).toEqual({});
    expect(s.logs).toEqual(["rethink: the check for light work was skipped (SQLiteError)"]);
  });
});

describe("a note", () => {
  test("lets the next coder start and gives it the way; after a failed way the next one", async () => {
    const s = setup();
    const brief = `Task: T-${s.step}\nGoal: draw`;
    expect(s.save().ref).toBe(`T-${s.top}`);
    const first = await s.launch("coder", brief);
    expect(first.held).toBeUndefined();
    for (const part of ["The way on trial: Use the agent's own browser", "Works when: a hidden page", "Stop when: 2 tries", "Tried before, did not cure it:"]) expect(first.tell).toContain(part);
    expect((await s.launch("debugger", brief)).tell).toBe(first.tell);
    expect(await s.launch("reviewer", brief)).toEqual({});

    s.h["rethink.result"]({ taskId: s.step, way: 1, outcome: "failed", learned: "the page stays white there too", by: BY });
    const next = (await s.launch("coder", brief)).held!;
    expect(next).toContain(`Not started: T-${s.top} has no way on trial.`);
    expect(next).toContain("Did not work: Use the agent's own browser (the page stays white there too).");
    expect(next).toContain(`claude-manager rethink try --task T-${s.top} --way 2  (Keep the window awake, chance 30 %)`);
    expect(next).toContain(`claude-manager rethink try --task T-${s.top} --way 3  (Send the page as text, chance 20 %)`);
    for (const role of ["researcher", "architect", "reviewer", "debugger"]) expect(await s.launch(role, brief)).toEqual({});
    s.h["rethink.try"]({ taskId: s.step, way: 2, by: BY });
    const second = (await s.launch("coder", brief)).tell!;
    expect(second).toContain("The way on trial: Keep the window awake");
    expect(second).toContain("- Use the agent's own browser: the page stays white there too");
    s.h["rethink.result"]({ taskId: s.step, way: 2, outcome: "failed", learned: "the flag does nothing here", by: BY });
    expect(() => s.h["rethink.try"]({ taskId: s.step, way: 3, by: BY })).toThrow(/two ways failed.*rethink new --task T-/);
    expect(s.h["rethink.new"]({ taskId: s.step })).toMatchObject({ text: expect.stringContaining("Keep the window awake") });
    const anew = (await s.launch("coder", brief)).held!;
    expect(anew).toContain(`Not started: 2 ways of the note of T-${s.top} did not work.`);
    expect(anew).toContain("Did not work: Keep the window awake (the flag does nothing here).");
    expect(anew).toContain(`claude-manager rethink new --task T-${s.top}`);
    expect(anew).not.toContain("rethink try");
    for (const role of ["researcher", "architect", "reviewer", "debugger"]) expect(await s.launch(role, brief)).toEqual({});
    s.save();
    expect((await s.launch("coder", brief)).tell).toContain("The way on trial: Use the agent's own browser");
  });

  const end = (s: ReturnType<typeof setup>, outcome: "worked" | "failed") => {
    s.save();
    s.h["rethink.result"]({ taskId: s.step, way: 1, outcome, learned: "the page stays white there too", by: BY });
  };

  test("a way that worked holds nothing", async () => {
    const s = setup();
    end(s, "worked");
    expect(await s.launch("coder", `Task: T-${s.step}`)).toEqual({});
  });

  test("a skip after a failed way lets the coder start", async () => {
    const s = setup();
    end(s, "failed");
    expect((await s.launch("coder", `Task: T-${s.step}`)).held).toContain("has no way on trial");
    s.h["rethink.skip"]({ taskId: s.step, why: "a new wish on an old request", by: BY });
    expect(await s.launch("coder", `Task: T-${s.step}`)).toEqual({});
  });

  test("after a failed way a message to an ended coder is held, to a running one it goes through", async () => {
    const s = setup();
    const w = worker({ taskId: "w1", name: "wkr-coder-01", type: "coder", description: `task: T-${s.step}`, startedAt: new Date().toISOString() });
    s.reg.briefs.set("w1", `Task: T-${s.step}\nGoal: draw`);
    s.reg.workers.set(MID, [w]);
    await s.tick();
    end(s, "failed");
    expect(await s.message(w.agentId!)).toEqual({});
    s.reg.workers.set(MID, [{ ...w, status: "completed" }]);
    await s.tick();
    expect((await s.message(w.agentId!)).held).toContain(`rethink try --task T-${s.top} --way 2`);
  });

  test("a request stuck again after the note gets the text of going round in circles", async () => {
    const s = setup();
    end(s, "failed");
    const brief = `Task: T-${s.step}\nGoal: build the parser for the long table format`;
    for (const rid of ["spent-r1", "spent-r2"]) { // the track record is shared by these tests
      const at = Date.now() + 1000;
      upsertRun(s.db, { managerId: MID, runKey: rid, taskId: s.step, agentId: null, name: null, role: "coder", model: "opus", wstatus: "done", link: "explicit", rid, startedAt: at });
      appendTrack({ at: new Date(at).toISOString(), role: "coder", model: "opus", rid, briefHash: "h", outcome: "wrong", source: "review", key: MID, brief });
    }
    const later = rethinkHandlers({ db: s.db, mirror: s.mirror, workers: () => [], log: () => undefined, now: () => Date.now() + 2000 });
    expect((await later["rethink.check"]({ managerId: MID, role: "coder", brief, description: "" })).held).toContain("is going round in circles");
  });

  test("a skip lets it start once until the next note", async () => {
    const s = setup();
    const skip = () => s.h["rethink.skip"]({ taskId: s.step, why: "a new wish on an old request", by: BY });
    expect(skip()).toEqual({ ref: `T-${s.top}` });
    expect(await s.launch("coder", `Task: T-${s.step}`)).toEqual({});
    expect(skip).toThrow(/skipped already/);
    // Stuck again after the skip: the text offers no second one.
    const at = Date.now() + 1000;
    upsertRun(s.db, { managerId: MID, runKey: "after-skip", taskId: s.step, agentId: null, name: null, role: "coder", model: "opus", wstatus: "done", link: "explicit", rid: null, startedAt: at });
    s.db.run("UPDATE task_runs SET ended_at = ?, outcome = 'verified' WHERE run_key = 'after-skip'", [at + 1]);
    const id = capture(s.db, { managerId: MID, project: "-tmp-proj", cwd: "/tmp/proj", uuid: crypto.randomUUID(), text: "masih belum muncul", channel: "web" }, at + 2).id!;
    s.db.run("UPDATE task_inbox SET state = 'filed', task_id = ? WHERE id = ?", [s.top, id]);
    const later = rethinkHandlers({ db: s.db, mirror: s.mirror, workers: () => [], log: () => undefined, now: () => at + 3 });
    const held = (await later["rethink.check"]({ managerId: MID, role: "coder", brief: `Task: T-${s.step}`, description: "" })).held!;
    expect(held).toContain("is going round in circles");
    expect(held).not.toContain("rethink skip");
  });

  test("a bad note is refused with every problem and nothing is saved", async () => {
    const s = setup();
    expect(() => s.h["rethink.save"]({ taskId: s.step, text: noteText(Date.now(), 2), linksUnchecked: false, by: BY })).toThrow(/way/i);
    expect(() => s.h["rethink.save"]({ taskId: s.step, text: noteText(Date.now()), linksUnchecked: false, by: "coder" })).toThrow(/by must be/);
    expect(await s.h["rethink.list"]({})).toEqual({ items: [], record: { n: 0, worked: 0, said: 0 } });
    s.save();
    expect(await s.h["rethink.list"]({})).toMatchObject({ items: [{ taskId: s.top, title: "Web page in the window", notes: [{ ways: [{ state: "trying" }, {}, {}] }], skips: [] }] });
    expect(() => s.h["rethink.list"]({ taskId: 9999 })).toThrow("T-9999 not found");
  });

  test("with tasks off a check holds nothing and the other verbs say so", async () => {
    const h = rethinkHandlers({ db: null, mirror: async () => null, workers: () => [], log: () => undefined });
    expect(await h["rethink.check"]({ managerId: MID, role: "coder", brief: "Task: T-1", description: "" })).toEqual({});
    expect(() => h["rethink.new"]({ taskId: 1 })).toThrow("the task system is off");
  });
});
