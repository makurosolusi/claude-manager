import type { Database } from "bun:sqlite";
import { dayStart, evaluateBudget, weekWindowStart, type BudgetSpend } from "../budget/budget.eval.ts";
import { managerSessions, type SpendSession } from "../budget/budget.sessions.ts";
import { smartSettings, type SmartSettings } from "../config/config.smart.ts";
import { loadConfig, type Config } from "../config/config.store.ts";
import { spendBySessions } from "../db/budget.repository.ts";
import { hostCall, HostDownError } from "../host/host.client.ts";
import { loadState } from "../host/host.state.ts";
import type { BudgetState, HostCall } from "../host/host.types.ts";

export interface BudgetTickDeps {
  /** Never starts the host (`hostCall` only connects). */
  call: (req: HostCall) => Promise<unknown>;
  /** Manager ids in host/state.json; a record id is its claude session id (forks have their own). */
  managerIds: () => string[];
  /** Whose spending counts, the chats that are gone included. */
  sessions: () => readonly SpendSession[];
  loadConfig: () => Promise<Partial<Config>>;
}

const DEFAULTS: BudgetTickDeps = {
  call: (req) => hostCall(req),
  managerIds: () => loadState().managers.map((m) => m.id),
  sessions: () => managerSessions(),
  loadConfig,
};

const sum = (m: Record<string, number>) => Object.values(m).reduce((a, b) => a + b, 0);

/**
 * Today's and this week's (rolling 7 local days) spend: per manager of `ids` (subagents are keyed to their parent session, so they are
 * included), and as the global total, which also holds what a chat spent before it was archived, deleted or left for another session
 * (`managerSessions`). The owner's own interactive claude never counts.
 */
export function budgetSpend(db: Database, ids: string[], now: Date, known: readonly SpendSession[] = managerSessions()): BudgetSpend {
  const unique = [...new Set(ids)];
  const listed = new Set(unique);
  const until = Object.fromEntries(known.flatMap((s) => (s.until && !listed.has(s.id) ? [[s.id, s.until]] : [])));
  const sessions = [...new Set([...unique, ...known.map((s) => s.id)])];
  const [today, weekly] = [dayStart(now), weekWindowStart(now)].map((since) => spendBySessions(db, sessions, since, until)) as [Record<string, number>, Record<string, number>];
  const perManager: BudgetSpend["perManager"] = Object.fromEntries(unique.map((id) => [id, { today: today[id] ?? 0, week: weekly[id] ?? 0 }]));
  for (const s of known) {
    const m = s.manager && !listed.has(s.id) ? perManager[s.manager] : undefined;
    if (!m) continue;
    m.today += today[s.id] ?? 0;
    m.week += weekly[s.id] ?? 0;
  }
  return { totalToday: sum(today), totalWeek: sum(weekly), perManager };
}

/** Manager ids from host/state.json (works with the host down), plus any id with its own limit. */
export const budgetManagerIds = (settings: SmartSettings): string[] =>
  [...new Set([...loadState().managers.map((m) => m.id), ...Object.keys(settings.budget.perManager)])];

/** The evaluated state for `settings` (what the UI and CLI show); `ids` defaults to `budgetManagerIds`. */
export const budgetStateOf = (db: Database, settings: SmartSettings, now: Date, ids = budgetManagerIds(settings), known?: readonly SpendSession[]): BudgetState =>
  evaluateBudget(budgetSpend(db, ids, now, known), settings, now);

/** What the host receives: the evaluated state, with `limitTodayUsd` 0 ("no limit") when no daily limit pauses. */
export const hostBudgetState = (state: BudgetState, settings: SmartSettings): BudgetState =>
  settings.budget.enabled ? state : { ...state, limitTodayUsd: 0, guideUsd: state.limitTodayUsd || settings.budget.dailyUsd + settings.budgetOverride.extraUsd };

/**
 * Tells the host about limits that were just saved, so it neither pauses nor refuses by the old ones until the next sync.
 * The save stands either way: false when the host is down or refused (the next sync pushes it again).
 */
export async function pushSaved(call: BudgetTickDeps["call"], state: BudgetState, settings: SmartSettings): Promise<boolean> {
  try {
    await call({ verb: "budget.state", args: { state: hostBudgetState(state, settings) } });
    return true;
  } catch (err) {
    if (!(err instanceof HostDownError)) console.warn(`budget: saved, but the host did not take it yet: ${(err as Error).message}`);
    return false;
  }
}

/**
 * Sync-loop step (after sync): computes spend, evaluates the budget and pushes it to the host (`budget.state`). Skipped
 * read-only. A down host is skipped silently (it keeps its last state); anything else comes back as one sync warning.
 * `now` is taken before the config is read (a save stamps after its write), so a tick that read the old limits is always
 * older than the save and the host ignores it. With the budget off, `limitTodayUsd` is sent as 0, which the host reads as "no limit".
 */
export async function budgetTick(db: Database, readOnly: boolean, now = new Date(), deps: Partial<BudgetTickDeps> = {}): Promise<string | null> {
  if (readOnly) return null;
  const d = { ...DEFAULTS, ...deps };
  try {
    const { settings } = smartSettings(await d.loadConfig(), now);
    const ids = [...new Set([...d.managerIds(), ...Object.keys(settings.budget.perManager)])];
    const state = hostBudgetState(budgetStateOf(db, settings, now, ids, d.sessions()), settings);
    // `at` moves every tick; the rest only when spend, limits or managers do.
    const key = JSON.stringify({ ...state, at: undefined });
    const last = lastPush.get(d.call);
    if (last?.key === key && now.getTime() - last.at < BUDGET_REPUSH_MS) return null;
    lastPush.delete(d.call); // a failed push is retried next tick
    await d.call({ verb: "budget.state", args: { state } });
    lastPush.set(d.call, { key, at: now.getTime() });
    return null;
  } catch (err) {
    if (err instanceof HostDownError) return null;
    return `budget: ${(err as Error).message}`;
  }
}

/**
 * An unchanged state is re-pushed at most this often: it refreshes `at`, which the host drops once it predates today, and
 * heals a host whose copy another pusher (CLI, override) replaced.
 */
export const BUDGET_REPUSH_MS = 60_000;
/** Last state pushed through each `call` (keyed by it, so injected test callers never share it). */
const lastPush = new WeakMap<BudgetTickDeps["call"], { key: string; at: number }>();
