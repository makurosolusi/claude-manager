import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { CliError } from "../cli.error.ts";
import { projectKeyOf } from "../host/pins.ts";
import { readLessons, addOwnerLesson, removeLesson } from "../lessons/lessons.store.ts";
import { LESSON_MIN_HITS, LESSON_TEXT_MAX, type Lesson } from "../lessons/lessons.types.ts";
import type { Command } from "./command.types.ts";
import { usageError } from "./command.usage.ts";

const USAGE = `Usage: claude-manager lessons <subcommand> [--project <dir>]

  lessons add --role <role> "<text>"   Teach a role something for this project; it is shown to every new worker of that role (--role "*" = all roles)
  lessons list [--role <role>] [--json]  The lessons: the owner's, and the ones learned from workers' proven mistakes
  lessons rm <id>                      Remove a lesson

Learned lessons come from reports a check contradicted; one is shown to workers once two different reports showed it,
only when it matches the task, at most 3 and 400 characters, labelled as data. They expire after 45 days unseen; yours do not.

Examples:
  claude-manager lessons add --role coder "Run bun test test/api before saying the API works"
  claude-manager lessons list --role coder
  claude-manager lessons rm l-abc123`;

const OPTIONS = { role: { type: "string" }, project: { type: "string" }, json: { type: "boolean", default: false } } as const;

const describe = (l: Lesson): string => `${l.id}  ${l.role}  ${l.kind === "owner" ? "owner" : `${l.hits} hit${l.hits === 1 ? "" : "s"}${l.hits < LESSON_MIN_HITS ? " (not shown yet)" : ""}`}  ${l.text}`;

function run(args: string[]): number {
  const [sub, ...rest] = args;
  let parsed;
  try {
    parsed = parseArgs({ args: rest, options: OPTIONS, allowPositionals: true });
  } catch (err) {
    throw usageError("lessons", (err as Error).message.replace(/\.$/, ""), USAGE);
  }
  const { values: v, positionals: pos } = parsed;
  const project = projectKeyOf(resolve(v.project ?? process.cwd())).toLowerCase();
  switch (sub) {
    case "add": {
      const text = pos.join(" ").trim();
      if (!v.role || !text) throw usageError("lessons add", `needs --role and the lesson text`, USAGE);
      const l = addOwnerLesson(project, v.role, text);
      console.log(`added ${l.id} for ${l.role}${text.length > LESSON_TEXT_MAX ? ` (cut to ${LESSON_TEXT_MAX} characters)` : ""} — ${l.text}`);
      return 0;
    }
    case "list": {
      const items = (readLessons(project)?.items ?? []).filter((l) => !v.role || l.role === v.role || l.role === "*");
      if (v.json) console.log(JSON.stringify(items, null, 2));
      else console.log(items.length ? items.map(describe).join("\n") : 'No lessons yet. Add one with `lessons add --role <role> "<text>"`.');
      return 0;
    }
    case "rm":
      if (!pos[0]) throw usageError("lessons rm", "needs a lesson id", USAGE);
      if (!removeLesson(project, pos[0])) throw new CliError(`lessons rm: no lesson ${pos[0]} in this project`, 1, "not_found");
      console.log(`removed ${pos[0]}`);
      return 0;
    default:
      throw usageError("lessons", sub ? `unknown subcommand "${sub}"` : "needs a subcommand", USAGE);
  }
}

export const lessonsCommand: Command = {
  name: "lessons",
  summary: "Per-role lessons from proven mistakes: add, list, remove",
  usage: USAGE,
  run,
};
