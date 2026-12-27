import type { Database } from "bun:sqlite";
import { CliError } from "../cli.error.ts";
import type { Approval } from "../host/approvals.ts";
import { stoppedExit } from "../host/drive.rules.ts";
import type { HostHandlers } from "../host/host.socket.ts";
import type { ManagerRecord } from "../host/host.types.ts";
import type { ShellRow } from "../host/workers.shells.ts";
import type { WorkerView } from "../host/workers.types.ts";
import { watchOf } from "../supervise/watchdog.tick.ts";
import { getTask, listTasks, openRuns, waitsOnOwner } from "../tasks/tasks.store.ts";
import { isOwnRequest, OPEN_STATUSES, workerKeyOf, type Task } from "../tasks/tasks.types.ts";
import { listRecords } from "../verify/verify.store.ts";
import { modelFamily } from "../verify/verify.risk.ts";
import type { ReportRecord } from "../verify/verify.types.ts";
import { buildBoard, boardSummary, buildCard } from "./board.build.ts";
import { readCard, saveCard } from "./board.card.ts";
import { cachedGitDebt, gitDebt } from "./board.git.ts";
import { buildJourneys, openAsks, partReader, type JourneyChat } from "./journey.host.ts";
import { buildFates } from "./journey.fate.ts";
import { buildCards } from "./request.card.ts";
import { reading, requestHandlers } from "./requests.host.ts";
import { timelineHandlers } from "./timeline.host.ts";
import { boardTasks } from "./board.tasks.ts";
import { buildTopics } from "./topics.host.ts";
import { budgetHolds, chatState, type WorkView } from "./work.state.ts";
import { BOARD_LINE_MAX, type Board, type BoardGit, type BoardInput, type BoardSummary, type Card, type NowRow, type Step, type VerifyFacts } from "./board.types.ts";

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
/** Longest Done line taken from a report's brief. */
const BRIEF_LINE_MAX = 80;
/** Report and task ids, kept out of human text. */
const ID_RE = /\b(?:r-[0-9a-f]{8}|T-\d+)\b/g;

/** The registry as the board sees it. */
export interface BoardReg {
  list(): ManagerRecord[];
  workerList(id: string): WorkerView[];
  approvalsOf(id: string): Pick<Approval, "tool" | "kind" | "createdAt" | "agentId">[];
  workNow(id: string): { working: boolean; last: string; shells: ShellRow[] };
}

export interface BoardDeps {
  reg: BoardReg;
  /** The tasks database; null when the task system is off (the board then has no steps). */
  db: Database | null;
  log: (line: string) => void;
  now?: () => number;
  /** Called with each saved closing card (the Telegram done report). */
  onCard?: (managerId: string, card: Card) => void;
  /** Called with the questions to the owner the Stop hook found in the turn's reply; never with none. */
  onAsks?: (managerId: string, asks: ProseAsk[]) => void;
}

/** A question found in a reply's own words (`board.close`). */
export interface ProseAsk { text: string; recommend?: string }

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

/** The hook's `asks`, checked: only entries with words. */
const asksFromHook = (asks: unknown): ProseAsk[] =>
  Array.isArray(asks) ? asks.filter(isObject).flatMap((a) => (typeof a.text === "string" && a.text.trim() ? [{ text: a.text, ...(typeof a.recommend === "string" ? { recommend: a.recommend } : {}) }] : [])) : [];

const msg = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const epoch = (iso: string | null | undefined): number | null => (iso && Date.parse(iso)) || null;

const roleOf = (r: ReportRecord): string => r.role || "worker";

/** A report's Done line: the first line of its brief, a leading "Task:"/"Goal:" label and ids dropped; else "<Role> finished a task". */
export function briefLine(r: ReportRecord): string {
  const head = (r.brief ?? "").split("\n").map((l) => l.replace(ID_RE, "").replace(/^\s*(?:task|goal|brief)\s*:\s*/i, "").replace(/\s+([:,.])/g, "$1").replace(/\s+/g, " ").trim()).find(Boolean) ?? "";
  if (head) return head.length <= BRIEF_LINE_MAX ? head : `${head.slice(0, BRIEF_LINE_MAX - 1)}…`;
  const role = roleOf(r);
  return `${role[0]!.toUpperCase()}${role.slice(1)} finished a task`;
}

