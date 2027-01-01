import type { Database } from "bun:sqlite";
import { beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { briefLine, startBoard, shellsFromHook, SUMMARY_MEMO_MS, verifyFacts, type BoardReg } from "../src/board/board.host.ts";
import { readCard } from "../src/board/board.card.ts";
import { clearGitDebtCache } from "../src/board/board.git.ts";
import { CliError } from "../src/cli.error.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import type { WorkerView } from "../src/host/workers.types.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { listTasks, upsertRun, upsertTask } from "../src/tasks/tasks.store.ts";
import { writeRecord } from "../src/verify/verify.store.ts";
import type { ReportRecord } from "../src/verify/verify.types.ts";
import { useTempHome } from "./test.home.ts";

const home = useTempHome();
const MID = "aaaaaaaa-0000-4000-8000-000000000001"; // test-only
const T0 = Date.parse("2026-12-01T10:00:00.000Z"); // test-only
const MIN = 60_000;

const REC = (cwd: string): ManagerRecord => ({ id: MID, cwd, brainKey: "bk", projectKey: "pk", status: "working" }) as ManagerRecord;
const WORKER: WorkerView = { taskId: "ag1", toolUseId: "tu1", agentId: "ag1", type: "coder", name: "coder", description: "implement it", status: "running", by: null, startedAt: "", lastTool: "Bash", unsafe: false, transcriptPath: null, elapsedMin: 12, expectedMin: 45 };
const REPORT: ReportRecord = {
  v: 1, rid: "r-aaaa1111", key: MID, agentId: "aaaa1111bb", role: "coder", model: "", cwd: "/w", at: "2026-12-01T09:00:00.000Z", status: "DONE", briefHash: "0", files: [], commits: [],
  risk: { level: "high", reasons: ["auth"] }, checks: [], shape: { chars: 1, reshaped: false }, need: "verify", spot: false, blocks: 0, mgrOffset: 0, label: "[verify r-aaaa1111] coder: unchecked",
};

function setup(over: Partial<{ workers: WorkerView[]; approvals: { tool: string; agentId?: string }[]; working: boolean }> = {}) {
  const cwd = mkdtempSync(join(tmpdir(), "cm-board-")); // not a git repo: git debt is null with one log line
  const logs: string[] = [];
  let now = T0;
  const state = { workers: over.workers ?? [], approvals: over.approvals ?? [], working: over.working ?? true };
  const reg: BoardReg = {
    list: () => [REC(cwd)], workerList: () => state.workers, approvalsOf: () => state.approvals.map((a) => ({ kind: "tool", createdAt: new Date(T0).toISOString(), ...a })),
    workNow: () => ({ working: state.working, last: "Edit", shells: [{ taskId: "sh1", cmd: "bun test", startedAt: T0 - 3 * MIN }] }),
  };
  const db: Database = openTasksDb(join(home.app, "tasks", "tasks.db"));
  const board = startBoard({ reg, db, log: (l) => logs.push(l), now: () => now });
  const task = (title: string, status: "todo" | "in_progress" | "blocked", extra: Record<string, unknown> = {}) =>
    upsertTask(db, { project: "pk", cwd, title, source: "manager", managerId: MID, status, ...extra }, "test", T0).task;
  return { board, db, logs, state, task, tick: (ms: number) => (now += ms), cwd };
}

/** `list` starts a background git read for a cold cwd; let it land (its failure line for a non-repo is its last act) so no git outlives the test (the leak guard fails the next test). */
async function landed(logs: string[]): Promise<void> {
  for (const end = Date.now() + 10_000; !logs.some((l) => l.startsWith("board.git:")); await Bun.sleep(10)) if (Date.now() > end) throw new Error("the background git read never landed");
}

beforeEach(() => clearGitDebtCache());

describe("board verb", () => {
  test("a helper resumed for another task shows under the task it works on now", async () => {
    const s = setup({ workers: [WORKER] });
    const a = s.task("Add login", "todo");
    const b = s.task("Write docs", "in_progress");
    const run = { managerId: MID, agentId: "ag1", name: "coder", role: "coder", model: null, wstatus: "running", link: "explicit" as const, rid: null };
    upsertRun(s.db, { ...run, runKey: "tu1", taskId: a.id, startedAt: T0 });
    s.db.run("UPDATE task_runs SET ended_at = ?, outcome = 'verified'", [T0]);
    upsertRun(s.db, { ...run, runKey: `tu1@T-${b.id}`, taskId: b.id, startedAt: T0 + MIN });
    const board = await s.board.handlers.board!({ managerId: MID }, undefined as never);
    expect(board.now.find((r) => r.kind === "worker")?.task).toBe(`T-${b.id} Write docs`);
  });

  test("gathers tasks as steps, the manager, worker (with its task) and shell rows, questions and unverified reports", async () => {
    const s = setup({ workers: [WORKER], approvals: [{ tool: "Bash" }] });
    const a = s.task("Add login", "in_progress");
    s.task("Write docs", "todo");
    upsertRun(s.db, { managerId: MID, runKey: "tu1", taskId: a.id, agentId: "ag1", name: "coder", role: "coder", model: null, wstatus: "running", link: "explicit", rid: null, startedAt: T0 });
    writeRecord(REPORT);
    const b = await s.board.handlers.board!({ managerId: MID }, undefined as never);
    expect(b.steps.map((x) => [x.id, x.state])).toEqual([[`T-${a.id}`, "doing"], [`T-${a.id + 1}`, "next"]]);
    expect(b.now.map((r) => [r.kind, r.who])).toEqual([["manager", "manager"], ["worker", "coder"], ["shell", "shell"]]);
    expect(b.now.find((r) => r.kind === "shell")?.taskId).toBe("sh1"); // the row names its shell
    expect(b.now[0]).toMatchObject({ last: "Edit" });
    expect(b.now[1]).toMatchObject({ task: `T-${a.id} Add login`, last: "Bash", elapsedMin: 12, expectedMin: 45 });
    expect(b.now[2]).toMatchObject({ last: "bun test", elapsedMin: 3 });
    expect(b.debt.map((d) => d.kind).sort()).toEqual(["question", "unverified"]);
    expect(b.debt.find((d) => d.kind === "question")?.text).toContain("Bash");
    expect(s.logs.join("\n")).toContain("no git debt");
  });

  test("each step says where it comes from; the task list can leave out his requests", async () => {
    const s = setup();
    const ask = s.task("Make the login", "todo", { source: "owner" });
    const piece = s.task("Add the form", "todo", { parentId: ask.id });
    const plan = s.task("Search plan", "todo", { kind: "plan" });
    const planned = s.task("Index files", "todo", { parentId: plan.id });
    const noted = s.task("Fix the note", "todo", { source: "brain" });
    const own = s.task("Tidy the tests", "todo", { source: "auto" });
    const b = await s.board.handlers.board!({ managerId: MID }, undefined as never);
    const from = Object.fromEntries(b.steps.map((x) => [x.id, x.from]));
    expect(from[`T-${ask.id}`]).toEqual({ kind: "own" });
    expect(from[`T-${piece.id}`]).toEqual({ kind: "request", id: ask.id, title: "Make the login" });
    expect(from[`T-${planned.id}`]).toEqual({ kind: "plan", title: "Search plan" });
    expect(from[`T-${noted.id}`]).toEqual({ kind: "notes" });
    expect(from[`T-${own.id}`]).toEqual({ kind: "manager" });
    const list = listTasks(s.db, { managerId: MID, requests: "hide" });
    expect(list.items.map((i) => i.id)).not.toContain(ask.id);
    expect(list.items.find((i) => i.id === piece.id)!.from).toEqual(from[`T-${piece.id}`]!);
    expect(list.counts.todo).toBe(5);
    expect(listTasks(s.db, { managerId: MID }).items.map((i) => i.id)).toContain(ask.id);
  });

  test("an unknown manager is not_found", async () => {
    const s = setup();
    const err = await Promise.resolve(s.board.handlers.board!({ managerId: "nope" }, undefined as never)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CliError);
    expect((err as CliError).reason).toBe("not_found");
  });
});

describe("board.close", () => {
  test("builds the card from the board, saves it 0600, and the next board carries it as the last card", async () => {
    const s = setup({ working: true });
    const t = s.task("Add login", "in_progress");
    const { card } = await s.board.handlers["board.close"]!({ managerId: MID, backgroundTasks: [{ task_id: "b2", task_type: "local_bash", description: "npm run watch" }] }, undefined as never);
    expect(card.state).toBe("open"); // a shell and an unfinished step
    expect(card.done).toEqual([]);
    expect(card.next).toEqual([]);
    expect(readCard(MID)).toEqual(card);
    expect(statSync(join(home.app, "board", MID, "card.json")).mode & 0o777).toBe(0o600);
    const b = await s.board.handlers.board!({ managerId: MID }, undefined as never);
    expect(b.card).toEqual(card);
    expect(b.steps[0]?.id).toBe(`T-${t.id}`);
  });

  test("a card with no debt and nothing open is done; an open verify record is board debt, not a card", async () => {
    const s = setup({ working: true });
    s.state.workers = [];
    const noShell = startBoard({ reg: { list: () => [REC(s.cwd)], workerList: () => [], approvalsOf: () => [], workNow: () => ({ working: true, last: "thinking", shells: [] }) }, db: s.db, log: () => {} });
    expect((await noShell.handlers["board.close"]!({ managerId: MID }, undefined as never)).card.state).toBe("done");
    writeRecord(REPORT);
    expect((await noShell.handlers["board.close"]!({ managerId: MID }, undefined as never)).card).toMatchObject({ state: "done", debt: [] });
    expect((await noShell.handlers.board!({ managerId: MID }, undefined as never)).debt).toMatchObject([{ kind: "unverified", ref: "r-aaaa1111" }]);
  });
});

describe("human card text", () => {
  const RAW = /\[verify|\br-[0-9a-f]{8}\b|\bT-\d+\b|\w=\S/;
  test("an unverified report is a sentence plus facts, linked to its task's title, with no ids or key=value", async () => {
    const s = setup({ working: false });
    const t = s.task("Add login", "in_progress");
    upsertRun(s.db, { managerId: MID, runKey: "tu9", taskId: t.id, agentId: "aaaa1111bb", name: "coder", role: "coder", model: null, wstatus: "done", link: "explicit", rid: "r-aaaa1111", startedAt: T0 });
    writeRecord({ ...REPORT, model: "claude-opus-5-5", checks: [
      { claim: { kind: "tests", text: "tests pass" }, verdict: "verified" }, { claim: { kind: "build", text: "build ok" }, verdict: "untraced" }, { claim: { kind: "fixed", text: "fixed r-aaaa1111" }, verdict: "contradicted" },
    ] });
    const b = await s.board.handlers.board!({ managerId: MID }, undefined as never);
    const d = b.debt.find((x) => x.kind === "unverified")!;
    expect(d.ref).toBe("r-aaaa1111");
    expect(d.text).toBe("Unverified: coder report (opus) for Add login");
    expect(d.verify).toEqual({ who: "coder", model: "opus", risk: "high", reasons: ["auth"], verified: 1, claims: 3, task: "Add login", issue: '"fixed" is contradicted by the worker\'s own run' });
    for (const x of [d.text, d.verify!.issue!, d.verify!.task!]) expect(x).not.toMatch(RAW);
  });

  test("an unlinked DONE report is a Done line from its brief, never its role and id", async () => {
    const s = setup({ working: false });
    const quiet = startBoard({ reg: { list: () => [REC(s.cwd)], workerList: () => [], approvalsOf: () => [], workNow: () => ({ working: false, last: "", shells: [] }) }, db: s.db, log: () => {}, now: () => T0 });
    writeRecord({ ...REPORT, need: "none", brief: "Task: fix the login redirect for r-bbbb2222\nmore detail" });
    const { card } = await quiet.handlers["board.close"]!({ managerId: MID }, undefined as never);
    expect(card.done).toEqual(["fix the login redirect for"]);
    for (const x of card.done) expect(x).not.toMatch(RAW);
  });

  test("briefLine and verifyFacts fall back to plain words", () => {
    expect(briefLine({ ...REPORT, brief: undefined })).toBe("Coder finished a task");
    expect(briefLine({ ...REPORT, role: "", brief: "   \n" })).toBe("Worker finished a task");
    expect(briefLine({ ...REPORT, brief: "a".repeat(200) }).length).toBeLessThanOrEqual(80);
    expect(verifyFacts({ ...REPORT, model: "" })).toEqual({ who: "coder", model: "", risk: "high", reasons: ["auth"], verified: 0, claims: 0 });
  });
});

describe("journeys", () => {
  const request = (s: ReturnType<typeof setup>, title: string, extra: Record<string, unknown> = {}) =>
    upsertTask(s.db, { project: "pk", cwd: s.cwd, title, source: "owner", managerId: MID, kind: "request", status: "in_progress", ...extra }, "test", T0).task;
  const finished = (s: ReturnType<typeof setup>, taskId: number, key: string, min: number) => {
    upsertRun(s.db, { managerId: MID, runKey: key, taskId, agentId: null, name: "coder", role: "coder", model: null, wstatus: "done", link: "explicit", rid: null, startedAt: T0 - 60 * MIN });
    s.db.run("UPDATE task_runs SET ended_at = ?, outcome = 'verified' WHERE run_key = ?", [T0 - 60 * MIN + min * MIN, key]);
  };

  test("the board verb carries the request's journey with measured time left; the list summary and a board with no request carry none", async () => {
    const s = setup();
    expect((await s.board.handlers.board!({ managerId: MID }, undefined as never)).journeys).toBeUndefined();
    const r = request(s, "Rapikan halaman Aktivitas");
    const a = s.task("Tulis filter", "in_progress", { parentId: r.id, assigneeRole: "coder", extId: "a" });
    s.task("Pasang tampilan", "todo", { parentId: r.id, assigneeRole: "coder", extId: "b" });
    for (const [i, min] of [10, 12, 20].entries()) finished(s, a.id, `old${i}`, min);
    upsertRun(s.db, { managerId: MID, runKey: "now", taskId: a.id, agentId: "ag1", name: "coder", role: "coder", model: null, wstatus: "running", link: "explicit", rid: null, startedAt: T0 });
    const b = await s.board.handlers.board!({ managerId: MID }, undefined as never);
    expect(b.journeys).toHaveLength(1);
    const j = b.journeys![0]!;
    expect(j).toMatchObject({ requestId: r.id, title: "Rapikan halaman Aktivitas", state: "working", done: 0, total: 2, waiting: [] });
    expect(j.steps.map((x) => x.state)).toEqual(["now", "next"]);
    expect(j.eta).toEqual({ minMin: 12 + 12, maxMin: 20 + 20, partial: false }); // median 12 min, p90 20 min; the running step has run 0 min
    expect(s.board.summary(MID)).not.toHaveProperty("journeys");
  });

  test("no finished runs: no time left", async () => {
    const s = setup({ working: false });
    const r = request(s, "Perbaiki login", { status: "todo" });
    s.task("Satu", "todo", { assigneeRole: "coder", extId: "x", parentId: r.id });
    const j = (await s.board.handlers.board!({ managerId: MID }, undefined as never)).journeys![0]!;
    expect([j.total, j.eta]).toEqual([1, null]);
  });

  test("an unreadable task read is one log line and the board still answers", async () => {
    const s = setup({ working: false });
    request(s, "Perbaiki login");
    s.db.run("DROP TABLE task_history");
    const b = await s.board.handlers.board!({ managerId: MID }, undefined as never);
    expect(b.journeys).toBeUndefined();
    expect(s.logs.join("\n")).toContain("no journeys");
  });

  test("topics name each request, closed ones too, with its steps, its open runs and those that ended", async () => {
    const s = setup({ working: false });
    expect((await s.board.handlers.board!({ managerId: MID }, undefined as never)).topics).toBeUndefined();
    const named = request(s, "Rapikan halaman Aktivitas", { status: "done", extId: "r1" });
    s.db.run("UPDATE tasks SET label = 'Halaman rapi' WHERE id = ?", [named.id]);
    const plain = request(s, "Perbaiki login yang gagal terus di ponsel", { extId: "r2" });
    const step = s.task("Satu langkah", "in_progress", { parentId: plain.id, extId: "s" });
    request(s, "Permintaan chat lain", { managerId: "other", extId: "r3" });
    for (const [runKey, taskId] of [["own", plain.id], ["step", step.id], ["ended", step.id]] as const) {
      upsertRun(s.db, { managerId: MID, runKey, taskId, agentId: null, name: "coder", role: "coder", model: null, wstatus: "running", link: "explicit", rid: null, startedAt: T0 });
    }
    s.db.run("UPDATE task_runs SET ended_at = ? WHERE run_key = 'ended'", [T0]);
    const { topics } = await s.board.handlers.board!({ managerId: MID }, undefined as never);
    expect(topics!.map((t) => ({ ...t, runs: t.runs.toSorted() }))).toEqual([
      // A cut name never ends on a connecting word ("yang").
      { id: plain.id, name: "Perbaiki login", title: "Perbaiki login yang gagal terus di ponsel", from: T0, hue: 1, steps: [step.id], runs: ["ended", "own", "step"] },
      { id: named.id, name: "Halaman rapi", title: "Rapikan halaman Aktivitas", from: T0, to: T0, hue: 0, steps: [], runs: [] },
    ]);
  });

  test("topics keep the newest 50 requests and older open ones, and a request keeps its colour while more come in", async () => {
    const s = setup({ working: false });
    // The first is closed, the second still open: both are older than the newest 50.
    const ids = Array.from({ length: 52 }, (_, i) => request(s, `Permintaan nomor ${i}`, { extId: `n${i}`, ...(i === 0 ? { status: "done" } : {}) }).id);
    const read = async () => (await s.board.handlers.board!({ managerId: MID }, undefined as never)).topics!;
    const before = await read();
    expect(before.map((t) => t.id)).toEqual(ids.slice(1).reverse());
    expect(before.at(-1)!.hue).toBe(1);
    request(s, "Permintaan paling baru", { extId: "last" });
    expect((await read()).find((t) => t.id === ids[10])!.hue).toBe(before.find((t) => t.id === ids[10])!.hue);
  });
});

describe("summary (list)", () => {
  test("is a one-line summary, memoised for SUMMARY_MEMO_MS, and undefined for an unknown manager", async () => {
    const s = setup({ workers: [WORKER] });
    s.task("Add login", "in_progress");
    const first = s.board.summary(MID)!;
    expect(first.line).not.toContain("\n");
    expect(first.line.length).toBeLessThanOrEqual(120);
    expect(first).toMatchObject({ total: 1, done: 0, debt: 0, card: null });
    s.task("More", "todo");
    expect(s.board.summary(MID)).toEqual(first); // memo
    s.tick(SUMMARY_MEMO_MS + 1);
    expect(s.board.summary(MID)!.total).toBe(2);
    expect(s.board.summary("other")).toBeUndefined();
    await landed(s.logs);
  });

  test("never waits on git: a non-repo cwd gives no git debt and no log line from list", async () => {
    const s = setup();
    s.board.summary(MID);
    expect(s.logs).toEqual([]);
    await landed(s.logs);
  });
});

describe("shellsFromHook", () => {
  test("keeps shells, drops Agent tasks and junk, names the command", () => {
    const rows = shellsFromHook([{ task_id: "a", task_type: "local_agent", description: "worker" }, { task_id: "b", task_type: "local_bash", description: "bun test", started_at: T0 - 5 * MIN }, "junk", null], T0);
    expect(rows).toEqual([{ kind: "shell", who: "shell", task: "", last: "bun test", elapsedMin: 5, stalled: false }]);
    expect(shellsFromHook(undefined, T0)).toEqual([]);
  });
});

describe("turn debt carried over", () => {
  test("an unverified task is debt on the board after its card, until the next clean close replaces it", async () => {
    const s = setup({ working: false });
    const t = s.task("Ship it", "in_progress");
    s.db.run("UPDATE tasks SET status = 'done', unverified = 1, done_at = ? WHERE id = ?", [T0, t.id]);
    s.tick(MIN);
    const quiet = startBoard({ reg: { list: () => [REC(s.cwd)], workerList: () => [], approvalsOf: () => [], workNow: () => ({ working: false, last: "thinking", shells: [] }) }, db: s.db, log: () => {}, now: () => T0 + 2 * MIN });
    const close = async () => (await quiet.handlers["board.close"]!({ managerId: MID }, undefined as never)).card;
    const board = async () => quiet.handlers.board!({ managerId: MID }, undefined as never);
    const first = await close();
    expect(first.done).toEqual(["Ship it"]);
    expect(first.debt).toEqual([]); // internal: not on the owner's card
    expect(first.internalDebt?.[0]?.text).toBe("Ship it was closed on an unverified report");
    expect(first.internalDebt?.map((d) => d.ref)).toEqual([`T-${t.id}`]);
    expect((await board()).debt.map((d) => d.ref)).toEqual([`T-${t.id}`]); // carried: the board keeps it for the work overview
    s.tick(MIN);
    const second = await close();
    expect(second).toMatchObject({ state: "done", done: [], debt: [] }); // not re-listed, a clean close
    expect((await board()).debt).toEqual([]);
  });
});
