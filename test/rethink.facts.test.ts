import { Database } from "bun:sqlite";
import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { factsOf, NO_FACTS, saidInCircles, workedOn }from "../src/rethink/rethink.facts.ts";
import { stuckOn } from "../src/rethink/rethink.rule.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { decisions } from "../src/tasks/tasks.decide.ts";
import { capture, fileRows } from "../src/tasks/tasks.inbox.ts";
import { addHistory, endRun, upsertRun, upsertTask } from "../src/tasks/tasks.store.ts";
import type { TrackLine } from "../src/verify/verify.types.ts";
import { fakeReg } from "./tasks.fixture.ts";

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const H = 3600_000;
const T0 = Date.UTC(2026, 11, 28, 1);
const NOW = T0 + 60 * H;

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "rethink-facts-"));
  dirs.push(dir);
  const db = openTasksDb(join(dir, "tasks.db"));
  const lines: TrackLine[] = [];
  const add = (parentId?: number, project = "-p") => upsertTask(db, { project, cwd: "/Users/a/Proj", title: "Web page", source: "owner", ...(parentId ? { parentId } : {}) }, "manager:m1", T0).task.id;
  const say = (taskId: number, h: number, text: string, uuid: string = crypto.randomUUID()) => {
    const id = capture(db, { managerId: "m1", project: "-p", cwd: "/p", uuid, text, channel: "web" }, T0 + h * H).id!;
    db.run("UPDATE task_inbox SET state = 'filed', task_id = ? WHERE id = ?", [taskId, id]);
    return uuid;
  };
  const run = (taskId: number, h: number, o: { role?: string; outcome?: string; evidence?: string; track?: Partial<TrackLine>[] } = {}) => {
    const rid = crypto.randomUUID();
    upsertRun(db, { managerId: "m1", runKey: rid, taskId, agentId: null, name: null, role: o.role ?? "coder", model: "opus", wstatus: "done", link: "explicit", rid, startedAt: T0 + (h - 1) * H });
    db.run("UPDATE task_runs SET ended_at = ?, outcome = ?, evidence = ? WHERE run_key = ?", [T0 + h * H, o.outcome ?? "verified", o.evidence ?? null, rid]);
    for (const t of o.track ?? []) lines.push({ at: new Date(T0 + h * H).toISOString(), role: "coder", model: "opus", rid, briefHash: "", outcome: "wrong", source: "status", ...t });
  };
  const facts = (taskId: number, at = NOW) => factsOf(db, taskId, at, () => lines);
  const stuck = (taskId: number, brief = "Goal: show the page") => stuckOn(facts(taskId), { taskId, role: "coder", brief, at: NOW }, NOW);
  return { db, add, say, run, facts, stuck };
}

test("words on the request and its steps count for a launch on another step", () => {
  const s = setup();
  const top = s.add();
  const [one, two] = [s.add(top), s.add(top)];
  s.run(one, 1);
  s.say(top, 2, "masih belum bisa");
  s.run(two, 3);
  s.say(one, 4, "tetap tidak muncul");
  expect(s.facts(two).request).toEqual({ id: top, title: "Web page" });
  expect(s.stuck(two)?.words.map((w) => w.text)).toEqual(["masih belum bisa", "tetap tidak muncul"]);
});

test("only his own words: no answer to a question, no app note, no quote of a reply, no secret", () => {
  const s = setup();
  const id = s.add();
  s.run(id, 1);
  const answer = s.say(id, 2, "Which one is still broken? , the second");
  s.db.run("INSERT INTO owner_questions (manager_id, project, text, asked_at, state, delivery_uuid) VALUES ('m1', '-p', 'Which?', 1, 'answered', ?)", [answer]);
  s.db.run("INSERT INTO task_inbox (manager_id, project, cwd, channel, msg_uuid, text, at, state, task_id) VALUES ('m1','-p','/p','web','app','[claude-manager] upload still failing',?,'filed',?)", [T0 + 3 * H, id]);
  s.say(id, 4, "masih gagal token=ghp_abcdefghijklmnopqrstuvwxyz0123456789");
  const { words } = s.facts(id);
  expect(words).toHaveLength(1);
  expect(words[0]!.text).toStartWith("masih gagal");
  expect(words[0]!.text).not.toContain("ghp_abc");
});

