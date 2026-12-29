import { Database } from "bun:sqlite";
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { factsOf } from "../src/rethink/rethink.facts.ts";
import { stuckOn } from "../src/rethink/rethink.rule.ts";
import { currentNote, endTrial, newNote, recordOf, saveNote, skipNote, tryWay, viewOf } from "../src/rethink/rethink.store.ts";
import type { Note } from "../src/rethink/rethink.types.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { capture } from "../src/tasks/tasks.inbox.ts";
import { upsertRun, upsertTask } from "../src/tasks/tasks.store.ts";

const dirs: string[] = [];
const savedHome = process.env.CLAUDE_MANAGER_HOME;
afterAll(() => {
  dirs.forEach((d) => rmSync(d, { recursive: true, force: true }));
  if (savedHome === undefined) delete process.env.CLAUDE_MANAGER_HOME;
  else process.env.CLAUDE_MANAGER_HOME = savedHome;
});
const BY = "manager:m1";
const H = 3600_000;
const T0 = Date.UTC(2026, 11, 28, 1);

const NOTE: Note = {
  why: "Every try only moved the scroll code around.", rootCause: "The page is drawn by a window behind.",
  sources: [{ date: "2026-11-12", url: "https://webkit.org/1", says: "a flag" }],
  ways: [1, 2, 3].map((n) => ({ n, name: `way ${n}`, chance: n * 20, cost: "1 h", proof: "look", unusual: n === 3 })),
  firstTrial: { way: 1, worksWhen: "it scrolls", stopWhen: "1 hour" },
};

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "rethink-store-"));
  dirs.push(dir);
  process.env.CLAUDE_MANAGER_HOME = dir; // the track record is read from here: there is none
  const path = join(dir, "tasks.db");
  const db = openTasksDb(path);
  const add = (parentId?: number) => upsertTask(db, { project: "-p", cwd: "/p", title: "Web page", source: "owner", ...(parentId ? { parentId } : {}) }, BY, T0).task.id;
  const top = add();
  const step = add(top);
  const say = (h: number, text = "masih belum bisa") => {
    const id = capture(db, { managerId: "m1", project: "-p", cwd: "/p", uuid: crypto.randomUUID(), text, channel: "web" }, T0 + h * H).id!;
    db.run("UPDATE task_inbox SET state = 'filed', task_id = ? WHERE id = ?", [top, id]);
  };
  const run = (h: number) => {
    const key = crypto.randomUUID();
    upsertRun(db, { managerId: "m1", runKey: key, taskId: step, agentId: null, name: null, role: "coder", model: "opus", wstatus: "done", link: "explicit", rid: null, startedAt: T0 + (h - 1) * H });
    db.run("UPDATE task_runs SET ended_at = ?, outcome = 'verified' WHERE run_key = ?", [T0 + h * H, key]);
  };
  const stuck = (h: number) => stuckOn(factsOf(db, step, T0 + h * H, () => []), { taskId: step, role: "coder", brief: "Goal: show the page", at: T0 + h * H }, T0 + h * H);
  const history = () => db.query<{ new: string; by: string }, [number]>("SELECT new, by FROM task_history WHERE task_id = ? AND field = 'rethink' ORDER BY id").all(top).map((r) => r.new);
  const loop = () => { run(1); say(2); run(3); say(4); };
  return { path, db, top, step, say, run, stuck, history, loop };
}

test("a note opens the way again; one more complaint after more work closes it, with only the new words", () => {
  const s = setup();
  s.loop();
  expect(s.stuck(5)?.words).toHaveLength(2);
  saveNote(s.db, s.step, NOTE, BY, T0 + 5 * H);
  expect(s.stuck(6)).toBeNull();
  s.run(7);
  s.say(8, "tetap tidak muncul");
  expect(s.stuck(9)?.words.map((w) => w.text)).toEqual(["tetap tidak muncul"]);
  endTrial(s.db, s.step, 1, "worked", "the page scrolls now", BY, T0 + 9 * H);
  expect(s.stuck(9)?.why).toEqual(["owner"]); // a way that worked does not silence him
});

test("a skip opens it once until the next note", () => {
  const s = setup();
  s.loop();
  skipNote(s.db, s.step, "a new wish on an old request", BY, T0 + 5 * H);
  expect(s.stuck(6)).toBeNull();
  expect(() => skipNote(s.db, s.top, "and one more new wish", BY, T0 + 6 * H)).toThrow(/skipped already since its last note/);
  saveNote(s.db, s.top, NOTE, BY, T0 + 7 * H);
  skipNote(s.db, s.top, "token=ghp_abcdefghijklmnopqrstuvwxyz0123456789 is new", BY, T0 + 8 * H);
  const { skips } = viewOf(s.db, s.step);
  expect(skips.map((k) => k.at)).toEqual([T0 + 8 * H, T0 + 5 * H]);
  expect(skips[0]!.why).not.toContain("ghp_abc");
});

test("the view of a note, from any step and after opening the database again", () => {
  const s = setup();
  saveNote(s.db, s.step, NOTE, BY, T0, true);
  s.db.close();
  const { notes } = viewOf(openTasksDb(s.path), s.top);
  expect(notes).toEqual([{ id: 1, at: T0, rootCause: NOTE.rootCause, sources: NOTE.sources, firstTrial: NOTE.firstTrial, linksUnchecked: true, ways: NOTE.ways.map((w) => ({ ...w, state: w.n === 1 ? "trying" as const : "open" as const })) }]);
});

