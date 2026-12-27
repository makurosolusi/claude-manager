import type { WorkerState } from "../policy/heartbeat.ts";
import type { Episode } from "../verify/verify.types.ts";
import { longCmdMs } from "./watchdog.expect.ts";
import {
  HANG_NO_PROGRESS_MS, OVERTIME_AUTO, SHELL_LIVE_MS, SHELLS_MAX, OVERTIME_STALL_MS, POLL_ALERT, POLL_AUTO, POLL_WINDOW_MS, PSEUDO_TOKENS, PSEUDO_WINDOW_MS, SEEN_MAX,
  SHELL_POLL_AUTO, SLEEP_MIN_S, SLEEP_POLL_ALERT,
} from "./watchdog.rules.ts";
import { failureChanged } from "./loop.guard.ts";
import type { TraceRead } from "./worker.trace.ts";

// The watchdog's pure detectors: a per-session state fed incrementally from the transcript trace (`observe`), and the
// findings it shows at a given time (`detect`). No I/O; every time comes from the caller or the transcript, so tests
// run on a fake clock.

export type WatchKind = Extract<Episode["kind"], "hang" | "polling" | "overtime" | "long-cmd" | "pseudo-work" | "wait-dead" | "over-budget" | "loop">;

/** One detection. `clear` = the host may act on it on its own (drain, or a hard stop for a hang or a dead wait). */
export interface Finding {
  kind: WatchKind; clear: boolean; detail: string; suggest: string;
  /** A loop finding of level 1 or 2: the ladder gives a one-shot re-plan deny (never a drain) instead of acting on `clear`. */
  replan?: 1 | 2;
}

interface Call { at: number; name: string; cmd?: string; edit: boolean }

/** What the watchdog remembers of one session between ticks. */
export interface WatchState {
  offset: number;
  seq: number;
  lastGrowthAt: number;
  lastProgressAt: number;
  /** Tool calls since the last progress. */
  steps: number;
  /** Calls and request tokens of the last PSEUDO_WINDOW_MS (the longest window). */
  calls: Call[];
  usage: Map<string, { work: number; at: number }>;
  /** Calls without a result yet, by tool_use id. */
  open: Map<string, { name: string; cmd?: string; at: number }>;
  /** Background shells it started, by shell id: command, start, output file, its last size and when that last grew. */
  shells: Map<string, { cmd: string; at: number; path: string; size: number; grewAt: number }>;
  seen: Set<string>;
  /** Loop guard: the failing Bash commands (normalized) with their last failure signature and its repeat count; loops seen so far. */
  fails: Map<string, { sig: string; n: number }>;
  loops: number;
  /** No read yet: the first one only sets the baseline (old entries are no evidence of silence). */
  fresh: boolean;
}

const SHELL_POLL_TOOLS = new Set(["BashOutput", "TaskOutput"]);
/** Calls that legitimately block for long (a nested worker, a monitor, an output wait, the web): no hang while one is open. */
const WAIT_TOOLS = new Set(["Agent", "Task", "Monitor", "TaskOutput", "BashOutput"]);
const isWait = (name: string) => WAIT_TOOLS.has(name) || name.startsWith("Web");
const BG_ID_RE = /\bbackground\b[^\n]{0,20}ID: ([\w-]+)/;
const BG_OUT_RE = /Output is being written to: (\S+?)\.?(?:\s|$)/;
const SLEEP_RE = /\bsleep\s+(\d+(?:\.\d+)?)(m?)\b/;
const short = (s: string, max = 40) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
const mins = (ms: number) => Math.floor(ms / 60_000);

export const newWatchState = (now: number): WatchState => ({
  offset: 0, seq: 0, lastGrowthAt: now, lastProgressAt: now, steps: 0, calls: [], usage: new Map(), open: new Map(), shells: new Map(), seen: new Set(), fails: new Map(), loops: 0, fresh: true,
});

/** A command as polling compares it: whitespace collapsed, a leading `cd x &&` and `sleep N &&`/`;` dropped. */
export function normCmd(cmd: string): string {
  let c = cmd.replace(/\s+/g, " ").trim();
  for (let prev = ""; prev !== c; ) {
    prev = c;
    c = c.replace(/^cd [^&;]+(&&|;) ?/, "").replace(/^sleep \d+(\.\d+)?m? ?(&&|;) ?/, "");
  }
  return c;
}

/** True the first time `key` is seen (it is remembered, oldest forgotten past SEEN_MAX). */
function isNew(s: WatchState, key: string): boolean {
  if (s.seen.has(key)) return false;
  s.seen.add(key);
  if (s.seen.size > SEEN_MAX) s.seen.delete(s.seen.values().next().value!);
  return true;
}

