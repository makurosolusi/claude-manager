import type { Database } from "bun:sqlite";
import { hostname as osHostname } from "node:os";
import { parseArgs } from "node:util";
import { CliError } from "../cli.error.ts";
import { callerOf } from "../control/control.caller.ts";
import { hostCall, HostDownError } from "../host/host.client.ts";
import { openNodesDb } from "../nodes/nodes.db.ts";
import { removeNode, type NodesCtx } from "../nodes/nodes.service.ts";
import { runSsh as realRunSsh, type RunSsh } from "../nodes/nodes.ssh.ts";
import { addRemote, canBind, remoteRows, remoteUrl as url, setTunnel, type CanBind } from "../nodes/remotes.service.ts";
import type { TunnelView } from "../nodes/nodes.view.types.ts";
import type { Command } from "./command.types.ts";
import { usageError } from "./command.usage.ts";
import { browse } from "./open.command.ts";
import type { BrowserProbe } from "./remotes.browser.ts";
import { EDIT_USAGE, runEdit } from "./remotes.edit.ts";
import { FORWARD_USAGE, runForward } from "./remotes.forward.ts";
import { runOpen } from "./remotes.open.ts";

const USAGE = `Usage: claude-manager remotes <subcommand>

  remotes add <name> [--ssh <addr>]   Add a remote: a new node needs --ssh; a node you already have gets a dashboard tunnel (owner only)
  remotes list [--json]                Every remote with its tunnel state
${EDIT_USAGE}
${FORWARD_USAGE}
  remotes rm <name>                    Remove the remote and its node (owner only)
  remotes open <name> [--print]        Open the remote's dashboard in your browser through its tunnel; --print shows both addresses (owner only)
  remotes tunnel up|down <name>        Turn a remote's dashboard tunnel on or off (owner only)

A remote is a node plus an ssh tunnel that claude-manager keeps from this computer's 127.0.0.1:<port> to the remote's dashboard.
Its address is http://<name>.localhost:<port>/; "open" uses http://127.0.0.1:<port>/ when the browser cannot resolve that (Safari on a Mac whose resolver lacks *.localhost).
The tunnel runs inside the host (claude-manager host start); with the host stopped, "list" shows the saved settings only.`;

/** Seams for tests: the nodes db, ssh, the host, the browser and output. */
export interface RemotesDeps {
  db?: Database; runSsh?: RunSsh; env?: NodeJS.ProcessEnv; now?: () => number; hostname?: () => string; platform?: string;
  out?: (line: string) => void; err?: (line: string) => void; browse?: (url: string) => void;
  /** Whether a laptop port can be bound now (tunnel port choice). */
  bindable?: CanBind;
  /** Asks the host to rescan tunnels (true) or null when the host is not running. */
  kick?: () => Promise<boolean>;
  /** Live tunnel states from the host; null when it is not running. */
  state?: () => Promise<TunnelView[] | null>;
  /** Name lookup and default browser for `open`. */ probe?: BrowserProbe;
}
interface Ctx extends NodesCtx { bindable: CanBind; env: NodeJS.ProcessEnv; out: (l: string) => void; err: (l: string) => void; open: (url: string) => void; kick: () => Promise<boolean>; state: () => Promise<TunnelView[] | null>; probe: BrowserProbe }

const usage = (verb: string, problem: string) => usageError(`remotes ${verb}`, problem, USAGE);
const ownerOnly = (c: Ctx, verb: string) => { if (callerOf(c.env).agent) throw new CliError(`remotes ${verb} is owner-only: run it yourself in a terminal`, 1, "conflict"); };

/** One host call that answers null while the host is down; any other failure keeps its cause. */
async function hostOrNull<T>(verb: "remotes.kick" | "remotes.state", pick: (r: unknown) => T): Promise<T | null> {
  try {
    return pick(await hostCall({ verb, args: {} }));
  } catch (err) {
    if (err instanceof HostDownError) return null;
    throw new CliError(`${verb}: ${(err as Error).message}`, 1, "server");
  }
}

const hostKick = async () => (await hostOrNull("remotes.kick", () => true)) === true;
const hostState = () => hostOrNull("remotes.state", (r) => (r as { remotes: TunnelView[] }).remotes);

/** Tells the owner when the tunnel will only start with the host. */
async function afterChange(c: Ctx): Promise<void> {
  if (!(await c.kick())) c.err("note: the host is not running, so the tunnel starts when it does: claude-manager host start");
}

