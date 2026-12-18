import { HostCallError } from "../host/host.client.ts";
import { toolError, toolOk, type McpTool, type ToolResult } from "../mcp/mcp.server.ts";
import type { ToolDeps } from "../mcp/mcp.tools.ts";
import type { InboxItem } from "./tasks.types.ts";

// request_file and requests_pending: how a manager turns the owner's messages (the task inbox the host fills) into board tasks.
// Both go through the host's tasks.file / tasks.inbox verbs, which hold the rules (title shape, duplicate check, one project).

const ACTIONS = ["task", "merge", "question"] as const;
type Action = (typeof ACTIONS)[number];
const FILE_MAX = 10;
const PENDING_MAX = 50;
const EXCERPT_MAX = 300;
/** The T-n a 409 names; the host puts it only in the message text. */
const TASK_REF = /\bT-(\d+)\b/;

const isInts = (v: unknown): v is number[] => Array.isArray(v) && v.length >= 1 && v.length <= FILE_MAX && v.every((n) => Number.isInteger(n) && n > 0);
const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);

/** One inbox row as a line: its number, channel, age and the owner's words (cut). */
const rowLine = (r: InboxItem, now: number): string =>
  `#${r.id} [${r.channel}, ${Math.max(0, Math.round((now - r.at) / 60_000))} min ago] ${r.text.replace(/\s+/g, " ").slice(0, EXCERPT_MAX)}`;

/** The host's answer to a filing: a 409 about a duplicate says which task, so the manager can merge into it. */
function failure(err: unknown): ToolResult {
  if (!(err instanceof HostCallError)) return toolError(`claude-manager host is not reachable (${err instanceof Error ? err.message : String(err)}). Nothing was filed.`);
  const existing = TASK_REF.exec(err.message)?.[1];
  if (err.status === 409 && existing) {
    return toolError(`Already on the board as T-${existing}: ${err.message}. Retry with action "merge" and into: ${existing} if it is the same request, or force: true if it is a different one. Nothing was filed.`);
  }
  return toolError(`request_file failed: ${err.message}. Nothing was filed.`);
}

export function requestTools(d: Pick<ToolDeps, "managerId" | "call">): McpTool[] {
  const by = `manager:${d.managerId}`;
  return [
    {
      name: "requests_pending",
      description: "List the owner's messages not filed yet (number, channel, age, words). File each with request_file before you act on it.",
      inputSchema: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: PENDING_MAX } } },
      async handler(a) {
        try {
          const limit = typeof a.limit === "number" && a.limit >= 1 ? Math.min(PENDING_MAX, Math.floor(a.limit)) : PENDING_MAX;
          const { items } = (await d.call({ verb: "tasks.inbox", args: { managerId: d.managerId, limit } })) as { items: InboxItem[] };
          return toolOk(items.length ? items.map((r) => rowLine(r, Date.now())).join("\n") : "No unfiled owner requests.");
        } catch (err) {
          return toolError(`requests_pending failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      },
    },
    {
      name: "request_file",
      description:
        "File owner requests from the inbox (requests_pending, or the number a nudge gave): action task = a new task (a one-line standalone title, 12-120 characters, at least 3 words), " +
        "merge = add them to an open task (into: its number), question = the owner only asked something. A request that repeats an open task is refused with its T-n: merge into it. " +
        "The task number goes into your briefs as `task: T-n`.",
      inputSchema: {
        type: "object",
        properties: {
          ids: { type: "array", items: { type: "integer" }, minItems: 1, maxItems: FILE_MAX, description: "Inbox numbers; rows that say one thing go together." },
          action: { enum: [...ACTIONS] },
          title: { type: "string", maxLength: 120, description: "For task: what is wanted, in your words, standing alone." },
          body: { type: "string", maxLength: 4000 },
          into: { type: "integer", description: "For merge: the task number (the n of T-n)." },
          priority: { type: "integer", minimum: 0, maximum: 3 },
          force: { type: "boolean", description: "File a new task even though it looks like an open one." },
        },
        required: ["ids", "action"],
      },
      async handler(a) {
        if (!isInts(a.ids)) return toolError(`ids must be 1-${FILE_MAX} inbox numbers.`);
        if (!ACTIONS.includes(a.action as Action)) return toolError(`action must be one of: ${ACTIONS.join(", ")}.`);
        const args = { ids: a.ids, action: a.action as Action, by, ...(str(a.title) ? { title: str(a.title)! } : {}), ...(str(a.body) ? { body: str(a.body)! } : {}),
          ...(Number.isInteger(a.into) ? { into: a.into as number } : {}), ...(typeof a.priority === "number" ? { priority: a.priority as 0 | 1 | 2 | 3 } : {}), ...(a.force === true ? { force: true } : {}) };
        try {
          const r = (await d.call({ verb: "tasks.file", args })) as { state: string; task: { id: number; title: string } | null };
          return toolOk(r.task ? `Filed as ${r.state}: T-${r.task.id} "${r.task.title}". Put \`task: T-${r.task.id}\` in the brief.` : `Marked ${r.state}.`);
        } catch (err) {
          return failure(err);
        }
      },
    },
  ];
}
