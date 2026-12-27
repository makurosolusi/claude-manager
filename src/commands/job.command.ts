import { parseArgs } from "node:util";
import { actorOfBy } from "../brain/brain.memory.ts";
import { CliError } from "../cli.error.ts";
import { callerOf } from "../control/control.caller.ts";
import { listRuns } from "../jobs/job.ledger.ts";
import { DAY_MS } from "../jobs/job.limits.ts";
import { createJob, editJob, extendJob, getJob, getJobOrRemoved, listJobs, pauseJob, removeJob, resumeJob } from "../jobs/job.store.ts";
import { runNowAndKick } from "../jobs/job.kick.ts";
import { jobFromSentence } from "../jobs/job.say.ts";
import type { Job, JobCaps, JobSchedule } from "../jobs/job.types.ts";
import type { JobInput, JobPatch } from "../jobs/job.validate.ts";
import { UNATTENDED_ENV, UNATTENDED_NO_SCHEDULE } from "../policy/policy.unattended.ts";
import type { Command } from "./command.types.ts";
import { cannotText, jobDetail, jobLine, jobTz, parseDays, parseDuration, runLine, saidLines, statusLabel } from "./job.format.ts";

const USAGE = `Usage: claude-manager jobs <subcommand>

  jobs add <agent> --every 60m --brief "<text>"                    Run an agent every hour (15m or more: 30m, 2h, 1d)
  jobs add <agent> --at 08:00 [--days mon-fri] --brief "<text>"    Run it daily at a time, on chosen weekdays
  jobs add <agent> --loop [--gap 5m] --brief "<text>"              Run it again and again (--check <cmd> stops it when it passes)
  jobs add --telegram "<text>" --every 60m                         Send a fixed text to your paired Telegram (or --at): no agent, no tokens
  jobs ask "<sentence>" [--json]      A schedule from one sentence in your words; saved at once, or as a draft that waits
  jobs edit <id> [same flags as add]  Change a job: only the flags given (the owner is told)
  jobs run <id>                       Run it now (a telegram job sends its text at once); counts as a run; only the owner
  jobs list [--all] [--json]          Jobs of this project (--all: every project); times in each job's time zone
  jobs show <id> [--json]             One job, its last run and last result
  jobs runs <id> [--limit 20] [--json]  Run history: status, time, cost, summary (also for a removed job)
  jobs pause <id>                     Stop firing (anyone may)
  jobs resume <id>                    Start again; only the owner (after a pause)
  jobs extend <id> [--days 7]         Push the expiry later; only the owner
  jobs rm <id>                        Delete the job; its history stays

  --project <dir>   the project (default: this directory)     --division <id>  the division that runs it
  --tz <zone>       schedule time zone (default: this machine's)
  --max-runs <n> (20)  --max-runtime <min> (30)  --usd-per-day <n> (1)  --fail-pause <n> (2)  --expires <7d>
  --check <cmd>     owner only: exit 0 ends the loop

A job a manager adds starts at once, within its caps; the owner is told and can pause it. Runs are unattended: they never push or deploy.`;

const OPTIONS = {
  every: { type: "string" }, at: { type: "string" }, days: { type: "string" }, tz: { type: "string" }, loop: { type: "boolean", default: false },
  check: { type: "string" }, gap: { type: "string" }, brief: { type: "string" }, telegram: { type: "string" }, project: { type: "string" }, division: { type: "string" },
  "max-runs": { type: "string" }, "max-runtime": { type: "string" }, "usd-per-day": { type: "string" }, "fail-pause": { type: "string" },
  expires: { type: "string" }, limit: { type: "string" }, json: { type: "boolean", default: false }, all: { type: "boolean", default: false },
} as const;
const parse = (args: string[]) => parseArgs({ args, options: OPTIONS, allowPositionals: true });
type Flags = ReturnType<typeof parse>["values"];

const MIN_MS = 60_000;
const DEFAULT_EXTEND_DAYS = 7;
const DEFAULT_RUNS_SHOWN = 20;
const said = (what: string) => console.log(`Jobs: ${what}`);
function num(flag: string, v: string | undefined): number | undefined {
  if (v === undefined) return undefined;
  if (!/^\d+(\.\d+)?$/.test(v)) throw new CliError(`${flag} expects a number; got ${JSON.stringify(v)}`);
  return Number(v);
}

function idOf(id: string | undefined): string {
  if (!id || !/^j\d+$/.test(id)) throw new CliError(`expected a job id like j3\n${USAGE}`);
  return id;
}

function capsOf(v: Flags): Partial<JobCaps> {
  const c = { maxRuns: num("--max-runs", v["max-runs"]), maxRuntimeMin: num("--max-runtime", v["max-runtime"]), usdPerDay: num("--usd-per-day", v["usd-per-day"]), failPause: num("--fail-pause", v["fail-pause"]) };
  return Object.fromEntries(Object.entries(c).filter(([, x]) => x !== undefined));
}

