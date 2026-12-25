import { maskText } from "../claude/secret.mask.ts";
import { CliError } from "../cli.error.ts";
import { cleanLine } from "../nodes/nodes.text.ts";
import { keyMatches } from "../telegram/telegram.dashkey.ts";
import { isArchived } from "./rules.state.ts";
import { appendEvent } from "./store.history.ts";
import { ID_RE } from "./store.paths.ts";
import type { Actor } from "./store.types.ts";
import { recordHistory } from "./toolbox.history.state.ts";
import { checkHistory, deviceId, Refused } from "./toolbox.host.checks.ts";
import type { ToolsVerbs } from "./toolbox.host.types.ts";
import { maskArgs } from "./toolbox.runs.ts";

// What only the owner decides about a tool. The proof is this boot's dashboard key, as for the owner's Telegram verbs:
// the dashboard server reads it from the file the host wrote, and the guard keeps agents away from that file. The host
// compares with the key it holds itself, as the file may still have the last boot's.

type OwnerArgs = ToolsVerbs["tools.owner"]["args"];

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

/** Archives or restores a tool; asking for what already is changes nothing. Synchronous, so nothing changes in between. */
export function archiveOrRestore({ action, id, by }: OwnerArgs): { ok: true } {
  if (action !== "archive" && action !== "restore") throw new Refused("the action must be archive or restore.");
  if (typeof id !== "string" || !ID_RE.test(id)) throw new Refused("that is not the name of a tool.");
  const events = checkHistory(id, { archivedToo: true });
  if (isArchived(events) === (action === "archive")) return { ok: true };
  const last = events.findLast((e) => e.event === "created");
  if (!last) throw new Refused(`tool ${id} has no version.`);
  const { version, project, sha256, reach } = last;
  const event = action === "archive" ? "archived" : "restored";
  try {
    recordHistory(id, (announce) => appendEvent({ id, version, event, by: ownerActor(by), project, why: "decided on the Tools page", sha256, reach }, announce));
  } catch (err) {
    throw new Refused(`tool ${id} could not be ${event}: ${maskArgs([(err as Error).message])}.`);
  }
  return { ok: true };
}
