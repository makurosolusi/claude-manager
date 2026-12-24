import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ProcInfo } from "../machine/process.scan.ts";
import { DAEMON_MARK } from "./browser.close.ts";
import { browserDir, seenDir } from "./browser.paths.ts";
import type { SeenNote } from "./browser.seen.note.ts";

// Browsers we did not start (T-433 P2): a root browser process with a debugging channel, not under one of our
// agent-browser daemons and not on one of our profiles. Read-only: rows come from `ps`. Each one is kept as
// seenDir()/b-seen-N.json, out of sessions/, so reap never closes it. A stop signals only the recorded pid, and only
// while its command line and start time still match and still contain "agent-browser". Nothing is matched by name.

/** A root browser (no `--type=` child flag) with a debugging port or pipe, Firefox's juggler, or WebKit's inspector pipe. */
const DEBUG_RE = /(?:^|\s)(?:--remote-debugging-(?:port|pipe)\b|-juggler(?:-pipe)?\b|--inspector-pipe\b)/;
const CHILD_RE = /(?:^|\s)--type=/;
const PORT_RE = /--remote-debugging-port[= ](\d{1,5})\b/;
/** The first word of a claude process: `claude` itself, or a node/bun running its cli. */
const CLAUDE_RE = /^(?:\S*\/)?claude(?:\s|$)|^(?:\S*\/)?(?:node|bun)\s+\S*claude(?:-code)?\/\S*cli\S*(?:\s|$)/;
const SEEN_ID_RE = /^b-seen-(\d+)\.json$/;
/** Longest command kept in a seen file (it is shown masked; arguments past this say nothing more). */
const COMMAND_MAX = 500;
/** A note this close before a browser started may be the call that started it. */
const NOTE_SLACK_MS = 10 * 60_000;
/** Start times from `ps` have 1 s resolution. */
const START_SLACK_MS = 2000;
/** A seen file not refreshed for this long is stale (the server that scans is gone): it no longer counts. */
export const SEEN_FRESH_MS = 30_000;
/** A Chrome debug address that keeps the port on this machine (the default when none is given). */
const ADDRESS_RE = /--remote-debugging-address[= ](\S+)/;
const LOOPBACK_HOSTS: readonly string[] = ["127.0.0.1", "localhost"];

/** True for an id the scan gives a detected browser (b-seen-N). */
export const isSeenId = (id: string): boolean => /^b-seen-\d+$/.test(id);

/** True when the command asks for no debugging address beyond this machine. */
export const localOnly = (command: string): boolean => {
  const address = ADDRESS_RE.exec(command)?.[1];
  return address === undefined || LOOPBACK_HOSTS.includes(address);
};

/** The debugging port a command line names (0 = Chrome picks it itself); null when it names none. */
export function debugPortOf(command: string): number | null {
  const port = Number(PORT_RE.exec(command)?.[1] ?? Number.NaN);
  return Number.isInteger(port) && port < 65536 ? port : null;
}

/**
 * The `--user-data-dir` folder of a full command line, or null. `ps` drops the quoting, so a folder with spaces runs to
 * the next ` --` or the end; trailing page addresses (about:blank, https://…) are not part of it.
 */
export function userDataDirOf(command: string): string | null {
  const dir = /(?:^|\s)--user-data-dir=(.*?)(?=\s--|\s*$)/.exec(command)?.[1]?.replace(/(?:\s+(?:about|data|chrome|file|https?):\S*)+$/, "");
  return dir || null;
}

export type SeenKind = "chrome-debug-port" | "chrome-debug-pipe" | "firefox-juggler" | "webkit-inspector";

export interface SeenStarter {
  /** The claude process the browser descends from; null = Unknown starter. */
  claudePid: number | null;
  /** From the hook's note of an allowed test run; null when there is none. */
  agentType: string | null;
  session: string | null;
  cwd: string | null;
}

export interface SeenBrowser {
  id: string;
  pid: number;
  command: string;
  kind: SeenKind;
  port: number | null;
  /** Process start (epoch ms) when first seen; a stop needs the same one. Null when ps could not tell. */
  startedAt: number | null;
  starter: SeenStarter;
  /** The claude-manager folder of another copy this browser belongs to; null when it is none. */
  copyDir?: string | null;
  /** stopSeen's command rule, judged on the whole command line (`command` is cut short). */
  canStop?: boolean;
  firstSeen: number;
  lastSeen: number;
}

