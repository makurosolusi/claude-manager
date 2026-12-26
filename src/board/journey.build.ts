import { stripPointing } from "../tasks/pointing.line.ts";
import { BOUNCE_WHY,type Task, type TaskHistory, type TaskRun } from "../tasks/tasks.types.ts";
import { OWNER_ASSIGNEE } from "../host/drive.rules.ts";
import {
  ASKED_MAX, ETA_MIN_RUNS, JOURNEY_EVENTS_MAX, type FateState, type Journey, type JourneyEta, type JourneyEvent, type JourneyState, type JourneyStep, type JourneyStepState, type RoleTime,
} from "./journey.types.ts";
import { requestState, stepState, type WorkState, type WorkView } from "./work.state.ts";

// Pure: one request's journey from rows already read by journey.host.ts. No model; the only clock is `now`.

const MIN_MS = 60_000;
const TITLE_MAX = 120;
/** Report and task ids never reach the owner's card (the ids board.host.ts strips too). */
const ID_RE = /\b(?:r-[0-9a-f]{6,}|T-\d+)\b/g;
/** The role that checks a step in review. */
const CHECK_ROLE = "reviewer";
const CARD_STATE: Record<WorkState, JourneyState> = { waiting: "waiting", failed: "stuck", working: "working", paused: "paused", idle: "paused", next: "next", done: "done" };
const CARD_STEP: Record<NonNullable<ReturnType<typeof stepState>>, JourneyStepState> = { done: "done", doing: "now", review: "checking", next: "next", blocked: "stuck", waiting: "waiting" };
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
  /** The request's own subtasks. */
  steps: Task[];
  /** Runs and history of the request and its steps, by task id. */
  runs: Map<number, TaskRun[]>;
  history: Map<number, TaskHistory[]>;
  /** The tools this request's own helpers wait for an approval on. */
  approvals: string[];
  /** Open questions filed on the request or a step. */
  asks: string[];
  /** The chat's open turn works on this request. */
  current: boolean;
  chat: WorkView;
  /** Measured run times by role. */
  times: Map<string, RoleTime>;
}

/** Parked on the owner. */
export const isParked = (t: { assigneeName?: string | null }): boolean => t.assigneeName === OWNER_ASSIGNEE;
const isLive = (r: TaskRun): boolean => r.endedAt === null;

export const helper = (role: string | null | undefined): string => (/review|verif|test|check|qa/i.test(role ?? "") ? "Checker" : /code|build|writ/i.test(role ?? "") ? "Builder" : "Helper");

/** `working`: something is on it although no run is (the chat's own turn). */
function stepOf(t: Task, runs: TaskRun[], working: boolean): JourneyStep {
  const open = runs.find(isLive);
  const state = CARD_STEP[stepState({ status: t.status, parked: isParked(t) }, !!open || working) ?? "done"]; // null = cancelled: never listed
  const who = t.assigneeName ?? t.assigneeRole ?? open?.role ?? undefined;
  const why = state === "stuck" || state === "waiting" ? plain(t.why) : "";
  return {
    title: plain(t.title), state, ...(who ? { who } : {}), ...(t.startedAt ? { startedAt: t.startedAt } : {}), ...(t.doneAt ? { endedAt: t.doneAt } : {}), ...(why ? { why } : {}),
  };
}

const said = (at: number, key: "done" | "checking" | "bounced" | "stuck", what: string, tone: JourneyEvent["tone"]): JourneyEvent =>
  ({ at, text: TEXT[key](what), tone, say: { key, what } });

/** Plain sentences from the history rows and runs of the request and its steps, newest first, capped. */
function eventsOf(i: JourneyInput, titles: Map<number, string>): JourneyEvent[] {
  const out: JourneyEvent[] = [];
  for (const [id, rows] of i.history) {
    const title = titles.get(id) ?? "";
    for (const h of rows) {
      if (h.kind !== "status") continue;
      if (h.new === "done") out.push(said(h.at, "done", title, "success"));
      else if (h.new === "review") out.push(said(h.at, "checking", title, "info"));
      else if (h.new === "in_progress" && h.why === BOUNCE_WHY) out.push(said(h.at, "bounced", title, "warning"));
      else if (h.new === "blocked") out.push(said(h.at, "stuck", plain(h.why) || title, "danger"));
    }
  }
  for (const [id, runs] of i.runs) {
    const title = titles.get(id) ?? "";
    for (const r of runs) {
      const who = helper(r.role);
      out.push({ at: r.startedAt, text: TEXT.started(who, title), tone: "info", say: { key: "started", who, what: title } });
      if (r.endedAt !== null && (r.outcome === "failed" || r.outcome === "stalled")) out.push(said(r.endedAt, "stuck", title, "danger"));
    }
  }
  return out.sort((a, b) => b.at - a.at).slice(0, JOURNEY_EVENTS_MAX);
}

const toMin = (ms: number): number => Math.round(ms / MIN_MS);