const scheduleOf = (v: Flags) => ({ ...(v.every ? { every: parseDuration(v.every, "--every") } : { at: v.at!, ...(v.days ? { days: parseDays(v.days) } : {}) }), ...(v.tz ? { tz: v.tz } : {}) });
/** Flags that only an agent's job takes: a telegram job runs no agent, so no brief, division, loop, cost or runtime cap. */
const AGENT_ONLY = ["brief", "division", "loop", "check", "gap", "usd-per-day", "max-runtime"] as const;

/** The job a `jobs add` line describes; the store validates every field. */
export function inputOf(agent: string | undefined, v: Flags, brief: string, now: Date = new Date()): JobInput {
  const expires = v.expires ? { expiresAt: new Date(now.getTime() + parseDuration(v.expires, "--expires") * MIN_MS).toISOString() } : {};
  if (v.telegram !== undefined) {
    const extra = AGENT_ONLY.filter((f) => v[f] !== undefined && v[f] !== false);
    if (agent || extra.length) throw new CliError(`a telegram job sends a fixed text and runs no agent; drop ${agent ? `"${agent}"` : extra.map((f) => `--${f}`).join(", ")}`);
    if ((v.every === undefined) === (v.at === undefined)) throw new CliError("pick one: --every <30m|2h> or --at <HH:MM>");
    if (v.days && !v.at) throw new CliError("--days goes with --at");
    return { type: "telegram", agent: "", project: v.project ?? process.cwd(), brief: v.telegram, caps: capsOf(v), ...expires, schedule: scheduleOf(v) };
  }
  if (!agent) throw new CliError(`jobs add needs an agent name\n${USAGE}`);
  const base = { agent, project: v.project ?? process.cwd(), ...(v.division ? { division: v.division } : {}), brief, caps: capsOf(v), ...expires };
  if (v.loop) {
    if (v.every || v.at) throw new CliError("use either --loop or a schedule (--every / --at), not both");
    return { ...base, type: "loop", loop: { ...(v.check === undefined ? {} : { checkCmd: v.check }), ...(v.gap ? { gapMin: parseDuration(v.gap, "--gap") } : {}) } };
  }
  if ((v.every === undefined) === (v.at === undefined)) throw new CliError("pick one: --every <30m|2h> or --at <HH:MM> (or --loop)");
  if (v.days && !v.at) throw new CliError("--days goes with --at");
  return { ...base, type: "schedule", schedule: scheduleOf(v) };
}

/** An ask job's new time keeps which days it runs on; `--days` replaces them. */
function keptDays(j: Job, v: Flags): Partial<JobSchedule> {
  const { every: _every, at: _at, tz: _tz, ...kept } = j.schedule!;
  return v.days ? (kept.more ? { more: kept.more } : {}) : kept;
}

/** The change a `jobs edit` line asks for: only the flags given; a loop's --gap and --check keep the other loop value. */
export function patchOf(j: Job, v: Flags, now: Date = new Date()): JobPatch {
  const p: JobPatch = {};
  if (v.telegram !== undefined && j.type !== "telegram") throw new CliError("--telegram changes the text of a telegram job; an agent's job takes --brief");
  if (v.telegram !== undefined) p.brief = v.telegram;
  if (v.brief !== undefined) p.brief = v.brief;
  if (v.project !== undefined) p.project = v.project;
  if (v.division !== undefined) p.division = v.division;
  if (v.days && !v.at) throw new CliError("--days goes with --at");
  if (j.type === "ask" && (v.loop || v.gap !== undefined || v.check !== undefined)) throw new CliError(`${j.id} runs your sentence on a schedule: it has no loop. Change its time with --at or --every`);
  if (v.every !== undefined || v.at !== undefined) {
    if (v.loop) throw new CliError("use either --loop or a schedule (--every / --at), not both");
    if (v.every !== undefined && v.at !== undefined) throw new CliError("pick one: --every <30m|2h> or --at <HH:MM>");
    p.type = j.type === "telegram" || j.type === "ask" ? j.type : "schedule";
    p.schedule = { ...(v.every ? { every: parseDuration(v.every, "--every") } : { ...(j.type === "ask" ? keptDays(j, v) : {}), at: v.at!, ...(v.days ? { days: parseDays(v.days) } : {}) }), tz: v.tz ?? j.schedule?.tz };
  } else if (v.tz !== undefined) {
    if (!j.schedule) throw new CliError("--tz goes with a schedule job");
    p.schedule = { ...j.schedule, tz: v.tz };
  }
  if (v.loop || v.gap !== undefined || v.check !== undefined) {
    p.type = "loop";
    p.loop = { ...j.loop, ...(v.check === undefined ? {} : { checkCmd: v.check }), ...(v.gap ? { gapMin: parseDuration(v.gap, "--gap") } : {}) };
  }
  const caps = capsOf(v);
  if (Object.keys(caps).length) p.caps = caps;
  if (v.expires) p.expiresAt = new Date(now.getTime() + parseDuration(v.expires, "--expires") * MIN_MS).toISOString();
  if (!Object.keys(p).length) throw new CliError(`jobs edit needs something to change, such as --brief or --at\n${USAGE}`);
  return p;
}