export type SeenHit = Omit<SeenBrowser, "id" | "firstSeen" | "lastSeen" | "startedAt">;

export interface DetectCtx {
  /** Daemon pids of our sessions: a browser under one is ours. */
  ourPids: ReadonlySet<number>;
  /** Our browser folder: a browser on a profile under it is ours. */
  ourDir?: string;
  notes?: readonly SeenNote[];
  now?: number;
}

function kindOf(command: string): SeenKind {
  if (/-juggler/.test(command)) return "firefox-juggler";
  if (/--inspector-pipe/.test(command)) return "webkit-inspector";
  return PORT_RE.test(command) ? "chrome-debug-port" : "chrome-debug-pipe";
}

/** The pids from `pid` up to the root (itself first); stops on a loop. */
function chainOf(pid: number, byPid: ReadonlyMap<number, ProcInfo>): ProcInfo[] {
  const out: ProcInfo[] = [];
  const seen = new Set<number>();
  for (let p = byPid.get(pid); p && !seen.has(p.pid); p = byPid.get(p.ppid)) {
    seen.add(p.pid);
    out.push(p);
  }
  return out;
}

/** The note that best explains a browser under `chain`: one written by a process in the chain, else none. */
function noteFor(chain: ProcInfo[], startedAt: number, notes: readonly SeenNote[]): SeenNote | null {
  const pids = new Set(chain.map((p) => p.pid));
  const fit = notes.filter((n) => pids.has(n.ppid) && n.at <= startedAt + START_SLACK_MS && startedAt - n.at <= NOTE_SLACK_MS);
  return fit.sort((a, b) => b.at - a.at)[0] ?? null;
}

/** A profile in a claude-manager folder, and our agent-browser binary in one: the first group is that folder. */
const COPY_PROFILE_RE = /^(.+)\/browser\/profiles\/(?:\.clones\/)?[^/]+\/?$/;
const COPY_DAEMON_RE = /^(.+?)\/browser\/bin\/agent-browser/;

/** `dir` unless it is this app's own folder (`ourDir` is its browser folder): our own home is never another copy. */
const otherThanOurs = (dir: string | null, ourDir: string | undefined): string | null => (dir && ourDir && join(dir, "browser") === ourDir ? null : dir);

/** The other claude-manager folder a browser belongs to: by its profile, else by the daemon above it. */
function copyDirOf(chain: ProcInfo[], ourDir: string | undefined): string | null {
  const profile = COPY_PROFILE_RE.exec(userDataDirOf(chain[0]!.command) ?? "")?.[1];
  return otherThanOurs(profile ?? chain.slice(1).map((p) => COPY_DAEMON_RE.exec(p.command)?.[1]).find(Boolean) ?? null, ourDir);
}

/** The browsers in `rows` that we did not start, with who started them when the parent chain tells. Pure. */
export function detectSeen(rows: readonly ProcInfo[], ctx: DetectCtx): SeenHit[] {
  const byPid = new Map(rows.map((r) => [r.pid, r]));
  const now = ctx.now ?? Date.now();
  const hits: SeenHit[] = [];
  for (const r of rows) {
    if (!DEBUG_RE.test(r.command) || CHILD_RE.test(r.command)) continue;
    if (ctx.ourDir && r.command.includes(ctx.ourDir)) continue;
    const chain = chainOf(r.pid, byPid);
    if (chain.slice(1).some((p) => ctx.ourPids.has(p.pid))) continue;
    // A browser whose parent is also a hit is that browser's helper, not a second browser.
    if (chain.slice(1).some((p) => DEBUG_RE.test(p.command) && !CHILD_RE.test(p.command))) continue;
    const claude = chain.slice(1).find((p) => CLAUDE_RE.test(p.command)) ?? null;
    const note = claude ? noteFor(chain, now - r.ageSec * 1000, ctx.notes ?? []) : null;
    hits.push({
      pid: r.pid, command: r.command.slice(0, COMMAND_MAX), kind: kindOf(r.command), port: Number(PORT_RE.exec(r.command)?.[1]) || null,
      starter: { claudePid: claude?.pid ?? null, agentType: note?.agentType ?? null, session: note?.session ?? null, cwd: note?.cwd ?? null },
      copyDir: copyDirOf(chain, ctx.ourDir), canStop: r.command.includes(DAEMON_MARK),
    });
  }
  return hits;
}