/**
 * Time left from measured run times only: the longest step under way (they run side by side; median and p90 minus the time already
 * spent, floors 1 and 2 min) plus every step to come or to be checked (median and p90). A role with fewer than ETA_MIN_RUNS runs
 * makes it `partial`; no step with any data gives null.
 */
export function etaOf(steps: { step: JourneyStep; role: string | null; since: number | null }[], now: number, times: Map<string, RoleTime>): JourneyEta | null {
  let lo = 0;
  let hi = 0;
  let runLo = 0;
  let runHi = 0;
  let measured = false;
  let partial = false;
  for (const { step, role, since } of steps) {
    if (step.state === "done" || step.state === "waiting" || step.state === "stuck") continue;
    const t = role ? times.get(role) : undefined;
    if (!t || t.runs === 0) { partial = true; continue; }
    measured = true;
    if (t.runs < ETA_MIN_RUNS) partial = true;
    if (step.state === "now") {
      const elapsed = since === null ? 0 : Math.max(0, now - since);
      runLo = Math.max(runLo, 1, toMin(t.medianMs - elapsed));
      runHi = Math.max(runHi, 2, toMin(t.p90Ms - elapsed));
    } else {
      lo += toMin(t.medianMs);
      hi += toMin(t.p90Ms);
    }
  }
  return measured ? { minMin: runLo + lo, maxMin: Math.max(runLo + lo, runHi + hi), partial } : null;
}

/** The request's state from its rows. */
export function viewOf(i: Omit<JourneyInput, "history" | "times" | "now">): WorkView {
  const { request } = i;
  const runsOf = (t: Task): TaskRun[] => i.runs.get(t.id) ?? [];
  const steps = i.steps.filter((t) => t.status !== "cancelled");
  const allRuns = [request, ...steps].flatMap(runsOf);
  const liveRuns = allRuns.filter(isLive).length;
  return requestState({
    status: request.status, why: request.why, current: i.current, chat: i.chat, approvals: i.approvals.length, asks: i.asks.length, liveRuns, endedRuns: allRuns.length - liveRuns,
    steps: (steps.length ? steps : isParked(request) ? [request] : []).map((t) => ({ status: t.status, parked: isParked(t), liveRun: runsOf(t).some(isLive) })),
  });
}

/** The word a message of his gets from its request's state: the card's own, but for work that is finished and being checked. */
export const fateOf = (request: Pick<Task, "status">, view: WorkView): FateState =>
  request.status === "cancelled" ? "cancelled" : view.reason === "check" ? "checking" : CARD_STATE[view.state];

export function buildJourney(i: JourneyInput): Journey {
  const { request, now } = i;
  const runsOf = (t: Task): TaskRun[] => i.runs.get(t.id) ?? [];
  const steps = i.steps.filter((t) => t.status !== "cancelled");
  const allRuns = [request, ...steps].flatMap(runsOf);
  const view = viewOf(i);
  const { detail, ...bare } = view;
  const work: WorkView = { ...bare, ...(detail ? { detail: plain(detail) } : {}) };
  // Work done on the request itself, with no steps filed, is one step: the request (T-1053). Not begun yet: no step at all.
  const own = !steps.length;
  const rows = (own && view.state !== "next" ? [request] : steps).map((t) => ({ t, runs: runsOf(t), step: stepOf(t, runsOf(t), own && i.current) }));
  const titles = new Map<number, string>([[request.id, plain(request.title)], ...rows.map((r): [number, string] => [r.t.id, r.step.title])]);
  const asked = i.history.get(request.id)?.find((h) => h.kind === "comment" && h.why === "owner request")?.new;
  const waiting = [
    ...i.approvals.map((a) => TEXT.approval(plain(a))),
    ...i.asks.map((a) => plain(a)),
    ...rows.filter((r) => r.step.state === "waiting").map((r) => (r.step.why ? `${r.step.title} (${r.step.why})` : r.step.title)),
  ];
  // A time left is honest only while it moves or has not begun.
  const eta = work.state !== "working" && work.state !== "next" ? null : etaOf(rows.map(({ t, runs, step }) => {
    const open = runs.find(isLive);
    return { step, since: open?.startedAt ?? t.startedAt, role: step.state === "checking" ? CHECK_ROLE : open?.role ?? t.assigneeRole ?? runs.at(-1)?.role ?? null };
  }), now, i.times);
  const updatedAt = Math.max(request.updatedAt, ...steps.map((t) => t.updatedAt), ...allRuns.map((r) => r.endedAt ?? r.startedAt));
  return {
    requestId: request.id, title: plain(request.title), asked: plain(stripPointing(asked ?? ""), ASKED_MAX) ||plain(request.title, ASKED_MAX), askedAt: request.createdAt, state: CARD_STATE[work.state], work,
    steps: rows.map((r) => r.step), done: rows.filter((r) => r.step.state === "done").length, total: rows.length, eta, waiting,
    events: eventsOf(i, titles), updatedAt,
  };
}