describe("he presses Not right yet", () => {
  /** Presses the button (or takes it back) at hour `h`; the task is done before, as the page only then shows it. */
  const press = (s: ReturnType<typeof setup>, id: number, h: number, o: { act?: "reopen" | "undo"; by?: string; why?: string } = {}) => {
    const act = o.act ?? "reopen";
    if (act === "reopen") s.db.run("UPDATE tasks SET status = 'done' WHERE id = ?", [id]);
    const reg = fakeReg([{ id: "m1", cwd: "/p", projectKey: "-p", brainKey: "-p", transcriptPath: null }]);
    const from = act === "reopen" ? "done" : "todo";
    decisions({ db: s.db, host: reg, log: () => undefined, now: () => T0 + h * H, budgetPaused: () => false }).decide({ id, act, from, by: o.by ?? "owner:loopback", ...(o.why ? { why: o.why } : {}) });
  };

  test("each press after finished work counts once, with his words or without", () => {
    const s = setup();
    const id = s.add();
    s.run(id, 1);
    press(s, id, 2);
    expect(s.stuck(id)).toBeNull();
    s.run(id, 3);
    addHistory(s.db, id, { kind: "field", field: "decision", new: "reopen", why: "tombolnya harus di kanan" }, "telegram:12", T0 + 4 * H);
    expect(s.stuck(id)).toMatchObject({ why: ["owner"], words: [{ text: "Not right yet" }, { text: "tombolnya harus di kanan" }] });
  });

  test("a press he took back and a manager's own reopening do not count", () => {
    const s = setup();
    const id = s.add();
    s.run(id, 1);
    press(s, id, 2, { why: "masih salah" });
    press(s, id, 2.1, { act: "undo" });
    expect(s.facts(id).words).toEqual([]);
    const other = s.add();
    s.run(other, 3);
    press(s, other, 4, { by: "manager:m1", why: "the check still fails" });
    expect(s.facts(other).words).toEqual([]);
  });

  test("the words of a press that were also sent as a message count once", () => {
    const s = setup();
    const id = s.add();
    s.run(id, 1);
    s.say(id, 1.99, "masih belum bisa");
    press(s, id, 2, { why: "masih belum bisa" });
    expect(s.facts(id).words).toHaveLength(1);
    s.say(id, 5, "masih belum bisa"); // hours later he says it again
    expect(s.facts(id).words).toHaveLength(2);
  });
});

test("a FAILED or reverted round failed; an inaccurate claim or a BLOCKED report did not", () => {
  const s = setup();
  const id = s.add();
  const brief = "Goal: read the window behind without raising it";
  s.run(id, 1, { outcome: "failed", track: [{ brief }] });
  s.run(id, 2, { track: [{ brief, source: "claims" }] });
  s.run(id, 3, { outcome: "failed", evidence: JSON.stringify({ status: "BLOCKED", files: [] }), track: [{ brief }] });
  expect(s.facts(id).rounds.map((r) => r.failedAt !== null)).toEqual([true, false, false]);
  expect(s.stuck(id, brief)).toBeNull();
  s.run(id, 4, { track: [{ brief, source: "revert" }] });
  expect(s.stuck(id, brief)?.why).toEqual(["failed"]);
});

test("a round BLOCKED, then resumed and DONE did not fail; FAILED did, and a failing review also when DONE", () => {
  const s = setup();
  const id = s.add();
  const done = JSON.stringify({ status: "DONE", files: [] });
  s.run(id, 1, { evidence: done, track: [{ source: "status" }] });
  s.run(id, 2, { evidence: JSON.stringify({ status: "FAILED", files: [] }), track: [{ source: "status" }] });
  s.run(id, 3, { evidence: done, track: [{ source: "review" }] });
  expect(s.facts(id).rounds.map((r) => r.failedAt !== null)).toEqual([false, true, true]);
});

/** He writes, the manager merges it into the request at hour `h`. */
function mergeSaid(s: ReturnType<typeof setup>, id: number, h: number, text: string, stillWrong: boolean) {
  const row = capture(s.db, { managerId: "m1", project: "-p", cwd: "/p", uuid: crypto.randomUUID(), text, channel: "web" }, T0 + h * H).id!;
  fileRows({ db: s.db, now: () => T0 + h * H }, { ids: [row], action: "merge", into: id, by: "manager:m1", stillWrong });
}