async function add(c: Ctx, args: string[]): Promise<number> {
  ownerOnly(c, "add");
  const { values, positionals } = parseArgs({ args, options: { ssh: { type: "string" } }, allowPositionals: true, strict: true });
  if (positionals.length !== 1) throw usage("add", "expects <name> [--ssh <addr>]");
  const done = await addRemote(c, positionals[0]!, values.ssh, { bindable: c.bindable });
  if (done.warning) c.err(`warning: ${done.warning}`);
  if (!done.remote) return 1;
  c.out(`remote ${done.remote.name} added: ${url(done.remote)} -> ${done.remote.alias} dashboard port ${done.remote.remotePort}. Open it with: claude-manager remotes open ${done.remote.name}`);
  await afterChange(c);
  return 0;
}

async function list(c: Ctx, args: string[]): Promise<number> {
  const { values } = parseArgs({ args, options: { json: { type: "boolean" } }, strict: true });
  const live = await c.state();
  const rows = remoteRows(c.db).map((r) => {
    const t = live?.find((v) => v.name === r.name);
    return { name: r.name, alias: r.alias, localPort: r.localPort, remotePort: r.remotePort, tunnelOn: r.tunnelOn, url: url(r), state: t?.state ?? (live ? "stopped" : null), reason: t?.reason ?? null, latencyMs: t?.latencyMs ?? null };
  });
  if (values.json) c.out(JSON.stringify({ hostRunning: live !== null, remotes: rows }));
  else if (!rows.length) c.out("No remotes. Add one: claude-manager remotes add <name> --ssh <addr>");
  else for (const r of rows) c.out(`${r.name}  ${r.alias}  ${r.url}  tunnel ${r.tunnelOn ? "on" : "off"}  ${r.state ?? "host stopped"}${r.latencyMs === null ? "" : `  ${r.latencyMs} ms`}${r.reason ? `  [${r.reason}]` : ""}`);
  return 0;
}

async function rm(c: Ctx, args: string[]): Promise<number> {
  ownerOnly(c, "rm");
  if (args.length !== 1) throw usage("rm", "expects <name>");
  const done = await removeNode(c, args[0]!);
  if (done.warning) c.err(`warning: ${done.warning}`);
  await c.kick();
  c.out(`remote ${done.removed} removed`);
  return 0;
}

async function tunnel(c: Ctx, args: string[]): Promise<number> {
  ownerOnly(c, "tunnel");
  const [dir, name, ...extra] = args;
  if ((dir !== "up" && dir !== "down") || !name || extra.length) throw usage("tunnel", "expects up|down <name>");
  const r = await setTunnel(c, name, dir === "up", { bindable: c.bindable });
  c.out(`tunnel of ${r.name} ${r.tunnelOn ? `on: ${url(r)}` : "off"}`);
  await afterChange(c);
  return 0;
}

/** Runs one `remotes` verb; returns the exit code. */
export async function runRemotes(args: string[], deps: RemotesDeps = {}): Promise<number> {
  const [verb, ...rest] = args;
  const out = deps.out ?? ((l: string) => console.log(l));
  if (!verb || verb === "help" || verb === "--help") return out(USAGE), 0;
  if ((deps.platform ?? process.platform) === "win32") throw new CliError("remotes: not supported on Windows yet");
  const c: Ctx = {
    db: deps.db ?? openNodesDb(), ssh: deps.runSsh ?? ((a, r, o) => realRunSsh(a, r, o)), env: deps.env ?? process.env, now: deps.now ?? Date.now,
    host: (deps.hostname ?? osHostname)(), bindable: deps.bindable ?? canBind, out, err: deps.err ?? ((l) => console.error(l)), open: deps.browse ?? browse, kick: deps.kick ?? hostKick, state: deps.state ?? hostState, probe: deps.probe ?? {},
  };
  try {
    switch (verb) {
      case "add": return await add(c, rest);
      case "list": return await list(c, rest);
      case "edit": return await runEdit(c, rest, { ownerOnly: () => ownerOnly(c, "edit"), usage: (p) => usage("edit", p), afterChange: () => afterChange(c) });
      case "forward": return await runForward(c, rest, { ownerOnly: () => ownerOnly(c, "forward"), usage: (p) => usage("forward", p), afterChange: () => afterChange(c) });
      case "rm": return await rm(c, rest);
      case "open": return await runOpen(c, rest, { ownerOnly: () => ownerOnly(c, "open"), usage: (p) => usage("open", p), tunnelUp: async (name) => { const r = await setTunnel(c, name, true, { bindable: c.bindable }); await afterChange(c); return r; } });
      case "tunnel": return await tunnel(c, rest);
      default: throw new CliError(`unknown remotes subcommand "${verb}"\n${USAGE}`, 2);
    }
  } finally {
    if (!deps.db) c.db.close();
  }
}

export const remotesCommand: Command = {
  name: "remotes",
  summary: "Open the dashboard of another machine through a tunnel claude-manager keeps up",
  usage: USAGE,
  run: (args) => runRemotes(args),
};
