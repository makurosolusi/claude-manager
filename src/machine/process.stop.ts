import { createHash } from "node:crypto";
import { maskText } from "../claude/secret.mask.ts";
import type { KillResult, ProcClass, ProcRow } from "../server/machine.types.ts";
import { classifyProcesses } from "./process.classify.ts";
import { scanContext } from "./process.context.ts";
import { KILL_GRACE_MS, STARTED_AT_TOLERANCE_MS } from "./process.kill.ts";
import { isClaude } from "./orphans.ts";
import { listPsRows, truncateCommand, type PsRow } from "./process.scan.ts";

// Stop ONE process the owner picked on the Machine page (T-368), e.g. a stray `claude auth login` or an old session.
// Never by name: the pid must still carry the start time AND the full command line the owner confirmed. Host, the
// dashboard itself, host-managed managers and their children are not stoppable here (they have their own Stop).

/** The classes this route may signal: Claude processes outside the host's control, and claude-manager leftovers. */
const STOPPABLE: readonly ProcClass[] = ["interactive", "claude-detached", "manager-leftover", "dashboard-leftover", "mcp-orphan"];
const INIT_PID = 1;
const ID_CHARS = 16;
/** claude-manager as the program or `src/cli.ts`, as the classifier reads it. */
const CM_COMMAND = /(?:^|[\s\\/])(?:claude-manager|src[\\/]cli\.ts)(?:\s|$)/;

/** What the owner sees before confirming: the command (secrets masked, cut) and `commandId`, the digest of the full line. */
export interface ProcLook { pid: number; startedAt: string; command: string; commandId: string; cls: ProcClass; stoppable: boolean; why: string }
/** The process the dialog showed; every field is checked again before a signal. */
export interface StopTarget { pid: number; startedAt: string; commandId: string }
/** Who asked, for the audit. */
export interface StopWho { agent: boolean; id: string | null }

/** One fresh read: the `ps` rows and their classification. */
export interface ProcSnapshot { ps: Map<number, PsRow>; procs: Map<number, ProcRow> }
/** Injectable pieces so tests only ever signal a process they spawned. */
export interface StopOpts {
  read?: () => Promise<ProcSnapshot>;
  signal?: (pid: number, sig: "SIGTERM" | "SIGKILL") => void;
  sleep?: (ms: number) => Promise<void>;
  /** Writes one audit line; returns an error text or null. */
  audit?: (who: StopWho, pid: number, command: string, outcome: string) => string | null;
  selfPids?: readonly number[];
}

export const commandId = (command: string): string => createHash("sha256").update(command).digest("hex").slice(0, ID_CHARS);
const sameStart = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) <= STARTED_AT_TOLERANCE_MS;
const shown = (command: string) => maskText(truncateCommand(command), { prose: true }).text;
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Real `ps`, classified the way the Machine page lists them. */
export async function readProcesses(): Promise<ProcSnapshot> {
  const r = await listPsRows();
  if (r.error) throw new Error(`could not list processes: ${r.error}`);
  const procs = classifyProcesses(r.rows, scanContext());
  return { ps: new Map(r.rows.map((p) => [p.pid, p])), procs: new Map(procs.map((p) => [p.pid, p])) };
}

/** A pid that is never valid here: below 2 (a process group or init), or the dashboard or its parent. */
const badPid = (pid: number, selfPids: readonly number[]): string | null =>
  !Number.isInteger(pid) || pid <= INIT_PID || selfPids.includes(pid) ? `pid ${pid} is not a process this page can stop` : null;

/** Why this listed pid may not be stopped here; null when it may. */
function unfit(pid: number, ps: PsRow | undefined, row: ProcRow | undefined): string | null {
  if (!ps) return `pid ${pid} is not running`;
  if (!row) return `pid ${pid} is not Claude Code or claude-manager`;
  if (!STOPPABLE.includes(row.cls)) return `pid ${pid} is ${row.cls} (${row.why}); it can't be stopped here`;
  return isClaude(ps.command) || CM_COMMAND.test(ps.command) ? null : `pid ${pid} is not Claude Code or claude-manager`;
}

/** The facts the dialog shows for one pid, or an error text when it can't be stopped here (refusals are shown, not hidden). */
export async function lookProcess(pid: number, o: StopOpts = {}): Promise<ProcLook | string> {
  const { read = readProcesses, selfPids = [process.pid, process.ppid] } = o;
  const { ps, procs } = await read();
  const [p, row] = [ps.get(pid), procs.get(pid)];
  const why = badPid(pid, selfPids) ?? unfit(pid, p, row);
  return why !== null || !p || !row ? (why ?? `pid ${pid} is not running`) : { pid, startedAt: row.startedAt, command: shown(p.command), commandId: commandId(p.command), cls: row.cls, stoppable: true, why: row.why };
}

/** True while `pid` is still the process `t` named (same start, same full command line). */
function same(t: StopTarget, snap: ProcSnapshot): PsRow | null {
  const [p, row] = [snap.ps.get(t.pid), snap.procs.get(t.pid)];
  return p && row && commandId(p.command) === t.commandId && sameStart(t.startedAt, row.startedAt) ? p : null;
}

/**
 * Stops one confirmed process: fresh read, refuse unless fit and unchanged, SIGTERM to the pid alone, then after
 * KILL_GRACE_MS a SIGKILL only if the same pid, start time and command line still run. Every attempt is audited.
 */
export async function stopProcess(t: StopTarget, who: StopWho, o: StopOpts = {}): Promise<KillResult> {
  const { read = readProcesses, signal = (pid, sig) => process.kill(pid, sig), sleep = Bun.sleep, selfPids = [process.pid, process.ppid], audit } = o;
  let command = "-";
  const done = (outcome: KillResult["outcome"], message: string): KillResult => {
    const warn = audit?.(who, t.pid, command, outcome === "refused" ? `refused: ${message}` : outcome);
    if (warn) console.warn(`machine: ${warn}`);
    return { pid: t.pid, outcome, message };
  };
  let snap: ProcSnapshot;
  try {
    snap = await read();
  } catch (err) {
    return done("refused", `could not re-scan processes: ${msg(err)}`);
  }
  const live = snap.ps.get(t.pid);
  if (live) command = shown(live.command);
  const bad = badPid(t.pid, selfPids);
  if (bad !== null) return done("refused", bad);
  if (!live) return done("gone", `pid ${t.pid} is not running`);
  const why = unfit(t.pid, live, snap.procs.get(t.pid));
  if (why !== null) return done("refused", why);
  if (!same(t, snap)) return done("refused", `pid ${t.pid} is no longer the process you confirmed (start time or command changed); reload the list`);
  try {
    signal(t.pid, "SIGTERM");
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "ESRCH" ? done("gone", `pid ${t.pid} exited before it was signalled`) : done("refused", `SIGTERM to pid ${t.pid} failed: ${msg(err)}`);
  }
  await sleep(KILL_GRACE_MS);
  let after: ProcSnapshot;
  try {
    after = await read();
  } catch (err) {
    return done("stopped", `sent SIGTERM; could not check it exited (${msg(err)})`);
  }
  if (!same(t, after)) return done("stopped", `pid ${t.pid} stopped on SIGTERM`);
  try {
    signal(t.pid, "SIGKILL");
    return done("killed", `pid ${t.pid} ignored SIGTERM and was killed`);
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "ESRCH" ? done("stopped", `pid ${t.pid} stopped on SIGTERM`) : done("refused", `SIGKILL to pid ${t.pid} failed: ${msg(err)}`);
  }
}