test("what the manager said decides: still wrong twice holds a coder, a new wish does not, whatever the words", () => {
  const s = setup();
  const [wrong, wish] = [s.add(), s.add()];
  for (const h of [1, 3]) {
    s.run(wrong, h);
    s.run(wish, h);
    mergeSaid(s, wrong, h + 1, "layarnya tetap putih", true);
    mergeSaid(s, wish, h + 1, "tolong tambah juga tombolnya", false);
  }
  expect(s.facts(wrong).words.map((w) => w.stillWrong)).toEqual([true, true]);
  expect(s.stuck(wrong)?.why).toEqual(["owner"]);
  expect(s.stuck(wish)).toBeNull();
});

test("the filing of a merge says the request goes in circles, not when it does not or a note is newer", () => {
  const s = setup();
  const id = s.add();
  const step = s.add(id);
  const merge = (h: number, text: string) => {
    const row = capture(s.db, { managerId: "m1", project: "-p", cwd: "/p", uuid: crypto.randomUUID(), text, channel: "web" }, T0 + h * H).id!;
    return fileRows({ db: s.db, now: () => T0 + h * H }, { ids: [row], action: "merge", into: step, by: "manager:m1", stillWrong: false });
  };
  s.run(id, 1);
  expect(merge(2, "kamu membuat rumit hal yang sederhana").circles).toBeUndefined();
  s.run(id, 3);
  expect(merge(4, "tambahkan tombol hapus").circles).toBeUndefined();
  s.run(id, 5);
  expect(merge(6, "kamu membuat rumit hal yang sederhana").circles).toBe(id);
  s.db.run("INSERT INTO rethink_notes (task_id, at, by, kind, why) VALUES (?, ?, 'manager:m1', 'skip', 'x')", [id, T0 + 7 * H]);
  expect(merge(8, "tambahkan tombol salin").circles).toBeUndefined();
});

test("a database without the still_wrong column still gives the words, and the words are guessed", () => {
  const s = setup();
  const id = s.add();
  for (const h of [1, 3]) {
    s.run(id, h);
    s.say(id, h + 1, "masih belum bisa");
  }
  s.db.run("ALTER TABLE task_inbox DROP COLUMN still_wrong");
  expect(s.facts(id).words).toEqual([{ at: T0 + 2 * H, text: "masih belum bisa" }, { at: T0 + 4 * H, text: "masih belum bisa" }]);
  expect(s.stuck(id)?.why).toEqual(["owner"]);
  expect(saidInCircles(s.db, id, NOW, () => [])).toBe(id);
});

test("repairs of one file count on this request only, also from a worktree and with another case of the folder", () => {
  const s = setup();
  const file = (path: string) => ({ evidence: JSON.stringify({ files: [path] }), track: [{ brief: "Goal: fix the lost row", outcome: "ok" as const, source: "claims" as const }] });
  for (const h of [1, 2, 3]) s.run(s.add(), h, file("src/rows.ts"));
  const id = s.add();
  const brief = "Goal: fix the doubled row\nOwn: src/rows.ts";
  expect(s.stuck(id, brief)).toBeNull();
  s.run(id, 4, file("/Users/a/proj/src/rows.ts"));
  s.run(s.add(id), 5, file("/Users/a/Proj/.claude/worktrees/x/src/rows.ts"));
  expect(s.stuck(id, brief)).toBeNull();
  s.run(id, 6, file("src/rows.ts"));
  expect(s.stuck(id, brief)).toMatchObject({ why: ["repaired"], file: { path: "src/rows.ts", times: 3 } });
});

test("the presses are read through the index by task, not through every change of that kind", () => {
  const s = setup();
  const id = s.add();
  const spy = spyOn(s.db, "query");
  s.facts(id);
  const sql = spy.mock.calls.map((c) => c[0]).find((q) => q.includes("FROM task_history"))!;
  spy.mockRestore();
  const plan = s.db.query<{ detail: string }, [number]>(`EXPLAIN QUERY PLAN ${sql}`).all(id).map((r) => r.detail).join("\n");
  expect(plan).toContain("task_history_task");
  expect(plan).not.toContain("task_history_status");
});

