import { beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clearGitDebtCache, gitDebt } from "../src/board/board.git.ts";
import { startBoard, type BoardDeps, type BoardReg } from "../src/board/board.host.ts";
import type { Journey } from "../src/board/journey.types.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import type { WorkerView } from "../src/host/workers.types.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { upsertRun, upsertTask } from "../src/tasks/tasks.store.ts";
import type { TaskStatus } from "../src/tasks/tasks.types.ts";
import { useTempHome } from "./test.home.ts";

// What the owner sees of the one status rule (work.state.ts) through the host: request cards, chat rows and the closing card.

const home = useTempHome();
const MID = "aaaaaaaa-0000-4000-8000-000000000001"; // test-only
const T0 = Date.parse("2026-12-01T10:00:00.000Z"); // test-only
const MIN = 60_000;
const iso = (at: number) => new Date(at).toISOString();

type Approval = ReturnType<BoardReg["approvalsOf"]>[number];

async function setup(deps: Partial<BoardDeps> = {}) {
  const cwd = mkdtempSync(join(tmpdir(), "cm-state-")); // not a git repo
  await gitDebt(cwd, () => {}, 10_000); // warm, so `summary` starts no background read
  const rec = { id: MID, cwd, brainKey: "bk", projectKey: "pk", status: "waiting", exit: null, lastEventAt: iso(T0) } as ManagerRecord;
  const live = { working: false, workers: [] as WorkerView[], approvals: [] as Approval[], shells: [] as { taskId: string; cmd: string; startedAt: number }[] };
  const logs: string[] = [];
  const db = openTasksDb(join(home.app, "tasks", "tasks.db"));
  const reg: BoardReg = { list: () => [rec], workerList: () => live.workers, approvalsOf: () => live.approvals, workNow: () => ({ working: live.working, last: "Edit", shells: live.shells }) };
  const board = startBoard({ reg, db, log: (l) => logs.push(l), now: () => T0, ...deps });
  let n = 0;
  const task = (title: string, status: TaskStatus, extra: Record<string, unknown> = {}) =>
    upsertTask(db, { project: "pk", cwd, title, source: "manager", managerId: MID, status, extId: `x${++n}`, ...extra }, "test", T0 + n).task;
  const request = (title: string, status: TaskStatus) => task(title, status, { kind: "request", source: "owner" });
  /** A run on `taskId`: open, or ended after `ran` minutes. */
  const run = (taskId: number, key: string, o: { ran?: number; ago?: number; agentId?: string | null; role?: string } = {}) => {
    const startedAt = T0 - (o.ago ?? o.ran ?? 0) * MIN;
    upsertRun(db, { managerId: MID, runKey: key, taskId, agentId: o.agentId ?? null, name: "coder", role: o.role ?? "coder", model: null, wstatus: o.ran ? "completed" : "running", link: "explicit", rid: null, startedAt });
    if (o.ran) db.run("UPDATE task_runs SET ended_at = ?, outcome = 'verified' WHERE run_key = ?", [startedAt + o.ran * MIN, key]);
  };
  const ask = (text: string, taskId: number | null = null) => db.run("INSERT INTO owner_questions (manager_id, project, task_id, text, asked_at) VALUES (?, 'pk', ?, ?, ?)", [MID, taskId, text, T0]);
  const filed = (taskId: number) => db.run("INSERT INTO task_inbox (manager_id, project, cwd, channel, msg_uuid, text, at, state, task_id) VALUES (?, 'pk', ?, 'web', ?, 'do it', ?, 'filed', ?)", [MID, cwd, `u${taskId}`, T0 + taskId, taskId]);
  const view = async () => board.handlers.board!({ managerId: MID }, undefined as never);
  const journeys = async () => new Map(((await view()).journeys ?? []).map((j): [string, Journey] => [j.title, j]));
  const close = async (args: Record<string, unknown> = {}) => (await board.handlers["board.close"]!({ managerId: MID, ...args }, undefined as never)).card;
  return { board, rec, live, logs, db, task, request, run, ask, filed, view, journeys, close };
}

beforeEach(() => clearGitDebtCache());

