import { addReminder, doneReminder, editReminder, listReminders, reminderHistory, removeReminder, snoozeReminder } from "../reminders/reminder.store.ts";
import { parseDue } from "../reminders/reminder.time.ts";
import { NEXT_SESSION, type Actor } from "../reminders/reminder.types.ts";
import { originFor, originOrNull } from "../telegram/telegram.follow.ts";
import { TELEGRAM_REMIND_DEFAULT_MS } from "../telegram/telegram.types.ts";
import { toolError, toolOk, type McpTool, type ToolResult } from "./mcp.server.ts";

// remind_* tools: a host manager keeps reminders in-process, as manager:<managerId>. Reminders the owner wrote are
// owner-only (the store refuses). Workers have no MCP server, so they can't reach these.

export interface RemindToolDeps {
  managerId: string;
  project?: string;
}

const ID = { type: "string", description: "reminder id like r3" };
const WHEN = { type: "string", description: 'when: "in 2h", "tomorrow 9am", "mon 9:30", "2026-12-24 09:00" or "next-session"' };
const str = (v: unknown) => (typeof v === "string" ? v : undefined);

/** The scope part of remind_edit, like `remind edit --global | --project <dir>`; nothing when neither is given. */
function scopeOf(a: Record<string, unknown>): { scope?: "global" | "project"; project?: string } {
  if (a.global !== undefined && typeof a.global !== "boolean") throw new Error("global must be true or false");
  if (a.global === true && a.project !== undefined) throw new Error("use either global or project, not both");
  if (a.global === true) return { scope: "global" };
  return str(a.project)?.trim() ? { scope: "project", project: str(a.project)!.trim() } : {};
}

/** Runs a store call; its error (bad time, unknown id, owner-only) becomes the tool's error text. */
async function guarded(what: string, fn: () => Promise<unknown> | unknown): Promise<ToolResult> {
  try {
    return toolOk(JSON.stringify(await fn()));
  } catch (err) {
    return toolError(`${what} failed: ${err instanceof Error ? err.message : String(err)}. Nothing was changed.`);
  }
}

export function reminderTools(d: RemindToolDeps): McpTool[] {
  const project = () => d.project ?? process.cwd(); // the store maps it to the git root
  const actor: Actor = `manager:${d.managerId}`;
  const byId = (name: string, description: string, run: (id: string, args: Record<string, unknown>) => Promise<unknown>, extra: Record<string, unknown> = {}, required: string[] = []): McpTool => ({
    name,
    description,
    inputSchema: { type: "object", properties: { id: ID, ...extra }, required: ["id", ...required] },
    handler: (args) => (/^r\d+$/.test(String(args.id)) ? guarded(name, () => run(String(args.id), args)) : Promise.resolve(toolError("id must look like r3."))),
  });
  return [
    {
      name: "remind_add",
      description: "Add a reminder to raise later. Default due is the next session start; global = every project, else this project. It shows up as a context line when due.",
      inputSchema: { type: "object", properties: { text: { type: "string" }, at: WHEN, global: { type: "boolean" } }, required: ["text"] },
      // Added during a Telegram-followed turn: it remembers that chat and is sent there when due (telegram.promises.ts). Without
      // `at` it fires after TELEGRAM_REMIND_DEFAULT_MS, not at the next session, which might come long after (or never reach the chat).
      handler: (args) => guarded("remind_add", () => {
        const now = Date.now();
        const origin = originOrNull(d.managerId, () => originFor(d.managerId, now), (line) => process.stderr.write(`${line}\n`));
        const due = args.at !== undefined ? parseDue(String(args.at)) : origin ? new Date(now + TELEGRAM_REMIND_DEFAULT_MS).toISOString() : NEXT_SESSION;
        return addReminder({ text: str(args.text) ?? "", due, scope: args.global === true ? "global" : "project", project: project(), origin }, actor);
      }),
    },
    {
      name: "remind_list",
      description: "List open and snoozed reminders for this project and global ones, newest first. all=true includes done ones.",
      inputSchema: { type: "object", properties: { all: { type: "boolean" } } },
      handler: (args) => guarded("remind_list", async () => (await listReminders({ project: project(), limit: 200 })).items.filter((r) => args.all === true || r.status === "open" || r.status === "snoozed")),
    },
    byId("remind_done", "Mark a reminder handled.", (id) => doneReminder(id, actor)),
    byId("remind_remove", "Delete a reminder you wrote. Reminders the owner or another manager wrote are not yours to remove.", (id) => removeReminder(id, actor)),
    byId("remind_edit", "Change a reminder's text, time and/or scope (global=true for every project, or project=<dir>). Reminders the owner wrote are owner-only.",
      (id, a) => editReminder(id, { ...(str(a.text) === undefined ? {} : { text: str(a.text) }), ...(a.at === undefined ? {} : { due: parseDue(String(a.at)) }), ...scopeOf(a) }, actor),
      { text: { type: "string" }, at: WHEN, global: { type: "boolean" }, project: { type: "string", description: "project folder; the store keys it by its git root" } }),
    byId("remind_snooze", "Move a reminder to a later time.", (id, a) => snoozeReminder(id, parseDue(String(a.at ?? "")), actor), { at: WHEN }, ["at"]),
    {
      name: "remind_history",
      description: "What changed on reminders, newest first; pass id for one reminder.",
      inputSchema: { type: "object", properties: { id: ID } },
      handler: (args) => guarded("remind_history", () => reminderHistory({ id: str(args.id) }).items),
    },
  ];
}
