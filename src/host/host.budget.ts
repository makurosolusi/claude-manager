import { readFileSync } from "node:fs";
import { join } from "node:path";
import { dayStart, levelOf } from "../budget/budget.eval.ts";
import { appendEvent } from "../events/events.log.ts";
import { CliError } from "../cli.error.ts";
import { BUDGET_RUNAWAY_RATIO, localDate } from "../config/config.smart.ts";
import type { ModState } from "../mod/mod.state.ts";
import type { UiEvent } from "./chat.events.ts";
import type { Warning } from "./health.ts";
import type { HostHandlers } from "./host.socket.ts";
import type { BudgetLevel, BudgetState, HostEvent, ManagerRecord } from "./host.types.ts";
import type { ManagerRegistry } from "./manager.registry.ts";
import { hostDir } from "./host.paths.ts";
import { writeWorkersJson } from "./workers.unsafe.ts";

// Budget enforcement in the host (PLAN/15 §4.3). The dashboard computes spend and pushes a `BudgetState`; the host keeps
// the last one, also on disk (a down dashboard or a host restart never drops it to ok, until local midnight makes it stale), gates new turns, pauses
// once a manager is quiet and interrupts on runaway.

/** The `result` subtype of a chat turn stopped by `--max-budget-usd` (PLAN/13 §2: `is_error`, `terminal_reason: budget_exhausted`). */
export const MAX_BUDGET_SUBTYPE = "error_max_budget_usd";

const RANK: Record<BudgetLevel, number> = { ok: 0, paused: 1, runaway: 2 };
const at = (l: BudgetLevel, min: BudgetLevel) => RANK[l] >= RANK[min];
const usd = (n: number) => `$${n.toFixed(2)}`;
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
const thinkTier = (_rec: ManagerRecord, tiers: ModState["tiers"]) => tiers.think;

export interface HostBudgetDeps {
  reg: Pick<ManagerRegistry, "list" | "stop" | "interrupt" | "quietChild" | "stopWhenQuiet" | "recordExit">;
  log: (line: string) => void;
  /** Broadcasts the `budget` event. */
  onEvent: (e: HostEvent) => void;
  /** `host/mod/state.json` writer (`writeModState`): the `prompt.submit` drop at paused. */
  writeModState: (s: ModState) => void;
  /** The config part of the mod state, re-read on each write (settings are never cached across midnight). */
  modBase: () => Pick<ModState, "routing" | "planGuard" | "tiers">;
  /**
   * The model a manager without `rec.model` runs on (its role default as a full id). The mod's plan guard pins main-loop
   * steps to `perManager[id].model`, so it must never be missing (PLAN/14 S4). Defaults to the think tier.
   */
  defaultModel?: (rec: ManagerRecord, tiers: ModState["tiers"]) => string;
  /** test-only: the clock that dates a pushed state (stale before today's local midnight). */
  now?: () => Date;
  /**
   * Where the last pushed state survives a host restart (`budgetStatePath()`), so a restart never lifts a pause.
   * Omitted = memory only (tests).
   */
  statePath?: string;
  /** Raises a host notice (once per call). */
  notice?: (code: string, message: string) => void;
  /** Takes a host notice back (a no-op when it is gone). */
  withdraw?: (code: string) => void;
  /** A manager the budget stopped is paused no more, or again: its health changed. */
  onPause?: (rec: ManagerRecord) => void;
  /** The limit just let go of a manager it had stopped; `pressedAt`: when the owner himself added to today's limit last. */
  onLift?: (rec: ManagerRecord, pressedAt?: string) => void;
}

const OVER_GUIDE = "budget-over-guide";
/** The host's copy of the last pushed budget state. */
export const budgetStatePath = () => join(hostDir(), "budget.json");

/** Health action for a manager the budget stopped; the dashboard maps it to its budget page (not a host verb). */
export const BUDGET_PAGE_VERB = "budget.page";

export class HostBudget {
  private state: BudgetState | null = null;
  /** Runaway and max-budget stops in flight, so a repeated state doesn't stop twice. */
  private readonly halting = new Set<string>();
  /** Quiet-pause stops in flight (`stopWhenQuiet`). */
  private readonly pausing = new Set<string>();
  /** `rec.model` per manager as last written to the mod state, to rewrite it when one changes. */
  private readonly models = new Map<string, string | undefined>();

