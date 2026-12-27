import { readyToShare } from "./rules.share.ts";
import { HOST_ACTOR } from "./rules.state.ts";
import { appendEvent } from "./store.history.ts";
import { listTools } from "./store.paths.ts";
import type { HistoryEvent } from "./store.types.ts";
import { recordHistory } from "./toolbox.history.state.ts";
import { checkHistory, deviceId, Refused } from "./toolbox.host.checks.ts";

// The host records that a version is shared, once the owner's yes covers it. It is looked at after his yes, after a
// passed review and at the host's start, so a yes that a crash cut off from its sharing is not lost.

/** Adds one event about the version that `made` created, with the reach it was made with. */
export function recordOn(made: HistoryEvent, more: Pick<HistoryEvent, "event" | "by" | "why" | "ok">): void {
  const { id, version, project, sha256, reach } = made;
  recordHistory(id, (announce) => appendEvent({ id, version, project, sha256, reach, ...more }, announce));
}

/** Shares the tool's newest version that a yes covers, if it is not shared yet. */
export function shareReady(id: string): void {
  const events = checkHistory(id, { archivedToo: true });
  const version = readyToShare(events, true); // the runner itself refuses a computer that cannot confine
  const made = events.find((e) => e.event === "created" && e.version === version);
  if (made) recordOn(made, { event: "shared", by: { agentType: HOST_ACTOR, managerId: "", device: deviceId() }, why: "the owner said yes, and it reaches no further" });
}

export function tryShare(id: string, log: (line: string) => void): void {
  try {
    shareReady(id);
  } catch (err) {
    // A history the host does not trust is the owner's to look at.
    if (!(err instanceof Refused)) log(`toolbox: tool ${id}: not shared, tried again at the next start: ${(err as Error).message}`);
  }
}

export function shareAll(log: (line: string) => void): void {
  let ids: string[] = [];
  try {
    ids = listTools();
  } catch (err) {
    log(`toolbox: tools ready to be shared not looked for: ${(err as Error).message}`);
  }
  for (const id of ids) tryShare(id, log);
}
