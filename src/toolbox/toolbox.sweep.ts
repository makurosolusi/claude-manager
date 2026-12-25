import { HOST_ACTOR, isArchived, isReviewed } from "./rules.state.ts";
import { appendEvent } from "./store.history.ts";
import { listTools } from "./store.paths.ts";
import { recordHistory } from "./toolbox.history.state.ts";
import { checkHistory, deviceId, Refused } from "./toolbox.host.checks.ts";
import { readUses } from "./toolbox.runs.ts";

// The host puts away tools nobody uses; the owner can restore them on the Tools page. Whatever is not known for sure
// keeps a tool in place.

const DAY_MS = 24 * 3600_000;
const DRAFT_DAYS = 30;
const REVIEWED_DAYS = 90;
/** The first look is a little after the start, so it never slows one down. */
const SWEEP_MS = { first: 60_000, every: DAY_MS };

export interface SweepDeps {
  log: (line: string) => void;
  /** Whether the tool is running or being tested now. */
  busy: (id: string) => boolean;
  now?: number;
}

/** Archives the tool if it is known to be unused for its whole time. Synchronous, so nothing changes in between. */
function putAway(id: string, { since, last }: ReturnType<typeof readUses>, now: number): boolean {
  const events = checkHistory(id, { archivedToo: true });
  const newest = events.findLast((e) => e.event === "created");
  if (!newest || isArchived(events)) return false;
  const days = events.some((e) => e.event === "created" && isReviewed(events, e.version)) ? REVIEWED_DAYS : DRAFT_DAYS;
  const start = now - days * DAY_MS;
  const used = Math.max(last.get(id) ?? 0, ...events.map((e) => Date.parse(e.at)));
  // A use in the future lies after `start` too; an unreadable date makes `used` NaN and the test false.
  if (!(since <= start && used <= start)) return false;
  const { version, project, sha256, reach } = newest;
  const by = { agentType: HOST_ACTOR, managerId: "", device: deviceId() };
  recordHistory(id, (announce) => appendEvent({ id, version, event: "archived", by, project, why: `not used for ${days} days`, sha256, reach, at: new Date(now).toISOString() }, announce));
  return true;
}

/** Looks at every tool once; returns how many were put away. */
export function sweepUnused({ log, busy, now = Date.now() }: SweepDeps): number {
  let count = 0;
  try {
    const uses = readUses();
    for (const id of listTools()) {
      try {
        if (!busy(id) && putAway(id, uses, now)) count++;
      } catch (err) {
        // A history the host does not trust is the owner's to look at.
        if (!(err instanceof Refused)) log(`toolbox: tool ${id}: not checked for lack of use: ${(err as Error).message}`);
      }
    }
  } catch (err) {
    log(`toolbox: unused tools not looked for: ${(err as Error).message}`);
  }
  return count;
}

/** Runs `sweep` a little after the start and then daily, without keeping the process alive; returns how to stop it. */
export function sweepDaily(sweep: () => void, { first, every } = SWEEP_MS): () => void {
  let timer = setTimeout(function next() {
    timer = setTimeout(next, every);
    timer.unref();
    sweep();
  }, first);
  timer.unref();
  return () => clearTimeout(timer);
}
