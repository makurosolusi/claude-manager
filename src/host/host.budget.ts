import { levelOf } from "../budget/budget.eval.ts";
import { CliError } from "../cli.error.ts";
import { BUDGET_RUNAWAY_RATIO } from "../config/config.smart.ts";
import type { ModState } from "../mod/mod.state.ts";
import type { UiEvent } from "./chat.events.ts";
import type { Warning } from "./health.ts";
import type { HostHandlers } from "./host.socket.ts";
import type { BudgetLevel, BudgetState, HostEvent, ManagerRecord } from "./host.types.ts";
import type { ManagerRegistry } from "./manager.registry.ts";

// Budget enforcement in the host (PLAN/15 §4.3). The dashboard computes spend and pushes a `BudgetState`; the host keeps
// the last one (a down dashboard never drops it to ok), gates new turns, pauses at turn end and interrupts on runaway.

const RANK: Record<BudgetLevel, number> = { ok: 0, warn: 1, paused: 2, runaway: 3 };
const at = (l: BudgetLevel, min: BudgetLevel) => RANK[l] >= RANK[min];
const usd = (n: number) => `$${n.toFixed(2)}`;
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
const thinkTier = (_rec: ManagerRecord, tiers: ModState["tiers"]) => tiers.think;

export interface HostBudgetDeps {
  reg: Pick<ManagerRegistry, "list" | "stop" | "interrupt">;
  log: (line: string) => void;
  /** Broadcasts the `budget` event. */
  onEvent: (e: HostEvent) => void;
  /** `host/mod/state.json` writer (`writeModState`): saver routing at warn, the `prompt.submit` drop at paused. */
  writeModState: (s: ModState) => void;
  /** The config part of the mod state, re-read on each write (settings are never cached across midnight). */
  modBase: () => Pick<ModState, "routing" | "planGuard" | "tiers" | "triage">;
  /**
   * The model a manager without `rec.model` runs on (its role default as a full id). The mod's plan guard pins main-loop
   * steps to `perManager[id].model`, so it must never be missing (PLAN/14 S4). Defaults to the think tier.
   */
  defaultModel?: (rec: ManagerRecord, tiers: ModState["tiers"]) => string;
}

/** Health action for a manager the budget stopped; the dashboard maps it to its budget page (not a host verb). */
export const BUDGET_PAGE_VERB = "budget.page";

export class HostBudget {
  private state: BudgetState | null = null;
  /** Paused while working: stopped on their next turn end. */
  private readonly atTurnEnd = new Set<string>();
  /** Stops in flight, so a repeated state doesn't stop twice. */
  private readonly halting = new Set<string>();
  /** `rec.model` per manager as last written to the mod state, to rewrite it when one changes. */
  private readonly models = new Map<string, string | undefined>();

  constructor(private readonly d: HostBudgetDeps) {}

  /** The last state received; null until the dashboard pushed one. */
  current(): BudgetState | null {
    return this.state;
  }

  /** Level governing one manager: its own entry, else the global daily level; `null` (a new manager) = global. */
  level(managerId: string | null): BudgetLevel {
    const s = this.state;
    if (!s) return "ok";
    // ponytail: global fallback is daily only; a manager missing from perManager misses the global weekly level until the next tick lists it.
    return (managerId !== null && s.perManager[managerId]?.level) || levelOf(s.spentTodayUsd, s.limitTodayUsd);
  }

  /**
   * USD a new child may spend before the runaway ratio (the `--max-budget-usd` backstop); null = no limit known
   * (no state yet, or the budget is off: the dashboard sends `limitTodayUsd: 0` then).
   */
  remainingUsd(managerId: string): number | null {
    const s = this.state;
    if (!s || !(s.limitTodayUsd > 0)) return null;
    let left = s.limitTodayUsd * BUDGET_RUNAWAY_RATIO - s.spentTodayUsd;
    const own = s.perManager[managerId];
    if (own?.limitTodayUsd !== undefined) left = Math.min(left, own.limitTodayUsd * BUDGET_RUNAWAY_RATIO - own.spentTodayUsd);
    return Math.max(0, left);
  }

