import { parseArgs } from "node:util";
import { hostCall, HostDownError } from "../host/host.client.ts";
import type { NodesCtx } from "../nodes/nodes.service.ts";
import type { ForwardView } from "../nodes/nodes.view.types.ts";
import { addForward, forwardRows, parseForward, removeForward, type PortFree } from "../nodes/remotes.forwards.ts";

// `claude-manager remotes forward add|list|rm`: custom port forwards (laptop 127.0.0.1:<local> to <host>:<remote> on the remote). Owner only;
// the rules live in remotes.forwards.ts, shared with /api/remotes/:name/forwards.

/** The usage lines of `remotes forward`, part of the `remotes` usage. */
export const FORWARD_USAGE = `  remotes forward add <remote> <local>:<remote-port> [--host <h>] [--label <text>]   Forward a laptop port to a port on the remote (owner only)
  remotes forward list <remote> [--json]                                             The remote's forwards with their state
  remotes forward rm <remote> <local>                                                Stop and remove a forward (owner only)`;

/** What `remotes forward` needs from the `remotes` command. */
export interface ForwardCtx extends NodesCtx { out: (line: string) => void; err: (line: string) => void }
/** The `remotes` command's owner check, usage error and after-change note; `portFree` and `live` are test seams. */
export interface ForwardHooks { ownerOnly(): void; usage(problem: string): Error; afterChange(): Promise<void>; portFree?: PortFree; live?: () => Promise<ForwardView[] | null> }

/** The host's live forwards; null when it is stopped or runs code from before forwards. */
async function hostForwards(): Promise<ForwardView[] | null> {
  try {
    return ((await hostCall({ verb: "remotes.state", args: {} })) as { forwards?: ForwardView[] }).forwards ?? null;
  } catch (err) {
    if (err instanceof HostDownError) return null;
    throw err;
  }
}

async function add(c: ForwardCtx, args: string[], h: ForwardHooks): Promise<number> {
  const { values: v, positionals } = parseArgs({ args, options: { host: { type: "string" }, label: { type: "string" } }, allowPositionals: true, strict: true });
  if (positionals.length !== 2) throw h.usage("forward add expects <remote> <local>:<remote-port> [--host <h>] [--label <text>]");
  const [node, spec] = positionals as [string, string];
  const { localPort, remotePort } = parseForward(spec);
  const f = await addForward(c.db, node, { localPort, remotePort, remoteHost: v.host, label: v.label }, { portFree: h.portFree });
  c.out(`forward added: 127.0.0.1:${f.localPort} -> ${f.alias} ${f.remoteHost}:${f.remotePort}${f.label ? ` (${f.label})` : ""}`);
  await h.afterChange();
  return 0;
}

async function list(c: ForwardCtx, args: string[], h: ForwardHooks): Promise<number> {
  const { values, positionals } = parseArgs({ args, options: { json: { type: "boolean" } }, allowPositionals: true, strict: true });
  if (positionals.length !== 1) throw h.usage("forward list expects <remote> [--json]");
  const live = await (h.live ?? hostForwards)();
  const rows = forwardRows(c.db, positionals[0]).map((f) => {
    const l = live?.find((x) => x.node === f.node && x.localPort === f.localPort);
    return { localPort: f.localPort, remoteHost: f.remoteHost, remotePort: f.remotePort, label: f.label, state: l?.state ?? (live ? "stopped" : null), reason: l?.reason ?? null, listening: l?.listening ?? null };
  });
  if (values.json) c.out(JSON.stringify({ hostRunning: live !== null, forwards: rows }));
  else if (!rows.length) c.out(`No forwards on ${positionals[0]}. Add one: claude-manager remotes forward add ${positionals[0]} 3000:3000`);
  else for (const r of rows) c.out(`${r.localPort} -> ${r.remoteHost}:${r.remotePort}${r.label ? `  ${r.label}` : ""}  ${r.state ?? "host stopped"}${r.listening === false ? "  nothing listening there" : ""}${r.reason ? `  [${r.reason}]` : ""}`);
  return 0;
}

async function rm(c: ForwardCtx, args: string[], h: ForwardHooks): Promise<number> {
  if (args.length !== 2 || !/^\d{1,5}$/.test(args[1]!)) throw h.usage("forward rm expects <remote> <local-port>");
  removeForward(c.db, args[0]!, Number(args[1]));
  c.out(`forward ${args[1]} of ${args[0]} removed`);
  await h.afterChange();
  return 0;
}

/** Runs `remotes forward add|list|rm`; returns the exit code. */
export async function runForward(c: ForwardCtx, args: string[], h: ForwardHooks): Promise<number> {
  const [verb, ...rest] = args;
  if (verb === "list") return list(c, rest, h);
  if (verb !== "add" && verb !== "rm") throw h.usage("forward expects add|list|rm");
  h.ownerOnly();
  return verb === "add" ? add(c, rest, h) : rm(c, rest, h);
}
