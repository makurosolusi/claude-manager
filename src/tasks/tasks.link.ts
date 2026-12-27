import { normalizeText } from "../brain/brain.score.ts";
import { FUZZY_MIN, FUZZY_WINDOW_MS, LINK_BRIEF_CHARS, TASK_TITLE_MAX, type RunLink, type Task, type TaskStatus } from "./tasks.types.ts";

// Which task a manager's worker launch belongs to (plan §2 as changed by §18.3 and §18.11). Pure: the host passes the candidates.

/** What the host knows of the launch. `scope` = the manager's current mirror scope `<managerId>:<epoch>`. */
export interface LaunchInfo {
  managerId: string;
  project: string;
  scope: string;
  description: string;
  brief: string;
  /** WorkerView.name, matched against TaskUpdate owners. */
  name: string | null;
  now: number;
}

/** Lookups the linker needs; `open` = open tasks of this manager or project. */
export interface LinkLookup {
  byId(id: number): Task | null;
  byExt(scope: string, extId: string): Task | null;
  open: readonly Task[];
  /** Whether a run of the task has not ended yet. */
  hasLiveRun(taskId: number): boolean;
}

export type LinkResult = { taskId: number; link: RunLink } | { create: { title: string; status: "in_progress" }; link: "auto" };

const T_REF = /\btask:\s*T-(\d+)\b/i;
const HASH_REF = /\btask:\s*#(\w+)\b/i;
/** Statuses fuzzy and owner-name matches may attach to; in_progress joins them only while no run is live on it (see `linkLaunch`). */
const FUZZY_STATUSES: ReadonlySet<TaskStatus> = new Set(["todo", "backlog", "blocked", "review"]);
const wordSet = (t: string) => new Set(normalizeText(t).split(" ").filter(Boolean));

/** The explicit `task: T-n` or `task: #n` in a text, or null. */
export function explicitRef(text: string): { id: number } | { ext: string } | null {
  const t = T_REF.exec(text);
  if (t) return { id: Number(t[1]) };
  const h = HASH_REF.exec(text);
  return h ? { ext: h[1]! } : null;
}

/** Share of the title's words that appear in `text` (|title ∩ text| / |title|); 0 for an empty title. */
export function containment(title: string, text: string): number {
  const tw = wordSet(title);
  if (!tw.size) return 0;
  const xw = wordSet(text);
  let both = 0;
  for (const w of tw) if (xw.has(w)) both++;
  return both / tw.size;
}

const newestFirst = (a: Task, b: Task) => b.updatedAt - a.updatedAt || b.id - a.id;

/** The newest of `tasks` whose title is contained in `text` at FUZZY_MIN or more, or null. */
export function bestContained(tasks: readonly Task[], text: string): Task | null {
  return [...tasks].sort(newestFirst).find((t) => containment(t.title, text) >= FUZZY_MIN) ?? null;
}

/** The text a launch is matched on: description plus the brief's first LINK_BRIEF_CHARS characters. */
export const launchText = (l: Pick<LaunchInfo, "description" | "brief">) => `${l.description}\n${l.brief.slice(0, LINK_BRIEF_CHARS)}`;

/** The title an auto-created task gets: the description, else the brief's first line, at most TASK_TITLE_MAX characters. */
export function autoTitle(l: Pick<LaunchInfo, "description" | "brief">): string {
  const first = l.brief.split("\n").map((s) => s.trim()).find(Boolean) ?? "";
  return (l.description.trim() || first || "Worker task").slice(0, TASK_TITLE_MAX);
}

/**
 * Links a launch, first match wins: `task: T-n` (any status but cancelled; a done task reopens), `task: #n` in this manager's
 * scope, an open task whose assignee is the worker's name, the newest open task updated within FUZZY_WINDOW_MS whose title is
 * contained in the launch text at FUZZY_MIN, else auto-create. The last two skip a task a live run holds, but not an in_progress
 * one nobody runs: a manager that marked its TaskCreate'd task in_progress before delegating (without a `Task: #n` line) would
 * otherwise get a second auto row while its own task stayed in_progress forever. Neither ever attaches to a document card
 * (research, plan) or a brain note: a run there would leave it "blocked (worker failed)".
 */
export function linkLaunch(l: LaunchInfo, look: LinkLookup): LinkResult {
  const text = launchText(l);
  const ref = explicitRef(`${l.description}\n${l.brief}`);
  if (ref) {
    const t = "id" in ref ? look.byId(ref.id) : look.byExt(l.scope, ref.ext);
    if (t && t.status !== "cancelled") return { taskId: t.id, link: "explicit" };
  }
  const mine = look.open.filter((t) => t.kind !== "research" && t.kind !== "plan" && t.source !== "brain"
    && (FUZZY_STATUSES.has(t.status) || (t.status === "in_progress" && !look.hasLiveRun(t.id))));
  if (l.name) {
    const owned = mine.filter((t) => t.managerId === l.managerId && t.assigneeName === l.name).sort(newestFirst)[0];
    if (owned) return { taskId: owned.id, link: "owner" };
  }
  const recent = mine.filter((t) => (t.managerId === l.managerId || t.project === l.project) && l.now - t.updatedAt <= FUZZY_WINDOW_MS);
  const fuzzy = bestContained(recent, text);
  if (fuzzy) return { taskId: fuzzy.id, link: "fuzzy" };
  return { create: { title: autoTitle(l), status: "in_progress" }, link: "auto" };
}

/**
 * Same-turn dedupe (§18.11): the auto task created this turn that a TaskCreate subject matches by containment, so the TaskCreate
 * attaches its ext_id to it instead of making a second row. Null when none matches.
 */
export function autoTaskFor(subject: string, autoThisTurn: readonly Task[]): Task | null {
  return bestContained(autoThisTurn.filter((t) => t.source === "auto" && t.extId === null), subject);
}