  /** 409 when the manager (or, for `null`, the global budget) is paused or runaway. Owner policy turns don't come through here. */
  gate(managerId: string | null, action: "send" | "start"): void {
    const level = this.level(managerId);
    if (!at(level, "paused")) return;
    const s = this.state!;
    const own = managerId === null ? undefined : s.perManager[managerId];
    const ratio = (spent: number, limit: number) => (limit > 0 ? spent / limit : 0);
    const mine = own?.limitTodayUsd !== undefined && ratio(own.spentTodayUsd, own.limitTodayUsd) >= ratio(s.spentTodayUsd, s.limitTodayUsd);
    const [spent, limit] = mine ? [own!.spentTodayUsd, own!.limitTodayUsd!] : [s.spentTodayUsd, s.limitTodayUsd];
    this.d.log(`budget: refused ${action}${managerId ? ` for ${managerId}` : ""} (${level})`);
    throw new CliError(`budget paused for today: ${usd(spent)} of ${usd(limit)}. Add +$5 in the dashboard or run claude-manager budget add`, 1, "conflict");
  }

  /** Enforces a new state: warn = saver routing, paused = stop at turn end (now when idle), runaway = interrupt and stop. */
  apply(state: BudgetState): void {
    this.state = state;
    for (const m of this.d.reg.list()) {
      const level = this.level(m.id);
      if (level === "runaway") this.halt(m.id, true);
      else if (level !== "paused") this.atTurnEnd.delete(m.id);
      else if (m.pid !== null && (m.status === "working" || m.status === "needs_you")) this.atTurnEnd.add(m.id);
      else this.halt(m.id, false);
    }
    this.writeMod();
    this.d.onEvent({ type: "budget", state });
  }

  /**
   * Rewrites the mod state from the config and the last budget state: at host boot, before every spawn, on a budget
   * push and when a manager's model changes. Every manager gets a `model`. Never throws.
   */
  writeMod(): void {
    try {
      const s = this.state;
      const base = this.d.modBase();
      const perManager: ModState["perManager"] = {};
      this.models.clear();
      for (const m of this.d.reg.list()) {
        const level = this.level(m.id);
        const own = s?.perManager[m.id];
        this.models.set(m.id, m.model);
        perManager[m.id] = {
          saver: at(level, "warn"), dropPrompts: at(level, "paused"), model: m.model ?? (this.d.defaultModel ?? thinkTier)(m, base.tiers),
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
   * Feed every host event: a paused manager stops once its turn ends (chat `turn_end`, or a terminal going `waiting`),
   * and a status carrying a new or changed model rewrites the mod state.
   */
  onEvent(e: HostEvent): void {
    if (e.type === "status" && (!this.models.has(e.managerId) || this.models.get(e.managerId) !== e.manager.model)) this.writeMod();
    const ended = (e.type === "ev" && (e.ev as UiEvent).type === "turn_end") || (e.type === "status" && e.status === "waiting");
    if (ended && this.atTurnEnd.delete(e.managerId)) this.halt(e.managerId, false);
  }

  private halt(id: string, interrupt: boolean): void {
    this.atTurnEnd.delete(id);
    const rec = this.d.reg.list().find((m) => m.id === id);
    if (!rec || rec.pid === null || this.halting.has(id)) return;
    this.halting.add(id);
    this.d.log(`budget: ${interrupt ? "interrupting and stopping" : "stopping"} manager ${id} (${this.level(id)})`);
    void (async () => {
      if (interrupt) await this.d.reg.interrupt(id);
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
  if (typeof v.level !== "string" || !(v.level in RANK)) throw bad("level must be ok, warn, paused or runaway");
  if (!num(v.spentTodayUsd) || !num(v.limitTodayUsd)) throw bad("spentTodayUsd and limitTodayUsd must be numbers");
  if (typeof v.at !== "string" || !obj(v.perManager)) throw bad("at must be a string and perManager an object");
  for (const [id, m] of Object.entries(v.perManager)) {
    if (!obj(m) || typeof m.level !== "string" || !(m.level in RANK) || !num(m.spentTodayUsd) || (m.limitTodayUsd !== undefined && !num(m.limitTodayUsd))) {
      throw bad(`perManager.${id} is malformed`);
    }
  }
  return v as unknown as BudgetState;
}

/** "Paused by budget" for a manager the budget stopped; its action opens the budget page (override or limits). */
export function budgetHealth(rec: ManagerRecord): Warning[] {
  if (rec.exit?.reason !== "budget") return [];
  return [{ code: "budget-paused", severity: "warn", message: "Paused by budget", primaryAction: { label: "Open budget", verb: BUDGET_PAGE_VERB, args: {} } }];
}
