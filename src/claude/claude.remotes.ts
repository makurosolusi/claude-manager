import { CLAUDE_UPDATE_CALL_MS } from "../host/host.client.ts";
import type { NodeClaudeAnswer } from "../nodes/nodes.claude.command.ts";
import { allNodes, parseRemoteJson, sshFail, type NodesCtx } from "../nodes/nodes.service.ts";
import { cleanLine } from "../nodes/nodes.text.ts";

// "Update Claude Code on remotes" (Settings › Claude, owner only): `nodes claude-update` on each registered remote over
// the existing ssh channel, in parallel, the way feedback's Apply to all remotes works. Results are per remote.

/** One ssh call: the node's own `claude.update` budget plus the ssh connect (ConnectTimeout=10). Under Bun's 255 s idle cut. */
export const REMOTE_UPDATE_TIMEOUT_MS = CLAUDE_UPDATE_CALL_MS + 10_000;
const ERR_MAX = 300;

export interface RemoteClaudeResult { node: string; ok: boolean; before?: string | null; after?: string | null; message: string }

async function updateOne(c: Pick<NodesCtx, "ssh">, node: string, alias: string): Promise<RemoteClaudeResult> {
  try {
    const r = await c.ssh(alias, ["nodes", "claude-update"], { timeoutMs: REMOTE_UPDATE_TIMEOUT_MS });
    if (r.code !== 0) {
      const why = /unknown nodes subcommand/.test(r.stderr) ? `the claude-manager release on ${alias} is too old for this; update claude-manager there first` : sshFail(`nodes claude-update on ${alias}`, r).message;
      return { node, ok: false, message: cleanLine(why, ERR_MAX) };
    }
    const a = parseRemoteJson<NodeClaudeAnswer>(r.stdout, `nodes claude-update on ${alias}`);
    return { node, ok: a.ok === true, before: a.before ?? null, after: a.after ?? null, message: cleanLine(String(a.message ?? ""), ERR_MAX) };
  } catch (err) {
    return { node, ok: false, message: cleanLine((err as Error).message, ERR_MAX) };
  }
}

/** Updates Claude Code on every registered remote, or only on `only` (a node name). */
export async function updateRemotesClaude(c: Pick<NodesCtx, "db" | "ssh">, only?: string): Promise<RemoteClaudeResult[]> {
  const nodes = allNodes(c.db).filter((n) => only === undefined || n.name === only);
  return Promise.all(nodes.map((n) => updateOne(c, n.name, n.alias)));
}