async function ask(words: string[], v: Flags, by: string): Promise<number> {
  const extra = Object.entries(v).filter(([k, x]) => k !== "json" && x !== undefined && x !== false);
  if (extra.length) throw new CliError(`jobs ask takes only the sentence and --json; say the rest in the sentence, not with ${extra.map(([k]) => `--${k}`).join(", ")}`);
  if (process.env[UNATTENDED_ENV] === "1") throw new CliError(UNATTENDED_NO_SCHEDULE);
  const said = await jobFromSentence(words.join(" "), by);
  if ("cannot" in said) throw new CliError(cannotText(said.cannot));
  console.log(v.json ? JSON.stringify(said, null, 2) : saidLines(said));
  return 0;
}

async function run(args: string[]): Promise<number> {
  const [sub, ...rest] = args;
  const { values: v, positionals: pos } = parse(rest);
  const by = actorOfBy(callerOf().by);
  switch (sub) {
    case "ask": return ask(pos, v, by);
    case "add": {
      const brief = v.brief ?? pos.slice(1).join(" ");
      const j = await createJob(inputOf(pos[0], v, brief), by);
      said(`added ${j.id} (${statusLabel(j)}); it runs on the host's next tick and the owner is told, who can pause it: claude-manager jobs pause ${j.id}`);
      return 0;
    }
    case "list": {
      const items = (await listJobs({ ...(v.all ? {} : { project: v.project ?? process.cwd() }), limit: 200 })).items;
      if (v.json) console.log(JSON.stringify(items, null, 2));
      else if (!items.length) console.log("No jobs here. See how to add one: claude-manager guide jobs");
      else for (const j of items) console.log(jobLine(j));
      return 0;
    }
    case "show": {
      const j = await getJob(idOf(pos[0]));
      console.log(v.json ? JSON.stringify(j, null, 2) : jobDetail(j, listRuns(j.id, 1)[0]));
      return 0;
    }
    case "runs": {
      const id = idOf(pos[0]);
      const j = await getJobOrRemoved(id);
      const runs = listRuns(id, num("--limit", v.limit) ?? DEFAULT_RUNS_SHOWN);
      if (v.json) console.log(JSON.stringify(runs, null, 2));
      else {
        if (j.status === "deleted") console.log(`Job ${id} was removed; its history stays.`);
        if (!runs.length) console.log("No runs yet.");
        else {
          console.log(`Times in ${jobTz(j)}`);
          for (const r of runs) console.log(runLine(r, jobTz(j)));
        }
      }
      return 0;
    }
    case "edit": {
      const id = idOf(pos[0]);
      const j = await editJob(id, patchOf(await getJob(id), v), by);
      said(`edited ${j.id} (${statusLabel(j)})${j.needsOk ? `; the owner turns it on with: claude-manager jobs resume ${j.id}` : "; the owner is told"}`);
      return 0;
    }
    case "run": {
      const r = await runNowAndKick(idOf(pos[0]), by);
      const verb = r.job.type === "telegram" ? "sent" : "started";
      said(r.ran ? `${r.job.id} ${verb} now; see it with: claude-manager jobs runs ${r.job.id}` : `${r.job.id} ${r.note ?? "runs within a minute"}`);
      return 0;
    }
    case "pause": said(`paused ${(await pauseJob(idOf(pos[0]), by)).id}`); return 0;
    case "resume": said(`resumed ${(await resumeJob(idOf(pos[0]), by)).id}`); return 0;
    case "rm": said(`removed ${(await removeJob(idOf(pos[0]), by)).id}`); return 0;
    case "extend": {
      const j = await extendJob(idOf(pos[0]), num("--days", v.days) ?? DEFAULT_EXTEND_DAYS, by);
      said(`${j.id} now expires ${j.expiresAt.slice(0, 10)} (${Math.round((Date.parse(j.expiresAt) - Date.now()) / DAY_MS)} days)${j.status === "paused" ? "; it is paused: resume it to run again" : ""}`);
      return 0;
    }
    default:
      throw new CliError(sub ? `unknown jobs subcommand "${sub}"\n${USAGE}` : USAGE);
  }
}

/** The store reports an unknown job and a refused actor as plain errors; those are state problems, not bad input. */
async function runChecked(args: string[]): Promise<number> {
  try {
    return await run(args);
  } catch (err) {
    if (err instanceof CliError && err.reason === "invalid" && (/^job j\d+ not found$/.test(err.message) || /^\S+ cannot \w+ job j\d+/.test(err.message))) {
      throw new CliError(err.message, err.exitCode, / not found$/.test(err.message) ? "not_found" : "conflict");
    }
    throw err;
  }
}

export const jobsCommand: Command = { name: "jobs", summary: "Agents on a schedule or in a loop: add, edit, run, list, pause, resume", usage: USAGE, run: runChecked };
