import { goesBeyond, needsOwnerYes } from "./rules.approval.ts";
import { unionReach } from "./scan.reach.ts";
import type { Actor, EventName, HistoryEvent, ToolboxReach } from "./store.types.ts";

// Pure: everything comes from the history and the arguments. Who may record which event is the hook's job.

export type VersionState = "draft" | "tested" | "reviewed" | "approved" | "shared" | "archived";

/** An unknown actor counts as the same one: independence has to be provable. */
export function sameActor(a: Actor, b: Actor): boolean {
  const key = (x: Actor) => x.agentId || x.session;
  return !key(a) || !key(b) || key(a) === key(b);
}

const created = (events: HistoryEvent[], version: number) => events.find((e) => e.event === "created" && e.version === version);

/** Events about exactly the content that was written as this version. */
function eventsOf(events: HistoryEvent[], version: number): HistoryEvent[] {
  const sha = created(events, version)?.sha256;
  return events.filter((e) => e.version === version && e.sha256 === sha);
}

const passed = (events: HistoryEvent[], name: EventName) => {
  const last = events.filter((e) => e.event === name).at(-1);
  return !!last && last.ok !== false;
};

/** The declaration plus every widening recorded since. */
export const versionReach = (events: HistoryEvent[], version: number): ToolboxReach =>
  unionReach(...eventsOf(events, version).map((e) => e.reach));

export function isArchived(events: HistoryEvent[]): boolean {
  return events.filter((e) => e.event === "archived" || e.event === "restored").at(-1)?.event === "archived";
}

/** Tested, and passed by someone who did not write it. */
function isReviewed(events: HistoryEvent[], version: number): boolean {
  const own = eventsOf(events, version);
  const author = created(events, version)?.by;
  if (!author || !passed(own, "tested")) return false;
  return passed(own.filter((e) => e.event !== "reviewed" || !sameActor(e.by, author)), "reviewed");
}

const isApproved = (events: HistoryEvent[], version: number) => passed(eventsOf(events, version), "approved");

/**
 * Whether this version still waits for the owner. A yes covers later versions that reach no further, but only where
 * the computer can confine: without it the reach is not enforced, so each content needs its own yes.
 */
export function awaitsOwnerYes(events: HistoryEvent[], version: number, canConfine: boolean): boolean {
  const reach = versionReach(events, version);
  if (!needsOwnerYes(reach, canConfine) || isApproved(events, version)) return false;
  if (!canConfine) return true;
  const approved = events.filter((e) => e.event === "approved").map((e) => e.version).filter((v) => isApproved(events, v));
  return !approved.some((v) => !goesBeyond(reach, versionReach(events, v)));
}

const mayBeShared = (events: HistoryEvent[], version: number, canConfine: boolean) =>
  isReviewed(events, version) && !awaitsOwnerYes(events, version, canConfine);

/** The version every project gets: the latest share or rollback that still qualifies. */
export function liveVersion(events: HistoryEvent[], canConfine: boolean): number | null {
  if (isArchived(events)) return null;
  const picks = events.filter((e) => (e.event === "shared" || e.event === "rolled-back") && e.sha256 === created(events, e.version)?.sha256);
  return picks.findLast((e) => mayBeShared(events, e.version, canConfine))?.version ?? null;
}

export function versionState(events: HistoryEvent[], version: number, canConfine: boolean): VersionState {
  if (isArchived(events)) return "archived";
  const own = eventsOf(events, version);
  if (!isReviewed(events, version)) return passed(own, "tested") ? "tested" : "draft";
  if (own.some((e) => e.event === "shared" || e.event === "rolled-back") && !awaitsOwnerYes(events, version, canConfine)) return "shared";
  return isApproved(events, version) ? "approved" : "reviewed";
}

/** A version that is not live runs only in the project it was born in. */
export function mayRun(events: HistoryEvent[], version: number, project: string, canConfine: boolean): boolean {
  if (isArchived(events)) return false;
  return liveVersion(events, canConfine) === version || created(events, version)?.project === project;
}