test("a row whose sources are not a list reads as none", () => {
  const s = setup();
  saveNote(s.db, s.top, NOTE, BY, T0);
  for (const damaged of ["null", "7", '{"a":1}', '"x"', "{oops"]) {
    s.db.run("UPDATE rethink_notes SET sources = ?", [damaged]);
    expect(currentNote(s.db, s.top)!.sources).toEqual([]);
  }
});

test("one way failed and another is open: it may be tried, which counts as a new start", () => {
  const s = setup();
  s.loop();
  saveNote(s.db, s.top, NOTE, BY, T0 + 5 * H);
  expect(() => tryWay(s.db, s.top, 2, BY, T0 + 6 * H)).toThrow(/way 1 is on trial/);
  s.run(7);
  s.say(8);
  endTrial(s.db, s.top, 1, "failed", "the page stayed white", BY, T0 + 9 * H);
  expect(s.stuck(9)?.why).toEqual(["owner"]);
  expect(tryWay(s.db, s.top, 2, BY, T0 + 9 * H).ways.map((w) => w.state)).toEqual(["failed", "trying", "open"]);
  expect(s.stuck(10)).toBeNull();
  expect(currentNote(s.db, s.top)!.ways[0]!.learned).toBe("the page stayed white");
  expect(s.history()).toEqual(["thought again; trying way 1: way 1", "way 1 failed: way 1", "trying way 2: way 2"]);
});

test("two failed ways need a new note, and its template asks which belief they share", () => {
  const s = setup();
  saveNote(s.db, s.top, NOTE, BY, T0);
  endTrial(s.db, s.top, 1, "failed", "the page stayed white", BY, T0 + 1);
  expect(newNote(s.db, s.step, T0 + 2)).not.toContain("Which belief");
  tryWay(s.db, s.top, 2, BY, T0 + 2);
  endTrial(s.db, s.top, 2, "failed", "the page stayed white again", BY, T0 + 3);
  expect(() => tryWay(s.db, s.top, 3, BY, T0 + 4)).toThrow(/two ways failed, so a new note is needed/);
  expect(newNote(s.db, s.step, T0 + 5)).toContain("Two ways failed (way 1; way 2). Which belief do they share?");
  expect(newNote(s.db, s.step, T0 + 5)).toStartWith(`# Rethink T-${s.top}: Web page`);
});

test("what cannot be done says why and changes nothing", () => {
  const s = setup();
  expect(() => tryWay(s.db, s.top, 1, BY, T0)).toThrow(/has no note yet/);
  saveNote(s.db, s.top, NOTE, BY, T0);
  expect(() => endTrial(s.db, s.top, 9, "worked", "it works well", BY, T0)).toThrow(/has no way 9; it has 1, 2, 3/);
  expect(() => endTrial(s.db, s.top, 2, "worked", "it works well", BY, T0)).toThrow(/way 2 is not on trial/);
  expect(() => endTrial(s.db, s.top, 1, "worked", " ", BY, T0)).toThrow(/--learned needs one sentence/);
  endTrial(s.db, s.top, 1, "failed", "it stayed white", BY, T0);
  expect(() => endTrial(s.db, s.top, 1, "worked", "it works well", BY, T0)).toThrow(/not on trial \(failed\)/);
  expect(() => tryWay(s.db, s.top, 1, BY, T0)).toThrow(/tried already and failed/);
  for (const act of [() => saveNote(s.db, 999, NOTE, BY, T0), () => skipNote(s.db, 999, "a new wish here", BY, T0), () => newNote(s.db, 999, T0)]) expect(act).toThrow(/T-999 not found/);
  expect(s.history()).toHaveLength(2);
});

test("a new note sets the way of the older one aside; the record counts only trials that ended", () => {
  const s = setup();
  expect(recordOf(s.db)).toEqual({ n: 0, worked: 0, said: 0 });
  saveNote(s.db, s.top, NOTE, BY, T0);
  saveNote(s.db, s.top, NOTE, BY, T0 + 1);
  expect(viewOf(s.db, s.top).notes.map((n) => n.ways[0]!.state)).toEqual(["trying", "open"]);
  endTrial(s.db, s.top, 1, "failed", "it stayed white", BY, T0 + 2);
  tryWay(s.db, s.top, 2, BY, T0 + 3);
  endTrial(s.db, s.top, 2, "worked", "it scrolls now", BY, T0 + 4);
  expect(recordOf(s.db)).toEqual({ n: 2, worked: 1, said: 30 });
  expect(newNote(s.db, s.top, T0 + 5)).not.toContain("Your estimates");
  saveNote(s.db, s.top, { ...NOTE, firstTrial: { ...NOTE.firstTrial, way: 3 } }, BY, T0 + 5);
  endTrial(s.db, s.top, 3, "worked", "it scrolls now", BY, T0 + 6);
  expect(newNote(s.db, s.top, T0 + 7)).toContain("? Your estimates so far: said 40 % on average, 2 of 3 worked.");
});

test("a database without the tables, or an unknown task, shows nothing", () => {
  const old = new Database(":memory:");
  expect(viewOf(old, 1)).toEqual({ notes: [], skips: [] });
  expect(recordOf(old)).toEqual({ n: 0, worked: 0, said: 0 });
  const s = setup();
  expect(viewOf(s.db, 999)).toEqual({ notes: [], skips: [] });
  s.db.run("DROP TABLE rethink_ways");
  s.db.run("DROP TABLE rethink_notes");
  s.loop();
  expect(viewOf(s.db, s.top)).toEqual({ notes: [], skips: [] });
  expect(s.stuck(5)?.why).toEqual(["owner"]);
});
