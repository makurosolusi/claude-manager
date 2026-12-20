import { BOUNCE_WHY, type Task, type TaskHistory, type TaskRun } from "../tasks/tasks.types.ts";
import {
  ASKED_MAX, ETA_MIN_RUNS, JOURNEY_EVENTS_MAX, type Journey, type JourneyEta, type JourneyEvent, type JourneyStep, type JourneyStepState, type RoleTime,
} from "./journey.types.ts";

// Pure: one request's journey from rows already read by journey.host.ts. No model; the only clock is `now`.

const MIN_MS = 60_000;
const TITLE_MAX = 120;
/** Report and task ids never reach the owner's card (the ids board.host.ts strips too). */
const ID_RE = /\b(?:r-[0-9a-f]{6,}|T-\d+)\b/g;
/** The role that checks a step in review. */
const CHECK_ROLE = "reviewer";
const APPROVAL_PREFIX = /^waits on you:\s*/i;
/** Brackets left empty once an id is dropped ("Journey card ()"). */
const EMPTY_BRACKETS_RE = /\s*(?:\(\s*\)|\[\s*\])/g;
/** A leading phase or group label ("Phase 2B:", "Group D -"), dropped like the worker chips drop it (web/lib/worker.title.ts). */
const PHASE_LABEL_RE = /^(?:phase|group)\s+[\w.]+\s*[:\-–—·]+\s*/i;

/** Owner-facing sentence templates (English, plain words), kept together so the UI can translate them later. */
const TEXT = {
  done: (t: string) => `Done: ${t}`,
  checking: (t: string) => `Done, being checked: ${t}`,
  bounced: (t: string) => `Sent back to fix: ${t}`,
  stuck: (t: string) => `Stuck: ${t}`,
  started: (who: string, t: string) => `${who} started: ${t}`,
  approval: (tool: string) => `Your approval for ${tool}`,
};

/** One line of owner-facing text: ids, their empty brackets and a leading phase label dropped, whitespace collapsed, capped. */
export const plain = (s: string | null | undefined, max = TITLE_MAX): string => {
  const noId = (s ?? "").replace(ID_RE, "").replace(EMPTY_BRACKETS_RE, "").replace(/\s+([:,.])/g, "$1").replace(/\s+/g, " ").trim();
  const t = noId.replace(PHASE_LABEL_RE, "") || noId;
  return t.length <= max ? t : `${t.slice(0, max - 1)}…`;
};

/** Everything the pure builder needs for one request. */
export interface JourneyInput {
  now: number;
  request: Task;
  /** The request's steps: its subtasks, else fallbackSteps(). */
  steps: Task[];
  /** Runs and history of the request and its steps, by task id. */
  runs: Map<number, TaskRun[]>;
  history: Map<number, TaskHistory[]>;
  /** Pending approvals ("waits on you: Bash"). */
  approvals: string[];
  /** Measured run times by role. */
  times: Map<string, RoleTime>;
}

const before = (a: Task, b: Task): boolean => a.createdAt < b.createdAt || (a.createdAt === b.createdAt && a.id < b.id);

/** Fallback when a request has no subtasks: the manager's top-level plain tasks created from this request up to the next one. */
export function fallbackSteps(request: Task, requests: Task[], tasks: Task[]): Task[] {
  const next = requests.filter((r) => before(request, r)).reduce<Task | null>((a, r) => (!a || before(r, a) ? r : a), null);
  return tasks.filter((t) => t.kind !== "request" && t.parentId === null && t.status !== "cancelled" && t.createdAt >= request.createdAt && (!next || t.createdAt < next.createdAt))
    .sort((a, b) => a.createdAt - b.createdAt || a.id - b.id);
}

function stateOf(t: Task, open: TaskRun | undefined): JourneyStepState {
  if (t.status === "done") return "done";
  if (t.assigneeName === "owner") return "waiting";
  if (t.status === "blocked") return "stuck";
  if (t.status === "review") return "checking";
  return t.status === "in_progress" || open ? "now" : "next";
}

const helper = (role: string | null | undefined): string => (/review|verif|test|check|qa/i.test(role ?? "") ? "Checker" : /code|build|writ/i.test(role ?? "") ? "Builder" : "Helper");

function stepOf(t: Task, runs: TaskRun[]): JourneyStep {
  const open = runs.find((r) => r.endedAt === null);
  const state = stateOf(t, open);
  const who = t.assigneeName ?? t.assigneeRole ?? open?.role ?? undefined;
  const why = state === "stuck" || state === "waiting" ? plain(t.why) : "";
  return {
    title: plain(t.title), state, ...(who ? { who } : {}), ...(t.startedAt ? { startedAt: t.startedAt } : {}), ...(t.doneAt ? { endedAt: t.doneAt } : {}), ...(why ? { why } : {}),
  };
}

