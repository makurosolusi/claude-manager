import { isClaude } from "../machine/orphans.ts";
import { winProcess, winProcs, type WinProc } from "../machine/process.list.win.ts";
import { findTranscript } from "../managers/transcript.read.ts";
import { onlyReads } from "./crash.readonly.ts";
import { shellCalls } from "../policy/policy.shell.ts";
import { type ProcEnv, processCommandOf, procListing, psMissing, realProcEnv } from "../system/proc.info.ts";
import { pushes } from "../policy/policy.three.ts";
import type { CutBy, ExitReason, ManagerRecord } from "./host.types.ts";
import type { Exit } from "./chat.process.ts";
import { signalGroup } from "./chat.lines.ts";
import type { Ring } from "./chat.ring.ts";
import type { ToolUse, UiEvent } from "./chat.events.ts";
import { readOwned, type OwnedMap } from "./host.owned.ts";
import { transcriptCwd } from "./manager.continue.ts";
import { DEFAULT_AGENT, interruptReason, mcpConfigPath, newRecord } from "./manager.spawn.ts";
import { safeTool } from "./workers.text.ts";

// Crash recovery: classifying a child's exit and the note it gets (§7.3), and cleaning up after a host crash at boot.

/** Automatic-resume delays by attempt (PLAN/10 §7.3: 10 s, 60 s, 5 min); the last one repeats. */
export const RESUME_BACKOFF_MS = [10_000, 60_000, 300_000] as const;
const MS_PER_MIN = 60_000;
/** Crash note caps: tool names listed and total characters. */
export const NOTE_MAX_TOOLS = 5;
export const NOTE_MAX_CHARS = 600;

export interface ClassifyContext {
  turnRunning: boolean;
  openCalls: ToolUse[];
  pendingApprovals: number;
  /** False when the child died before `system/init`; default true. */
  initSeen?: boolean;
  /** A user turn was written to the child. The CLI emits init only after the first one, so no init without it is normal. */
  sent?: boolean;
  /** The last event was an api_retry with authentication_failed or billing_error. */
  authFailure?: boolean;
  /** Who interrupted the turn (`ManagerRegistry.interrupt`); unset = nothing did. */
  cut?: CutBy;
  /** The host's own stop reason, when it stopped the child (`stopped`); unset reads as the owner's stop. */
  stopReason?: ExitReason | null;
}

/**
 * A Bash call that touches git, pushes (push, publish, deploy, ...) or runs claude-manager: an open one at crash time
 * needs the owner's tap (§7.3).
 */
export const isUnsafeCall = (c: ToolUse): boolean => {
  if (c.name !== "Bash") return false;
  const cmd = (c.input as { command?: unknown } | null)?.command;
  return typeof cmd === "string" && (/\bgit\b|\bclaude-manager\b/.test(cmd) || shellCalls(cmd).some(pushes));
};

/** An open call that holds the resume back: an unsafe one, unless every command in its line only reads. */
const waitsForOwner = (c: ToolUse): boolean => isUnsafeCall(c) && !onlyReads((c.input as { command: string }).command);

/**
 * Maps a chat child exit to the stored reason (§7.3). `null` exit = the host restarted and found the manager working.
 * Crash-loop is not decided here: it needs the restart history (`nextResume`).
 */
export function classify(exit: Pick<Exit, "reason"> | null, ctx: ClassifyContext): ExitReason {
  if (exit === null) return "host-restart";
  switch (exit.reason) {
    case "bg-session": return "bg-session";
    case "missing-transcript": return "missing-transcript";
    // Only a person's stop or interrupt is `owner`: a host stop keeps its reason, a host interrupt is `budget` or `cut`.
    case "stopped": return ctx.stopReason ?? "owner";
    case "interrupted": return interruptReason(ctx.cut);
    case "ok": return "owner";
    case "crash": break;
  }
  // An idle resumed child never got a turn, so it never emitted init: its death is an idle crash, not a failed startup.
  if ((ctx.initSeen === false && ctx.sent === true) || ctx.authFailure) return "startup-failed";
  const unsafe = ctx.turnRunning && (ctx.pendingApprovals > 0 || ctx.openCalls.some(waitsForOwner));
  return unsafe ? "crash-unsafe" : "crash";
}

const AUTH_ERRORS = /authentication_failed|billing_error/;

/** `initSeen` / `authFailure` for `classify`, read from a dead child's ring (events of its last turn). */
export function ringFacts(events: UiEvent[]): { initSeen: boolean; authFailure: boolean } {
  const last = events.at(-1);
  const err = last?.type === "retry" ? last.error : last?.type === "message" ? (last.error ?? "") : "";
  return { initSeen: events.some((e) => e.type === "meta"), authFailure: AUTH_ERRORS.test(err) };
}

