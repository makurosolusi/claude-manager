import { parseArgs } from "node:util";
import { realPath } from "../storage/path.real.ts";
import { resolve } from "node:path";
import { CliError } from "../cli.error.ts";
import { loadConfig } from "../config/config.store.ts";
import { previewPolicy } from "../policy/policy.apply.ts";
import { changeSleep, reasonOf } from "../policy/sleep.control.ts";
import { clockOf } from "../policy/policy.sleep.ts";
import { HOUR_MS, SLEEP_AGENT_CHANGES_PER_HOUR, SLEEP_AGENT_MAX_HOURS, SLEEP_DEFAULT_CONTINUES, SLEEP_NO_END } from "../policy/policy.sleep.constants.ts";
import { ownerOnly } from "../policy/policy.owner.ts";
import { setSleep } from "../policy/policy.service.ts";
import { callerOf } from "../control/control.caller.ts";
import type { Command } from "./command.types.ts";
import { DEV_HOOK_OPTION, sleepRoot } from "./policy.command.apply.ts";
import { runningSessionNote } from "./sleep.command.running.ts";
import { nodeNote, showReport, showStatus } from "./sleep.command.status.ts";

const USAGE = `Usage: claude-manager sleep <subcommand>

  sleep on [--until 07:00|ISO|off | --for 90m|8h|3d] [--reason "why"] [--max-continues ${SLEEP_DEFAULT_CONTINUES}] [--project <dir>] [--all] [--yes] [--dev-hook]
                                       No end: --until off (or never) sleeps until sleep off; the owner's --for and --until have no upper cap.
                                       Without either it sleeps 8 h. --max-continues counts per manager session and local day.
                                       A main manager may turn sleep on (managers scope, at most ${SLEEP_AGENT_MAX_HOURS} h, --reason required, ${SLEEP_AGENT_CHANGES_PER_HOUR}
                                       changes an hour) and extend a sleep a manager started; --all, no end and
                                       other limits are the owner's. A worker never changes sleep.
                                       Already asleep: --until/--for/--until off change the end (counts and project stay).
                                       Owner sleep mode: the manager decides and keeps working. With
                                       protection on, what would ask you is denied and queued.
                                       Covers the managers the host starts; --all covers every Claude Code
                                       session on this machine (with protection on it writes denyInsteadOfPrompting
                                       to your settings, and a project-scope policy moves to user scope until wake).
                                       Starts at once (undo with sleep off); --yes is accepted and ignored.
                                       Outside a git repo the project is the current folder (or home).
  sleep off [--reason "why"]           Wake up: restore prompts and settings (a manager may wake any sleep; --reason required)
  sleep status [--json]                Asleep / expired / awake, and the last sleep summary
  sleep report [--last] [--session <id>]
                                       Stored manager reports of the current (or last) sleep`;

const flag = (type: "string" | "boolean") => ({ type });
const opts = (args: string[], options: Record<string, { type: "string" | "boolean"; default?: boolean }>) =>
  parseArgs({ args, options, allowPositionals: false }).values;

/** `--max-continues` as an integer; range is checked by the service. */
function parseContinues(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  if (!/^\d+$/.test(raw)) throw new CliError(`invalid --max-continues "${raw}": expected an integer`);
  return Number(raw);
}

