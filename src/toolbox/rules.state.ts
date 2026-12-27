import { goesBeyond } from "./rules.approval.ts";
import { NO_REACH, unionReach } from "./scan.reach.ts";
import { SHARING_OPEN } from "./sharing.gate.ts";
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

/** What the runner grants: the reach the version was written with. Confinement refuses everything else. */
export const declaredReach = (events: HistoryEvent[], version: number): ToolboxReach =>
  created(events, version)?.reach ?? NO_REACH;

/** For display: the declaration plus everything a scan or a reviewer recorded since. */
export function seenReach(events: HistoryEvent[], version: number): ToolboxReach {
  const all = eventsOf(events, version).map((e) => e.reach);
  const union = unionReach(...all);
  // Network with no host named means any host: a list from another record must not narrow it.
  return all.some((r) => r.network && r.hosts.length === 0) ? { ...union, hosts: [] } : union;
}

/** The code seems to want more than it declares, so a reviewer can send it back. */
export function seenMoreThanDeclared(events: HistoryEvent[], version: number): boolean {
  const declared = declaredReach(events, version);
  // Record by record: a union would lose "any host".
  return eventsOf(events, version).some((e) => goesBeyond(e.reach, declared));
}

/** The archiving that still stands, if any. */
function archiving(events: HistoryEvent[]): HistoryEvent | undefined {
  const last = events.findLast((e) => e.event === "archived" || e.event === "restored");
  return last?.event === "archived" ? last : undefined;
}

export const isArchived = (events: HistoryEvent[]): boolean => !!archiving(events);

/** Who the host is in a history: it archives what nobody uses. */
export const HOST_ACTOR = "host";

/** Put away by the host for lack of use, not by the owner. */
export const archivedByHost = (events: HistoryEvent[]): boolean => archiving(events)?.by.agentType === HOST_ACTOR;

export const testPassed = (events: HistoryEvent[], version: number) => passed(eventsOf(events, version), "tested");

/** Somebody other than its author sent this content back. That stands for good: no later verdict lifts it. */
export function isSentBack(events: HistoryEvent[], version: number): boolean {
  const author = created(events, version)?.by.agentId;
  return eventsOf(events, version).some((e) => e.event === "reviewed" && e.ok === false && (!author || e.by.agentId !== author));
}

/** A worker who did not write it passed it at some time, whatever came after. */
export function oncePassed(events: HistoryEvent[], version: number): boolean {
  const author = created(events, version)?.by;
  return !!author && eventsOf(events, version).some((e) => e.event === "reviewed" && e.ok !== false && !!e.by.agentId && !sameActor(e.by, author));
}

/** Tested, passed by a worker who did not write it, and sent back by nobody else. */
export const isReviewed = (events: HistoryEvent[], version: number): boolean =>
  testPassed(events, version) && !isSentBack(events, version) && oncePassed(events, version);

/** The owner's yeses and noes to this content; those before he undid his answer count as never given. */
export function answersTo(events: HistoryEvent[], version: number): HistoryEvent[] {
  const own = eventsOf(events, version);
  return own.slice(own.findLastIndex((e) => e.event === "unanswered") + 1).filter((e) => e.event === "approved");
}

/** His standing yeses to this content: those after his last no. */
function yeses(events: HistoryEvent[], version: number): HistoryEvent[] {
  const all = answersTo(events, version);
  return all.slice(all.findLastIndex((e) => e.ok === false) + 1);
}

/** He said yes to this very content and has not taken it back. */
export const hasYes = (events: HistoryEvent[], version: number): boolean => yeses(events, version).length > 0;

/** His last word on this content was no: nothing else may stand in for a yes until he says yes to it. */
export const saidNo = (events: HistoryEvent[], version: number) =>
  answersTo(events, version).at(-1)?.ok === false;

const saidYesUnconfined = (events: HistoryEvent[], version: number) => yeses(events, version).some((e) => e.unconfined);

/** A yes covers what the owner was shown (the approval's own reach), never what was recorded later. */
const covers = (yes: HistoryEvent[], reach: ToolboxReach) => yes.some((e) => !goesBeyond(reach, e.reach));

const isApproved = (events: HistoryEvent[], version: number, canConfine: boolean) =>
  canConfine ? covers(yeses(events, version), declaredReach(events, version)) : saidYesUnconfined(events, version);

/** Both made in the same project; one that is not known counts as another. */
const sameProject = (events: HistoryEvent[], a: number, b: number) =>
  !!created(events, a)?.project && created(events, a)?.project === created(events, b)?.project;

/**
 * Whether this version, however harmless, still waits for the owner's yes to be shared. A yes covers later versions of
 * the same project that reach no further, but only where the computer can confine: without it nothing is enforced, so
 * each content needs its own yes to run without limits.
 */
export function awaitsOwnerYes(events: HistoryEvent[], version: number, canConfine: boolean): boolean {
  if (saidNo(events, version)) return true;
  if (isApproved(events, version, canConfine)) return false;
  if (!canConfine) return true;
  const reach = declaredReach(events, version);
  return !events.some((e) => e.event === "approved" && e.version < version && sameProject(events, e.version, version) && covers(yeses(events, e.version), reach));
}

/** One that needs a secret never is, as the host cannot give it any. */
export const mayBeShared = (events: HistoryEvent[], version: number, canConfine: boolean): boolean =>
  isReviewed(events, version) && !declaredReach(events, version).secrets.length && !awaitsOwnerYes(events, version, canConfine);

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
  return isApproved(events, version, canConfine) ? "approved" : "reviewed";
}

/**
 * A version that is not live runs only in the project it was born in, also after the owner's no to sharing it, and only
 * confined unless he said yes to running it without limits. While sharing is closed that holds for the live one too.
 */
export function mayRun(events: HistoryEvent[], version: number, project: string, canConfine: boolean, sharing = SHARING_OPEN): boolean {
  if (isArchived(events)) return false;
  if (sharing && liveVersion(events, canConfine) === version) return true;
  return created(events, version)?.project === project && (canConfine || saidYesUnconfined(events, version));
}
