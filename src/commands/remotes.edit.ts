import { parseArgs } from "node:util";
import type { NodesCtx } from "../nodes/nodes.service.ts";
import { editRemote, remoteUrl, type CanBind } from "../nodes/remotes.service.ts";

// `claude-manager remotes edit`: rename a remote, change its ssh address or its laptop tunnel port. Owner only; the
// rules live in editRemote (remotes.service.ts), shared with PATCH /api/remotes/:name.

/** The usage line of `remotes edit`, part of the `remotes` usage. */
export const EDIT_USAGE = "  remotes edit <name> [--name <name>] [--ssh <addr>] [--port <port>]   Rename a remote, change its ssh address or its laptop port (owner only)";

/** What `remotes edit` needs from the `remotes` command. */
export interface EditCtx extends NodesCtx { bindable: CanBind; out: (line: string) => void; err: (line: string) => void }
/** The `remotes` command's owner check, usage error and after-change note. */
export interface EditHooks { ownerOnly(): void; usage(problem: string): Error; afterChange(): Promise<void> }

/** Runs `remotes edit <name> [--name] [--ssh] [--port]`; returns the exit code. */
export async function runEdit(c: EditCtx, args: string[], h: EditHooks): Promise<number> {
  h.ownerOnly();
  const { values: v, positionals } = parseArgs({ args, options: { name: { type: "string" }, ssh: { type: "string" }, port: { type: "string" } }, allowPositionals: true, strict: true });
  if (positionals.length !== 1) throw h.usage("expects <name> [--name <name>] [--ssh <addr>] [--port <port>]");
  const port = v.port === undefined ? undefined : /^\d+$/.test(v.port) ? Number(v.port) : NaN;
  if (Number.isNaN(port)) throw h.usage(`--port must be a port number, not ${JSON.stringify(v.port)}`);
  const done = await editRemote(c, positionals[0]!, { newName: v.name, alias: v.ssh, localPort: port }, { bindable: c.bindable });
  if (done.warning) c.err(`warning: ${done.warning}`);
  c.out(`remote ${done.name}: ssh ${done.alias}${done.remote ? `, ${remoteUrl(done.remote)}` : ""}`);
  await h.afterChange();
  return 0;
}
