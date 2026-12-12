// Measures what the manager's context pays for worker reports and session starts (verify plan §10 item 24).
//   bun scripts/measure.context.ts [--json] [--projects <dir>] [--max N] [--since <ISO>] [--ctx <tokens>]
// (a) Deterministic replay on a corpus of real worker transcripts: tokens per report as the manager saw it before
//     (the raw report text) against after (capped summary plus the label line), and the SessionStart brain injection.
// (b) Live counters since `--since` (the install time): gate continues, reshapes, overflow, alert lines, owner pings.
// Tokens are chars / 4. The "after" label is a typical-length stand-in, so the replay is an estimate; the live
// counters read what the hooks really wrote.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { appDir, claudeDir } from "../src/app.paths.ts";
import { readBrain, listBrains } from "../src/brain/brain.store.ts";
import { summaryFor } from "../src/brain/brain.inject.ts";
import { beatDir } from "../src/policy/heartbeat.ts";
import { REPORT_CAP_CHARS, ridOf, VERIFY_LABEL_PREFIX } from "../src/verify/verify.types.ts";

export const CHARS_PER_TOKEN = 4;
/** Newest worker transcripts read when `--max` is not given. */
export const DEFAULT_MAX_REPORTS = 500;
/** Bytes read from the end of a transcript to find the final report. */
const TAIL_BYTES = 512 * 1024;
const LABEL_SAMPLE = `${VERIFY_LABEL_PREFIX}${ridOf("0123456789")}] sonnet · low · tests 3/3 verified · claims 4/4 · need: none`;
const POINTER_SAMPLE = `Full report: ${join("~", ".claude-manager", "verify", "<session>", `${ridOf("0123456789")}.md`)}`;

export const tokens = (chars: number): number => Math.ceil(chars / CHARS_PER_TOKEN);

export interface Stats { count: number; median: number; p95: number; total: number }

/** Count, median, p95 (nearest rank) and total of `xs`; zeros for none. */
export function stats(xs: number[]): Stats {
  if (!xs.length) return { count: 0, median: 0, p95: 0, total: 0 };
  const s = [...xs].sort((a, b) => a - b);
  const at = (q: number) => s[Math.min(s.length - 1, Math.ceil(q * s.length) - 1)]!;
  return { count: s.length, median: at(0.5), p95: at(0.95), total: s.reduce((a, b) => a + b, 0) };
}

/** The last assistant text of a transcript (the worker's report), or null. Reads only the tail of a big file. */
export function finalReport(path: string): string | null {
  const buf = readFileSync(path);
  const lines = buf.subarray(Math.max(0, buf.length - TAIL_BYTES)).toString("utf8").split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    let e: { type?: string; message?: { content?: unknown } };
    try {
      e = JSON.parse(lines[i]!);
    } catch {
      continue; // a blank line, or the cut first line of the tail
    }
    if (e.type !== "assistant") continue;
    const c = e.message?.content;
    const text = typeof c === "string" ? c : Array.isArray(c) ? c.filter((b) => b?.type === "text").map((b) => String(b.text ?? "")).join("\n") : "";
    if (text.trim()) return text;
  }
  return null;
}

/** `<projects>/<project>/<session>/subagents/agent-*.jsonl`, newest first, at most `max`. */
export function workerTranscripts(projects: string, max: number): string[] {
  const out: { path: string; at: number }[] = [];
  const ls = (d: string) => (existsSync(d) ? readdirSync(d) : []);
  for (const p of ls(projects)) for (const s of ls(join(projects, p))) {
    const dir = join(projects, p, s, "subagents");
    for (const f of ls(dir).filter((n) => n.startsWith("agent-") && n.endsWith(".jsonl"))) out.push({ path: join(dir, f), at: statSync(join(dir, f)).mtimeMs });
  }
  return out.sort((a, b) => b.at - a.at).slice(0, max).map((x) => x.path);
}

/** Manager tokens for one report: before = the raw text; after = the capped text, the label line and, when it overflowed, the pointer line. */
export function reportCost(text: string): { before: number; after: number; overflow: boolean } {
  const overflow = text.length > REPORT_CAP_CHARS;
  const shown = Math.min(text.length, REPORT_CAP_CHARS) + LABEL_SAMPLE.length + (overflow ? POINTER_SAMPLE.length : 0);
  return { before: tokens(text.length), after: tokens(shown), overflow };
}

export interface Replay { reports: { before: Stats; after: Stats; overflowRate: number }; sessionStart: Stats }

