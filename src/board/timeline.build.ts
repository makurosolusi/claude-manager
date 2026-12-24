import type { TimelineMark, TimelinePiece, TimelineState } from "../tasks/timeline.types.ts";
import { BOUNCE_WHY, isOpen, type TaskHistory, type TaskRun, type TaskStatus } from "../tasks/tasks.types.ts";
import { fateOf, isParked } from "./journey.build.ts";
import { requestState, stepState, type WorkView } from "./work.state.ts";

// The life of a task as stretches of one state each, replayed from its stored records
// (docs/plans/journey-pages-build.md, "How pieces are derived"). Pure: no database, clock or disk.

export type TimelineHistoryInput = Pick<TaskHistory, "at" | "kind" | "field" | "old" | "new" | "why" | "ref">;
export type TimelineRunInput = Pick<TaskRun, "startedAt" | "endedAt">;
export interface TimelineQuestionInput { askedAt: number; closedAt: number | null }
/** The state as the card reads it now; `since` null when the facts do not say. */
export interface TimelineCurrentInput { state: TimelineState; since: number | null }

export interface TimelineTaskInput {
  id: number;
  createdAt: number;
  /** When a closed task was closed, null while open; only read when there is no history. */
  closedAt: number | null;
  assigneeName: string | null;
  /** The status now; speaks for the present when the history does not reach it. */
  status?: TaskStatus;
  /** Oldest first. */
  history: TimelineHistoryInput[];
  runs: TimelineRunInput[];
  questions: TimelineQuestionInput[];
  current?: TimelineCurrentInput;
}

export interface TimelineInput extends TimelineTaskInput {
  /** An owner request reads its state from itself and its steps together. */
  request: boolean;
  steps: TimelineTaskInput[];
  firstMessageAt: number | null;
  now: number;
}

export interface TimelineLife { pieces: TimelinePiece[]; marks: TimelineMark[] }
export interface TimelineBuilt extends TimelineLife { steps: (TimelineLife & { id: number })[] }

type Held = "later" | "kept" | null;
/** What one task was from `at` on; `status` null = the record does not say. */
interface Snap { at: number; status: TaskStatus | null; assigneeName: string | null; held: Held }

const CHAT: WorkView = { state: "idle", reason: "ready", since: null, workers: 0, asks: 0 };
const STEP_WORD: Record<NonNullable<ReturnType<typeof stepState>>, TimelineState> =
  { done: "done", doing: "working", review: "checking", next: "next", blocked: "stuck", waiting: "waiting" };

/** The hold a decision row's `ref` says was there before it, which undo puts back. */
function holdBefore(ref: string | null): Held {
  if (!ref) return null;
  const { hold } = JSON.parse(ref) as { hold?: { until: number | null } | null };
  return hold ? (hold.until === null ? "kept" : "later") : null;
}

function replay(t: TimelineTaskInput): Snap[] {
  const first = t.history[0];
  const renamed = t.history.find((h) => h.field === "assigneeName");
  let snap: Snap = {
    at: t.createdAt,
    status: first?.kind === "created" ? (first.new as TaskStatus) : null,
    assigneeName: renamed ? renamed.old : t.assigneeName,
    held: null,
  };
  const snaps = [snap];
  let statusSince = 0;
  let undone: Held = null;
  for (const h of t.history) {
    snap = { ...snap, at: h.at };
    if (h.kind === "status") {
      // The status moved at a time no row tells, so everything since it was last written down is unknown.
      if (snap.status !== null && h.old !== null && h.old !== snap.status) {
        for (const s of snaps.slice(statusSince)) s.status = null;
      }
      snap.status = h.new as TaskStatus;
      snap.held = null;
      statusSince = snaps.length;
    } else if (h.field === "assigneeName") {
      snap.assigneeName = h.new;
    } else if (h.field === "decision") {
      if (h.new === "undo") snap.held = undone;
      else {
        undone = holdBefore(h.ref);
        snap.held = h.new === "later" ? "later" : h.new === "keep" ? "kept" : null;
      }
    }
    snaps.push(snap);
  }
  return snaps;
}

const liveAt = (r: TimelineRunInput, at: number): boolean => r.startedAt <= at && (r.endedAt === null || r.endedAt > at);
const askedAt = (t: TimelineTaskInput, at: number): number => t.questions.filter((q) => q.askedAt <= at && (q.closedAt === null || q.closedAt > at)).length;

interface Replayed { input: TimelineTaskInput; snaps: Snap[] }
const replayed = (input: TimelineTaskInput): Replayed => ({ input, snaps: replay(input) });
const snapAt = (r: Replayed, at: number): Snap => r.snaps.findLast((s) => s.at <= at) ?? r.snaps[0]!;

/** The state of a step or a plain task that is open in `status`. */
function plainState(input: TimelineTaskInput, status: TaskStatus, { assigneeName, held }: Snap, at: number): TimelineState | null {
  if (held && status === "backlog") return held;
  const word = stepState({ status, parked: isParked({ assigneeName }) || askedAt(input, at) > 0 }, input.runs.some((r) => liveAt(r, at)));
  return word && STEP_WORD[word];
}

