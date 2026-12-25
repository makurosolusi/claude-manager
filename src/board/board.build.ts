import { BOARD_LINE_MAX, CARD_NEXT_MAX, type Board, type BoardInput, type BoardSummary, type BoardTask, type Card, type Debt, type NowRow, type OpenStep, type Step, type StepState } from "./board.types.ts";
import { isParked } from "./journey.build.ts";
import { stepState } from "./work.state.ts";

// Pure board builder: BoardInput (gathered by the host) in, Board, Card and BoardSummary out. No node imports.

// Doing first, then blocked, next, and finished work last.
const RANK: Record<BoardTask["status"], number> = { in_progress: 0, review: 1, blocked: 2, todo: 3, backlog: 4, done: 5, cancelled: 6 };

/** One line: whitespace collapsed (no newline), cut to BOARD_LINE_MAX. */
function clip(text: string): string {
  const s = text.replace(/\s+/g, " ").trim();
  return s.length <= BOARD_LINE_MAX ? s : `${s.slice(0, BOARD_LINE_MAX - 1)}…`;
}

const label = (t: BoardTask): string => `T-${t.id} ${t.title}`;
const byOrder = (a: BoardTask, b: BoardTask): number => RANK[a.status] - RANK[b.status] || a.priority - b.priority || a.id - b.id;
const prevAt = (i: BoardInput): number => (i.prevCard ? Date.parse(i.prevCard.at) || 0 : 0);
/** Done since the previous card (everything done when there is none). */
const doneSince = (t: BoardTask, i: BoardInput): boolean => t.status === "done" && (!i.prevCard || (t.doneAt ?? 0) > prevAt(i));

function stepsOf(i: BoardInput): Step[] {
  const live = new Set(i.runs.map((r) => r.taskId));
  return i.tasks
    .filter((t) => (t.status !== "done" && t.status !== "cancelled") || doneSince(t, i))
    .sort(byOrder)
    .map((t) => {
      const owner = t.assigneeName ?? t.assigneeRole;
      const parked = stepState({ status: t.status, parked: isParked(t) }, live.has(t.id)) === "waiting";
      const state = stepState({ status: t.status, parked: false }, live.has(t.id)) as StepState; // never null (cancelled is filtered) nor "waiting"
      // Not updatedAt: a rename or the host's own upkeep moves it too.
      const times = t.createdAt === undefined ? {} : { createdAt: t.createdAt, movedAt: Math.max(t.createdAt, t.movedAt ?? 0) };
      return { id: `T-${t.id}`, text: t.title, state, ...(owner ? { owner } : {}), ...(t.why ? { why: t.why } : {}), ...(parked ? { parked } : {}), ...times, ...(t.from ? { from: t.from } : {}) };
    });
}

function nowOf(i: BoardInput): NowRow[] {
  const title = new Map(i.tasks.map((t) => [t.id, label(t)]));
  const taskOf = new Map(i.runs.map((r) => [r.workerKey, title.get(r.taskId) ?? `T-${r.taskId}`]));
  const fill = (r: NowRow): NowRow => (r.task ? r : { ...r, task: taskOf.get(r.who) ?? "" });
  const rows = [...i.workers, ...i.shells].map(fill);
  const stalled = i.stalled || rows.some((r) => r.stalled);
  return i.working ? [{ kind: "manager", who: "manager", task: "", last: i.managerLast || "thinking", stalled }, ...rows] : rows;
}

function debtOf(i: BoardInput): Debt[] {
  const out: Debt[] = [];
  for (const u of i.unverified) out.push({ kind: "unverified", text: clip(u.text), ref: u.rid, ...(u.verify ? { verify: u.verify } : {}) });
  for (const q of i.questions) out.push({ kind: "question", text: clip(q) });
  const g = i.git;
  if (g?.noUpstream) out.push({ kind: "unpushed", text: "no upstream: commits are not pushed anywhere" });
  else if (g && g.unpushed) out.push({ kind: "unpushed", text: `${g.unpushed} unpushed commit${g.unpushed === 1 ? "" : "s"}` });
  if (g && g.unreleased > 0) out.push({ kind: "unreleased", text: `${g.unreleased} unreleased change${g.unreleased === 1 ? "" : "s"}` });
  if (g && g.todo > 0) out.push({ kind: "todo", text: `${g.todo} TODO/FIXME added` });
  if (i.skipped > 0) out.push({ kind: "skipped", text: `${i.skipped} skipped test${i.skipped === 1 ? "" : "s"}` });
  return out;
}