  constructor(private readonly d: HostBudgetDeps) {
    this.state = this.load();
  }

  /** The persisted state (before the first `writeMod`); a missing or broken file is no state, the latter logged. */
  private load(): BudgetState | null {
    const path = this.d.statePath;
    if (!path) return null;
    try {
      return checkState(JSON.parse(readFileSync(path, "utf8")));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") this.d.log(`budget: ignoring the saved state ${path}: ${msg(err)}`);
      return null;
    }
  }

  /** The last state received; null until the dashboard pushed one. */
  current(): BudgetState | null {
    return this.state;
  }

  /** The last state if it was computed today (local); a pause from yesterday never blocks today while the dashboard is down. */
  private fresh(): BudgetState | null {
    const s = this.state;
    const now = (this.d.now ?? (() => new Date()))();
    return s && !(Date.parse(s.at) < Date.parse(dayStart(now))) ? s : null;
  }

  /** Level governing one manager: its own entry, else the global daily level; `null` (a new manager) = global. */
  level(managerId: string | null): BudgetLevel {
    const s = this.fresh();
    if (!s) return "ok";
    // ponytail: global fallback is daily only; a manager missing from perManager misses the global weekly level until the next tick lists it.
    return (managerId !== null && s.perManager[managerId]?.level) || levelOf(s.spentTodayUsd, s.limitTodayUsd);
  }

  /**
   * USD a new child may spend before the runaway ratio (the `--max-budget-usd` backstop); null = no limit known
   * (no state yet, or neither a global daily limit, sent as `limitTodayUsd: 0`, nor one of its own).
   */
  remainingUsd(managerId: string): number | null {
    const s = this.fresh();
    if (!s) return null;
    let left = s.limitTodayUsd > 0 ? s.limitTodayUsd * BUDGET_RUNAWAY_RATIO - s.spentTodayUsd : Infinity;
    const own = s.perManager[managerId];
    if (own?.limitTodayUsd !== undefined) left = Math.min(left, own.limitTodayUsd * BUDGET_RUNAWAY_RATIO - own.spentTodayUsd);
    return left === Infinity ? null : Math.max(0, left);
  }

  /** 409 when the manager (or, for `null`, the global budget) is paused or runaway. Owner policy turns don't come through here. */
  /** True while the manager (or, for `null`, the global budget) is paused or runaway. */
  paused(managerId: string | null): boolean {
    return at(this.level(managerId), "paused");
  }

  gate(managerId: string | null, action: "send" | "start"): void {
    const level = this.level(managerId);
    if (!at(level, "paused")) return;
    const s = this.state!;
    const own = managerId === null ? undefined : s.perManager[managerId];
    const ratio = (spent: number, limit: number) => (limit > 0 ? spent / limit : 0);
    const mine = own?.limitTodayUsd !== undefined && ratio(own.spentTodayUsd, own.limitTodayUsd) >= ratio(s.spentTodayUsd, s.limitTodayUsd);
    const [spent, limit] = mine ? [own!.spentTodayUsd, own!.limitTodayUsd!] : [s.spentTodayUsd, s.limitTodayUsd];
    this.d.log(`budget: refused ${action}${managerId ? ` for ${managerId}` : ""} (${level})`);
    throw new CliError(`budget paused for today: ${usd(spent)}${limit > 0 ? ` of ${usd(limit)}` : ", over the weekly limit"}. Add +$5 in the dashboard or run claude-manager budget add`, 1, "conflict");
  }

  /** A push computed before the state in effect (a slow tick after a save). A state in effect from the future means the clock went back: it gives way. */
  private outdated(state: BudgetState): boolean {
    const current = this.state ? Date.parse(this.state.at) : NaN;
    return current <= (this.d.now ?? (() => new Date()))().getTime() && Date.parse(state.at) < current;
  }

