import { closeSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, sep } from "node:path";
import { modelFamily } from "../verify/verify.risk.ts";
import { readTrack, type TrackLevel, trackLevel } from "../verify/verify.track.ts";
import type { TrackLine } from "../verify/verify.types.ts";

// Typical worker run time per role, measured from Claude Code's own subagent transcripts
// (`<config>/projects/<project>/<session>/subagents/agent-*.jsonl` + `.meta.json`). Those exist for every worker of every
// manager (terminal, chat or host session), unlike the terminal ledgers. Start = first event timestamp, end = the
// transcript's last write. Plain file reads (no host), so a CLI call can use it.

/** Only runs that ended within this window count. */
export const STATS_WINDOW_MS = 14 * 86_400_000;
/** Bytes read from the transcript head to find the first event's timestamp and cwd. */
const HEAD_BYTES = 256 * 1024;

export interface RoleStats { role: string; runs: number; medianMs: number; p90Ms: number }
export interface StatsOpts { now?: number; root?: string; project?: string; log?: (line: string) => void }

/** Nearest-rank percentile of an ascending list. */
const pct = (sorted: number[], p: number) => sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)]!;

/** Where Claude Code keeps its project transcripts. */
export const claudeProjectsDir = () => join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"), "projects");

/** Median and p90 per role, most runs first. */
export function roleStats(durations: Map<string, number[]>): RoleStats[] {
  return [...durations]
    .map(([role, ds]) => {
      const s = ds.toSorted((a, b) => a - b);
      return { role, runs: s.length, medianMs: pct(s, 0.5), p90Ms: pct(s, 0.9) };
    })
    .sort((a, b) => b.runs - a.runs || a.role.localeCompare(b.role));
}

const subdirs = (dir: string): string[] => {
  try {
    return readdirSync(dir);
  } catch (err) {
    // ENOTDIR: a session's top-level `<id>.jsonl` file sits next to the session directories.
    if (["ENOENT", "ENOTDIR"].includes((err as NodeJS.ErrnoException).code ?? "")) return [];
    throw new Error(`list ${dir}: ${(err as Error).message}`, { cause: err });
  }
};

/** First event's start time and cwd of a transcript (the first line can hold a long brief, so read a chunk). */
function transcriptHead(path: string): { start: number; cwd: string } | null {
  const fd = openSync(path, "r");
  try {
    const buf = Buffer.alloc(HEAD_BYTES);
    const text = buf.toString("utf8", 0, readSync(fd, buf, 0, HEAD_BYTES, 0));
    const line = text.split("\n", 1)[0]!;
    const ts = /"timestamp":"([^"]+)"/.exec(line)?.[1];
    const start = ts ? Date.parse(ts) : NaN;
    if (Number.isNaN(start)) return null;
    return { start, cwd: /"cwd":"([^"]*)"/.exec(line)?.[1] ?? "" };
  } finally {
    closeSync(fd);
  }
}

const inProject = (cwd: string, project: string) => cwd === project || cwd.startsWith(project.endsWith(sep) ? project : project + sep);

/** Role stats over the finished subagent runs of the window; `project` keeps runs whose cwd is that dir or below it. An unreadable run is skipped and reported through `log`. */
export function hostRoleStats(opts: StatsOpts = {}): RoleStats[] {
  const { now = Date.now(), root = claudeProjectsDir(), project, log = () => {} } = opts;
  const all = new Map<string, number[]>();
  for (const proj of subdirs(root)) {
    for (const session of subdirs(join(root, proj))) {
      const dir = join(root, proj, session, "subagents");
      for (const f of subdirs(dir)) {
        if (!f.endsWith(".jsonl")) continue;
        try {
          const path = join(dir, f);
          const end = statSync(path).mtimeMs;
          if (now - end > STATS_WINDOW_MS) continue;
          const meta = JSON.parse(readFileSync(path.replace(/\.jsonl$/, ".meta.json"), "utf8")) as { agentType?: string; finished?: boolean };
          if (!meta.agentType || meta.finished === false) continue;
          const head = transcriptHead(path);
          if (!head || end < head.start || (project && !inProject(head.cwd, project))) continue;
          all.set(meta.agentType, [...(all.get(meta.agentType) ?? []), end - head.start]);
        } catch (err) {
          log(`worker stats: ${join(proj, session, f)} skipped: ${(err as Error).message}`);
        }
      }
    }
  }
  return roleStats(all);
}

export interface TrackStats { role: string; model: string; level: TrackLevel; acc: number | null; n: number }

/** Report accuracy (`trackLevel`) per role and model family over the verify track, most reports first. */
export function trackStats(lines: TrackLine[] = readTrack()): TrackStats[] {
  const pairs = new Map<string, { role: string; model: string }>();
  for (const t of lines) {
    const model = modelFamily(t.model);
    pairs.set(`${t.role}\0${model}`, { role: t.role, model });
  }
  return [...pairs.values()]
    .map((p) => ({ ...p, ...trackLevel(p.role, p.model, lines) }))
    .filter((s) => s.n > 0)
    .sort((a, b) => b.n - a.n || a.role.localeCompare(b.role) || a.model.localeCompare(b.model));
}

/** "coder sonnet: 82% right of 14 reports (high)", or "too few reports" before TRACK_MIN_SAMPLES. */
export const trackText = (s: TrackStats): string => `${s.role} ${s.model}: ${s.acc === null ? `${s.n} reports, too few to rate` : `${Math.round(s.acc * 100)}% right of ${s.n} reports (${s.level})`}`;

/** "median 3 min, p90 8 min" for one role. */
export function rangeText(s: RoleStats): string {
  const t = (ms: number) => (ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))}s` : `${Math.round(ms / 60_000)} min`);
  return `median ${t(s.medianMs)}, p90 ${t(s.p90Ms)}`;
}
