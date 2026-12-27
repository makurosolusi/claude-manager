import { maskText } from "../claude/secret.mask.ts";
import { CliError } from "../cli.error.ts";
import { cleanLine } from "../nodes/nodes.text.ts";
import { keyMatches } from "../telegram/telegram.dashkey.ts";
import { shareAsk } from "./rules.share.ts";
import { answersTo, hasYes, isArchived, liveVersion, mayBeShared, saidNo } from "./rules.state.ts";
import { ID_RE } from "./store.paths.ts";
import { loadVersion } from "./store.read.ts";
import type { Actor, HistoryEvent } from "./store.types.ts";
import { checkHistory, deviceId, Refused } from "./toolbox.host.checks.ts";
import type { ToolOwnerArgs as OwnerArgs } from "./toolbox.host.types.ts";
import { maskArgs } from "./toolbox.runs.ts";
import { recordOn, shareReady } from "./toolbox.share.ts";

// What only the owner decides about a tool. The proof is this boot's dashboard key, as for the owner's Telegram verbs:
// the dashboard server reads it from the file the host wrote, and the guard keeps agents away from that file. The host
// compares with the key it holds itself, as the file may still have the last boot's.

const DASHBOARD_ONLY_STATUS = 403;
const NAME_MAX = 40;

/** Throws 403 unless the call carries `key`, the one this host made at its start; without one nobody passes. */
export function requireOwner(key: string | undefined, args: Partial<OwnerArgs> | undefined): void {
  if (!key || !keyMatches(key, args?.key)) {
    throw new CliError("only the owner decides that, on the Tools page", DASHBOARD_ONLY_STATUS, "invalid", "dashboard-only");
  }
}

/** The owner has no `agentId` or `session`, so he never counts as an independent reviewer. */
function ownerActor(by: unknown): Actor {
  const name = typeof by === "string" ? maskText(cleanLine(by, NAME_MAX)).text : "";
  return { agentType: "owner", managerId: "", device: deviceId(), ...(name ? { name } : {}) };
}

const ACTIONS = ["archive", "restore", "withdraw", "approve", "refuse", "unanswer"];

type Decision = Pick<HistoryEvent, "event" | "why" | "ok">;

function record(made: HistoryEvent, by: unknown, decision: Decision): void {
  try {
    recordOn(made, { ...decision, by: ownerActor(by) });
  } catch (err) {
    throw new Refused(`that could not be saved for tool ${made.id}: ${maskArgs([(err as Error).message])}.`);
  }
}

function putAwayOrBack(events: HistoryEvent[], { action, id, by }: OwnerArgs): void {
  if (isArchived(events) === (action === "archive")) return;
  const last = events.findLast((e) => e.event === "created");
  if (!last) throw new Refused(`tool ${id} has no version.`);
  record(last, by, { event: action === "archive" ? "archived" : "restored", why: "decided on the Tools page" });
}

/** A no to everything with a standing yes and to what is live through one, so no older version takes its place. */
function stopSharing(events: HistoryEvent[], by: unknown): void {
  const live = liveVersion(events, true);
  const shared = events.filter((e) => e.event === "created" && (e.version === live || hasYes(events, e.version)));
  // The newest last: cut short, no older version takes its place.
  for (const made of shared.sort((a, b) => a.version - b.version)) record(made, by, { event: "approved", ok: false, why: "the owner stopped sharing it" });
}

/** His yes or no counts only for exactly the content he was asked about, and so does undoing it. */
function answer(events: HistoryEvent[], { action, id, version, sha256, by }: Extract<OwnerArgs, { sha256: string }>): void {
  const made = events.find((e) => e.event === "created" && e.version === version);
  if (!made || made.sha256 !== sha256) throw new Refused(`that is not what is stored as tool ${id} now; look at it again on the Tools page.`);
  try {
    loadVersion(id, version); // the files are still the recorded ones
  } catch (err) {
    throw new Refused(`${maskArgs([(err as Error).message])}.`);
  }
  if (action === "unanswer") {
    if (answersTo(events, version).length) record(made, by, { event: "unanswered", why: "the owner undid his answer" });
    return;
  }
  const yes = action === "approve";
  if (yes ? hasYes(events, version) || mayBeShared(events, version, true) : saidNo(events, version)) return;
  // Taking back his own yes is not an answer to an ask, and leaves an older shared version shared.
  const takesBack = !yes && hasYes(events, version);
  if (!takesBack && shareAsk(events, true)?.version !== version) throw new Refused(`tool ${id} v${version} does not wait for your answer; look at it again on the Tools page.`);
  record(made, by, yes ? { event: "approved", ok: true, why: "the owner lets every project use it" } : { event: "approved", ok: false, why: "the owner keeps it in its own project" });
}

/** Does what the owner decided; asking for what already is changes nothing. Synchronous, so nothing changes in between. */
export function decide(args: OwnerArgs): { ok: true } {
  const { action, id, by } = args;
  if (!ACTIONS.includes(action)) throw new Refused(`the action must be one of ${ACTIONS.join(", ")}.`);
  if (typeof id !== "string" || !ID_RE.test(id)) throw new Refused("that is not the name of a tool.");
  const events = checkHistory(id, { archivedToo: action === "archive" || action === "restore" });
  if (args.action === "approve" || args.action === "refuse" || args.action === "unanswer") answer(events, args);
  else if (action === "withdraw") stopSharing(events, by);
  else putAwayOrBack(events, args);
  if (action !== "approve" && action !== "restore") return { ok: true };
  try {
    shareReady(id);
  } catch (err) {
    throw new Refused(`your decision about tool ${id} is saved, but sharing it did not work yet and is tried again at the next start: ${maskArgs([(err as Error).message])}.`);
  }
  return { ok: true };
}