async function sleepStart(args: string[], now: Date): Promise<number> {
  const caller = callerOf();
  const v = opts(args, {
    until: flag("string"), for: flag("string"), "max-continues": flag("string"), project: flag("string"), reason: flag("string"),
    all: { type: "boolean", default: false }, yes: { type: "boolean", default: false }, ...DEV_HOOK_OPTION,
  });
  const reason = reasonOf(v.reason as string | undefined, caller);
  if (caller.agent && v.all) ownerOnly(caller, "turn sleep on for every session (--all)");
  // Show the real path the manager will work in (git root, else the folder itself, else home).
  const projectDir = realPath(sleepRoot(v.project ? resolve(v.project as string) : undefined));
  const scope = v.all ? ("all" as const) : ("managers" as const);
  const input = { until: v.until as string | undefined, for: v.for as string | undefined, maxContinues: parseContinues(v["max-continues"] as string | undefined), projectDir, scope };
  const devHook = v["dev-hook"] as boolean;
  // Preview with the same input (400/409 before any prompt); sleepOn re-checks enforcement when it writes.
  const config = await loadConfig();
  const extending = !!config.policy?.sleep;
  const next = setSleep(config, input, now);
  const sleep = next.policy!.sleep!;
  const plan = await previewPolicy(next, { devHook });
  if (scope === "all" && config.policy?.scope === "project") console.log("the policy moves to user scope for the night; wake moves it back");
  console.log(sleep.until === SLEEP_NO_END
    ? "asleep until you wake it (no end; sleep off wakes it)"
    : `asleep until ${clockOf(sleep.until)} (${((Date.parse(sleep.until) - now.getTime()) / HOUR_MS).toFixed(1)} h from now)`);
  console.log(`project: ${sleep.projectDir}`);
  const guard = next.policy!.protect !== "off";
  console.log(guard
    ? "the manager decides; what would ask you (push/release, recursive delete, secret files) is denied and queued, never run"
    : "the manager decides; protection is off: the policy denies nothing, but a prompt that would wait for you is denied at once while you sleep (managers the host runs), and sleep keeps them working and collects their reports");
  if (!guard) console.log("your Claude Code mode decides what runs, and what it would ask you is denied, not waited on");
  else if (scope === "all") console.log("while asleep, every Claude Code session on this machine denies prompts instead of waiting (permissions.denyInsteadOfPrompting)");
  else {
    console.log("while asleep, manager sessions the host starts deny prompts instead of waiting; your own sessions still ask you (--all covers every session)");
    console.log("a manager already running gets the night's settings on its next start; until then its prompts are denied by the host");
  }
  for (const line of await runningSessionNote(projectDir)) console.log(line);
  console.log(`up to ${sleep.maxContinues} extra turns per manager session and local day (the count restarts at midnight)`);
  console.log(`settings: ${plan.settingsPath ?? "-"}`);
  for (const c of plan.changes) {
    const sign = { add: "+", remove: "-", keep: "=", set: "~" }[c.op];
    console.log(`  ${sign} ${c.list ?? "key"}: ${typeof c.value === "string" ? c.value : JSON.stringify(c.value)}`);
  }
  const { notice } = await changeSleep({ action: "on", input, reason, caller, expectedEtag: plan.etag, devHook, now });
  console.log(`\n${extending ? "Sleep extended" : "Sleep mode on"} until ${clockOf(sleep.until)}. Wake up with: claude-manager sleep off`);
  if (notice) console.log(notice);
  return 0;
}

async function sleepWake(args: string[]): Promise<number> {
  const caller = callerOf();
  const reason = reasonOf(opts(args, { reason: flag("string") }).reason as string | undefined, caller);
  if (!(await loadConfig()).policy?.sleep) return console.log("not asleep"), 0;
  const { notice } = await changeSleep({ action: "off", reason, caller });
  console.log("awake; prompts restored");
  if (notice) console.log(notice);
  const note = nodeNote();
  if (note) console.log(note);
  return 0;
}

export const sleepCommand: Command = {
  name: "sleep",
  summary: "Owner sleep mode: managers keep working and report; with protection on, what would ask you is queued",
  usage: USAGE,
  async run(args) {
    const [sub, ...rest] = args;
    switch (sub) {
      case "on":
        return sleepStart(rest, new Date());
      case "off":
        return sleepWake(rest);
      case "status":
        return showStatus(opts(rest, { json: { type: "boolean", default: false } }).json as boolean);
      case "report": {
        const v = opts(rest, { last: { type: "boolean", default: false }, session: flag("string") });
        return showReport({ last: v.last as boolean, session: v.session as string | undefined });
      }
      default:
        throw new CliError(sub ? `unknown sleep subcommand "${sub}"\n${USAGE}` : USAGE);
    }
  },
};