  /** Enforces a new state: paused = stop once quiet, runaway = interrupt and stop now. */
  apply(state: BudgetState): void {
    if (this.outdated(state)) return this.d.log(`budget: ignored a state from ${state.at}, older than the one in effect`);
    const before = this.fresh()?.level ?? "ok"; // a state from yesterday counts as ok
    this.state = state;
    if (state.level !== before) {
      appendEvent("budget.level", null, `${before} -> ${state.level} (${usd(state.spentTodayUsd)} of ${usd(state.limitTodayUsd)} today)`)
        .catch((err: unknown) => this.d.log(`budget: the budget.level event was not recorded: ${msg(err)}`));
    }
    try {
      if (this.d.statePath) writeWorkersJson(this.d.statePath, state);
    } catch (err) {
      this.d.log(`budget: saving the state failed (a host restart would forget it): ${msg(err)}`);
    }
    for (const m of this.d.reg.list()) {
      const level = this.level(m.id);
      if (level === "runaway") this.halt(m.id, true);
      else if (level === "paused") this.pauseWhenQuiet(m.id);
      this.markLifted(m, !at(level, "paused"));
    }
    this.noticeOverGuide(state);
    this.writeMod();
    this.d.onEvent({ type: "budget", state });
  }

  /** Marks what no push says: a pause of yesterday ended at midnight, or while the host was down. */
  refresh(): void {
    for (const m of this.d.reg.list()) this.markLifted(m, !this.paused(m.id));
  }

  /** A manager the budget stopped says so only while the budget still pauses it. It stays suspended: the owner's send or Resume wakes it, or `onLift`. */
  private markLifted(m: ManagerRecord, lifted: boolean): void {
    if (m.exit?.reason !== "budget" || !!m.exit.lifted === lifted) return;
    const { lifted: _was, ...exit } = m.exit;
    const rec = this.d.reg.recordExit(m.id, { exit: lifted ? { ...exit, lifted } : exit });
    this.d.onPause?.(rec);
    if (lifted) this.d.onLift?.(rec, this.fresh()?.pressedAt);
  }

  /**
   * Rewrites the mod state from the config and the last budget state: at host boot, before every spawn, on a budget
   * push and when a manager's model changes. Every manager gets a `model`. Never throws.
   */
  writeMod(): void {
    try {
      const s = this.fresh();
      const base = this.d.modBase();
      const perManager: ModState["perManager"] = {};
      this.models.clear();
      for (const m of this.d.reg.list()) {
        const level = this.level(m.id);
        const own = s?.perManager[m.id];
        this.models.set(m.id, m.model);
        perManager[m.id] = {
          dropPrompts: at(level, "paused"), model: m.model ?? (this.d.defaultModel ?? thinkTier)(m, base.tiers),
          ...(own ? { spentTodayUsd: own.spentTodayUsd, ...(own.limitTodayUsd === undefined ? {} : { limitTodayUsd: own.limitTodayUsd }) } : {}),
        };
      }
      const totals = s && s.limitTodayUsd > 0 ? { spentTodayUsd: s.spentTodayUsd, limitTodayUsd: s.limitTodayUsd } : {};
      this.d.writeModState({ version: 1, ...base, perManager, ...totals });
    } catch (err) {
      this.d.log(`budget: writing the mod state failed: ${msg(err)}`);
    }
  }

  /**
   * Feed every host event. Any event of a paused (or runaway) manager re-checks whether it is quiet and stops it then;
   * this also ends an owner policy answer delivered past the gate once that one turn is done. A chat turn the
   * `--max-budget-usd` cap ended stops its child, so the next send respawns with a fresh cap (or is gated). A status
   * carrying a new or changed model rewrites the mod state.
   */
  onEvent(e: HostEvent): void {
    if (e.type === "status" && (!this.models.has(e.managerId) || this.models.get(e.managerId) !== e.manager.model)) this.writeMod();
    if (!("managerId" in e) || !e.managerId) return;
    const ev = e.type === "ev" ? (e.ev as UiEvent) : null;
    if (ev?.type === "turn_end" && ev.subtype === MAX_BUDGET_SUBTYPE) this.halt(e.managerId, false, "the --max-budget-usd cap ended the turn");
    else if (at(this.level(e.managerId), "paused")) this.pauseWhenQuiet(e.managerId);
  }

  /** Local date of the last over-guide notice; a host restart may repeat it once (ponytail: not persisted). */
  private noticedDay = "";