/** Delay before the next automatic resume, or null when `crashMaxResumes` were used inside the window. */
export function nextResume(restarts: string[], now: number, cfg: { crashMaxResumes: number; crashWindowMin: number }): number | null {
  const since = now - cfg.crashWindowMin * MS_PER_MIN;
  const recent = restarts.filter((t) => Date.parse(t) > since).length;
  if (recent >= cfg.crashMaxResumes) return null;
  return RESUME_BACKOFF_MS[Math.min(recent, RESUME_BACKOFF_MS.length - 1)]!;
}

/**
 * Adds a crash at `now` to `restarts`, pruned to the crash window. Every earlier crash in the window was followed by a
 * resume (automatic or the owner's), so they count as the previous resumes: `delayMs` = backoff[previous], and `loop`
 * once `crashMaxResumes` resumes were used (with 3: the 4th crash). `crashMaxResumes: 0` = never resume, never a loop.
 */
export function crashHistory(
  restarts: string[], now: number, cfg: { crashMaxResumes: number; crashWindowMin: number },
): { restarts: string[]; loop: boolean; delayMs: number | null } {
  const since = now - cfg.crashWindowMin * MS_PER_MIN;
  const previous = restarts.filter((t) => Date.parse(t) > since);
  const delayMs = nextResume(previous, now, cfg);
  return { restarts: [...previous, new Date(now).toISOString()], loop: cfg.crashMaxResumes > 0 && delayMs === null, delayMs };
}

/** Note for a manager that was working when the previous host run ended. */
export const HOST_RESTART_NOTE = "[claude-manager] The host restarted while you were working; check the last step before redoing anything.";

/** Note for the manager after a resume. `open` = tool calls without a result. Tool names only, never inputs or results (§7.3). */
export function crashNote(ring: Ring, open: ToolUse[], at: Date = new Date()): string {
  let last: ToolUse | undefined;
  for (const e of ring.snapshot()) if (e.type === "message" && e.toolUses.length) last = e.toolUses.at(-1);
  const lastLine = !last
    ? "none recorded"
    : `${safeTool(last.name)} (${open.some((c) => c.id === last!.id) ? "no result recorded; it may have run partly" : "it had finished"})`;
  const names = open.slice(0, NOTE_MAX_TOOLS).map((c) => safeTool(c.name));
  const more = open.length > names.length ? ` and ${open.length - names.length} more` : "";
  const openLine = names.length ? `${names.join(", ")}${more}` : "nothing";
  const note =
    `[claude-manager] You were restarted after a crash at ${at.toTimeString().slice(0, 8)}. Last action: ${lastLine}. ` +
    `Open when it crashed: ${openLine}. Check the current state before redoing anything, then continue the task you were on.`;
  return note.slice(0, NOTE_MAX_CHARS);
}

/** How long a leftover child of the previous host run gets after SIGTERM before SIGKILL. */
export const ORPHAN_TERM_WAIT_MS = 3_000;
const ORPHAN_POLL_MS = 50;
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** True while `pid` exists (EPERM: it exists but is not ours). */
function exists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === "EPERM";
  }
}

/** The command line of `pid`, or null when `ps` doesn't list it. */
export function processCommand(pid: number): string | null {
  return processCommandOf(pid);
}

type Row = Pick<WinProc, "command" | "createdMs">;
/** When this host process started (epoch ms). */
const hostStartedMs = () => Date.now() - process.uptime() * 1000;

/**
 * Windows has neither process groups nor reparenting to init to vouch for a leftover, and an owner's own
 * `claude --resume <id>` names the id too. So a Windows leftover must carry our spawn marker (the manager's
 * `--mcp-config` file, which only the host passes), and must have started before this host and not before `notBefore`
 * (its manager record's creation). A process without a creation time is never ours.
 */
export function isOurLeftover(p: Row, id: string, notBefore: number | null, hostStart = hostStartedMs()): boolean {
  const at = p.createdMs;
  return p.command.includes(mcpConfigPath(id)) && typeof at === "number" && at < hostStart && (notBefore === null || Number.isNaN(notBefore) || at >= notBefore);
}

/** `pid`'s Windows row from the shared listing, or null (logged) when the listing fails: nothing is killed on a guess. */
function winRow(pid: number): Row | null {
  try {
    return winProcess(pid);
  } catch (err) {
    console.error(`boot: pid ${pid} not verified, left alone: ${msg(err)}`);
    return null;
  }
}

/**
 * Kills the children a crashed host left running (children are detached, so they outlive it): a record's pid that is
 * still a `claude` process for that session gets SIGTERM to its group, then SIGKILL after `waitMs`. Blocking and run
 * at boot, so no resume can race it. Returns the ids whose child was killed.
 */