function progress(s: WatchState, at: number): void {
  s.lastProgressAt = Math.max(s.lastProgressAt, at);
  s.steps = 0;
}

/**
 * Feeds one `readTrace` result into the state. Progress = an edit, a new distinct command or path, or new text (digits
 * ignored, so "waited 30s" and "waited 60s" are the same text).
 */
export function observe(s: WatchState, read: TraceRead, now: number): void {
  if (read.offset > s.offset || s.fresh) s.lastGrowthAt = now;
  s.fresh = false;
  s.offset = read.offset;
  s.seq = read.seq;
  for (const e of read.events) {
    const at = e.ts ?? now;
    if (e.kind === "call") {
      s.calls.push({ at, name: e.name, edit: e.edit, ...(e.cmd ? { cmd: e.cmd } : {}) });
      s.open.set(e.id, { name: e.name, at, ...(e.cmd ? { cmd: e.cmd } : {}) });
      const key = SHELL_POLL_TOOLS.has(e.name) ? e.name : `${e.name}:${e.cmd ? normCmd(e.cmd) : `${e.path ?? ""}|${e.q ?? ""}`}`;
      if (e.edit || isNew(s, key)) progress(s, at);
      else s.steps++;
    } else if (e.kind === "result") {
      const c = s.open.get(e.id);
      s.open.delete(e.id);
      if (c?.cmd && failureChanged(s, normCmd(c.cmd), e)) progress(s, e.ts ?? now); // a check that now fails differently is progress
      const id = BG_ID_RE.exec(e.text)?.[1];
      const path = BG_OUT_RE.exec(e.text)?.[1];
      if (c?.name === "Bash" && c.cmd && id && path) {
        s.shells.set(id, { cmd: c.cmd, at: c.at, path, size: 0, grewAt: c.at });
        if (s.shells.size > SHELLS_MAX) s.shells.delete(s.shells.keys().next().value!);
      }
    }
    else if (e.kind === "text") {
      // Text alone is no loop progress (`steps` stays), but it still shows the worker is alive for the time detectors.
      if (isNew(s, `text:${e.text.toLowerCase().replace(/\d+/g, "#").replace(/\s+/g, " ").slice(0, 200)}`)) s.lastProgressAt = Math.max(s.lastProgressAt, at);
    } else if (e.kind === "usage") s.usage.set(e.id, { work: Math.max(s.usage.get(e.id)?.work ?? 0, e.work), at });
  }
  const since = now - PSEUDO_WINDOW_MS;
  s.calls = s.calls.filter((c) => c.at >= since);
  for (const [id, u] of s.usage) if (u.at < since) s.usage.delete(id);
}

/**
 * Updates each background shell from its output file's size (`sizeOf`, null = gone: the shell is forgotten). Growth
 * means it still runs; network bytes per process are not available, so this is what shows a slow download.
 */
export function noteShellOutput(s: WatchState, sizeOf: (path: string) => number | null, now: number): void {
  for (const [id, sh] of s.shells) {
    const size = sizeOf(sh.path);
    if (size === null) s.shells.delete(id);
    else if (size > sh.size) Object.assign(sh, { size, grewAt: now });
  }
}

/** Tool calls since the last progress (the loop-discipline detector of the roles order reads it). */
export const stepsSinceProgress = (s: WatchState): number => s.steps;

/** What the session is doing as `detect` judges it. `expectedMs` null = no time cap (a manager). */
export interface DetectCtx {
  now: number;
  startedAt: number;
  expectedMs: number | null;
  /** Heartbeat state of a worker; null when it has none (a manager, or no hooks). */
  beat: WorkerState | null;
  /** It waits on something alive (a running child, a running worker): silence is not a hang. */
  waiting: boolean;
}

