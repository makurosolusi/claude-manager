import { normalizeText } from "../brain/brain.score.ts";
import { FUZZY_MIN, FUZZY_WINDOW_MS, OPEN_STATUSES, LINK_BRIEF_CHARS, TASK_TITLE_MAX, type RunLink, type Task, type TaskStatus } from "./tasks.types.ts";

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

/** A line that begins with `task:`, after an optional list mark and bold stars. A quoted line (`>`, backtick) is not one. */
const LABEL_REF = /^[ \t]*(?:[-*][ \t]+)?\**task\**:\**[ \t]*(?:T-(\d+)|#(\w+))\b/gim;
const MENTION_REF = /\btask:\s*(?:T-(\d+)|#(\w+))\b/i;
const OPENING_FENCE = /^ {0,3}(`{3,}(?!.*`)|~{3,})/;
const CLOSING_FENCE = /^ {0,3}(`{3,}|~{3,})\s*$/;
const INDENTED = /^(?: {4}| {0,3}\t)/;
/** Statuses fuzzy and owner-name matches may attach to; in_progress joins them only while no run is live on it (see `linkLaunch`). */
const FUZZY_STATUSES: ReadonlySet<TaskStatus> = new Set(["todo", "backlog", "blocked", "review"]);
const wordSet = (t: string) => new Set(normalizeText(t).split(" ").filter(Boolean));

export type TaskRef = { id: number } | { ext: string };
const toRef = (m: RegExpMatchArray): TaskRef => (m[1] ? { id: Number(m[1]) } : { ext: m[2]! });

/** The text with its code blocks blanked: fenced (an unclosed fence runs to the end) or indented by four spaces or a tab. */
function withoutCode(text: string): string {
  let fence = "";
  return text.split("\n").map((line) => {
    if (fence) {
      const end = CLOSING_FENCE.exec(line)?.[1];
      if (end?.startsWith(fence)) fence = "";
      return "";
    }
    fence = OPENING_FENCE.exec(line)?.[1] ?? "";
    return fence || INDENTED.test(line) ? "" : line;
  }).join("\n");
}

/** The references of the labelled lines, in text order. */
export const labelledRefs = (text: string): TaskRef[] => Array.from(withoutCode(text).matchAll(LABEL_REF), toRef);

/** The first labelled `task: T-n` or `task: #n` of a text; without one, the first mention; else null. */
export function explicitRef(text: string): TaskRef | null {
  const labelled = labelledRefs(text)[0];
  if (labelled) return labelled;
  const mention = MENTION_REF.exec(withoutCode(text));
  return mention ? toRef(mention) : null;
}

/** Looks a reference up for a manager of `project`. T-numbers are global, so another project's number finds nothing. */
export const finder = (project: string, byId: (id: number) => Task | null, byExt: (ext: string) => Task | null) => (ref: TaskRef) => {
  if ("ext" in ref) return byExt(ref.ext);
  const t = byId(ref.id);
  return t?.project === project ? t : null;
};

/** The task of the first reference that exists and is not cancelled, or null. */
export function firstNamed(refs: readonly TaskRef[], find: (ref: TaskRef) => Task | null): Task | null {
  for (const ref of refs) {
    const t = find(ref);
    if (t && t.status !== "cancelled") return t;
  }
  return null;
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
 * Links a launch, first match wins: a labelled `task: T-n` (of this project) or `task: #n` (this manager's scope; any status
 * but cancelled, a done task reopens), without any labelled line a mention of an open task of this project, an open task whose assignee is the
 * worker's name, the newest open task updated within FUZZY_WINDOW_MS whose title is contained in the launch text at FUZZY_MIN,
 * else auto-create. The last two skip a task a live run holds, but not an in_progress
 * one nobody runs: a manager that marked its TaskCreate'd task in_progress before delegating (without a `Task: #n` line) would
 * otherwise get a second auto row while its own task stayed in_progress forever. Neither ever attaches to a document card
 * (research, plan) or a brain note: a run there would leave it "blocked (worker failed)".
 */
export function linkLaunch(l: LaunchInfo, look: LinkLookup): LinkResult {
  const text = launchText(l);
  const said = `${l.description}\n${l.brief}`;
  const find = finder(l.project, look.byId, (ext) => look.byExt(l.scope, ext));
  const labelled = labelledRefs(said);
  const ref = explicitRef(said);
  const named = firstNamed(labelled.length || !ref ? labelled : [ref], find);
  if (named && (labelled.length || (OPEN_STATUSES.includes(named.status) && named.project === l.project))) return { taskId: named.id, link: "explicit" };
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