export function reapOrphans(
  records: (Pick<ManagerRecord, "id" | "pid"> & { createdAt?: string })[],
  o: { log: (line: string) => void; waitMs?: number; command?: (pid: number) => string | null; platform?: string; row?: (pid: number) => Row | null },
): string[] {
  const hits: { id: string; pid: number }[] = [];
  const win = (o.platform ?? process.platform) === "win32";
  for (const { id, pid, createdAt } of records) {
    if (pid === null || pid === process.pid || !exists(pid)) continue;
    if (win) {
      const row = (o.row ?? winRow)(pid); // one shared listing for every record (process.list.win.ts)
      if (!row || !isClaude(row.command) || !isOurLeftover(row, id, createdAt ? Date.parse(createdAt) : null)) continue;
    } else {
      const cmd = (o.command ?? processCommand)(pid);
      // The session id guards against a reused pid: only our own child for this manager carries it in its argv.
      if (!cmd || !/claude/.test(cmd) || !cmd.includes(id)) continue;
    }
    signalGroup(pid, "SIGTERM");
    hits.push({ id, pid });
  }
  // One shared grace period for all of them, not waitMs per orphan.
  for (const end = Date.now() + (o.waitMs ?? ORPHAN_TERM_WAIT_MS); hits.some((h) => exists(h.pid)) && Date.now() < end; ) Bun.sleepSync(ORPHAN_POLL_MS);
  for (const { id, pid } of hits) {
    if (exists(pid)) signalGroup(pid, "SIGKILL");
    o.log(`boot: killed the leftover claude process ${pid} of manager ${id}`);
  }
  return hits.map((h) => h.id);
}

/** `pid ppid command` of every process, from `ps` (Windows: Win32_Process, with creation times); throws when the listing fails. */
export function listProcesses(env: ProcEnv = realProcEnv): { pid: number; ppid: number; command: string; createdMs?: number | null }[] {
  if (process.platform === "win32") return winProcs({ fresh: true });
  if (psMissing(env)) return procListing(env);
  const r = Bun.spawnSync(["ps", "-axo", "pid=,ppid=,command="], { stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`ps exited ${r.exitCode}: ${r.stderr.toString().trim()}`);
  return r.stdout.toString().split("\n").flatMap((line) => {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    return m ? [{ pid: Number(m[1]), ppid: Number(m[2]), command: m[3]! }] : [];
  });
}

/**
 * Pid of the previous host's leftover child for each id, so `reapOrphans` can kill it once state.json (which held the
 * pids) is gone. Only a Claude Code process (`isClaude`) whose argv names the id and whose parent is init counts: the
 * dead host's detached children are reparented there, while an owner's terminal `claude --resume <id>` keeps its shell
 * as parent and is never matched. Windows does not reparent: there the parent pid must no longer exist and the process
 * must pass `isOurLeftover`. A failed `ps` finds none (logged): nothing is killed on a guess.
 */
// ponytail: init (pid 1) only; a Linux subreaper (systemd --user) adopting the orphan hides it. Match the subreaper pid if that bites.
function leftoverPids(ids: string[], o: { log: (line: string) => void; scan?: typeof listProcesses; platform?: string }): Map<string, number> {
  const found = new Map<string, number>();
  if (!ids.length) return found;
  let procs: ReturnType<typeof listProcesses>;
  try {
    procs = (o.scan ?? listProcesses)();
  } catch (err) {
    o.log(`rebuild: listing processes failed, leftover children are not reaped: ${msg(err)}`);
    return found;
  }
  const win = (o.platform ?? process.platform) === "win32";
  const live = new Set(procs.map((p) => p.pid));
  for (const p of procs) {
    if (!(win ? !live.has(p.ppid) : p.ppid === 1) || !isClaude(p.command)) continue;
    const id = ids.find((i) => p.command.includes(i) && (!win || isOurLeftover({ command: p.command, createdMs: p.createdMs ?? null }, i, null)));
    if (id && !found.has(id)) found.set(id, p.pid);
  }
  return found;
}

/**
 * Manager records rebuilt from owned.json after state.json was lost: suspended, unpinned, with the cwd the session's
 * transcript recorded. An id without a transcript cwd is left out (logged); an unreadable owned.json gives none. A
 * record whose child outlived the host gets that pid (`leftoverPids`), so the boot reap kills it.
 */
export function rebuildFromOwned(o: {
  now: Date; log: (line: string) => void; owned?: () => OwnedMap; find?: (id: string) => string | null; scan?: typeof listProcesses; platform?: string;
}): ManagerRecord[] {
  let ids: string[];
  try {
    ids = Object.keys((o.owned ?? readOwned)());
  } catch (err) {
    o.log(`rebuild: owned.json unreadable, starting with no managers: ${msg(err)}`);
    return [];
  }
  const out: ManagerRecord[] = [];
  for (const id of ids) {
    try {
      const path = (o.find ?? findTranscript)(id);
      const cwd = path ? transcriptCwd(path) : null;
      if (cwd) out.push({ ...newRecord({ id, cwd, agent: DEFAULT_AGENT }, o.now), status: "suspended", transcriptPath: path });
      else o.log(`rebuild: manager ${id} has no transcript with a cwd; left out`);
    } catch (err) {
      o.log(`rebuild: manager ${id} left out: ${msg(err)}`);
    }
  }
  const pids = leftoverPids(out.map((r) => r.id), o);
  for (const r of out) r.pid = pids.get(r.id) ?? null;
  return out;
}