/** Plain sentences from the history rows and runs of the request and its steps, newest first, capped. */
function eventsOf(i: JourneyInput, titles: Map<number, string>): JourneyEvent[] {
  const out: JourneyEvent[] = [];
  for (const [id, rows] of i.history) {
    const title = titles.get(id) ?? "";
    for (const h of rows) {
      if (h.kind !== "status") continue;
      if (h.new === "done") out.push({ at: h.at, text: TEXT.done(title), tone: "success" });
      else if (h.new === "review") out.push({ at: h.at, text: TEXT.checking(title), tone: "info" });
      else if (h.new === "in_progress" && h.why === BOUNCE_WHY) out.push({ at: h.at, text: TEXT.bounced(title), tone: "warning" });
      else if (h.new === "blocked") out.push({ at: h.at, text: TEXT.stuck(plain(h.why) || title), tone: "danger" });
    }
  }
  for (const [id, runs] of i.runs) {
    const title = titles.get(id) ?? "";
    for (const r of runs) {
      out.push({ at: r.startedAt, text: TEXT.started(helper(r.role), title), tone: "info" });
      if (r.endedAt !== null && (r.outcome === "failed" || r.outcome === "stalled")) out.push({ at: r.endedAt, text: TEXT.stuck(title), tone: "danger" });
    }
  }
  return out.sort((a, b) => b.at - a.at).slice(0, JOURNEY_EVENTS_MAX);
}

const toMin = (ms: number): number => Math.round(ms / MIN_MS);

/**
 * Time left from measured run times only. A step under way: median and p90 minus the time already spent (floors 1 and 2 min); a step
 * to come: median and p90. A role with fewer than ETA_MIN_RUNS runs makes it `partial`; no step with any data gives null.
 */
export function etaOf(steps: { step: JourneyStep; role: string | null; since: number | null }[], now: number, times: Map<string, RoleTime>): JourneyEta | null {
  let lo = 0;
  let hi = 0;
  let measured = false;
  let partial = false;
  for (const { step, role, since } of steps) {
    if (step.state === "done" || step.state === "waiting" || step.state === "stuck") continue;
    const t = role ? times.get(role) : undefined;
    if (!t || t.runs === 0) { partial = true; continue; }
    measured = true;
    if (t.runs < ETA_MIN_RUNS) partial = true;
    if (step.state === "next") {
      lo += toMin(t.medianMs);
      hi += toMin(t.p90Ms);
    } else {
      const elapsed = since === null ? 0 : Math.max(0, now - since);
      lo += Math.max(1, toMin(t.medianMs - elapsed));
      hi += Math.max(2, toMin(t.p90Ms - elapsed));
    }
  }
  return measured ? { minMin: lo, maxMin: Math.max(lo, hi), partial } : null;
}

export function buildJourney(i: JourneyInput): Journey {
  const { request, now } = i;
  const live = i.steps.filter((t) => t.status !== "cancelled");
  const rows = live.map((t) => ({ t, runs: i.runs.get(t.id) ?? [], step: stepOf(t, i.runs.get(t.id) ?? []) }));
  const titles = new Map<number, string>([[request.id, plain(request.title)], ...rows.map((r): [number, string] => [r.t.id, r.step.title])]);
  const asked = i.history.get(request.id)?.find((h) => h.kind === "comment" && h.why === "owner request")?.new;
  const waiting = [
    ...i.approvals.map((a) => TEXT.approval(plain(a.replace(APPROVAL_PREFIX, "")))),
    ...rows.filter((r) => r.step.state === "waiting").map((r) => (r.step.why ? `${r.step.title} (${r.step.why})` : r.step.title)),
  ];
  // Every step done and nothing waiting on the owner is finished work, even when the request row was never closed (left in review).
  const allDone = rows.length > 0 && rows.every((r) => r.step.state === "done");
  const done = request.status === "done" || (allDone && !waiting.length);
  const eta = done ? null : etaOf(rows.map(({ t, runs, step }) => ({
    step, since: runs.find((r) => r.endedAt === null)?.startedAt ?? t.startedAt,
    role: step.state === "checking" ? CHECK_ROLE : t.assigneeRole ?? runs.at(-1)?.role ?? null,
  })), now, i.times);
  const state: Journey["state"] = done ? "done" : rows.some((r) => r.step.state === "stuck") ? "stuck" : waiting.length ? "waiting" : "working";
  const updatedAt = Math.max(request.updatedAt, ...live.map((t) => t.updatedAt), ...[...i.runs.values()].flat().map((r) => r.endedAt ?? r.startedAt));
  return {
    requestId: request.id, title: plain(request.title), asked: plain(asked, ASKED_MAX) || plain(request.title, ASKED_MAX), askedAt: request.createdAt, state,
    steps: rows.map((r) => r.step), done: rows.filter((r) => r.step.state === "done").length, total: rows.length, eta, waiting,
    events: eventsOf(i, titles), updatedAt,
  };
}
