import type { Database } from "bun:sqlite";
import type { GroupBy, StatsFilter } from "./spend.keys.ts";
import { KEY } from "./spend.keys.ts";
import { bySlice, cutsOf, spendGroups, type SpendGroup, type Sums } from "./spend.source.ts";

export * from "./spend.keys.ts";

export interface UsageRow {
  key: string;
  requests: number;
  input: number;
  cache_write: number;
  cache_read: number;
  output: number;
  cost_usd: number;
  /** Requests whose model has no known rates (excluded from cost_usd). */
  unpriced: number;
}

/** Window totals plus the number of distinct sessions that made requests in it and how many requests were served by another model than requested. */
export type Totals = Omit<UsageRow, "key"> & { sessions: number; rerouted: number };

/** Estimated cost and request count for one model on one day. */
export interface DayModelRow {
  day: string;
  model: string;
  cost_usd: number;
  requests: number;
}

type Usage = Omit<UsageRow, "key">;
/** Usage added up in code, starting from nothing. */
export const noUsage = (): Usage => ({ requests: 0, input: 0, cache_write: 0, cache_read: 0, output: 0, cost_usd: 0, unpriced: 0 });
export function addUsage(to: Usage, s: Sums): void {
  to.requests += s.requests; to.input += s.input; to.cache_write += s.cache_write; to.cache_read += s.cache_read;
  to.output += s.output; to.cost_usd += s.cost_usd ?? 0; to.unpriced += s.unpriced;
}

/** The entry of `key`, made on first use. */
export function entry<K, V>(map: Map<K, V>, key: K, make: () => V): V {
  let v = map.get(key);
  if (v === undefined) map.set(key, (v = make()));
  return v;
}

/** Text order as SQLite sorts it: by bytes. */
export const byText = (a: string, b: string) => (a === b ? 0 : Buffer.compare(Buffer.from(a), Buffer.from(b)));
/** Most expensive first, then most requests. */
export const byCost = (a: { cost_usd: number; requests: number }, b: { cost_usd: number; requests: number }) => b.cost_usd - a.cost_usd || b.requests - a.requests;

const GROUP_KEY: Record<Exclude<GroupBy, "day">, (g: SpendGroup) => string> = { model: (g) => g.model, role: (g) => g.role, project: (g) => g.project, session: (g) => g.session_id };

/** Groups added up by one dimension, most expensive first. */
export function usageOf(groups: readonly SpendGroup[], by: Exclude<GroupBy, "day">, limit: number): UsageRow[] {
  const rows = new Map<string, UsageRow>();
  for (const g of groups) {
    const key = GROUP_KEY[by](g);
    addUsage(entry(rows, key, () => ({ key, ...noUsage() })), g);
  }
  return [...rows.values()].sort((a, b) => byCost(a, b) || byText(a.key, b.key)).slice(0, limit);
}

/** All groups added up, with the distinct chats. */
export function totalsOf(groups: readonly SpendGroup[]): Totals {
  const total = { ...noUsage(), sessions: new Set(groups.map((g) => g.session_id)).size, rerouted: 0 };
  for (const g of groups) {
    addUsage(total, g);
    if (g.rerouted) total.rerouted += g.requests;
  }
  return total;
}

/** Usage per local day, and cost per (day, model), for the newest `limit` days that have data; newest first. */
export function usageDays(db: Database, f: StatsFilter, limit: number, groups = spendGroups(db, f)): { byDay: UsageRow[]; byDayModel: DayModelRow[] } {
  // Two hours early: no clock change moves a midnight further than that.
  const nextDay = db.query<{ at: string }, [string]>("SELECT strftime('%Y-%m-%dT%H:%M:%fZ', ?, '+1 day', 'utc', '-2 hours') AS at");
  const cuts = cutsOf(db, f, KEY.day, {}, "", (day: string) => nextDay.get(day)!.at);
  const days = new Map<string, UsageRow>();
  const models = new Map<string, Map<string, DayModelRow>>();
  bySlice(db, groups, cuts, f.until, (g, day, sums) => {
    addUsage(entry(days, day, () => ({ key: day, ...noUsage() })), sums);
    const m = entry(entry(models, day, () => new Map<string, DayModelRow>()), g.model, () => ({ day, model: g.model, cost_usd: 0, requests: 0 }));
    m.cost_usd += sums.cost_usd ?? 0;
    m.requests += sums.requests;
  });
  const byDay = [...days.values()].sort((a, b) => byText(b.key, a.key)).slice(0, limit);
  return { byDay, byDayModel: byDay.flatMap((d) => [...models.get(d.key)!.values()].sort((a, b) => b.cost_usd - a.cost_usd || byText(a.model, b.model))) };
}

/** Token and cost totals grouped by one dimension, most expensive first (days: newest first). */
export const usageBy = (db: Database, by: GroupBy, f: StatsFilter, limit: number): UsageRow[] =>
  by === "day" ? usageDays(db, f, limit).byDay : usageOf(spendGroups(db, f), by, limit);

/** Window `since..until` of equal length right before `f.since`; null for all-time (since = epoch 0). */
export function prevFilter(f: StatsFilter, now: number): StatsFilter | null {
  const since = Date.parse(f.since);
  if (since <= 0) return null;
  return { ...f, since: new Date(since - (now - since)).toISOString(), until: f.since };
}

/** Whole-window totals including the distinct session count. */
export const totals = (db: Database, f: StatsFilter): Totals => totalsOf(spendGroups(db, f));

/** Whole-window totals in the shape `stats` prints (no session or rerouted count, so its output stays unchanged). */
export function usageTotal(db: Database, f: StatsFilter): Omit<UsageRow, "key"> {
  const { sessions: _s, rerouted: _r, ...usage } = totals(db, f);
  return usage;
}

/** Cost per (day, model) for the newest `limitDays` days that have data; same days as `usageBy(db, "day", f, limitDays)`. */
export const costByDayModel = (db: Database, f: StatsFilter, limitDays: number): DayModelRow[] => usageDays(db, f, limitDays).byDayModel;