/** For an open task whose history never says its status: what it is now. Its past stays unknown. */
function presentOf(task: Replayed, now: number): TimelineCurrentInput | undefined {
  const { status } = task.input;
  const snap = snapAt(task, now);
  if (snap.status !== null || !status || !isOpen(status)) return undefined;
  const state = plainState(task.input, status, snap, now);
  return state ? { state, since: null } : undefined;
}

/** The state from `at` on; null = closed, so the bar has a gap there. `steps` is null for a step or a plain task. */
function stateAt(task: Replayed, steps: Replayed[] | null, at: number): TimelineState | null {
  const snap = snapAt(task, at);
  const { status, assigneeName, held } = snap;
  if (status === null) {
    const closed = task.input.history.length === 0 && task.input.closedAt !== null && task.input.closedAt <= at;
    return closed ? null : "unknown";
  }
  if (!isOpen(status)) return null;
  if (!steps) return plainState(task.input, status, snap, at);
  if (held && status === "backlog") return held;
  const live = task.input.runs.some((r) => liveAt(r, at));
  const there = steps.filter((s) => s.input.createdAt <= at);
  const facts = there.flatMap((s) => {
    const snap = snapAt(s, at);
    return snap.status === null ? [] : [{ status: snap.status, parked: isParked(snap), liveRun: s.input.runs.some((r) => liveAt(r, at)) }];
  });
  const everyone = [task, ...there].map((r) => r.input);
  const runs = everyone.flatMap((t) => t.runs);
  const view = requestState({
    status, why: null, current: false, chat: CHAT, approvals: 0,
    asks: everyone.reduce((n, t) => n + askedAt(t, at), 0),
    liveRuns: runs.filter((r) => liveAt(r, at)).length,
    endedRuns: runs.filter((r) => r.endedAt !== null && r.endedAt <= at).length,
    steps: facts.length || !isParked({ assigneeName }) ? facts : [{ status, parked: true, liveRun: live }],
  });
  return fateOf({ status }, view) as TimelineState;
}

/** Appends a stretch, joined to the one before when both touch and say the same; an empty one is dropped. */
function add(pieces: TimelinePiece[], from: number, to: number | null, state: TimelineState): void {
  if (to !== null && to <= from) return;
  const last = pieces.at(-1);
  if (last && last.state === state && last.to === from) last.to = to;
  else pieces.push({ from, to, state });
}

/** Makes the bar end in the state the card shows: from `since` when known, else from now. */
function applyCurrent(pieces: TimelinePiece[], current: TimelineCurrentInput, now: number): void {
  const last = pieces.at(-1);
  const open = last?.to === null ? last : undefined;
  if (open?.state === current.state) return;
  const from = Math.min(now, Math.max(current.since ?? now, open?.from ?? last?.to ?? 0));
  if (open) {
    pieces.pop();
    add(pieces, open.from, from, open.state);
  }
  if (current.state !== "done" && current.state !== "cancelled") add(pieces, from, null, current.state);
}

function marksOf(history: TimelineHistoryInput[]): TimelineMark[] {
  return history.flatMap((h): TimelineMark[] => {
    const mark = (kind: TimelineMark["kind"]): TimelineMark[] => [{ at: h.at, kind }];
    if (h.field === "decision") return mark(h.new === "reopen" ? "sent_back" : h.new === "later" || h.new === "keep" ? "put_off" : "decision");
    if (h.kind !== "status" && h.kind !== "created") return [];
    if (h.why === BOUNCE_WHY && !h.ref?.startsWith("decide:")) return mark("sent_back");
    return h.new === "done" ? mark("finished") : h.new === "cancelled" ? mark("cancelled") : [];
  });
}

function lifeOf(task: Replayed, steps: Replayed[] | null, now: number, firstMessageAt: number | null): TimelineLife {
  const { input } = task;
  const times = [task, ...(steps ?? [])].flatMap(({ input: t, snaps }) => [
    ...snaps.map((s) => s.at),
    ...t.runs.flatMap((r) => [r.startedAt, r.endedAt]),
    ...t.questions.flatMap((q) => [q.askedAt, q.closedAt]),
    t.closedAt,
  ]);
  const bounds = [...new Set(times.filter((t): t is number => t !== null && t > input.createdAt && t <= now))].sort((a, b) => a - b);
  bounds.unshift(input.createdAt);
  const pieces: TimelinePiece[] = [];
  if (firstMessageAt !== null) add(pieces, firstMessageAt, input.createdAt, "received");
  bounds.forEach((from, i) => {
    const state = stateAt(task, steps, from);
    if (state !== null) add(pieces, from, bounds[i + 1] ?? null, state);
  });
  const current = input.current ?? (steps ? undefined : presentOf(task, now));
  if (current) applyCurrent(pieces, current, now);
  return { pieces, marks: marksOf(input.history) };
}

export function buildTimeline(input: TimelineInput): TimelineBuilt {
  const { now } = input;
  const steps = input.steps.map(replayed);
  return {
    ...lifeOf(replayed(input), input.request ? steps : null, now, input.firstMessageAt),
    steps: steps.map((s) => ({ id: s.input.id, ...lifeOf(s, null, now, null) })),
  };
}