/** The board of one manager: Now rows, task steps, debt and the last closing card. */
export function buildBoard(i: BoardInput): Board {
  return { managerId: i.managerId, at: new Date(i.now).toISOString(), now: nowOf(i), steps: stepsOf(i), debt: debtOf(i), card: i.prevCard };
}

/** Todo tasks for Next: by priority, then grouped by owner (groups in order of their first task), as "title (owner)". */
function nextOf(i: BoardInput): string[] {
  const todo = i.tasks.filter((t) => t.status === "todo").sort(byOrder);
  const owner = (t: BoardTask): string => t.assigneeName ?? t.assigneeRole ?? "";
  const groups = [...new Set(todo.map(owner))];
  return groups.flatMap((g) => todo.filter((t) => owner(t) === g)).map((t) => clip(owner(t) ? `${t.title} (${owner(t)})` : t.title));
}

/** Debt only the owner can clear (an approval, decision or ask waiting for him). Unverified reports, unpushed or unreleased work stay on the board's Debt list, not in his chat. */
const ownerDebt = (d: Debt): boolean => d.kind === "question";

/**
 * The closing card for board `b`: debt the owner must act on → done-debt (other debt stays on the board); else running work or unfinished steps → open; else done.
 * Human text only: Done = titles of tasks done since the last card plus report lines; Next = live todo tasks (never the brain backlog).
 */
export function buildCard(i: BoardInput, b: Board): Card {
  const done = [...i.tasks.filter((t) => doneSince(t, i)).sort(byOrder).map((t) => clip(t.title)), ...i.doneRecords.map(clip)];
  const open = b.steps.filter((s) => s.state !== "done");
  const stepIds = new Set(open.map((s) => s.id));
  // A worker running a task is that task's step: count the step once. Only runs with no open step add to the count.
  const running = b.now.filter((r) => r.kind !== "manager" && !stepIds.has(r.task.match(/^T-\d+/)?.[0] ?? "")).length;
  const unfinished = open.length;
  const owed = b.debt.filter(ownerDebt);
  const state: Card["state"] = owed.length > 0 ? "done-debt" : running > 0 || unfinished > 0 ? "open" : "done";
  const next = nextOf(i);
  const more = next.length - CARD_NEXT_MAX;
  const by = (s: StepState): OpenStep[] => open.filter((x) => x.state === s && !x.parked).map((x) => ({ id: x.id, text: clip(x.text) }));
  return {
    at: b.at, state, done, debt: owed, ...(owed.length < b.debt.length ? { internalDebt: b.debt.filter((d) => !ownerDebt(d)) } : {}), next: next.slice(0, CARD_NEXT_MAX), ...(more > 0 ? { nextMore: more } : {}),
    open: running + unfinished, openBy: { next: by("next"), check: by("review"), stuck: by("blocked") },
  };
}

const minutes = (r: NowRow): string => (r.elapsedMin === undefined ? "" : r.expectedMin === undefined ? `${r.elapsedMin}m` : `${r.elapsedMin}/${r.expectedMin}m`);

/** The sidebar line: `coder: running "bun test" 12/45m · 3/8 · 2 things left to tidy`, `Waiting on you: Bash` or `Done · 1 thing left to tidy`. */
export function boardSummary(b: Board, stalled: boolean): BoardSummary {
  const done = b.steps.filter((s) => s.state === "done").length;
  const total = b.steps.length;
  const active = b.steps.find((s) => s.state === "doing") ?? b.steps.find((s) => s.state === "next");
  const question = b.debt.find((d) => d.kind === "question");
  const row = b.now.find((r) => r.kind !== "manager") ?? b.now[0];
  const debt = b.debt.length > 0 ? `${b.debt.length} ${b.debt.length === 1 ? "thing" : "things"} left to tidy` : "";
  const progress = total > 0 ? `${done}/${total}` : "";
  let parts: string[];
  if (question) parts = [`Waiting on you: ${question.text.replace(/^waits on you:\s*/i, "")}`];
  else if (row) parts = [[`${row.who}: running "${row.last || row.task}"`, minutes(row)].filter(Boolean).join(" "), progress, debt];
  else if (b.card) parts = [b.card.state === "open" ? "Still open" : "Done", progress && b.card.state === "open" ? progress : "", debt];
  else parts = ["Idle", progress, debt];
  const line = clip(parts.filter(Boolean).join(" · "));
  return { line, step: active ? `${active.id} ${active.text}` : null, done, total, stalled: stalled || b.now.some((r) => r.stalled), debt: b.debt.length, card: b.card?.state ?? null };
}
