import { parseArgs } from "node:util";
import { hostCall, HostDownError } from "../host/host.client.ts";
import type { NodesCtx } from "../nodes/nodes.service.ts";
import type { ForwardStats, ForwardView } from "../nodes/nodes.view.types.ts";
import { CliError } from "../cli.error.ts";
import { addForward, assertPort, editForward, forwardRows, parseForward, removeForward, type PortFree } from "../nodes/remotes.forwards.ts";

// `claude-manager remotes forward add|list|rm`: custom port forwards (laptop 127.0.0.1:<local> to <host>:<remote> on the remote). Owner only;
// the rules live in remotes.forwards.ts, shared with /api/remotes/:name/forwards.

/** The usage lines of `remotes forward`, part of the `remotes` usage. */
export const FORWARD_USAGE = `  remotes forward add <remote> <local>:<remote-port> [--host <h>] [--label <text>]   Forward a laptop port to a port on the remote (owner only)
  remotes forward list <remote> [--json]                                             The remote's forwards with their state and traffic
  remotes forward edit <remote> <local> [--local N] [--remote N] [--host <h>] [--label <text>]   Change a forward; --label "" clears the label (owner only)
  remotes forward pause|resume <remote> <local>                                      Stop or restart a forward, keeping it stored (owner only)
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
    return { localPort: f.localPort, remoteHost: f.remoteHost, remotePort: f.remotePort, label: f.label, paused: f.paused, state: l?.state ?? (live ? "stopped" : null), reason: l?.reason ?? null, listening: l?.listening ?? null, stats: l?.stats ?? null };
  });
  if (values.json) c.out(JSON.stringify({ hostRunning: live !== null, forwards: rows }));
  else if (!rows.length) c.out(`No forwards on ${positionals[0]}. Add one: claude-manager remotes forward add ${positionals[0]} 3000:3000`);
  else for (const r of rows) c.out(`${r.localPort} -> ${r.remoteHost}:${r.remotePort}${r.label ? `  ${r.label}` : ""}  ${r.paused ? "paused" : (r.state ?? "host stopped")}${r.listening === false ? "  nothing listening there" : ""}${r.reason ? `  [${r.reason}]` : ""}${r.stats ? `  ${statsLine(r.stats)}` : ""}`);
  return 0;
}

/** One line of a forward's traffic: connections, open now, bytes both ways, errors. */
function statsLine(s: ForwardStats): string {
  const errors = s.errors + s.refused;
  return `${s.connections} conns, ${s.active} open, in ${s.bytesIn} B, out ${s.bytesOut} B${errors ? `, ${errors} errors` : ""}`;
}

const WHOLE_PORT = /^\d{1,5}$/;
const parsePort = (t: string): number => {
  if (!WHOLE_PORT.test(t)) throw new CliError(`invalid port ${JSON.stringify(t)}: expected 1-65535`);
  return assertPort(Number(t));
};

/** `forward edit <remote> <local> [--local N] [--remote N] [--host h] [--label t]`; `--label ""` clears the label. */
async function edit(c: ForwardCtx, args: string[], h: ForwardHooks): Promise<number> {
  const { values: v, positionals } = parseArgs({ args, options: { local: { type: "string" }, remote: { type: "string" }, host: { type: "string" }, label: { type: "string" } }, allowPositionals: true, strict: true });
  if (positionals.length !== 2 || !WHOLE_PORT.test(positionals[1]!)) throw h.usage("forward edit expects <remote> <local-port> [--local N] [--remote N] [--host <h>] [--label <text>]");
  const port = (t: string | undefined): number | undefined => (t === undefined ? undefined : parsePort(t));
  const f = await editForward(c.db, positionals[0]!, Number(positionals[1]), { localPort: port(v.local), remotePort: port(v.remote), remoteHost: v.host, label: v.label === "" ? null : v.label }, { portFree: h.portFree });
  c.out(`forward changed: 127.0.0.1:${f.localPort} -> ${f.alias} ${f.remoteHost}:${f.remotePort}${f.label ? ` (${f.label})` : ""}${f.paused ? " [paused]" : ""}`);
  await h.afterChange();
  return 0;
}

/** `forward pause|resume <remote> <local>`: a paused forward keeps its row but listens on nothing. */
async function pause(c: ForwardCtx, args: string[], h: ForwardHooks, paused: boolean): Promise<number> {
  const verb = paused ? "pause" : "resume";
  if (args.length !== 2 || !WHOLE_PORT.test(args[1]!)) throw h.usage(`forward ${verb} expects <remote> <local-port>`);
  await editForward(c.db, args[0]!, Number(args[1]), { paused });
  c.out(`forward ${args[1]} of ${args[0]} ${paused ? "paused" : "resumed"}`);
  await h.afterChange();
  return 0;
}

async function rm(c: ForwardCtx, args: string[], h: ForwardHooks): Promise<number> {
  if (args.length !== 2 || !/^\d{1,5}$/.test(args[1]!)) throw h.usage("forward rm expects <remote> <local-port>");
  removeForward(c.db, args[0]!, Number(args[1]));
  c.out(`forward ${args[1]} of ${args[0]} removed`);
  await h.afterChange();
  return 0;
}

/** Runs `remotes forward add|list|edit|pause|resume|rm`; returns the exit code. */
export async function runForward(c: ForwardCtx, args: string[], h: ForwardHooks): Promise<number> {
  const [verb, ...rest] = args;
  if (verb === "list") return list(c, rest, h);
  if (verb !== "add" && verb !== "rm" && verb !== "edit" && verb !== "pause" && verb !== "resume") throw h.usage("forward expects add|list|edit|pause|resume|rm");
  h.ownerOnly();
  if (verb === "add") return add(c, rest, h);
  if (verb === "edit") return edit(c, rest, h);
  if (verb === "rm") return rm(c, rest, h);
  return pause(c, rest, h, verb === "pause");
}
