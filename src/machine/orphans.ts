import { basename } from "node:path";
import { isQaProfile } from "./qa.browser.ts";
import type { ProcInfo } from "./process.scan.ts";

/** What kind of leftover a process is. */
export type OrphanKind = "dashboard" | "chrome-headless" | "bun-orphan";

/** A leftover process; `label` holds only the program and the port or script, never raw args. */
export interface Orphan {
  pid: number;
  kind: OrphanKind;
  rssMb: number;
  cpu: number;
  ageSec: number;
  port: number | null;
  label: string;
  hint: string;
  /** "leftover" is counted in the totals; "running" is a dashboard with a live parent (listed, not counted). */
  status: "leftover" | "running";
  /** A headless Chrome whose profile is in a temp dir or `dist/qa/`: a QA browser a worker left behind. */
  qa?: true;
}

/** Running Claude Code processes, listed for context only. */
export interface ClaudeSummary { count: number; rssMb: number }

/** Result of classifying one process listing. */
export interface Classified {
  orphans: Orphan[];
  claude: ClaudeSummary;
  totals: { orphans: number; orphanRssMb: number };
}

/** Who "we" are, so our own dashboard is never reported, and which bun processes count as ours. */
export interface ClassifyContext {
  selfPid: number;
  selfPpid: number;
  /** Repo checkout and claude-manager install paths; a bun process must mention one to be flagged. */
  roots: readonly string[];
  /** Headless Chrome running longer than this is reported even with a live parent. */
  chromeMaxAgeSec?: number;
}

/** Default age after which a headless Chrome with a live parent is still reported (30 minutes). */
export const CHROME_MAX_AGE_SEC = 30 * 60;
const KB_PER_MB = 1024;
const INIT_PID = 1;

// The script is `claude-manager` or an absolute/relative `src/cli.ts` (preceded by start, whitespace or a path separator).
const DASHBOARD = /(?:^|[\s\\/])(?:claude-manager|src[\\/]cli\.ts)\s+dashboard(?:\s|$)/;
const PORT_FLAG = /--port[= ](\d+)/;
const DEBUG_PORT = /--remote-debugging-port=(\d+)/;

const mb = (kb: number) => Math.round(kb / KB_PER_MB);
const num = (m: RegExpExecArray | null) => (m && Number(m[1]) > 0 ? Number(m[1]) : null);
const tokens = (command: string) => command.split(/\s+/).filter(Boolean);

/** Claude Code: a `claude` binary, the native installer's version-named binary (.../claude/versions/2.1.0), or node running the npm package. */
export function isClaude(command: string): boolean {
  const first = tokens(command)[0] ?? "";
  const prog = basename(first);
  if (prog === "claude" || prog === "claude.exe") return true;
  if (/[\\/]claude[\\/]versions[\\/][^\\/]+$/.test(first)) return true;
  return (prog === "node" || prog === "bun") && /@anthropic-ai[\\/]claude-code/.test(command);
}

function isBun(command: string): boolean {
  const prog = basename(tokens(command)[0] ?? "");
  return prog === "bun" || prog === "bun.exe";
}

/** First script-like argument of a bun command ("bun run --hot src/x.ts" -> "x.ts"); "bun" alone when there is none. */
function bunScript(command: string): string {
  const arg = tokens(command).slice(1).find((t) => !t.startsWith("-") && t !== "run");
  return arg ? `bun ${basename(arg)}` : "bun";
}

const isHeadlessChrome = (c: string) => /chrom(?:e|ium)/i.test(c) && /--headless/.test(c) && c.includes("--remote-debugging-port") && !c.includes("--type=");

function make(p: ProcInfo, kind: OrphanKind, label: string, port: number | null, hint = `kill ${p.pid}`, status: Orphan["status"] = "leftover"): Orphan {
  return { pid: p.pid, kind, rssMb: mb(p.rssKb), cpu: p.cpu, ageSec: p.ageSec, port, label, hint, status };
}

/** True when the command mentions `root` as a path (`root/...`) or as a whole argument, so `root-2` doesn't match. */
const inRoot = (command: string, root: string) => !!root && (`${command} `.includes(`${root}/`) || `${command} `.includes(`${root} `));

/** Classifies a `ps` listing into leftover processes plus running dashboards (biggest first) and a Claude Code summary; totals count leftovers only. Pure; unsure cases are not flagged. */
export function classify(procs: readonly ProcInfo[], ctx: ClassifyContext): Classified {
  const pids = new Set(procs.map((p) => p.pid));
  const maxAge = ctx.chromeMaxAgeSec ?? CHROME_MAX_AGE_SEC;
  const orphans: Orphan[] = [];
  let claudeCount = 0;
  let claudeKb = 0;
  for (const p of procs) {
    const c = p.command;
    const self = p.pid === ctx.selfPid || p.pid === ctx.selfPpid;
    const parentGone = p.ppid <= INIT_PID || !pids.has(p.ppid);
    if (DASHBOARD.test(c)) {
      if (self) continue;
      const port = num(PORT_FLAG.exec(c));
      const hint = parentGone ? `kill ${p.pid}` : `Stop it from the terminal that started it, or kill ${p.pid}`;
      orphans.push(make(p, "dashboard", `claude-manager dashboard${port ? ` :${port}` : ""}`, port, hint, parentGone ? "leftover" : "running"));
    } else if (isHeadlessChrome(c)) {
      if (!parentGone && p.ageSec <= maxAge) continue;
      const port = num(DEBUG_PORT.exec(c));
      // A live parent (a test run or an agent) may still drive it, however old: no kill hint, as on the Machine page.
      const hint = parentGone ? undefined : `Its parent (pid ${p.ppid}) still runs; stop that instead`;
      const qa = isQaProfile(c);
      const o = make(p, "chrome-headless", `${qa ? "QA browser left over" : "headless Chrome"}${port ? ` :${port}` : ""}`, port, hint);
      orphans.push(qa ? { ...o, qa: true } : o);
    } else if (isClaude(c)) {
      claudeCount++;
      claudeKb += p.rssKb;
    } else if (isBun(c) && !self && parentGone && ctx.roots.some((r) => inRoot(c, r))) {
      orphans.push(make(p, "bun-orphan", bunScript(c), null));
    }
  }
  orphans.sort((a, b) => b.rssMb - a.rssMb || a.pid - b.pid);
  const leftovers = orphans.filter((o) => o.status === "leftover");
  return {
    orphans,
    claude: { count: claudeCount, rssMb: mb(claudeKb) },
    totals: { orphans: leftovers.length, orphanRssMb: leftovers.reduce((s, o) => s + o.rssMb, 0) },
  };
}
