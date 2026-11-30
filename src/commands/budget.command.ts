import { parseArgs } from "node:util";
import { evaluateBudget } from "../budget/budget.eval.ts";
import { applyConfig } from "../config/config.apply.ts";
import { BUDGET_USD_RANGE, nextBudgetOverride, smartSettings, type SmartSettings } from "../config/config.smart.ts";
import { loadConfig, type Config } from "../config/config.store.ts";
import { CliError } from "../cli.error.ts";
import { openDb } from "../db/db.schema.ts";
import { hostCall } from "../host/host.client.ts";
import type { HostCall } from "../host/host.types.ts";
import type { Command } from "./command.types.ts";
import { budgetManagerIds, budgetSpend, pushSaved } from "./dashboard.budget.tick.ts";

const USAGE = `Usage: claude-manager budget [--json]
       claude-manager budget set [--daily <usd>] [--weekly <usd>] [--manager <id> ...] [--off|--on]
       claude-manager budget add

Show today and this week against the spend limits, or change them.
  set    --daily/--weekly set the global limits (this turns pausing on) or each --manager's own; --off/--on toggle enforcement (global only)
  add    owner override: +$5 on today's limit (stacks until midnight), pushed to the host when it is running`;

/** Seams for tests. */
export interface BudgetDeps {
  call?: (req: HostCall) => Promise<unknown>;
  now?: () => Date;
  out?: (text: string) => void;
}

const usd = (n: number) => `$${n.toFixed(2)}`;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function limitOf(n: number | undefined): string {
  return n === undefined || !(n > 0) ? "no limit" : usd(n);
}

/** Resolved settings plus the evaluated state, from the DB and config (works with the host down). */
async function view(now: Date) {
  const { settings } = smartSettings(await loadConfig(), now);
  const db = openDb();
  try {
    const spend = budgetSpend(db, budgetManagerIds(settings), now);
    return { settings, spend, state: evaluateBudget(spend, settings, now) };
  } finally {
    db.close();
  }
}

async function show(json: boolean, now: Date, out: (t: string) => void): Promise<number> {
  const { settings: s, spend, state } = await view(now);
  const on = s.budget.enabled;
  const extra = s.budgetOverride.extraUsd; // 0 unless it is dated today
  const managers = Object.entries(state.perManager).map(([id, m]) => ({ id, level: m.level, todayUsd: m.spentTodayUsd, limitTodayUsd: m.limitTodayUsd ?? null, weekUsd: spend.perManager[id]?.week ?? 0 }));
  if (json) {
    out(JSON.stringify({ enabled: on, routing: s.routing, level: state.level, overrideUsd: extra,
      today: { spentUsd: spend.totalToday, limitUsd: s.budget.dailyOff ? null : state.limitTodayUsd },week: { spentUsd: spend.totalWeek, limitUsd: s.budget.weeklyUsd ?? null }, managers }));
    return 0;
  }
  out(`budget ${on ? "on" : "off"}  level ${state.level}  routing ${s.routing}`);
  out(`today  ${usd(spend.totalToday)} / ${limitOf(s.budget.dailyOff ? undefined : state.limitTodayUsd)}${extra > 0 ? ` (includes +${usd(extra)} override)` : ""}`);
  out(`week   ${usd(spend.totalWeek)} / ${limitOf(s.budget.weeklyUsd)}`);
  for (const m of managers) out(`manager ${m.id}  today ${usd(m.todayUsd)} / ${limitOf(m.limitTodayUsd ?? undefined)}  week ${usd(m.weekUsd)}  ${m.level}`);
  return 0;
}

function limit(flag: string, v: string | undefined): number | undefined {
  if (v === undefined) return undefined;
  const n = Number(v);
  const [min, max] = BUDGET_USD_RANGE;
  if (!Number.isFinite(n) || n < min || n > max) throw new CliError(`invalid --${flag} "${v}": use a number from ${min} to ${max}`);
  return n;
}

