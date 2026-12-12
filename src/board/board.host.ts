import type { Database } from "bun:sqlite";
import { readBrain } from "../brain/brain.store.ts";
import { CliError } from "../cli.error.ts";
import type { HostHandlers } from "../host/host.socket.ts";
import type { ManagerRecord } from "../host/host.types.ts";
import type { ShellRow } from "../host/workers.shells.ts";
import type { WorkerView } from "../host/workers.types.ts";
import { watchOf } from "../supervise/watchdog.tick.ts";
import { listTasks, openRuns } from "../tasks/tasks.store.ts";
import { OPEN_STATUSES } from "../tasks/tasks.types.ts";
import { listRecords } from "../verify/verify.store.ts";
import type { ReportRecord } from "../verify/verify.types.ts";
import { buildBoard, boardSummary, buildCard } from "./board.build.ts";
import { readCard, saveCard } from "./board.card.ts";
import { cachedGitDebt, gitDebt } from "./board.git.ts";
import { BOARD_LINE_MAX, CARD_NEXT_MAX, type Board, type BoardGit, type BoardInput, type BoardSummary, type BoardTask, type Card, type NowRow } from "./board.types.ts";

// The Work board inside the host (workboard spec §2): gathers a manager's tasks, workers, shells, verify records, approvals and git
// debt into a BoardInput, serves the `board` and `board.close` verbs, and gives `list` a memoised one-line summary.

/** `list` summaries are reused this long (cached git only, so a list never waits on git). */
export const SUMMARY_MEMO_MS = 10_000;
/** Most tasks of a manager the board reads: the store's page maximum. */
const TASKS_READ = 200;
/** Done tasks of a manager looked at when picking the ones since the previous card. */
const DONE_READ = 50;
const MIN_MS = 60_000;
const RUNNING = new Set(["running", "stopping"]);

/** The registry as the board sees it. */
export interface BoardReg {
  list(): ManagerRecord[];
  workerList(id: string): WorkerView[];
  approvalsOf(id: string): { tool: string }[];
  workNow(id: string): { working: boolean; last: string; shells: ShellRow[] };
}

export interface BoardDeps {
  reg: BoardReg;
  /** The tasks database; null when the task system is off (the board then has no steps). */
  db: Database | null;
  log: (line: string) => void;
  now?: () => number;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown): string => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, BOARD_LINE_MAX) : "");

/** Shell rows from the Stop hook's `background_tasks` (a terminal manager's shells): every entry that is not an Agent task. */
export function shellsFromHook(tasks: unknown, now: number): NowRow[] {
  if (!Array.isArray(tasks)) return [];
  return tasks.filter(isObject).filter((t) => text(t.task_type ?? t.type) !== "local_agent").map((t) => ({
    kind: "shell" as const, who: "shell", task: "", last: text(t.description) || text(t.command) || text(t.summary) || text(t.task_id) || "background task",
    ...(typeof t.started_at === "number" ? { elapsedMin: Math.max(0, Math.floor((now - t.started_at) / MIN_MS)) } : {}), stalled: false,
  }));
}

/** Done DONE-status reports since the previous card that no task run links to, and the skipped tests of the records since then. */
function recordFacts(records: ReportRecord[], linked: Set<string>, since: number): { doneRecords: string[]; skipped: number } {
  const recent = records.filter((r) => Date.parse(r.at) > since);
  const skipped = recent.flatMap((r) => r.checks).reduce((n, c) => n + (c.evidence?.tests?.skip ?? 0), 0);
  return { doneRecords: recent.filter((r) => r.status === "DONE" && !linked.has(r.rid)).map((r) => `${r.role} report ${r.rid}`), skipped };
}

/**
 * The live board's debt: live debt plus the debt of a closing turn (an unverified task, skipped tests) carried over from the last card,
 * deduped by kind and ref, until the next card replaces it. The card itself is built from the live debt only, so it never re-lists them.
 */
export function withCarriedDebt(b: Board): Board {
  const seen = new Set(b.debt.map((x) => `${x.kind}:${x.ref ?? ""}`));
  const carried = (b.card?.debt ?? []).filter((x) => (x.kind === "skipped" || (x.kind === "unverified" && x.ref?.startsWith("T-"))) && !seen.has(`${x.kind}:${x.ref ?? ""}`));
  return carried.length ? { ...b, debt: [...b.debt, ...carried] } : b;
}

