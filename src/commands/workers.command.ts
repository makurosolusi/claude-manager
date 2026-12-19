import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { CliError } from "../cli.error.ts";
import { hostCall, HostCallError, HostDownError } from "../host/host.client.ts";
import { ensureHost } from "../host/host.ensure.ts";
import type { HostCall } from "../host/host.types.ts";
import type { Command } from "./command.types.ts";
import { runWorkersStats, STATS_USAGE } from "./workers.stats.ts";
import { runWorkersStatus, STATUS_USAGE } from "./workers.status.ts";

const USAGE = `Usage: claude-manager workers [<managerId>] [--json]
       claude-manager workers stop|pause|resume <managerId> <taskId> [--force]
       claude-manager workers stop <managerId> --all [--force] --yes
       claude-manager workers status [--session <id>] [--json]   (health from heartbeats; no host needed)
       claude-manager workers stats [--json]   (typical run time per role; no host needed)

List the workers a manager launched, or stop, pause or resume one (or stop them all).
  --force   act on a worker that is mid-write (unsafe) anyway
  --yes     skip the confirmation of --all (required when stdin is not a terminal)`;

const ACTIONS = ["stop", "pause", "resume"] as const;
type Action = (typeof ACTIONS)[number];
const BY = "cli";
const FAILED = ["refused", "error"]; // outcomes that exit 1; the others (stopped, stopping, paused, resumed) are not failures (an error carries the error name as its reason)
const COLUMNS = ["TYPE", "STATUS", "UNSAFE", "LASTTOOL", "TASK"];

type WorkerView = { taskId: string; type: string; status: string; unsafe: boolean; lastTool?: string | null };
type Result = { taskId: string; outcome: string; reason?: string };

/** Seams for tests: the host call, the host check and the terminal. */
export interface WorkersDeps {
  call?: (req: { verb: string; args: unknown }) => Promise<unknown>;
  ensure?: typeof ensureHost;
  out?: (text: string) => void;
  err?: (text: string) => void;
  tty?: boolean;
  ask?: (question: string) => Promise<string>;
}

async function terminalAsk(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return await rl.question(question);
  } finally {
    rl.close();
  }
}

function table(workers: WorkerView[]): string[] {
  const rows = [COLUMNS, ...workers.map((w) => [w.type, w.status, w.unsafe ? "yes" : "no", w.lastTool || "-", w.taskId])];
  const widths = COLUMNS.map((_, i) => Math.max(...rows.map((r) => r[i]!.length)));
  return rows.map((r) => r.map((c, i) => c.padEnd(widths[i]!)).join("  ").trimEnd());
}

/** Runs `claude-manager workers ...`; returns the exit code (1 when the host is down or any result is refused or errored). */
export async function runWorkers(args: string[], deps: WorkersDeps = {}): Promise<number> {
  if (args[0] === "status") return args.some((a) => a === "-h" || a === "--help") ? (void (deps.out ?? console.log)(STATUS_USAGE), 0) : runWorkersStatus(args.slice(1), deps.out ? { out: deps.out } : {});
  if (args[0] === "stats") return args.some((a) => a === "-h" || a === "--help") ? (void (deps.out ?? console.log)(STATS_USAGE), 0) : runWorkersStats(args.slice(1), deps.out ? { out: deps.out } : {});
  const { values, positionals } = parseArgs({
    args,
    options: { json: { type: "boolean", default: false }, force: { type: "boolean", default: false }, all: { type: "boolean", default: false }, yes: { type: "boolean", default: false } },
    allowPositionals: true,
  });
  const out = deps.out ?? ((t: string) => void console.log(t));
  const err = deps.err ?? ((t: string) => void console.error(t));
  const call = deps.call ?? ((req) => hostCall(req as HostCall));
  const action = ACTIONS.find((a) => a === positionals[0]);
  const [managerId, taskId] = action ? positionals.slice(1) : positionals;
  const tty = deps.tty ?? (process.stdin.isTTY === true && process.stdout.isTTY === true);
  const list = async (id: string) => ((await call({ verb: "workers.list", args: { managerId: id } })) as { workers: WorkerView[] }).workers;

  if (action) {
    if (!managerId) throw new CliError(`workers ${action}: a manager id is required\n${USAGE}`);
    if (values.all ? action !== "stop" || taskId : !taskId) throw new CliError(values.all ? `--all only goes with "stop <managerId>"\n${USAGE}` : `workers ${action}: a task id is required (or --all)\n${USAGE}`);
    if (values.all && !values.yes && !tty) throw new CliError("workers stop --all needs --yes when stdin is not a terminal");
  } else if (positionals.length > 1 || values.all || values.force || values.yes) {
    throw new CliError(USAGE);
  }

  try {
    await (deps.ensure ?? ensureHost)({ allowStart: false });
    if (!action) {
      const ids = managerId ? [managerId] : ((await call({ verb: "list", args: {} })) as { managers: Array<{ id: string }> }).managers.map((m) => m.id);
      const all = await Promise.all(ids.map(async (id) => ({ managerId: id, workers: await list(id) })));
      if (values.json) out(JSON.stringify(managerId ? { workers: all[0]!.workers } : { managers: all }));
      for (const m of values.json ? [] : all) {
        if (!managerId) out(`manager ${m.managerId}`);
        out(m.workers.length ? table(m.workers).join("\n") : "no workers");
      }
      return 0;
    }
    if (values.all && !values.yes) {
      const unsafe = (await list(managerId!)).filter((w) => w.unsafe);
      for (const w of unsafe) err(`unsafe (mid-write): ${w.type} ${w.taskId}`);
      const answer = await (deps.ask ?? terminalAsk)(`Stop every worker of manager ${managerId}${values.force ? " (forced)" : ""}? [y/N] `);
      if (!/^y(es)?$/i.test(answer.trim())) return err("cancelled"), 1;
    }
    const target = values.all ? { all: true } : { taskId };
    const { results } = (await call({ verb: "workers.control", args: { managerId, ...target, action: action satisfies Action, ...(values.force ? { force: true } : {}), by: BY } })) as { results: Result[] };
    if (values.json) out(JSON.stringify({ results }));
    else results.forEach((r) => out(`${r.taskId} ${r.outcome}${r.reason ? ` (${r.reason})` : ""}`));
    return results.some((r) => FAILED.includes(r.outcome)) ? 1 : 0;
  } catch (e) {
    if (e instanceof HostDownError) return err("host not running"), 1;
    if (e instanceof HostCallError) return err(`workers: ${e.message}`), 1;
    throw e;
  }
}

export const workersCommand: Command = {
  name: "workers",
  summary: "List, stop, pause or resume the workers a manager launched",
  usage: USAGE,
  run: (args) => runWorkers(args),
};