async function set(values: { daily?: string; weekly?: string; manager?: string[]; on?: boolean; off?: boolean }, clock: () => Date, call: (req: HostCall) => Promise<unknown>, out: (t: string) => void): Promise<number> {
  const [daily, weekly] = [limit("daily", values.daily), limit("weekly", values.weekly)];
  const ids = values.manager ?? [];
  if (values.on && values.off) throw new CliError("budget set: --on and --off conflict");
  if ((values.on || values.off) && ids.length) throw new CliError("budget set: --on/--off apply to the global budget, not to --manager");
  if (ids.length && daily === undefined && weekly === undefined) throw new CliError("budget set: --manager needs --daily or --weekly");
  if (daily === undefined && weekly === undefined && !values.on && !values.off) throw new CliError(`budget set: nothing to change\n${USAGE}`);
  const now = clock();
  let saved!: Awaited<ReturnType<typeof view>> | undefined; // unset when it could not be read after the save; stamped under the lock, after the write: no older state can pass for newer
  await applyConfig((config: Config) => {
    const raw = isObj(config.smart) ? (config.smart as Record<string, unknown>) : {};
    const budget: Record<string, unknown> = { ...(isObj(raw.budget) ? raw.budget : {}) };
    const patch = { ...(daily === undefined ? {} : { dailyUsd: daily }), ...(weekly === undefined ? {} : { weeklyUsd: weekly }) };
    if (ids.length) {
      const per: Record<string, unknown> = { ...(isObj(budget.perManager) ? budget.perManager : {}) };
      for (const id of ids) per[id] = { ...(isObj(per[id]) ? per[id] : {}), ...patch };
      budget.perManager = per;
    } else {
      Object.assign(budget, patch, values.on || values.off ? { enabled: !values.off } : {});
      // A saved limit pauses by itself; saving `enabled` too would also pause at an unsaved daily default.
      if (!values.on && !values.off && budget.enabled === false) delete budget.enabled;
    }
    return { ...config, smart: { ...raw, budget } } as unknown as Config; // raw config.smart is validated by smartSettings on read
  }, { underLock: async () => { saved = await view(clock()); } });
  if (ids.length && smartSettings(await loadConfig(), now).settings.budget.perManagerOff) out("note: limits are off (budget.enabled is false), so this limit pauses nothing. Run: claude-manager budget set --on");
  if (!saved) return out("budget updated; the host takes it on the next sync"), 0;
  await pushSaved(call, saved.state, saved.settings);
  out("budget updated");
  return show(false, now, out);
}

/** Owner "+$5 today": writes the override, then pushes the new state; a down host picks it up on the next sync. */
async function add(clock: () => Date, call: (req: HostCall) => Promise<unknown>, out: (t: string) => void): Promise<number> {
  const now = clock();
  let override!: SmartSettings["budgetOverride"];
  let saved!: Awaited<ReturnType<typeof view>> | undefined; // stamped under the lock, as in `set`
  await applyConfig((config: Config) => {
    override = nextBudgetOverride(smartSettings(config, now).settings.budgetOverride, now);
    return { ...config, smart: { ...(config.smart ?? {}), budgetOverride: override } } as Config;
  }, { underLock: async () => { saved = await view(clock()); } });
  // The +$5 is saved: nothing after this is an error, or a retry would add it twice.
  const pushed = !!saved && (await pushSaved(call, saved.state, saved.settings));
  out(`budget override +${usd(override.extraUsd)} today; ${pushed ? "host updated" : "host not updated (it applies on the next sync)"}`);
  return 0;
}

/** Runs `claude-manager budget ...`; returns the exit code. */
export async function runBudget(args: string[], deps: BudgetDeps = {}): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    options: { json: { type: "boolean", default: false }, daily: { type: "string" }, weekly: { type: "string" }, manager: { type: "string", multiple: true }, on: { type: "boolean" }, off: { type: "boolean" } },
    allowPositionals: true,
  });
  const [action, ...rest] = positionals;
  const [clock, out] = [deps.now ?? (() => new Date()), deps.out ?? ((t: string) => void console.log(t))];
  if (rest.length || (action !== undefined && action !== "set" && action !== "add")) throw new CliError(USAGE);
  const flagged = values.daily ?? values.weekly ?? values.manager ?? values.on ?? values.off;
  if (action !== "set" && flagged !== undefined) throw new CliError(`only "budget set" takes limit flags\n${USAGE}`);
  const call = deps.call ?? ((req: HostCall) => hostCall(req));
  if (action === "set") return set(values, clock, call, out);
  if (action === "add") return add(clock, call, out);
  return show(values.json, clock(), out);
}

export const budgetCommand: Command = {
  name: "budget",
  summary: "Show or change the daily and weekly spend budget",
  usage: USAGE,
  run: (args) => runBudget(args),
};