/** The structured facts of an unverified report (no ids), and `task` = the title of the task its run is linked to. */
export function verifyFacts(r: ReportRecord, task?: string): VerifyFacts {
  const c = r.checks.find((x) => x.verdict === "contradicted") ?? r.checks.find((x) => x.verdict === "untraced");
  const issue = c ? text(`"${c.claim.text.replace(ID_RE, "").trim()}" ${c.verdict === "contradicted" ? "is contradicted by" : "has no trace in"} the worker's own run`) : "";
  return {
    who: roleOf(r), model: r.model ? modelFamily(r.model) : "", risk: r.risk.level, reasons: r.risk.reasons, verified: r.checks.filter((x) => x.verdict === "verified").length,
    claims: r.checks.length, ...(task ? { task } : {}), ...(issue ? { issue } : {}),
  };
}

/** The one human sentence of an unverified report, e.g. "Unverified: coder report (opus) for Add login". */
const verifyText = (f: VerifyFacts): string => `Unverified: ${f.who} report${f.model ? ` (${f.model})` : ""}${f.task ? ` for ${f.task}` : ""}`;

/** Done DONE-status reports since the previous card that no task run links to (as brief lines), and the skipped tests of the records since then. */
function recordFacts(records: ReportRecord[], linked: Map<string, number>, since: number): { doneRecords: string[]; skipped: number } {
  const recent = records.filter((r) => Date.parse(r.at) > since);
  const skipped = recent.flatMap((r) => r.checks).reduce((n, c) => n + (c.evidence?.tests?.skip ?? 0), 0);
  return { doneRecords: recent.filter((r) => r.status === "DONE" && !linked.has(r.rid)).map(briefLine), skipped };
}

/**
 * The live board's debt: live debt plus the debt of a closing turn (an unverified task, skipped tests) carried over from the last card,
 * deduped by kind and ref, until the next card replaces it. The card itself is built from the live debt only, so it never re-lists them.
 */
export function withCarriedDebt(b: Board): Board {
  const seen = new Set(b.debt.map((x) => `${x.kind}:${x.ref ?? ""}`));
  const carried = [...(b.card?.debt ?? []), ...(b.card?.internalDebt ?? [])].filter((x) => (x.kind === "skipped" || (x.kind === "unverified" && x.ref?.startsWith("T-"))) && !seen.has(`${x.kind}:${x.ref ?? ""}`));
  return carried.length ? { ...b, debt: [...b.debt, ...carried] } : b;
}

