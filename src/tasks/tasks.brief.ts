import { taskRef, type TaskDetail, type TaskHistory, type TaskStatus } from "./tasks.types.ts";

// One task in short, for a manager that follows "#T-12": what it is, where it stands, why, its steps and what happened last.

const HISTORY_MAX = 10;
const TEXT_MAX = 2000;
const LINE_MAX = 300;

export interface TaskBrief {
  id: string; title: string; state: TaskStatus; why: string | null;
  /** The folder it belongs to: it may be another project than the reader's. */
  project: string;
  text: string;
  steps: { id: string; title: string; state: TaskStatus }[];
  /** The newest first. */
  history: { at: string; by: string; what: string }[];
}

const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);

function whatOf(h: TaskHistory): string {
  const change = h.kind === "comment" || h.kind === "created" ? (h.new ?? "") : [h.old, h.new].filter(Boolean).join(" → ");
  const name = h.kind === "field" ? h.field ?? "field" : h.kind;
  return cut(`${name}${change ? `: ${change.replace(/\s+/g, " ")}` : ""}${h.why ? ` (${h.why})` : ""}`, LINE_MAX);
}

export const briefOf = ({ task: t, subtasks, history }: TaskDetail): TaskBrief => ({
  id: taskRef(t.id), title: t.title, state: t.status, why: t.why, project: t.cwd, text: cut(t.body, TEXT_MAX),
  steps: subtasks.map((s) => ({ id: taskRef(s.id), title: s.title, state: s.status })),
  history: history.slice(0, HISTORY_MAX).map((h) => ({ at: new Date(h.at).toISOString(), by: h.by, what: whatOf(h) })),
});

/** The brief as `app read tasks.show` prints it. */
export function briefText(result: unknown): string {
  const b = result as TaskBrief;
  const { steps = [], history = [] } = b;
  return [
    `${b.id} ${b.title}`,
    `State: ${b.state}${b.why ? `, ${b.why}` : ""}`,
    `Project: ${b.project}`,
    ...(b.text ? ["", b.text] : []),
    ...(steps.length ? ["", `Steps (${steps.filter((s) => s.state === "done").length} of ${steps.length} done):`, ...steps.map((s) => `  ${s.id} [${s.state}] ${s.title}`)] : []),
    ...(history.length ? ["", "Last changes:", ...history.map((h) => `  ${h.at.slice(0, 16).replace("T", " ")} ${h.by} ${h.what}`)] : []),
  ].join("\n");
}
