import { rmSync } from "node:fs";
import { join } from "node:path";
import type { BrowserDeps } from "./browser.deps.ts";
import { removeSession, updateSession, type StoredSession } from "./browser.registry.ts";

/** What a pid's command line must contain before we signal it: it is the agent-browser daemon, not a reused pid. */
export const DAEMON_MARK = "agent-browser";
/** Files agent-browser leaves in its home for a session, which `close` does not remove. */
const HOME_LEFTOVERS = ["lock", "target"];

/** Profile releases made in this process, by session id; another process's close relies on the registry-backed holder check and sweepClones. */
const releases = new Map<string, () => Promise<void> | void>();

/** Remembers how to release the profile of a session this process opened. */
export const keepRelease = (id: string, release: () => Promise<void> | void) => void releases.set(id, release);

export type CloseHow = "closed" | "killed" | "gone";

/** Signals the one recorded pid; it exiting just before the signal (ESRCH) means it is already gone. */
function signal(pid: number, deps: BrowserDeps): CloseHow {
  try {
    deps.kill(pid);
    return "killed";
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ESRCH") return "gone";
    throw new Error(`cannot stop agent-browser pid ${pid}: ${(e as Error).message}`);
  }
}

/**
 * Closes one session and forgets it. Only `agent-browser --session <id> close`; if that fails, the recorded daemon pid
 * is signalled, and only when `ps` shows its command line still holds "agent-browser". Nothing is ever matched by name.
 */
export async function closeSession(rec: StoredSession, deps: BrowserDeps): Promise<CloseHow> {
  let how: CloseHow = "closed";
  // A viewer or watcher that reacts to the browser going away must not start it again.
  updateSession(rec.id, (s) => void (s.closing = Date.now()));
  const r = await deps.run(["--session", rec.id, "close"]);
  if (r.code !== 0) {
    const pid = rec.daemonPid;
    how = "gone";
    if (pid && deps.pidAlive(pid) && (await deps.psCommand(pid)).includes(DAEMON_MARK)) {
      how = signal(pid, deps);
    }
  }
  removeSession(rec.id);
  const release = releases.get(rec.id);
  releases.delete(rec.id);
  if (release) await release();
  sweepLeftovers(rec.id, deps);
  return how;
}

/** Removes the .lock and .target files agent-browser leaves behind for a closed session. */
export function sweepLeftovers(id: string, deps: BrowserDeps): void {
  for (const ext of HOME_LEFTOVERS) rmSync(join(deps.abHome(), `${id}.${ext}`), { force: true });
}
