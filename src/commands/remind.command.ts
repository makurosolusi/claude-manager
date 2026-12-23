import { parseArgs } from "node:util";
import { actorOfBy } from "../brain/brain.memory.ts";
import { CliError } from "../cli.error.ts";
import { callerOf } from "../control/control.caller.ts";
import { addReminder, doneReminder, editReminder, listReminders, reminderHistory, removeReminder, snoozeReminder } from "../reminders/reminder.store.ts";
import { parseDue } from "../reminders/reminder.time.ts";
import { NEXT_SESSION, type HistoryLine, type Reminder } from "../reminders/reminder.types.ts";
import type { Command } from "./command.types.ts";

const USAGE = `Usage: claude-manager remind <subcommand> [--global] [--project <dir>]

  remind add "<text>" [--at <when>|--next-session] [--no-telegram]  Raise something later (default: at the next session start)
  remind list [--all] [--json]                       Open reminders for this project and global ones
  remind done <id>                                   Mark a reminder handled
  remind rm <id>                                     Delete a reminder
  remind edit <id> "<text>" [--at <when>] [--global|--project <dir>]  Change the text, and optionally the time and scope
  remind snooze <id> --at <when>                     Move a reminder to a later time
  remind history [<id>] [--json]                     What changed, newest first

  --at <when>    in 30m | in 2h | tomorrow 9am | tonight | mon 9:30 | next mon | next week | 2026-12-24 09:00 | next-session
                 the same in Indonesian: besok jam 9 | nanti malam | senin depan | 2 jam lagi
  --global       a reminder for every project
  --project <dir> the project (default: this directory)
  --all          include done reminders too (default: open and snoozed)
  --no-telegram  do not send it to your paired Telegram chat when it comes due

Reminders you wrote as the owner can only be changed by the owner. A due reminder shows up as a context line in the session;
one with a time is also sent to your paired Telegram chat (setting telegram.reminders, on by default).`;

const OPTIONS = {
  at: { type: "string" }, "next-session": { type: "boolean", default: false }, global: { type: "boolean", default: false },
  project: { type: "string" }, json: { type: "boolean", default: false }, all: { type: "boolean", default: false },
  "no-telegram": { type: "boolean", default: false },
} as const;

const SHOW_CHARS = 100;
const clip = (t: string) => (t.length > SHOW_CHARS ? `${t.slice(0, SHOW_CHARS - 1).trimEnd()}…` : t);
const pad2 = (n: number) => String(n).padStart(2, "0");
const DAY = 86_400_000;

/** `next session`, `Wed 09:00` within a week, else `2026-12-24 09:00` (local time). */
export function dueLabel(due: string, now: Date = new Date()): string {
  if (due === NEXT_SESSION) return "next session";
  const d = new Date(due);
  const clock = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  if (d.getTime() - now.getTime() < 6 * DAY && d.getTime() > now.getTime() - DAY) return `${d.toLocaleDateString("en-US", { weekday: "short" })} ${clock}`;
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${clock}`;
}

const said = (what: string) => console.log(`Remind: ${what}`);
const brief = (r: Reminder) => `${r.id} (due ${dueLabel(r.due)}) — ${clip(r.text)}`;
const listLine = (r: Reminder) => `${r.id.padEnd(5)} ${r.status.padEnd(7)} ${dueLabel(r.due).padEnd(16)} ${r.scope === "global" ? "global " : "project"}  ${r.author}  ${r.text}`;
const historyLine = (h: HistoryLine) => `${h.at.slice(0, 16).replace("T", " ")}  ${h.id.padEnd(5)} ${h.op.padEnd(6)} ${h.by}${h.after ? `  ${clip(h.after.text)}` : ""}`;

function idOf(id: string | undefined): string {
  if (!id || !/^r\d+$/.test(id)) throw new CliError(`expected a reminder id like r3\n${USAGE}`);
  return id;
}

const textOf = (words: string[]) => {
  const t = words.join(" ").trim();
  if (!t) throw new CliError(`reminder text is required\n${USAGE}`);
  return t;
};

function dueOf(at: string | undefined, nextSession: boolean): string | undefined {
  if (at !== undefined && nextSession) throw new CliError("use either --at or --next-session, not both");
  return nextSession ? NEXT_SESSION : at === undefined ? undefined : parseDue(at);
}

async function run(args: string[]): Promise<number> {
  const [sub, ...rest] = args;
  const { values: v, positionals: pos } = parseArgs({ args: rest, options: OPTIONS, allowPositionals: true });
  const project = v.project ?? process.cwd(); // the store maps it to the git root
  const actor = actorOfBy(callerOf().by);
  switch (sub) {
    case "add": {
      const r = await addReminder({ text: textOf(pos), due: dueOf(v.at, v["next-session"]) ?? NEXT_SESSION, scope: v.global ? "global" : "project", project, telegram: !v["no-telegram"] }, actor);
      said(`added ${brief(r)}`);
      return 0;
    }
    case "list": {
      const page = await listReminders({ project, limit: 200 });
      const items = v.all ? page.items : page.items.filter((r) => r.status === "open" || r.status === "snoozed");
      if (v.json) console.log(JSON.stringify(items, null, 2));
      else if (!items.length) console.log('No open reminders. Add one with: claude-manager remind add "<text>" --at "tomorrow 9am"');
      else for (const r of items) console.log(listLine(r));
      return 0;
    }
    case "done":
      said(`${(await doneReminder(idOf(pos[0]), actor)).id} done`);
      return 0;
    case "rm":
      said(`removed ${(await removeReminder(idOf(pos[0]), actor)).id}`);
      return 0;
    case "edit": {
      const id = idOf(pos[0]);
      if (v.global && v.project !== undefined) throw new CliError("use either --global or --project, not both");
      const scope = v.global ? { scope: "global" as const } : v.project !== undefined ? { scope: "project" as const, project: v.project } : {};
      const r = await editReminder(id, { text: textOf(pos.slice(1)), due: dueOf(v.at, v["next-session"]), ...scope }, actor);
      said(`edited ${brief(r)}`);
      return 0;
    }
    case "snooze": {
      const due = dueOf(v.at, v["next-session"]);
      if (!due) throw new CliError(`snooze needs --at <when>\n${USAGE}`);
      said(`snoozed ${brief(await snoozeReminder(idOf(pos[0]), due, actor))}`);
      return 0;
    }
    case "history": {
      const id = pos[0] === undefined ? undefined : idOf(pos[0]);
      const lines = reminderHistory({ id }).items;
      if (v.json) console.log(JSON.stringify(lines, null, 2));
      else if (!lines.length) console.log("No history yet.");
      else for (const h of lines) console.log(historyLine(h));
      return 0;
    }
    default:
      throw new CliError(sub ? `unknown remind subcommand "${sub}"\n${USAGE}` : USAGE);
  }
}

/** The store reports an unknown id as a plain error; a missing reminder is a state problem (not_found), not bad input. */
async function runChecked(args: string[]): Promise<number> {
  try {
    return await run(args);
  } catch (err) {
    if (err instanceof CliError && /^reminder r\d+ not found$/.test(err.message)) throw new CliError(err.message, err.exitCode, "not_found");
    throw err;
  }
}

export const remindCommand: Command = { name: "remind", summary: "Reminders for the owner and managers: add, list, done, snooze", usage: USAGE, run: runChecked };
