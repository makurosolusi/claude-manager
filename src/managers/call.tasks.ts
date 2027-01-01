import { explicitRef } from "../tasks/tasks.link.ts";
import { parentOf } from "../tasks/tasks.mirror.ts";

// Which tasks a tool call names, for a live call (the page) and a stored one (the transcript) alike. Pure.

/** claude-manager's own tools whose `task` is a task number. */
const WITH_TASK = /__(?:proof_share|owner_question|request_decide)$/;

const ints = (v: unknown): number[] => (Array.isArray(v) ? v.filter((n): n is number => Number.isInteger(n)) : []);

/** `task: T-n` or `parent: T-n` in what the call says, else the numbers claude-manager's own tools take; each once. */
export function tasksNamed(name: string, input: unknown): number[] {
  const i = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const said = [i.description, i.prompt, i.message].filter((v) => typeof v === "string").join("\n");
  for (const ref of [explicitRef(said), parentOf(said)]) if (ref && "id" in ref) return [ref.id];
  if (name.endsWith("__request_file")) return ints([i.into]);
  if (WITH_TASK.test(name)) return ints([i.task]);
  return name.endsWith("__tasks_close") ? [...new Set(ints(i.ids))] : [];
}
