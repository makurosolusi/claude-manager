import { explicitRef } from "../tasks/tasks.link.ts";
import { parentOf } from "../tasks/tasks.mirror.ts";
import { leadingTasks } from "../web/lib/task.title.ts";

// Which tasks a tool call names, for a live call (the page) and a stored one (the transcript) alike. Pure.

/** claude-manager's own tools whose `task` is a task number. */
const WITH_TASK = /__(?:proof_share|owner_question|request_decide)$/;
/** The task number behind a step's own list number in a brief: "Task: #7 (task: T-12)", "#7 (parent T-12)", "#7 (T-12, a step)". */
const BEHIND_STEP = /^[ \t]*(?:[-*][ \t]+)?\**task\**:\**[ \t]*#\w+[ \t]*\([^()\n\d]{0,30}\bT-(\d{1,7})\b/im;

const ints = (v: unknown): number[] => (Array.isArray(v) ? v.filter((n): n is number => Number.isInteger(n)) : []);

/**
 * The numbers a step's description begins with ("T-12: run the tests", what the manager's rule asks for), or a message's summary; else
 * the `task: T-n` or `parent: T-n` of what the call says; else the numbers claude-manager's own tools take. Each once.
 */
export function tasksNamed(name: string, input: unknown): number[] {
  const i = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const title = i.description ?? i.summary;
  const leads = typeof title === "string" ? leadingTasks(title) : [];
  if (leads.length) return leads;
  const said = [i.description, i.prompt, i.message, i.summary].filter((v) => typeof v === "string").join("\n");
  const behind = BEHIND_STEP.exec(said);
  for (const ref of [explicitRef(said), behind && { id: Number(behind[1]) }, parentOf(said)]) if (ref && "id" in ref) return [ref.id];
  if (name.endsWith("__request_file")) return ints([i.into]);
  if (WITH_TASK.test(name)) return ints([i.task]);
  return name.endsWith("__tasks_close") ? [...new Set(ints(i.ids))] : [];
}