  /** With the global budget off, crossing the daily guide gives one notice a day and nothing else. */
  private noticeOverGuide(s: BudgetState): void {
    const guide = s.guideUsd;
    // "Nothing was paused" is only true while no limit pauses anything (a manager's own one included), and only for the guide it named.
    const paused = at(s.level, "paused");
    if (paused || guide === undefined || s.spentTodayUsd < guide) this.d.withdraw?.(OVER_GUIDE);
    if (paused || !this.d.notice || !(guide !== undefined && guide > 0) || s.spentTodayUsd < guide) return;
    const day = localDate((this.d.now ?? (() => new Date()))());
    if (day === this.noticedDay) return;
    this.noticedDay = day;
    this.d.notice(OVER_GUIDE, `Spent ${usd(s.spentTodayUsd)} today, past the ${usd(guide)} daily guide. Nothing was paused. Set a budget to pause at a limit.`);
  }

  /**
   * Stops a paused manager once it is quiet: no open turn, Agent or tool call, no busy worker, no pending approval.
   * The cheap check runs on every call; the registry re-checks under the writer lock, so a send that got in first wins.
   */
  private pauseWhenQuiet(id: string): void {
    if (this.pausing.has(id) || this.halting.has(id) || !this.d.reg.quietChild(id)) return;
    this.pausing.add(id);
    void this.d.reg.stopWhenQuiet(id, "budget")
      .then((stopped) => stopped && this.d.log(`budget: stopped manager ${id} once quiet (${this.level(id)})`))
      .catch((err: unknown) => this.d.log(`budget: stopping manager ${id} failed: ${msg(err)}`))
      .finally(() => this.pausing.delete(id));
  }

  private halt(id: string, interrupt: boolean, why: string = this.level(id)): void {
    const rec = this.d.reg.list().find((m) => m.id === id);
    if (!rec || rec.pid === null || this.halting.has(id)) return;
    this.halting.add(id);
    this.d.log(`budget: ${interrupt ? "interrupting and stopping" : "stopping"} manager ${id} (${why})`);
    void (async () => {
      // A quiet chat has nothing to interrupt: a cut recorded on it would tell finished work as stopped in the middle.
      if (interrupt && !this.d.reg.quietChild(id)) await this.d.reg.interrupt(id, { by: "budget", rule: `the budget guard (${why})` });
      await this.d.reg.stop(id, "budget");
    })()
      .catch((err: unknown) => this.d.log(`budget: stopping manager ${id} failed: ${msg(err)}`))
      .finally(() => this.halting.delete(id));
  }

  /** The `budget.state` verb (400 on a malformed state). */
  handlers(): Pick<HostHandlers, "budget.state"> {
    return {
      "budget.state": (args) => {
        this.apply(checkState((args as { state?: unknown } | null)?.state));
        return { accepted: true };
      },
    };
  }
}

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const obj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Validates a pushed state at the socket boundary. */
export function checkState(v: unknown): BudgetState {
  const bad = (why: string) => new CliError(`state: ${why}`);
  if (!obj(v)) throw bad("must be an object");
  if (typeof v.level !== "string" || !(v.level in RANK)) throw bad("level must be ok, paused or runaway");
  if (!num(v.spentTodayUsd) || !num(v.limitTodayUsd)) throw bad("spentTodayUsd and limitTodayUsd must be numbers");
  if (v.guideUsd !== undefined && !num(v.guideUsd)) throw bad("guideUsd must be a number");
  if (typeof v.at !== "string" || !obj(v.perManager)) throw bad("at must be a string and perManager an object");
  for (const [id, m] of Object.entries(v.perManager)) {
    if (!obj(m) || typeof m.level !== "string" || !(m.level in RANK) || !num(m.spentTodayUsd) || (m.limitTodayUsd !== undefined && !num(m.limitTodayUsd))) {
      throw bad(`perManager.${id} is malformed`);
    }
  }
  return v as unknown as BudgetState;
}

/** "Paused by budget" for a manager the budget stopped, while it is `paused` now (`HostBudget.paused`); its action opens the budget page (override or limits). */
export function budgetHealth(rec: ManagerRecord, paused: boolean): Warning[] {
  if (rec.exit?.reason !== "budget" || !paused) return [];
  return [{ code: "budget-paused", severity: "warn", message: "Paused by budget", primaryAction: { label: "Open budget", verb: BUDGET_PAGE_VERB, args: {} } }];
}