describe("request cards", () => {
  test("finished work with no steps, its run linked to the request itself: being checked, never 'Working' and 'Not started'", async () => {
    const s = await setup();
    const r = s.request("Rapikan halaman", "review");
    s.run(r.id, "k1", { ran: 12 });
    const j = (await s.journeys()).get("Rapikan halaman")!;
    expect(j.state).not.toBe("working");
    expect(j.total).toBe(1); // 0 steps is what the page calls "Not started"
    expect(j.steps).toMatchObject([{ title: "Rapikan halaman", state: "checking" }]);
    expect(j.work).toMatchObject({ state: "paused", reason: "check" });
    expect(j.eta).toBeNull();
  });

  test("a live run on the request itself is work under way; one never started says so", async () => {
    const s = await setup();
    s.run(s.request("Bangun login", "in_progress").id, "k1");
    s.request("Nanti saja", "todo");
    const js = await s.journeys();
    expect(js.get("Bangun login")).toMatchObject({ state: "working", total: 1, steps: [{ state: "now" }], work: { reason: "workers", workers: 1 } });
    expect(js.get("Nanti saja")).toMatchObject({ state: "next", total: 0, work: { state: "next", reason: "not-started" } });
  });

  test("T10: a request shows only its own steps, never other tasks made after it", async () => {
    const s = await setup();
    s.request("Perbaiki login", "todo");
    s.task("Hal lain", "in_progress");
    expect((await s.journeys()).get("Perbaiki login")!.steps).toEqual([]);
  });

  test("B9: an approval belongs to the one request whose helper asked; without a helper it is on no card", async () => {
    const s = await setup();
    const a = s.request("Satu", "in_progress");
    const b = s.request("Dua", "in_progress");
    s.run(a.id, "tu1", { agentId: "ag1" });
    s.run(b.id, "tu2"); // the host learned its agent id only after the run was stored
    s.live.workers = [{ taskId: "w2", toolUseId: "tu2", agentId: "ag2", type: "coder", description: "", status: "running", by: null, startedAt: iso(T0), lastTool: null, unsafe: false, transcriptPath: null }];
    const approval = (agentId?: string): Approval => ({ tool: "Bash", kind: "tool", createdAt: iso(T0), ...(agentId ? { agentId } : {}) });
    const waiting = async () => [...(await s.journeys()).values()].map((j) => [j.title, j.state, j.waiting]);
    s.live.approvals = [approval("ag1")];
    expect(await waiting()).toEqual([["Dua", "working", []], ["Satu", "waiting", ["Your approval for Bash"]]]);
    s.live.approvals = [approval("ag2")];
    expect(await waiting()).toEqual([["Dua", "waiting", ["Your approval for Bash"]], ["Satu", "working", []]]);
    s.live.approvals = [approval()];
    expect(await waiting()).toEqual([["Dua", "working", []], ["Satu", "working", []]]);
  });

  test("T9: helpers at work side by side count once, the longest; only steps to come add up", async () => {
    const s = await setup();
    const r = s.request("Paralel", "in_progress");
    const step = (title: string) => s.task(title, "in_progress", { parentId: r.id, assigneeRole: "coder" });
    s.run(step("a").id, "a", { ago: 8 });
    s.run(step("b").id, "b", { ago: 2 });
    s.task("c", "todo", { parentId: r.id, assigneeRole: "coder" });
    const old = s.task("old", "done");
    for (const n of [1, 2, 3]) s.run(old.id, `old${n}`, { ran: 10, ago: 60 });
    expect((await s.journeys()).get("Paralel")!.eta).toEqual({ minMin: 8 + 10, maxMin: 8 + 10, partial: false }); // not 2 + 8 + 10
  });

  test("a parked step and a filed question wait on the owner; nothing running gives no time left", async () => {
    const s = await setup();
    const r = s.request("Pilih warna", "in_progress");
    s.task("Pilih biru", "blocked", { parentId: r.id, assigneeName: "owner" });
    const q = s.request("Nama aplikasi", "in_progress");
    s.ask("Boleh pakai nama ini?", q.id);
    const js = await s.journeys();
    expect(js.get("Pilih warna")).toMatchObject({ state: "waiting", steps: [{ state: "waiting" }], waiting: ["Pilih biru"], eta: null, work: { reason: "parked" } });
    expect(js.get("Nama aplikasi")).toMatchObject({ state: "waiting", waiting: ["Boleh pakai nama ini?"], work: { reason: "question", asks: 1 } });
  });

  test("the chat's open turn works on the request he filed last, and a chat that failed holds what had started", async () => {
    const s = await setup();
    s.filed(s.request("Lama", "in_progress").id);
    s.filed(s.request("Baru", "todo").id);
    s.live.working = true;
    const js = await s.journeys();
    expect(js.get("Lama")).toMatchObject({ state: "paused", work: { reason: "quiet" } });
    expect(js.get("Baru")).toMatchObject({ state: "working", total: 1, work: { reason: "turn" } });
    s.live.working = false;
    Object.assign(s.rec, { status: "exited", exit: { code: 1, signal: null, at: iso(T0), reason: "crash", detail: "exit 1" } });
    const after = await s.journeys();
    expect(after.get("Lama")).toMatchObject({ state: "stuck", work: { state: "failed", reason: "crash", detail: "exit 1" } });
    expect(after.get("Baru")).toMatchObject({ state: "next" });
  });
});