test("a broken evidence, no runs, no messages, an unknown task: no signal", () => {
  const s = setup();
  const id = s.add();
  expect(s.facts(id)).toMatchObject({ words: [], rounds: [], openedAt: 0 });
  s.run(id, 1, { evidence: "{oops" });
  expect(s.facts(id).rounds[0]!.files).toEqual([]);
  expect(s.stuck(id)).toBeNull();
  expect(s.facts(999_999)).toEqual(NO_FACTS);
  expect(s.stuck(999_999)).toBeNull();
});

test("a database of an older version has no signal and does not throw", () => {
  const empty = new Database(":memory:");
  expect(factsOf(empty, 1, NOW, () => [])).toEqual(NO_FACTS);
  empty.run("CREATE TABLE tasks (id INTEGER PRIMARY KEY, parent_id INTEGER, project TEXT, title TEXT, cwd TEXT)");
  empty.run("INSERT INTO tasks VALUES (1, NULL, '-p', 'Old', '/p')");
  expect(factsOf(empty, 1, NOW, () => [])).toEqual({ request: { id: 1, title: "Old" }, words: [], rounds: [], openedAt: 0 });
});

describe("a worker resumed for the fix", () => {
  /** One coder run that ends at 1 h, is resumed, and (unless still running) ends again. */
  function resumed() {
    const s = setup();
    const id = s.add();
    const run = { managerId: "m1", runKey: "k", taskId: id, agentId: null, name: null, role: "coder", model: "opus", wstatus: "running", link: "explicit" as const, rid: "r-resumed0", startedAt: T0 };
    const start = () => upsertRun(s.db, run);
    const end = (h: number) => endRun(s.db, "m1", "k", { outcome: "verified", endedAt: T0 + h * H, tokens: 1 });
    return { ...s, id, start, end };
  }

  test("his words before and after the resume are two complaints and hold a third coder", () => {
    const s = resumed();
    s.start(); s.end(1);
    s.say(s.id, 2, "masih error");
    s.start(); s.end(3);
    s.say(s.id, 4, "masih error");
    expect(s.facts(s.id).rounds[0]).toMatchObject({ ends: [T0 + H, T0 + 3 * H], endedAt: T0 + 3 * H });
    expect(s.stuck(s.id)?.words).toHaveLength(2);
  });

  test("only the first message: one complaint, not held", () => {
    const s = resumed();
    s.start(); s.end(1);
    s.say(s.id, 2, "masih error");
    s.start(); s.end(3);
    expect(s.stuck(s.id)).toBeNull();
  });

  test("two messages with no end between count once", () => {
    const s = resumed();
    s.start(); s.end(1);
    s.say(s.id, 2, "masih error");
    s.say(s.id, 2.1, "masih error juga");
    expect(s.stuck(s.id)).toBeNull();
  });

  test("still running: work had ended before his message", () => {
    const s = resumed();
    s.start();
    expect(workedOn(s.db, s.id, T0 + 2 * H)).toBe(false);
    s.end(1); s.start();
    expect(workedOn(s.db, s.id, T0 + 2 * H)).toBe(true);
    expect(workedOn(s.db, s.id, T0 + H)).toBe(false);
    expect(s.facts(s.id).rounds[0]).toMatchObject({ ends: [T0 + H], endedAt: null });
  });

  test("broken JSON reads like none, and a database without the column answers as before", () => {
    const s = resumed();
    s.start(); s.end(1);
    s.db.run("UPDATE task_runs SET ends = '{'");
    expect(s.facts(s.id).rounds[0]!.ends).toEqual([T0 + H]);
    expect(workedOn(s.db, s.id, T0 + 2 * H)).toBe(true);
    s.db.run("ALTER TABLE task_runs DROP COLUMN ends");
    expect(s.facts(s.id).rounds[0]!.ends).toEqual([T0 + H]);
    expect(workedOn(s.db, s.id, T0 + 2 * H)).toBe(true);
    expect(workedOn(s.db, s.id, T0 + H)).toBe(false);
  });
});
