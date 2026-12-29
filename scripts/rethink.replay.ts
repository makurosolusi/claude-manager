// bun scripts/rethink.replay.ts --since 2026-12-25 [--request T-n]
// Which coder launches of this Mac the rule of src/rethink would have held, and why. Reads only. A note is assumed after each hold.
// The brief is known by its first 300 characters, so the files a round really edited stand for the ones its brief names.
import { Database } from "bun:sqlite";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { factsOf } from "../src/rethink/rethink.facts.ts";
import { isComplaint, stuckOn } from "../src/rethink/rethink.rule.ts";
import type { Facts, Round, Stuck } from "../src/rethink/rethink.types.ts";
import { tasksDir } from "../src/tasks/tasks.db.ts";
import { parseTaskRef, taskRef } from "../src/tasks/tasks.types.ts";

const USAGE = "usage: bun scripts/rethink.replay.ts --since <yyyy-mm-dd> [--request T-n]";
const TARGET_PCT = 5;
const LINE_MAX = 110;

const short = (s: string): string => s.replace(/\s+/g, " ").slice(0, LINE_MAX);
const day = (at: number): string => { const d = new Date(at); return new Date(at - d.getTimezoneOffset() * 60_000).toISOString().slice(5, 16).replace("T", " "); };
const reason = (s: Stuck): string => [s.why.join("+"), ...(s.file ? [`${s.file.path} ${s.file.times}x`] : []), ...(s.words.length ? [`"${short(s.words.at(-1)!.text)}"`] : [])].join(" | ");
const briefOf = (r: Round): string => `${r.brief || `Goal: ${r.goal}`}\nOwn: ${r.files.join(" ")}`;

/** The first moment he had said twice that it is still wrong, and the coder launch that came next. */
function reached(facts: Facts, id: number): string | null {
  const first = facts.words.find((w) => stuckOn(facts, { taskId: id, role: "coder", brief: "", at: w.at }, w.at)?.why.includes("owner"));
  if (!first) return null;
  const next = facts.rounds.find((r) => r.onRequest && r.role === "coder" && r.at > first.at);
  return `${taskRef(id)} at ${day(first.at)}, ${next ? `next coder launch ${day(next.at)}: ${short(next.goal)}` : "no coder launch followed"}`;
}

function main(): void {
  const { values: v } = parseArgs({ options: { since: { type: "string" }, request: { type: "string", multiple: true } } });
  const since = Date.parse(v.since ?? "");
  if (!Number.isFinite(since)) throw new Error(USAGE);
  const db = new Database(join(tasksDir(), "tasks.db"), { readonly: true });
  const launches = db.query<{ taskId: number; at: number }, [number]>("SELECT task_id AS taskId, started_at AS at FROM task_runs WHERE role = 'coder' AND started_at >= ? ORDER BY started_at").all(since);
  const noted = new Map<number, number>();
  const seen = new Map<number, Facts>();
  const times: number[] = [];
  const holds: string[] = [];
  for (const l of launches) {
    const t0 = performance.now();
    const facts = factsOf(db, l.taskId, l.at);
    const root = facts.request!.id;
    const self = facts.rounds.find((r) => r.taskId === l.taskId && r.at === l.at && r.role === "coder")!;
    const stuck = stuckOn({ ...facts, openedAt: noted.get(root) ?? 0 }, { taskId: l.taskId, role: "coder", brief: briefOf(self), at: l.at }, l.at);
    times.push(performance.now() - t0);
    seen.set(root, facts);
    if (!stuck) continue;
    noted.set(root, l.at);
    holds.push(`${day(l.at)} ${taskRef(root)} ${reason(stuck)}\n    launch: ${short(self.goal)}`);
  }
  // Every request he wrote about, also one whose work lies before `since`.
  for (const { id } of db.query<{ id: number }, []>("SELECT DISTINCT task_id AS id FROM task_inbox WHERE task_id IS NOT NULL").all()) {
    const facts = factsOf(db, id, Date.now());
    if (facts.request && !seen.has(facts.request.id)) seen.set(facts.request.id, facts);
  }
  const pct = (100 * holds.length) / Math.max(1, launches.length);
  times.sort((a, b) => a - b);
  console.log(`coder launches since ${v.since}: ${launches.length} | holds: ${holds.length} | share: ${pct.toFixed(1)} % (${pct <= TARGET_PCT ? "ok" : "too many"}, at most ${TARGET_PCT} %)`);
  console.log(`facts and rule for one launch: ${times[times.length >> 1]?.toFixed(1)} ms in the middle, ${times[Math.floor(times.length * 0.95)]?.toFixed(1)} ms for 95 %, ${times.at(-1)?.toFixed(1)} ms at most`);
  console.log(`\nHolds:\n${holds.join("\n")}`);
  console.log(`\nHe said twice or more that it is still wrong:\n${[...seen].sort((a, b) => a[0] - b[0]).flatMap(([id, f]) => reached(f, id) ?? []).join("\n")}`);
  for (const ref of v.request ?? []) {
    const facts = factsOf(db, parseTaskRef(ref) ?? 0, Date.now());
    const ends = facts.rounds.filter((r) => r.onRequest && r.endedAt).map((r) => ({ at: r.endedAt!, text: `   (${r.role} ended ${r.outcome})` }));
    console.log(`\n${ref}, every message of his ("!" = still wrong) and every end of work:`);
    for (const x of [...facts.words.map((w) => ({ at: w.at, text: `${isComplaint(w.text) ? "!" : " "} ${w.text.replace(/\s+/g, " ").slice(0, 600)}` })), ...ends].sort((a, b) => a.at - b.at)) console.log(`${day(x.at)} ${x.text}`);
  }
  db.close();
}

main();