export function startBoard(d: BoardDeps): { handlers: HostHandlers; summary(id: string): BoardSummary | undefined; state(id: string): WorkView | undefined; yourCheck(request: Task): boolean } {
  const now = d.now ?? Date.now;
  const memo = new Map<string, { at: number; value: BoardSummary | undefined }>();
  const warming = new Set<string>(); // cwds whose git debt is being read for `list`
  const recOf = (id: unknown): ManagerRecord => {
    const rec = typeof id === "string" ? d.reg.list().find((m) => m.id === id) : undefined;
    if (!rec) throw new CliError(`no manager ${typeof id === "string" ? id.slice(0, 40) : String(id).slice(0, 20)}`, 1, "not_found");
    return rec;
  };

  /** What the chat itself does now, from live facts, with its helpers' approvals. */
  function chatNow(rec: ManagerRecord): JourneyChat {
    const work = d.reg.workNow(rec.id);
    const workers = d.reg.workerList(rec.id);
    const approvals = d.reg.approvalsOf(rec.id);
    const view = chatState({
      status: rec.status, exit: rec.exit, resumeAt: rec.resumeAt, lastTurnOk: rec.lastTurnOk, lastError: rec.lastError, conn: rec.conn,
      turnOpen: work.working, workers: workers.filter((w) => RUNNING.has(w.status)).length, shells: work.shells.length,
      budgetPaused: budgetHolds(rec.exit), ownerStopped: stoppedExit(rec) || rec.ownerStopHeld === true,
      approvals: approvals.map((a) => ({ kind: a.kind, at: epoch(a.createdAt) ?? now() })), asks: d.db ? openAsks(d.db, rec.id, now()).length : 0, lastEventAt: epoch(rec.lastEventAt),
    }, now());
    return {
      view, turnOpen: work.working, sessions: [...new Set([rec.id, rec.sessionId ?? rec.id])],
      approvals: approvals.map((a) => {
        const w = a.agentId ? workers.find((x) => x.agentId === a.agentId) : undefined; // a run stored before its agent id was known is found by its key
        return { tool: a.tool, agentId: a.agentId, runKey: w && (w.toolUseId ?? w.taskId) };
      }),
    };
  }

  /** The state of manager `id`, never memoised; undefined for an unknown one, or (one log line) when a fact cannot be read. */
  function state(id: string): WorkView | undefined {
    const rec = d.reg.list().find((m) => m.id === id);
    try {
      return rec && chatNow(rec).view;
    } catch (err) {
      d.log(`board: no state for manager ${id}: ${msg(err)}`);
      return undefined;
    }
  }

  /** `value` with the fresh state. The state's `detail` stays out: it quotes the exit and the last error, which the row carries itself. */
  function withState(id: string, value: BoardSummary | undefined): BoardSummary | undefined {
    if (!value) return undefined;
    const view = state(id);
    if (!view) return value;
    const { detail: _onRow, ...bare } = view;
    return { ...value, state: bare };
  }

  /** The input of one manager's board; `git` is the caller's choice (awaited for the verbs, cached for `list`), `extraShells` the hook's. */
  function gather(rec: ManagerRecord, git: BoardGit | null, extraShells: NowRow[]): BoardInput {
    const t = now();
    const prevCard = readCard(rec.id);
    const since = prevCard ? Date.parse(prevCard.at) || 0 : 0;
    const db = d.db;
    const rows = db ? [...listTasks(db, { managerId: rec.id, status: [...OPEN_STATUSES], limit: TASKS_READ }).items,
      ...listTasks(db, { managerId: rec.id, status: ["done"], limit: DONE_READ }).items.filter((x) => (x.doneAt ?? 0) > since)] : [];
    const tasks = boardTasks(db, rows, (err) => d.log(`board: no step times for manager ${rec.id}: ${msg(err)}`));
    const runs = db ? openRuns(db, rec.id) : [];
    const titleOf = new Map(tasks.map((x) => [x.id, `T-${x.id} ${x.title}`]));
    const taskOfRun = new Map(runs.map((r) => [workerKeyOf(r.runKey), titleOf.get(r.taskId) ?? `T-${r.taskId}`]));
    const live = d.reg.workerList(rec.id).filter((w) => RUNNING.has(w.status));
    const workers: NowRow[] = live.map((w) => ({
      kind: "worker", who: w.name || w.type, task: taskOfRun.get(w.toolUseId ?? w.taskId) ?? taskOfRun.get(w.taskId) ?? "", last: w.lastTool ?? w.description,
      ...(w.elapsedMin !== undefined ? { elapsedMin: w.elapsedMin } : {}), ...(w.expectedMin !== undefined ? { expectedMin: w.expectedMin } : {}),
      ...(w.alert ? { alert: w.alert } : {}), stalled: w.stalled === true,
    }));
    const work = d.reg.workNow(rec.id);
    const shells: NowRow[] = [...work.shells.map((s) => ({ kind: "shell" as const, who: "shell", task: "", last: s.cmd, taskId: s.taskId, elapsedMin: Math.max(0, Math.floor((t - s.startedAt) / MIN_MS)), stalled: false })), ...extraShells];
    const records = listRecords(rec.id);
    const linked = new Map<string, number>(db ? db.query<{ rid: string; task_id: number }, [string]>("SELECT rid, task_id FROM task_runs WHERE manager_id = ? AND rid IS NOT NULL ORDER BY COALESCE(resumed_at, started_at)").all(rec.id).map((r) => [r.rid, r.task_id]) : []);
    const facts = recordFacts(records, linked, since);
    const taskTitle = new Map(tasks.map((x) => [x.id, text(x.title)]));
    const unverified = [
      ...records.filter((r) => r.need === "verify" && !r.resolved).map((r) => {
        const verify = verifyFacts(r, taskTitle.get(linked.get(r.rid) ?? -1));
        return { rid: r.rid, text: verifyText(verify), verify };
      }),
      ...tasks.filter((x) => x.unverified).map((x) => ({ rid: `T-${x.id}`, text: `${x.title} was closed on an unverified report` })),
    ];
    return {
      managerId: rec.id, now: t, working: work.working, managerLast: work.last, tasks, runs: runs.map((r) => ({ taskId: r.taskId, workerKey: workerKeyOf(r.runKey) })),
      workers, shells, unverified, questions: d.reg.approvalsOf(rec.id).map((a) => `waits on you: ${a.tool}`), skipped: facts.skipped, git, doneRecords: facts.doneRecords,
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

  /** The journeys, cards and topics of the board's manager and the fates of the owner's messages; each is left out (one log line) when its read fails, all when the task system is off: the board never fails for them. */
  function requestsOf(rec: ManagerRecord): Pick<Board, "journeys" | "fates" | "cards" | "topics"> {
    const db = d.db;
    if (!db) return {};
    let chat: JourneyChat | undefined;
    const live = () => (chat ??= chatNow(rec));
    const part = partReader((key, err) => d.log(`board: no ${key} for manager ${rec.id}: ${msg(err)}`));
    return {
      ...part("journeys", () => buildJourneys(db, rec.id, now(), live(), d.log)), ...part("fates", () => buildFates(db, rec.id, live(), now())),
      ...part("cards", () => buildCards(db, rec.id, (id) => (id === rec.id ? live() : chatOf(id)), now())), ...part("topics", () => buildTopics(db, rec.id)),
    };
  }

  /** A chat for "Your requests": null when it is gone, or (one log line) when its live facts cannot be read. */
  function chatOf(id: string): JourneyChat | null {
    const rec = d.reg.list().find((m) => m.id === id);
    try {
      return rec ? chatNow(rec) : null;
    } catch (err) {
      d.log(`board: requests read manager ${id} as idle: ${msg(err)}`);
      return null;
    }
  }

  const yourCheck = (request: Task): boolean => !!d.db && reading(d.db, chatOf, now())(request, false).yourCheck;

  /** The board with his finished requests and the steps waiting on his answer marked; one that cannot be read stays unmarked (one log line). */
  function withChecks(b: Board): Board {
    const marks = (s: Step): Pick<Step, "yourCheck" | "waitsOnYou"> => {
      if (!d.db || s.state !== "review") return {};
      try {
        const task = getTask(d.db, Number(s.id.slice(2)));
        if (!task) return {};
        return {
          ...(isOwnRequest(task) && yourCheck(task) ? { yourCheck: true as const } : {}),
          ...(task.status === "review" && waitsOnOwner(d.db, task) ? { waitsOnYou: true as const } : {}),
        };
      } catch (err) {
        d.log(`board: no check owner for ${s.id}: ${msg(err)}`);
        return {};
      }
    };
    return { ...b, steps: b.steps.map((s) => ({ ...s, ...marks(s) })) };
  }

  const board = async (rec: ManagerRecord, extraShells: NowRow[] = []): Promise<{ input: BoardInput; board: Board }> => {
    const input = gather(rec, await gitDebt(rec.cwd, d.log), extraShells);
    return { input, board: buildBoard(input) };
  };

  return {
    handlers: {
      ...requestHandlers(d.db, chatOf, now),
      ...timelineHandlers(d.db, chatOf, now),
      board: async (a) => {
        const rec = recOf(a?.managerId);
        const out = withCarriedDebt((await board(rec)).board);
        return { ...withChecks(out), ...requestsOf(rec) };
      },
      "board.close": async (a) => {
        const rec = recOf(a?.managerId);
        const { input, board: b } = await board(rec, shellsFromHook(a.backgroundTasks, now()));
        const card: Card = buildCard(input, b);
        saveCard(rec.id, card);
        memo.delete(rec.id);
        d.onCard?.(rec.id, card);
        const asks = asksFromHook(a.asks);
        try {
          if (asks.length) d.onAsks?.(rec.id, asks);
        } catch (err) {
          d.log(`board: ${asks.length} question(s) of manager ${rec.id} not filed: ${msg(err)}`); // the card is still his
        }
        return { card };
      },
    },
    state,
    yourCheck,
    /** The one-line summary of manager `id` for `list`: cached git only, reused for SUMMARY_MEMO_MS, its `state` always fresh; undefined (one log line) when it cannot be built. */
    summary(id) {
      const hit = memo.get(id);
      if (hit && now() - hit.at < SUMMARY_MEMO_MS) return withState(id, hit.value);
      let value: BoardSummary | undefined;
      try {
        const rec = d.reg.list().find((m) => m.id === id);
        if (rec) {
          const git = cachedGitDebt(rec.cwd);
          if (!git) warm(rec.cwd, id);
          const input = gather(rec, git, []);
          value = boardSummary(withCarriedDebt(buildBoard(input)), input.stalled);
        }
      } catch (err) {
        d.log(`board: no summary for manager ${id}: ${msg(err)}`);
      }
      memo.set(id, { at: now(), value });
      return withState(id, value);
    },
  };
}
