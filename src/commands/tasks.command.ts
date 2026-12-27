import { parseArgs } from "node:util";
import { CliError } from "../cli.error.ts";
import { hostCall, HostCallError, HostDownError } from "../host/host.client.ts";
import { HOST_SESSION_ENV } from "../host/host.owned.ts";
import type { HostCall } from "../host/host.types.ts";
import { CLOSE_AS, CLOSE_IDS_MAX } from "../tasks/tasks.close.ts";
import type { WishAnswer } from "../tasks/tasks.wishes.ts";
import type { Command } from "./command.types.ts";
import { usageError } from "./command.usage.ts";

const USAGE = `Usage: claude-manager tasks close <T-n,...> --as done|cancelled --reason "<why>" [--evidence "<commit or check>"] [--result "<sentence>"] [--wishes '[{"n":1,"state":"done"}]']

  Close open board tasks of your own project (backlog, todo, in progress, blocked, review): done when the work is merged,
  cancelled when it is no longer wanted. Up to ${CLOSE_IDS_MAX} at once, all or nothing. Only a manager session closes tasks;
  each close shows on the card with the manager, the reason and the evidence, and the owner can reopen any task.
  --evidence is required for done: the merge commit or the check that passed.
  An owner request also needs --result, one plain sentence saying what he got, and --wishes when it has a list of wishes:
  one answer each, {"n":1,"state":"done"|"dropped"|"moved","note":"why","to":12}.

Examples:
  claude-manager tasks close T-12 --as done --reason "merged" --evidence "a1b2c3d" --result "Dark mode is in Settings." --wishes '[{"n":1,"state":"done"}]'
  claude-manager tasks close T-12,T-13 --as done --reason "merged into main" --evidence "a1b2c3d"
  claude-manager tasks close 14 --as cancelled --reason "the owner dropped it"`;

const WISHES_USAGE = `--wishes must be a JSON list, for example '[{"n":1,"state":"done"}]'`;

/** The given answers as the host takes them (it checks each one); a usage error when the text is no JSON list. */
function wishesArg(raw: string): WishAnswer[] {
  let list: unknown;
  try {
    list = JSON.parse(raw);
  } catch (err) {
    if (!(err instanceof SyntaxError)) throw err;
  }
  if (!Array.isArray(list)) throw usageError("tasks close", WISHES_USAGE, USAGE);
  return list as WishAnswer[];
}

/** Seams for tests: the host call, the env (the manager id) and the output. */
export interface TasksCliDeps { call?: (req: HostCall) => Promise<unknown>; env?: NodeJS.ProcessEnv; out?: (t: string) => void }

/** `T-12,13` as task numbers; a usage error for anything else. */
function idsOf(raw: string | undefined): number[] {
  const words = (raw ?? "").split(",").map((w) => w.trim().replace(/^T-/i, "")).filter(Boolean);
  if (!words.length || !words.every((w) => /^\d{1,9}$/.test(w))) throw usageError("tasks close", "needs task numbers like T-12,T-13", USAGE);
  if (words.length > CLOSE_IDS_MAX) throw usageError("tasks close", `at most ${CLOSE_IDS_MAX} tasks at once`, USAGE);
  return words.map(Number);
}

async function close(args: string[], d: TasksCliDeps): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({ args, allowPositionals: true, options: { as: { type: "string" }, reason: { type: "string" }, evidence: { type: "string" }, result: { type: "string" }, wishes: { type: "string" } } });
  } catch (err) {
    throw usageError("tasks close", (err as Error).message.replace(/\.$/, ""), USAGE);
  }
  const { values: v, positionals: pos } = parsed;
  if (pos.length !== 1) throw usageError("tasks close", "needs one comma list of task numbers", USAGE);
  const ids = idsOf(pos[0]);
  if (!CLOSE_AS.includes(v.as as never)) throw usageError("tasks close", `--as must be ${CLOSE_AS.join(" or ")}`, USAGE);
  const as = v.as as (typeof CLOSE_AS)[number];
  const reason = v.reason?.trim();
  if (!reason) throw usageError("tasks close", "--reason is required", USAGE);
  const evidence = v.evidence?.trim();
  if (as === "done" && !evidence) throw usageError("tasks close", "--evidence is required for done (the merge commit or the check that passed)", USAGE);
  const result = v.result?.trim();
  const wishes = v.wishes === undefined ? undefined : wishesArg(v.wishes);
  const managerId = (d.env ?? process.env)[HOST_SESSION_ENV];
  if (!managerId) throw new CliError("tasks close: only a manager session the host runs closes tasks; the owner moves cards on the board", 1, "conflict");
  try {
    const r = (await (d.call ?? hostCall)({ verb: "tasks.close", args: { managerId, ids, as, reason, ...(evidence ? { evidence } : {}), ...(result ? { result } : {}), ...(wishes ? { wishes } : {}) } })) as { tasks: { id: number }[] };
    (d.out ?? console.log)(`Closed as ${as}: ${r.tasks.map((t) => `T-${t.id}`).join(", ")}`);
    return 0;
  } catch (err) {
    if (err instanceof HostDownError) throw new CliError("tasks close: the host is not running. Start it with: claude-manager host start", 1, "server");
    if (err instanceof HostCallError) throw new CliError(`tasks close: ${err.message}`, 1, err.status === 404 ? "not_found" : err.status === 409 ? "conflict" : err.status === 400 ? "invalid" : "server");
    throw err;
  }
}

export function runTasks(args: string[], d: TasksCliDeps = {}): Promise<number> {
  const [sub, ...rest] = args;
  if (sub === "close") return close(rest, d);
  throw usageError("tasks", sub ? `unknown subcommand "${sub}"` : "needs a subcommand", USAGE);
}

export const tasksCommand: Command = {
  name: "tasks",
  summary: "Close your project's finished board tasks, with a reason and evidence",
  usage: USAGE,
  run: (args) => runTasks(args),
};
