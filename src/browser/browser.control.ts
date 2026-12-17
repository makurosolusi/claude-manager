import { statSync } from "node:fs";
import { join } from "node:path";
import { sessionsDir } from "./browser.paths.ts";
import { readSession, updateSession, type StoredSession } from "./browser.registry.ts";
import type { Control } from "./browser.types.ts";

/** Verbs that only read the page; they run even while the owner has control. There is no `url` verb: it is `get url`. */
export const READ_ONLY_VERBS: readonly string[] = ["snapshot", "get", "screenshot", "wait", "is", "console", "errors"];
/** Exit code for a refused verb: EX_TEMPFAIL, "try again later". */
export const PAUSED_EXIT = 75;
/** How often `browser wait` looks at the session file. */
export const WAIT_POLL_MS = 500;
/** `browser wait` gives up after this long. */
export const WAIT_MAX_MS = 10 * 60_000;

/** The text of the exit-75 refusal. */
export const pausedMessage = (id: string) => `Owner has control of ${id}. Run \`claude-manager browser wait\`, then snapshot again.`;

/** True when the verb never changes the page. */
export const isReadOnly = (verb: string | undefined) => READ_ONLY_VERBS.includes(verb ?? "");

/** "3m12s", or "45s" under a minute. */
export function formatSpan(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${String(s % 60).padStart(2, "0")}s`;
}

/** The one line the first command after a hand-back prints. */
export const handBackNote = (ms: number, url: string) => `Owner used this browser for ${formatSpan(ms)}; page now ${url}. Re-snapshot.`;

/** A takeover waits this long for the agent's running verb to finish. */
export const TAKEOVER_WAIT_MS = 3_000;
/** A verb marked running this long is taken as dead, not waited for. */
export const ACTING_STALE_MS = 60_000;
const ACTING_POLL_MS = 50;

/**
 * Gives the session to the owner or back to the agent; null when it does not exist. Taking control waits up to 3 s for
 * a verb the agent is running, so the owner never starts under a click in flight; the agent's last action stays in
 * `lastAction` for the tile. Any change counts as activity (lastBeat), so a long takeover is not reaped on hand-back.
 * Writes only control fields, under the session lock. Setting the control it already has is a no-op.
 */
export async function setControl(id: string, control: Control, by: string, now = Date.now()): Promise<StoredSession | null> {
  const deadline = Date.now() + TAKEOVER_WAIT_MS;
  for (;;) {
    let busy = false;
    const rec = updateSession(id, (r) => {
      if (r.control === control) return;
      busy = control === "owner" && !!r.acting && Date.now() - r.acting < ACTING_STALE_MS && Date.now() < deadline;
      if (busy) return;
      r.control = control;
      r.controlBy = by;
      r.lastBeat = Math.max(r.lastBeat, now);
      if (control === "owner") {
        r.ownerSince = now;
        r.handBackMs = null;
      } else {
        r.handBackMs = r.ownerSince ? now - r.ownerSince : 0;
        r.ownerSince = null;
      }
    });
    if (!busy) return rec;
    await sleep(ACTING_POLL_MS);
  }
}

/** Takes the pending hand-back note's span, so exactly one command prints it; null when none is pending. */
export function claimHandBack(id: string): number | null {
  let ms: number | null = null;
  updateSession(id, (rec) => {
    if (rec.handBackMs == null) return;
    ms = rec.handBackMs;
    rec.handBackMs = null;
  });
  return ms;
}

export interface WaitOpts {
  pollMs?: number;
  maxMs?: number;
}

export interface WaitResult {
  /** Why it returned: the agent holds the browser again, the session is gone, or the time ran out. */
  reason: "agent" | "gone" | "timeout";
  waitedMs: number;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Blocks while the owner has control. Polls the session file's stat every 500 ms (fs.watch misses a rename over the
 * file) and reads it only when the stat changed. 10 minutes at most.
 */
export async function waitForAgent(id: string, o: WaitOpts = {}): Promise<WaitResult> {
  const pollMs = o.pollMs ?? WAIT_POLL_MS;
  const maxMs = o.maxMs ?? WAIT_MAX_MS;
  const file = join(sessionsDir(), `${id}.json`);
  const start = Date.now();
  const stamp = () => {
    const st = statSync(file, { throwIfNoEntry: false });
    return st ? `${st.mtimeMs}:${st.size}:${st.ino}` : null;
  };
  let seen: string | null | undefined;
  for (;;) {
    const now = stamp();
    if (now !== seen) {
      seen = now;
      const rec = readSession(id);
      if (!rec) return { reason: "gone", waitedMs: Date.now() - start };
      if (rec.control !== "owner") return { reason: "agent", waitedMs: Date.now() - start };
    }
    if (Date.now() - start >= maxMs) return { reason: "timeout", waitedMs: Date.now() - start };
    await sleep(pollMs);
  }
}