/** A `claude-manager browser <verb>` call, by name or by the path of a script that passes `browser` on; flags may precede the verb. */
const BROWSER_RE = /(?:^|\s)["']?(?:claude-manager|[^\s"']*\/[^\s"']+)["']? browser (?:(?:--session[= ]\S+|--[\w-]+) )*([a-z][\w-]*)/g;
/** Verbs that only look at the page; every other one may change what the next look shows. */
const LOOK_VERBS = new Set(["shot", "screenshot", "snapshot", "get", "eval", "is", "list", "wait"]);

function polling(s: WatchState, now: number): Finding | null {
  const win = s.calls.filter((c) => c.at >= now - POLL_WINDOW_MS);
  if (win.some((c) => c.edit)) return null;
  const counts = new Map<string, { cmd: string; n: number }>();
  let page = 0; // looks repeat only while no other browser step changed the page between them
  let sleeps = 0;
  let shell = 0;
  for (const c of win) {
    if (SHELL_POLL_TOOLS.has(c.name)) shell++;
    if (!c.cmd) continue;
    const m = SLEEP_RE.exec(c.cmd);
    if (m && Number(m[1]) * (m[2] ? 60 : 1) >= SLEEP_MIN_S) sleeps++;
    const cmd = normCmd(c.cmd);
    const verbs = [...cmd.matchAll(BROWSER_RE)].map((v) => v[1]!);
    if (verbs.some((v) => !LOOK_VERBS.has(v))) {
      page++;
      continue;
    }
    const k = verbs.length ? `${page} ${cmd}` : cmd;
    counts.set(k, { cmd, n: (counts.get(k)?.n ?? 0) + 1 });
  }
  const { cmd, n } = [...counts.values()].sort((a, b) => b.n - a.n)[0] ?? { cmd: "", n: 0 };
  const suggest = "TaskStop it, relaunch with a blocking wait (e.g. `gh run watch --exit-status`)";
  if (n >= POLL_ALERT || sleeps >= SLEEP_POLL_ALERT) {
    const top = n >= sleeps ? `"${short(cmd)}" ×${n}` : `sleep ×${sleeps}`;
    return { kind: "polling", clear: Math.max(n, sleeps) >= POLL_AUTO, detail: `polling ${top}/10m`, suggest };
  }
  if (shell >= SHELL_POLL_AUTO) return { kind: "polling", clear: true, detail: `polling shell output ×${shell}/10m`, suggest };
  return null;
}

/** The findings of a session at `ctx.now`; [] when it looks fine. */
export function detect(s: WatchState, ctx: DetectCtx): Finding[] {
  const out: Finding[] = [];
  const { now } = ctx;
  const quietMs = now - s.lastGrowthAt;
  const blocked = [...s.open.values()].some((c) => isWait(c.name));
  if (ctx.beat !== "waiting-shell" && !ctx.waiting && !blocked && (ctx.beat === "stalled" || quietMs >= HANG_NO_PROGRESS_MS)) {
    out.push({
      kind: "hang", clear: ctx.beat === "stalled" && quietMs >= HANG_NO_PROGRESS_MS,
      detail: `hang: no output ${mins(quietMs)}m`, suggest: "TaskStop it, relaunch with a smaller brief or a debugger",
    });
  }
  const poll = polling(s, now);
  if (poll) out.push(poll);
  const elapsed = now - ctx.startedAt;
  if (ctx.expectedMs !== null && elapsed > ctx.expectedMs) {
    const stale = now - s.lastProgressAt >= OVERTIME_STALL_MS;
    out.push({
      kind: "overtime", clear: elapsed > OVERTIME_AUTO * ctx.expectedMs && stale,
      detail: `overtime${stale ? ", no progress 15m" : ""}`, suggest: "ask for a STATUS PARTIAL report, or TaskStop and split the brief",
    });
  }
  for (const c of s.open.values()) {
    if (c.name !== "Bash" || !c.cmd || now - c.at <= longCmdMs(c.cmd)) continue;
    out.push({ kind: "long-cmd", clear: false, detail: `long-cmd "${short(normCmd(c.cmd))}" ${mins(now - c.at)}m`, suggest: "check the link or the command; TaskStop and run it in the background" });
    break;
  }
  for (const sh of s.shells.values()) {
    if (now - sh.at <= longCmdMs(sh.cmd) || now - sh.grewAt > SHELL_LIVE_MS) continue; // short, or its output stopped (ended)
    out.push({ kind: "long-cmd", clear: false, detail: `long-cmd bg "${short(normCmd(sh.cmd))}" ${mins(now - sh.at)}m`, suggest: "check the link or the source; TaskStop the shell if it will not finish" });
    break;
  }
  let work = 0;
  for (const u of s.usage.values()) if (u.at >= now - PSEUDO_WINDOW_MS) work += u.work;
  if (work >= PSEUDO_TOKENS && now - s.lastProgressAt >= PSEUDO_WINDOW_MS) {
    out.push({ kind: "pseudo-work", clear: false, detail: `pseudo-work: ${Math.round(work / 1000)}k tokens/15m, no progress`, suggest: "TaskStop it, relaunch with a sharper brief" });
  }
  return out;
}
