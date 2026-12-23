import type { PoolAgent } from "../../server/divisions.types.ts";
import type { ToolCall } from "./managers.model.ts";
import { personaFor } from "./workspace.persona.ts";
import { delegationOf } from "./workspace.team.ts";
import { words } from "../../lang/lang.ts";
import { fmtInt } from "./format.ts";

// The manager's plan as a checklist, from its own to-do tools (TodoWrite, or TaskCreate/TaskUpdate). Pure.

const SAY = words(
  { untitled: (id: string) => `Task ${id}`, progress: (done: number, total: number) => `${done} of ${total} done` },
  { untitled: (id) => `Tugas ${id}`, progress: (done, total) => `${fmtInt(done)} dari ${fmtInt(total)} selesai` },
);

export type PlanStatus = "pending" | "in_progress" | "completed";
/** One step of the plan; `owner` is the bot it went to (undefined: the manager keeps it). */
export interface PlanItem { id: string; text: string; status: PlanStatus; owner?: string }

const STATUSES: readonly string[] = ["pending", "in_progress", "completed"];
const statusOf = (v: unknown): PlanStatus => (typeof v === "string" && STATUSES.includes(v) ? (v as PlanStatus) : "pending");
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});

/** The last TodoWrite list of the calls, or null when there is none. */
function todoList(calls: readonly ToolCall[]): PlanItem[] | null {
  const last = calls.findLast((c) => c.name === "TodoWrite");
  if (!last) return null;
  const todos = rec(last.input).todos;
  if (!Array.isArray(todos)) return null;
  return todos.flatMap((t, i) => {
    const r = rec(t);
    const text = str(r.content) || str(r.activeForm);
    return text ? [{ id: str(r.id) || String(i + 1), text, status: statusOf(r.status) }] : [];
  });
}

/**
 * The task list the TaskCreate/TaskUpdate calls build, or null when there is none. The CLI numbers tasks 1, 2, 3… in creation
 * order and says so only in the result text, so the ids are counted here.
 */
// ponytail: counted ids assume this chat's task list starts at 1; read the TaskCreate result text if a resumed chat breaks it.
function taskList(calls: readonly ToolCall[]): PlanItem[] | null {
  if (!calls.some((c) => c.name === "TaskCreate")) return null;
  const items = new Map<string, PlanItem>();
  let created = 0; // a counter, not the map size: a deleted task must not hand its number to the next one
  for (const c of calls) {
    const i = rec(c.input);
    if (c.name === "TaskCreate") {
      const id = String(++created);
      items.set(id, { id, text: str(i.subject) || str(i.description) || SAY().untitled(id), status: "pending" });
    } else if (c.name === "TaskUpdate") {
      const id = str(i.taskId);
      const cur = items.get(id);
      if (!cur) continue;
      if (i.status === "deleted") { items.delete(id); continue; }
      items.set(id, { ...cur, text: str(i.subject) || cur.text, status: i.status === undefined ? cur.status : statusOf(i.status), owner: str(i.owner) || cur.owner });
    }
  }
  return [...items.values()];
}

const lowered = (s: string) => s.toLowerCase();

/**
 * Who a step went to: the owner the manager set, else a bot whose task matches the step's text, else a bot named in it
 * (by agent name or nickname, as a whole word). Undefined when none: the manager's own step.
 */
export function ownerOf(item: Pick<PlanItem, "text" | "owner">, calls: readonly ToolCall[], pool: readonly PoolAgent[] = []): string | undefined {
  if (item.owner) return item.owner;
  const text = lowered(item.text);
  const handed = calls.flatMap((c) => delegationOf(c) ?? []);
  const byTask = handed.find((d) => d.task && (lowered(d.task).includes(text) || text.includes(lowered(d.task))));
  if (byTask) return byTask.bot;
  const named = (n: string) => new RegExp(`\\b${n.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(text);
  return handed.find((d) => named(d.bot) || named(personaFor(d.bot, pool).nickname))?.bot;
}

/** The plan of a reply with an owner per step; null when the manager made none. */
export function planOf(calls: readonly ToolCall[], pool: readonly PoolAgent[] = []): PlanItem[] | null {
  const list = todoList(calls) ?? taskList(calls);
  if (!list || list.length === 0) return null;
  return list.map((it) => ({ ...it, owner: ownerOf(it, calls, pool) }));
}

/** "2 of 5 done". */
export const planProgress = (items: readonly PlanItem[]): string => SAY().progress(items.filter((i) => i.status === "completed").length, items.length);