describe("chat state", () => {
  test("list rows carry it fresh, not from the 10 s memo, and without free text; state(id) is the same view", async () => {
    const s = await setup();
    expect(s.board.summary(MID)!.state).toMatchObject({ state: "idle", reason: "ready" });
    s.live.working = true; // same instant, so the rest of the summary is still the memo
    expect(s.board.summary(MID)!.state).toMatchObject({ state: "working", reason: "turn" });
    s.live.working = false;
    s.ask("Lanjut?");
    expect(s.board.state(MID)).toMatchObject({ state: "waiting", reason: "question", asks: 1 });
    Object.assign(s.rec, { status: "exited", exit: { code: 1, signal: null, at: iso(T0), reason: "crash", detail: "/Users/x/secret" } });
    expect(s.board.state(MID)).toMatchObject({ state: "failed", reason: "crash", detail: "/Users/x/secret" });
    expect(s.board.summary(MID)!.state).toMatchObject({ state: "failed", reason: "crash" });
    expect(s.board.summary(MID)!.state).not.toHaveProperty("detail");
    expect(s.board.state("other")).toBeUndefined();
  });

  test("X14: a budget stop is the budget's pause only until it is lifted", async () => {
    const s = await setup();
    const exit = { code: null, signal: null, at: iso(T0), reason: "budget" as const };
    Object.assign(s.rec, { status: "suspended", exit });
    expect(s.board.state(MID)).toMatchObject({ state: "paused", reason: "budget" });
    Object.assign(s.rec, { exit: { ...exit, lifted: true } });
    expect(s.board.state(MID)).toMatchObject({ state: "paused", reason: "asleep" });
  });

  test("facts that cannot be read give no state and one log line, never a guess", async () => {
    const s = await setup();
    s.db.run("DROP TABLE owner_questions");
    expect(s.board.state(MID)).toBeUndefined();
    expect(s.logs.filter((l) => l.includes("no state"))).toHaveLength(1);
  });
});

describe("closing card", () => {
  test("B12: what is still open is split into next, to check and stuck, each with its list", async () => {
    const s = await setup();
    s.run(s.task("Sedang jalan", "in_progress").id, "k1");
    const [next, check, stuck] = [s.task("Berikutnya", "todo"), s.task("Lihat hasil", "review"), s.task("Macet", "blocked", { why: "no access" })];
    s.task("Pilih", "todo", { assigneeName: "owner" });
    const card = await s.close();
    expect(card.openBy).toEqual({
      next: [{ id: `T-${next.id}`, text: "Berikutnya" }], check: [{ id: `T-${check.id}`, text: "Lihat hasil" }], stuck: [{ id: `T-${stuck.id}`, text: "Macet" }],
    });
    expect(card.open).toBe(5); // the old total stays for the page as it is
    expect((await s.view()).steps.find((x) => x.text === "Pilih")).toMatchObject({ state: "next", parked: true });
  });

  test("questions found in the reply are handed on; a failure there never loses the card", async () => {
    const got: unknown[] = [];
    const s = await setup({ onAsks: (id, asks) => void got.push([id, asks]) });
    await s.close({ asks: [{ text: "Boleh saya lanjut?", recommend: "ya" }] });
    await s.close();
    await s.close({ asks: [{ text: 5 }, null] });
    expect(got).toEqual([[MID, [{ text: "Boleh saya lanjut?", recommend: "ya" }]]]);
    const bad = await setup({ onAsks: () => { throw new Error("disk full"); } });
    expect((await bad.close({ asks: [{ text: "Boleh?" }] })).state).toBe("done");
    expect(bad.logs.join("\n")).toContain("disk full");
  });
});
