import { CliError } from "../cli.error.ts";
import { DEFAULT_CLAUDE_BIN } from "../claude/claude.bin.ts";
import { callerOf } from "../control/control.caller.ts";
import { updateClaude, versionOf, versionOrNull, type ClaudeUpdateResult } from "../host/claude.update.ts";
import { HostDownError, hostCall } from "../host/host.client.ts";

// `nodes claude-update` on a node: the laptop's "Update Claude Code on remotes" runs it over ssh. The node's own host runs
// the update (it picks the updater for how claude was installed and re-reads the version, so the node's banner clears);
// with no host running, the update runs here. Owner-only: an agent here is refused. Prints one JSON line.

export const CLAUDE_UPDATE_USAGE = "  nodes claude-update                                               (owner only; updates Claude Code on this node)";

/** What the laptop reads back: no binary path leaves the node. */
export type NodeClaudeAnswer = Pick<ClaudeUpdateResult, "ok" | "before" | "after" | "message">;

/** Seams tests replace: the update itself and the output. */
export interface NodeClaudeDeps { update: () => Promise<ClaudeUpdateResult>; print: (line: string) => void }

async function updateHere(): Promise<ClaudeUpdateResult> {
  try {
    return await hostCall<ClaudeUpdateResult>({ verb: "claude.update", args: {} });
  } catch (err) {
    if (!(err instanceof HostDownError)) throw err;
    const before = await versionOrNull(versionOf([DEFAULT_CLAUDE_BIN]), "nodes claude-update: reading the version before the update");
    return updateClaude({ claudeBin: [DEFAULT_CLAUDE_BIN], before });
  }
}
const DEFAULTS: NodeClaudeDeps = { update: updateHere, print: (l) => console.log(l) };

/** Updates Claude Code on this node and prints {ok, before, after, message}. */
export async function runNodeClaudeUpdate(positionals: string[], deps: NodeClaudeDeps = DEFAULTS): Promise<number> {
  if (callerOf().agent) throw new CliError("nodes claude-update is owner-only: the owner starts it from the laptop's Settings › Claude", 1, "conflict");
  if (positionals.length) throw new CliError("nodes claude-update takes no arguments");
  const r = await deps.update();
  deps.print(JSON.stringify({ ok: r.ok, before: r.before, after: r.after, message: r.message } satisfies NodeClaudeAnswer));
  return 0;
}