/** Replay A/B on the real corpus: the reports of `projects` and the SessionStart brain injection of every project brain. */
export function replay(projects: string, max: number): Replay {
  const costs = workerTranscripts(projects, max).flatMap((p) => {
    const t = finalReport(p);
    return t ? [reportCost(t)] : [];
  });
  const starts = listBrains().map((b) => {
    const view = readBrain(b.key);
    return tokens(summaryFor(view, { source: "startup", path: join(appDir(), "brain", b.key, "brain.md") }).length);
  });
  return {
    reports: { before: stats(costs.map((c) => c.before)), after: stats(costs.map((c) => c.after)), overflowRate: costs.length ? costs.filter((c) => c.overflow).length / costs.length : 0 },
    sessionStart: stats(starts),
  };
}

export interface Live {
  since: string; reports: number; gateContinues: number; gateContinueTokens: number | null; reshapeTurns: number;
  overflowRate: number; alertLines: number; alertTokens: number; ownerNotifications: number;
}

const jsonLines = (path: string): Record<string, any>[] => {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8").split("\n").flatMap((l) => {
    try {
      return l.trim() ? [JSON.parse(l)] : [];
    } catch {
      return []; // a torn line is skipped; the rest still counts
    }
  });
};
const dirs = (d: string) => (existsSync(d) ? readdirSync(d) : []);

/** What the verification and supervision hooks cost since `since`: gate continues (x `ctx` tokens each when given), reshape turns, overflow, alert lines, owner pings. Alerts already delivered and compacted away are not counted. */
export function liveCounters(since: string, ctx?: number): Live {
  const sinceMs = Date.parse(since);
  const records = dirs(join(appDir(), "verify")).flatMap((k) =>
    dirs(join(appDir(), "verify", k)).filter((f) => /^r-.*\.json$/.test(f)).flatMap((f) => {
      const r = JSON.parse(readFileSync(join(appDir(), "verify", k, f), "utf8")) as { at: string; blocks?: number; shape?: { reshaped?: boolean; overflow?: string } };
      return Date.parse(r.at) >= sinceMs ? [r] : [];
    }));
  const alerts = dirs(beatDir()).flatMap((k) => jsonLines(join(beatDir(k), "_alerts.jsonl"))).filter((a) => a.at >= sinceMs);
  const owner = dirs(join(appDir(), "supervise")).filter((f) => f.endsWith(".jsonl")).flatMap((f) => jsonLines(join(appDir(), "supervise", f))).filter((e) => e.step === "owner" && Date.parse(e.at) >= sinceMs);
  const blocks = records.reduce((n, r) => n + (r.blocks ?? 0), 0);
  return {
    since, reports: records.length, gateContinues: blocks, gateContinueTokens: ctx === undefined ? null : blocks * ctx,
    reshapeTurns: records.filter((r) => r.shape?.reshaped).length,
    overflowRate: records.length ? records.filter((r) => r.shape?.overflow).length / records.length : 0,
    alertLines: alerts.length, alertTokens: tokens(alerts.reduce((n, a) => n + String(a.text ?? "").length, 0)), ownerNotifications: owner.length,
  };
}

const row = (name: string, s: Stats) => `  ${name.padEnd(24)} n=${s.count}  median ${s.median}  p95 ${s.p95}  total ${s.total}`;

export function format(r: Replay, live: Live): string {
  return [
    "Replay (same transcripts, tokens = chars/4)",
    row("report, before (raw)", r.reports.before), row("report, after (capped)", r.reports.after),
    `  overflow rate ${(r.reports.overflowRate * 100).toFixed(1)}% of reports are over ${REPORT_CAP_CHARS} chars`,
    row("session start (brain)", r.sessionStart),
    `Live since ${live.since}`,
    `  reports ${live.reports}, gate continues ${live.gateContinues}${live.gateContinueTokens === null ? "" : ` (~${live.gateContinueTokens} tokens)`}, reshape turns ${live.reshapeTurns}, overflow ${(live.overflowRate * 100).toFixed(1)}%`,
    `  alert lines ${live.alertLines} (~${live.alertTokens} tokens), owner notifications ${live.ownerNotifications}`,
  ].join("\n");
}

if (import.meta.main) {
  const { values } = (await import("node:util")).parseArgs({
    options: { json: { type: "boolean" }, projects: { type: "string" }, max: { type: "string" }, since: { type: "string" }, ctx: { type: "string" } },
  });
  const r = replay(values.projects ?? join(claudeDir(), "projects"), values.max ? Number(values.max) : DEFAULT_MAX_REPORTS);
  const live = liveCounters(values.since ?? new Date(0).toISOString(), values.ctx ? Number(values.ctx) : undefined);
  console.log(values.json ? JSON.stringify({ replay: r, live }, null, 2) : format(r, live));
}
