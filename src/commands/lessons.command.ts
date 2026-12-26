import { basename, resolve } from "node:path";
import { parseArgs } from "node:util";
import { CliError } from "../cli.error.ts";
import { projectKeyOf, projectRootOf } from "../host/pins.ts";
import { noteSignal } from "../lessons/critic.record.ts";
import { withShared } from "../lessons/lessons.inject.ts";
import { readLessons, addOwnerLesson, removeLesson } from "../lessons/lessons.store.ts";
import { isSharedRole, LESSON_MIN_HITS, LESSON_TEXT_MAX, type Lesson, type LessonSignal, SHARED_KEY, SHARED_ROLES } from "../lessons/lessons.types.ts";
import type { Command } from "./command.types.ts";
import { usageError } from "./command.usage.ts";

const USAGE = `Usage: claude-manager lessons <subcommand> [--project <dir>]

  lessons add --role <role> "<text>"   Teach a role something for this project; it is shown to every new worker of that role (--role "*" = all roles)
  lessons add --role critic --from miss|false-alarm "<text>"  What the critic missed, or wrongly sent back; counted in its record
  lessons list [--role <role>] [--json]  The lessons: the owner's, and the ones learned from workers' proven mistakes
  lessons rm <id>                      Remove a lesson

Learned lessons come from reports a check contradicted; one is shown to workers once two different reports showed it,
only when it matches the task, at most 3 and 400 characters, labelled as data. They expire after 45 days unseen; yours do not.
The critic's lessons are the same in every project (the project's name is taken out), up to 8 and 1600 characters.

Examples:
  claude-manager lessons add --role coder "Run bun test test/api before saying the API works"
  claude-manager lessons list --role coder
  claude-manager lessons rm l-abc123`;

const OPTIONS = { role: { type: "string" }, from: { type: "string" }, project: { type: "string" }, json: { type: "boolean", default: false } } as const;

const SIGNALS: readonly string[] = ["miss", "false-alarm"] satisfies LessonSignal[];
const DROPPED_WHY = { unmatched: "no task ever matched it", expired: "not seen for 45 days", full: "more than 40 lessons" };

const hits = (n: number) => `${n} hit${n === 1 ? "" : "s"}`;
const source = (l: Lesson): string => {
  if (l.kind !== "owner") return `${hits(l.hits)}${l.hits < LESSON_MIN_HITS ? " (not shown yet)" : ""}`;
  return `${l.from ?? "owner"}${l.hits > 1 ? ` (${hits(l.hits)})` : ""}`;
};
const describe = (l: Lesson): string => `${l.id}  ${l.role}  ${source(l)}  ${l.text}`;

/** The project's lessons and, unless another role is asked for, the shared ones (dropped ones included). */
function listed(project: string, role: string | undefined): Lesson[] {
  const own = readLessons(project);
  const shared = !role || isSharedRole(role) ? readLessons(SHARED_KEY) : null;
  const file = shared ? withShared(role ?? SHARED_ROLES[0]!, own, shared) : own;
  return (file?.items ?? []).filter((l) => !role || l.role === role || l.role === "*");
}

function print(items: Lesson[]): void {
  const active = items.filter((l) => !l.droppedAt);
  const dropped = items.filter((l) => l.droppedAt);
  console.log(active.length ? active.map(describe).join("\n") : 'No lessons yet. Add one with `lessons add --role <role> "<text>"`.');
  if (dropped.length) console.log(`\nDropped (no longer given to the critic):\n${dropped.map((l) => `${l.id}  ${DROPPED_WHY[l.dropped!]}  ${l.text}`).join("\n")}`);
}

function run(args: string[]): number {
  const [sub, ...rest] = args;
  let parsed;
  try {
    parsed = parseArgs({ args: rest, options: OPTIONS, allowPositionals: true });
  } catch (err) {
    throw usageError("lessons", (err as Error).message.replace(/\.$/, ""), USAGE);
  }
  const { values: v, positionals: pos } = parsed;
  const dir = resolve(v.project ?? process.cwd());
  const project = projectKeyOf(dir).toLowerCase();
  switch (sub) {
    case "add": {
      const text = pos.join(" ").trim();
      if (!v.role || !text) throw usageError("lessons add", `needs --role and the lesson text`, USAGE);
      if (v.from !== undefined && (!isSharedRole(v.role) || !SIGNALS.includes(v.from))) throw usageError("lessons add", "--from is miss or false-alarm, with --role critic only", USAGE);
      const from = v.from as LessonSignal | undefined;
      const l = addOwnerLesson(project, v.role, text, new Date(), { from, projectName: basename(projectRootOf(dir)) });
      if (from) noteSignal(from);
      console.log(`added ${l.id} for ${l.role}${text.length > LESSON_TEXT_MAX ? ` (cut to ${LESSON_TEXT_MAX} characters)` : ""} — ${l.text}`);
      return 0;
    }
    case "list": {
      const items = listed(project, v.role);
      if (v.json) console.log(JSON.stringify(items, null, 2));
      else print(items);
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
