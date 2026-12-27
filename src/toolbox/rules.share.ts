import { goesBeyond } from "./rules.approval.ts";
import { answersTo, awaitsOwnerYes, hasYes, isArchived, isReviewed, mayBeShared, saidNo } from "./rules.state.ts";
import type { HistoryEvent, ToolboxReach } from "./store.types.ts";

// Pure, like rules.state.ts: what the owner is asked about sharing a tool, and what follows from his answers.

/** `answered`: he said no to this, or to something that reaches no further, so he is not asked again. */
export interface ShareAsk { version: number; sha256: string; reach: ToolboxReach; answered: boolean }

const madeVersions = (events: HistoryEvent[]) => events.filter((e) => e.event === "created").sort((a, b) => a.version - b.version);

/**
 * Whether an earlier no, to any project's version, still speaks for `reach`: it was about no more than that, he did not
 * undo it, and no later yes covers what it was about.
 */
const refusedBefore = (events: HistoryEvent[], reach: ToolboxReach): boolean =>
  events.some((no, i) => no.ok === false && answersTo(events, no.version).includes(no) && !goesBeyond(no.reach, reach)
    && !events.slice(i + 1).some((yes) => yes.event === "approved" && yes.ok !== false && hasYes(events, yes.version) && !goesBeyond(no.reach, yes.reach)));

/**
 * The newest reviewed version, unless a yes covers it; null when there is nothing to decide. One that needs a secret is
 * passed over, since the host runs it nowhere, and a computer that cannot confine shares nothing.
 */
export function shareAsk(events: HistoryEvent[], canConfine: boolean): ShareAsk | null {
  if (!canConfine || isArchived(events)) return null;
  const newest = madeVersions(events).findLast((e) => !e.reach.secrets.length && isReviewed(events, e.version));
  if (!newest || !awaitsOwnerYes(events, newest.version, canConfine)) return null;
  const { version, sha256, reach } = newest;
  return { version, sha256, reach, answered: saidNo(events, version) || refusedBefore(events, reach) };
}

/** The newest version that may be shared, if nothing has recorded yet that it is. */
export function readyToShare(events: HistoryEvent[], canConfine: boolean): number | null {
  if (isArchived(events)) return null;
  const newest = madeVersions(events).findLast((e) => mayBeShared(events, e.version, canConfine));
  if (!newest || events.some((e) => e.event === "shared" && e.version === newest.version && e.sha256 === newest.sha256)) return null;
  return newest.version;
}
