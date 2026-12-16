// Is a background shell's process still there? The CLI's task events carry no pid, so the host finds the shell in the process
// table: a descendant of the manager's CLI whose command line holds the shell's command. Pure over a `ps` listing; never signals.

/** One row of the process table. */
export interface ProcRow { pid: number; ppid: number; command: string }

/** Shortest command start that identifies a process; a shorter one (`ls`) would match anything. */
const KEY_MIN = 6;
/** Longest command start used to find the process. */
const KEY_MAX = 50;
/** Most parent hops followed from a process up to the manager's CLI. */
const DEPTH_MAX = 12;

/**
 * The part of a shell command found verbatim in its process's command line: the first line up to the first quote (the CLI wraps
 * the command in `eval '…'` and escapes quotes). Empty when too short to identify anything.
 */
export function matchKey(cmd: string): string {
  const head = (cmd.split("\n")[0] ?? "").split(/['"]/)[0]!.trim().slice(0, KEY_MAX).trim();
  return head.length >= KEY_MIN ? head : "";
}

const descends = (p: ProcRow, root: number, byPid: Map<number, ProcRow>): boolean => {
  let cur: ProcRow | undefined = p;
  for (let i = 0; cur && i < DEPTH_MAX; i++, cur = byPid.get(cur.ppid)) if (cur.ppid === root) return true;
  return false;
};

/** The pid of the process running `cmd` under `root` (the manager's CLI) that no other shell claimed, or null. */
export function findShellPid(cmd: string, root: number, procs: readonly ProcRow[], claimed: ReadonlySet<number>): number | null {
  const key = matchKey(cmd);
  if (!key) return null;
  const byPid = new Map(procs.map((p) => [p.pid, p]));
  return procs.find((p) => !claimed.has(p.pid) && p.command.includes(key) && descends(p, root, byPid))?.pid ?? null;
}

/** Whether `pid` is still listed with a command that holds the shell's command (a reused pid does not count). */
export function shellAlive(cmd: string, pid: number, procs: readonly ProcRow[]): boolean {
  const key = matchKey(cmd);
  return procs.some((p) => p.pid === pid && (!key || p.command.includes(key)));
}
