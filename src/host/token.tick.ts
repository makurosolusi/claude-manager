import type { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { localDate } from "../config/config.smart.ts";
import { openDb } from "../db/db.schema.ts";
import { sync } from "../ingest/ingest.service.ts";
import { writeAtomic } from "../notes/notes.store.ts";
import { findingsPath, projectOf, readFindings, type Finding } from "../supervise/token.state.ts";
import { judge, type Call, type Cause, type Numbers } from "../supervise/token.watch.ts";
import type { ManagerRecord } from "./manager.record.ts";

// Every few minutes: is a project using far more tokens than usual (supervise/token.watch.ts)? Then the finding is kept,
// helpers of that project are held to the cheaper model for the day, and its manager is told once. Nothing is stopped.

export const TOKEN_WATCH_MS = 10 * 60_000;
const HOUR_MS = 3_600_000;
const HISTORY_MS = 7 * 24 * HOUR_MS;
const KEPT_DAYS = 30;
const DONE = 'new helpers in this project stay off opus until midnight unless the brief has "Why opus:"';
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

export interface TokenTickDeps {
  managers: () => ManagerRecord[];
  /** One app turn to a manager (registry.send). */
  send: (managerId: string, text: string) => Promise<void>;
  paused: (managerId: string) => boolean;
  log: (line: string) => void;
  now?: () => number;
  /** Brings data.db up to date; the dashboard may not be running. */
  refresh?: (db: Database) => Promise<unknown>;
}

interface Row extends Omit<Call, "helper" | "ts"> { project: string; agent: string | null; ts: string }

/** Both reads are bounded by the `requests_ts` index. */
function findings(db: Database, now: number): Map<string, { cause: Cause; numbers: Numbers }> {
  const iso = (ms: number) => new Date(ms).toISOString();
  const hours = new Map<string, Call[]>();
  const rows = db.query<Row, [string]>(`SELECT s.project_cwd AS project, r.session_id AS chat, r.agent_id AS agent, r.ts, r.model,
      r.input + r.cache_5m + r.cache_1h + r.cache_read AS context, r.cache_read AS cacheRead, r.cache_5m + r.cache_1h AS cacheWrite,
      COALESCE(r.cost_usd, 0) AS cost
    FROM requests r JOIN sessions s ON s.id = r.session_id WHERE r.ts >= ? AND s.project_cwd IS NOT NULL`).all(iso(now - HOUR_MS));
  for (const { project, agent, chat, ts, ...r } of rows) {
    const key = projectOf(project);
    if (!hours.has(key)) hours.set(key, []);
    hours.get(key)!.push({ ...r, chat: agent ?? chat, helper: agent !== null, ts: Date.parse(ts) });
  }
  const out = new Map<string, { cause: Cause; numbers: Numbers }>();
  if (!hours.size) return out;
  const busy = new Map<string, Map<string, number>>();
  const past = db.query<{ project: string; hour: string; cost: number }, [string, string]>(`SELECT s.project_cwd AS project, substr(r.ts, 1, 13) AS hour, TOTAL(r.cost_usd) AS cost
    FROM requests r JOIN sessions s ON s.id = r.session_id WHERE r.ts >= ? AND r.ts < ? AND s.project_cwd IS NOT NULL GROUP BY 1, 2`).all(iso(now - HISTORY_MS), iso(now - HOUR_MS));
  for (const p of past) {
    const key = projectOf(p.project);
    if (!busy.has(key)) busy.set(key, new Map());
    const of = busy.get(key)!;
    of.set(p.hour, (of.get(p.hour) ?? 0) + p.cost);
  }
  for (const [project, calls] of hours) {
    const found = judge(calls, [...(busy.get(project)?.values() ?? [])].filter((c) => c > 0));
    if (found) out.set(project, found);
  }
  return out;
}

const WHY: Record<Cause, (n: Numbers) => string> = {
  context: (n) => `a chat or helper reads ${Math.round(n.contextTokens / 1000)}k tokens per call on average: start a new chat or a smaller job`,
  rewritten: (n) => `the whole chat was written again ${n.rewrites} times after pauses (${Math.round(n.rewrittenShare * 100)}% of the cost)`,
  expensive: (n) => `the most expensive model did ${Math.round(n.expensiveShare * 100)}% of the cost`,
  helpers: (n) => `${n.helpers} helpers ran in one hour: start fewer`,
};

function noteOf(f: Finding): string {
  const usual = f.numbers.usualUsd === null ? "" : `, a usual busy hour is $${f.numbers.usualUsd.toFixed(2)}`;
  return `[claude-manager] This project is using far more tokens than it should: the last hour cost $${f.numbers.hourUsd.toFixed(2)}${usual}. Cause: ${WHY[f.cause](f.numbers)}. Done by the app: ${f.done}. Nothing was stopped; do not ask the owner.`;
}

async function tell(d: TokenTickDeps, f: Finding): Promise<boolean> {
  let told = false;
  for (const m of d.managers()) {
    if (m.pid === null || projectOf(m.cwd) !== f.project || d.paused(m.id)) continue;
    try {
      await d.send(m.id, noteOf(f));
      told = true;
    } catch (err) {
      d.log(`token watch: note to manager ${m.id} not delivered: ${msg(err)}`);
    }
  }
  return told;
}

function kept(log: (line: string) => void): Finding[] {
  try {
    return readFindings();
  } catch (err) {
    log(`token watch: starting a new list: ${msg(err)}`);
    return [];
  }
}

/** One run. Never throws: a failure is logged and the next run tries again. */
export async function tokenTick(d: TokenTickDeps): Promise<void> {
  const now = d.now?.() ?? Date.now();
  let db: Database | undefined;
  try {
    db = openDb();
    try {
      await (d.refresh ?? sync)(db);
    } catch (err) {
      d.log(`token watch: usage not brought up to date: ${msg(err)}`);
    }
    const day = localDate(new Date(now));
    const oldest = localDate(new Date(now - KEPT_DAYS * 24 * HOUR_MS));
    const list = kept(d.log).filter((f) => f.day >= oldest);
    const added: Finding[] = [];
    for (const [project, found] of findings(db, now)) {
      if (list.some((f) => f.day === day && f.project === project && f.cause === found.cause)) continue;
      added.push({ project, day, at: new Date(now).toISOString(), ...found, done: DONE, told: false });
    }
    const untold = [...list.filter((f) => f.day === day && !f.told), ...added];
    if (!untold.length) return;
    const save = () => {
      mkdirSync(dirname(findingsPath()), { recursive: true });
      writeAtomic(findingsPath(), JSON.stringify([...list, ...added]));
    };
    save(); // the saving holds even when no manager can be told
    for (const f of untold) f.told = await tell(d, f);
    save();
  } catch (err) {
    d.log(`token watch failed: ${msg(err)}`);
  } finally {
    db?.close();
  }
}