const fileOf = (id: string) => join(seenDir(), `${id}.json`);
const counterFile = () => join(seenDir(), ".next");

/** Every seen file; a bad one is skipped (it is rewritten or removed on the next sync). */
export function readSeen(): SeenBrowser[] {
  let names: string[];
  try {
    names = readdirSync(seenDir());
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error(`cannot list detected browsers in ${seenDir()}: ${(e as Error).message}`);
  }
  const out: SeenBrowser[] = [];
  for (const name of names) {
    if (!SEEN_ID_RE.test(name)) continue;
    try {
      out.push(JSON.parse(readFileSync(join(seenDir(), name), "utf8")) as SeenBrowser);
    } catch {
      continue; // half-written by a concurrent sync; the next one rewrites it
    }
  }
  return out.sort((a, b) => a.firstSeen - b.firstSeen);
}

/** Detected browsers the scan refreshed lately: these count toward the cap. Stale files (no server scanning) do not. */
export const freshSeen = (now: number = Date.now()) => readSeen().filter((s) => now - s.lastSeen <= SEEN_FRESH_MS);

function nextId(): string {
  let n = 1;
  try {
    n = Number.parseInt(readFileSync(counterFile(), "utf8"), 10) || 1;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(`cannot read ${counterFile()}: ${(e as Error).message}`);
  }
  writeFileSync(counterFile(), String(n + 1));
  return `b-seen-${n}`;
}

/**
 * Writes the scan's hits as seen files: a hit with the pid and command of a known one keeps its id and first-seen time,
 * a new one gets the next id (never reused), and files whose browser is gone are removed. Returns the current list.
 */
export function syncSeen(hits: readonly SeenHit[], now: number, startOf: (pid: number) => number | null): SeenBrowser[] {
  mkdirSync(seenDir(), { recursive: true });
  const known = readSeen();
  const out: SeenBrowser[] = [];
  for (const h of hits) {
    const old = known.find((k) => k.pid === h.pid && k.command === h.command);
    const rec: SeenBrowser = old
      ? { ...old, ...h, starter: old.starter.agentType ? old.starter : h.starter, copyDir: h.copyDir ?? otherThanOurs(old.copyDir ?? null, ourBrowserDir()), lastSeen: now } // a daemon that exited still says whose it was
      : { ...h, id: nextId(), startedAt: startOf(h.pid), firstSeen: now, lastSeen: now };
    writeFileSync(fileOf(rec.id), JSON.stringify(rec));
    out.push(rec);
  }
  const keep = new Set(out.map((s) => s.id));
  for (const k of known) if (!keep.has(k.id)) rmSync(fileOf(k.id), { force: true });
  return out;
}

/** The default `ourDir`: our profiles live under browserDir(). */
export const ourBrowserDir = () => browserDir();

export interface StopDeps {
  commandOf(pid: number): string | null;
  startOf(pid: number): number | null;
  kill(pid: number): void;
}

export type StopResult = "stopped" | "gone" | "refused";

/**
 * Stops one detected browser by its exact seen id: SIGTERM to the recorded pid, only while that pid's command line is
 * still the recorded one, still holds "agent-browser", and its start time matches. Anything else is refused.
 */
export function stopSeen(id: string, deps: StopDeps): { result: StopResult; reason: string } {
  const rec = readSeen().find((s) => s.id === id);
  if (!rec) return { result: "gone", reason: `no detected browser ${id}` };
  const now = deps.commandOf(rec.pid);
  if (now === null) {
    rmSync(fileOf(id), { force: true });
    return { result: "gone", reason: `${id} (pid ${rec.pid}) has already exited` };
  }
  if (!now.startsWith(rec.command) || !now.includes(DAEMON_MARK)) return { result: "refused", reason: `${id}: pid ${rec.pid} is not a browser agent-browser started; close it where it was opened` };
  const started = deps.startOf(rec.pid);
  if (rec.startedAt === null || started === null || Math.abs(started - rec.startedAt) > START_SLACK_MS) return { result: "refused", reason: `${id}: pid ${rec.pid} is another process now` };
  try {
    deps.kill(rec.pid);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw new Error(`cannot stop detected browser ${id} (pid ${rec.pid}): ${(e as Error).message}`);
  }
  rmSync(fileOf(id), { force: true });
  return { result: "stopped", reason: `${id} stopped` };
}