export function startBoard(d: BoardDeps): { handlers: HostHandlers; summary(id: string): BoardSummary | undefined } {
  const now = d.now ?? Date.now;
  const memo = new Map<string, { at: number; value: BoardSummary | undefined }>();
  const warming = new Set<string>(); // cwds whose git debt is being read for `list`
  const recOf = (id: unknown): ManagerRecord => {
    const rec = typeof id === "string" ? d.reg.list().find((m) => m.id === id) : undefined;
    if (!rec) throw new CliError(`no manager ${typeof id === "string" ? id.slice(0, 40) : String(id).slice(0, 20)}`, 1, "not_found");
    return rec;
  };

  /** The input of one manager's board; `git` is the caller's choice (awaited for the verbs, cached for `list`), `extraShells` the hook's. */
  function gather(rec: ManagerRecord, git: BoardGit | null, extraShells: NowRow[], brain: boolean): BoardInput {
    const t = now();
    const prevCard = readCard(rec.id);
    const since = prevCard ? Date.parse(prevCard.at) || 0 : 0;
    const db = d.db;
    const rows = db ? [...listTasks(db, { managerId: rec.id, status: [...OPEN_STATUSES], limit: TASKS_READ }).items,
      ...listTasks(db, { managerId: rec.id, status: ["done"], limit: DONE_READ }).items.filter((x) => (x.doneAt ?? 0) > since)] : [];
    const tasks: BoardTask[] = rows.map((x) => ({ id: x.id, title: x.title, status: x.status, priority: x.priority, assigneeName: x.assigneeName, assigneeRole: x.assigneeRole, why: x.why, doneAt: x.doneAt, unverified: x.unverified }));
    const runs = db ? openRuns(db, rec.id) : [];
    const titleOf = new Map(tasks.map((x) => [x.id, `T-${x.id} ${x.title}`]));
    const taskOfRun = new Map(runs.map((r) => [r.runKey, titleOf.get(r.taskId) ?? `T-${r.taskId}`]));
    const live = d.reg.workerList(rec.id).filter((w) => RUNNING.has(w.status));
    const workers: NowRow[] = live.map((w) => ({
      kind: "worker", who: w.name || w.type, task: taskOfRun.get(w.toolUseId ?? w.taskId) ?? taskOfRun.get(w.taskId) ?? "", last: w.lastTool ?? w.description,
      ...(w.elapsedMin !== undefined ? { elapsedMin: w.elapsedMin } : {}), ...(w.expectedMin !== undefined ? { expectedMin: w.expectedMin } : {}),
      ...(w.alert ? { alert: w.alert } : {}), stalled: w.stalled === true,
    }));
    const work = d.reg.workNow(rec.id);
    const shells: NowRow[] = [...work.shells.map((s) => ({ kind: "shell" as const, who: "shell", task: "", last: s.cmd, taskId: s.taskId, elapsedMin: Math.max(0, Math.floor((t - s.startedAt) / MIN_MS)), stalled: false })), ...extraShells];
    const records = listRecords(rec.id);
    const linked = new Set<string>(db ? db.query<{ rid: string }, [string]>("SELECT rid FROM task_runs WHERE manager_id = ? AND rid IS NOT NULL").all(rec.id).map((r) => r.rid) : []);
    const facts = recordFacts(records, linked, since);
    const unverified = [
      ...records.filter((r) => r.need === "verify" && !r.resolved).map((r) => ({ rid: r.rid, text: r.label })),
      ...tasks.filter((x) => x.unverified).map((x) => ({ rid: `T-${x.id}`, text: `T-${x.id} ${x.title} was closed on an unverified report` })),
    ];
    return {
      managerId: rec.id, now: t, working: work.working, managerLast: work.last, tasks, runs: runs.map((r) => ({ taskId: r.taskId, workerKey: r.runKey })),
      workers, shells, unverified, questions: d.reg.approvalsOf(rec.id).map((a) => `waits on you: ${a.tool}`), skipped: facts.skipped, git, doneRecords: facts.doneRecords,
      brainNext: brain ? readBrain(rec.brainKey).sections.tasks.slice(0, CARD_NEXT_MAX).map((i) => i.text) : [],
      stalled: !!watchOf(rec.id, "manager")?.alert || live.some((w) => w.stalled === true), prevCard,
    };
  }

  /** Reads a cold cwd's git debt in the background (never awaited, one read per cwd at a time); the summary is rebuilt once it lands. */
  function warm(cwd: string, id: string): void {
    if (warming.has(cwd)) return;
    warming.add(cwd);
    void gitDebt(cwd, d.log).finally(() => {
      warming.delete(cwd);
      memo.delete(id);
    });
  }

  const board = async (rec: ManagerRecord, extraShells: NowRow[] = []): Promise<{ input: BoardInput; board: Board }> => {
    const input = gather(rec, await gitDebt(rec.cwd, d.log), extraShells, true);
    return { input, board: buildBoard(input) };
  };

  return {
    handlers: {
      board: async (a) => withCarriedDebt((await board(recOf(a?.managerId))).board),
      "board.close": async (a) => {
        const rec = recOf(a?.managerId);
        const { input, board: b } = await board(rec, shellsFromHook(a.backgroundTasks, now()));
        const card: Card = buildCard(input, b);
        saveCard(rec.id, card);
        memo.delete(rec.id);
        return { card };
      },
    },
    /** The one-line summary of manager `id` for `list`: cached git only, reused for SUMMARY_MEMO_MS; undefined (one log line) when it cannot be built. */
    summary(id) {
      const hit = memo.get(id);
      if (hit && now() - hit.at < SUMMARY_MEMO_MS) return hit.value;
      let value: BoardSummary | undefined;
      try {
        const rec = d.reg.list().find((m) => m.id === id);
        if (rec) {
          const git = cachedGitDebt(rec.cwd);
          if (!git) warm(rec.cwd, id);
          const input = gather(rec, git, [], false);
          value = boardSummary(withCarriedDebt(buildBoard(input)), input.stalled);
        }
      } catch (err) {
        d.log(`board: no summary for manager ${id}: ${err instanceof Error ? err.message : String(err)}`);
      }
      memo.set(id, { at: now(), value });
      return value;
    },
  };
}
