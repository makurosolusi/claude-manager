import { existsSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { CliError } from "../cli.error.ts";
import type { HostHandler, HostHandlers } from "../host/host.socket.ts";
import { nodesDir, openNodesDb } from "../nodes/nodes.db.ts";
import { allNodes, parseRemoteJson, sshFail } from "../nodes/nodes.service.ts";
import { runSsh, type RunSsh, type SshResult } from "../nodes/nodes.ssh.ts";
import { cleanLine } from "../nodes/nodes.text.ts";
import { requireDashboardKey } from "./telegram.dashkey.ts";
import type { TelegramServices } from "./telegram.host.ts";
import type { NodeTgLink } from "./telegram.types.ts";
import type { NodeLinkResult, TelegramNodeVerbs } from "./telegram.verbs.types.ts";

// Settings › Telegram › Remotes: gives each registered remote the laptop's bot, send-only, so a node can reach the owner
// while the laptop is offline (nodes.telegram.ts on the node). The link (token included) goes over the existing ssh channel
// on stdin only, never in argv, a log or an answer; every reason shown is cleaned of the token. Dashboard-only (H3).

/** One ssh call: the node checks the token with getMe (10 s) and writes its vault. */
export const NODE_LINK_TIMEOUT_MS = 30_000;
/** Longest reason shown per remote. */
const REASON_MAX = 300;
const CONFLICT = 409;

type Row = NodeLinkResult["results"][number];
type Links = Record<string, { at: number; fp: string }>;

/** What the link verbs use of the running channel. */
export interface NodeLinkContext {
  svc: TelegramServices;
  dashKey: string;
  now: () => number;
  log: (line: string) => void;
  /** test-only: the ssh runner (fake ssh). */
  ssh?: RunSsh;
  /** test-only: the registered remotes, instead of nodes.db. */
  nodes?: () => { name: string; alias: string }[];
  /** test-only: this laptop's name, as the node shows it. */
  laptop?: string;
}

/** The registered remotes; none when nodes.db does not exist (it is never created here). */
function registered(): { name: string; alias: string }[] {
  const path = join(nodesDir(), "nodes.db");
  if (!existsSync(path)) return [];
  const db = openNodesDb(path);
  try {
    return allNodes(db).map((n) => ({ name: n.name, alias: n.alias }));
  } finally {
    db.close();
  }
}

/** The stored `nodeLinks`; unreadable state is logged and read as none. */
function readLinks(c: NodeLinkContext): Links {
  const raw = c.svc.store.get("nodeLinks");
  if (!raw) return {};
  try {
    const v: unknown = JSON.parse(raw);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Links) : {};
  } catch (err) {
    c.log(`telegram: the remote link list is unreadable, starting a new one: ${(err as Error).message}`);
    return {};
  }
}

/** The reason a remote call failed, as the owner reads it, with `secret` cut out of anything the remote said. */
function failure(verb: string, alias: string, r: SshResult, secret: string | null): string {
  const text = /unknown nodes subcommand/.test(r.stderr) ? `the claude-manager release on ${alias} is too old for this; update claude-manager there` : sshFail(`nodes ${verb} on ${alias}`, r).message;
  return cleanLine(secret ? text.replaceAll(secret, "[token]") : text, REASON_MAX);
}

/** The remotes named in `nodes` (all when absent); an unknown name is answered, not skipped. */
function pick(all: { name: string; alias: string }[], nodes: unknown): { found: { name: string; alias: string }[]; unknown: Row[] } {
  if (nodes === undefined) return { found: all, unknown: [] };
  if (!Array.isArray(nodes) || !nodes.every((n) => typeof n === "string")) throw new CliError("nodes must be a list of remote names");
  const names = [...new Set(nodes as string[])];
  return {
    found: all.filter((n) => names.includes(n.name)),
    unknown: names.filter((n) => !all.some((x) => x.name === n)).map((node) => ({ node, ok: false, reason: "not a registered remote" })),
  };
}

/** The link verbs, plus what an unpair or a token change uses to take every link back. */
export interface NodeLinks {
  handlers: HostHandlers;
  /** Names of the remotes holding a link, as recorded. */
  linked(): string[];
  /** Unlinks every recorded remote over ssh, best effort; per-remote results, empty when none was linked. */
  unlinkAll(): Promise<Row[]>;
}

/** `telegram.nodes.link` and `telegram.nodes.unlink`. */
export function nodeLinkVerbs(c: NodeLinkContext): NodeLinks {
  const ssh = c.ssh ?? runSsh;
  const remotes = c.nodes ?? registered;

  async function call(verb: "telegram-link" | "telegram-unlink", n: { name: string; alias: string }, stdin: string | undefined, secret: string | null): Promise<Row> {
    try {
      const r = await ssh(n.alias, ["nodes", verb], { timeoutMs: NODE_LINK_TIMEOUT_MS, ...(stdin === undefined ? {} : { stdin }) });
      if (r.code !== 0) return { node: n.name, ok: false, reason: failure(verb, n.alias, r, secret) };
      const a = parseRemoteJson<{ stored?: unknown; reachable?: unknown; removed?: unknown }>(r.stdout, `nodes ${verb} on ${n.alias}`);
      if (verb === "telegram-unlink") return { node: n.name, ok: typeof a.removed === "boolean" };
      return a.stored === true ? { node: n.name, ok: true, reachable: a.reachable !== false } : { node: n.name, ok: false, reason: `${n.alias} did not confirm the link was stored` };
    } catch (err) {
      const text = (err as Error).message;
      return { node: n.name, ok: false, reason: cleanLine(secret ? text.replaceAll(secret, "[token]") : text, REASON_MAX) };
    }
  }

  /** Records the remotes that answered ok: `fp` set links them, null drops them. */
  function record(rows: Row[], fp: string | null): void {
    const done = rows.filter((r) => r.ok);
    if (!done.length) return;
    const links = readLinks(c);
    for (const r of done) {
      if (fp) links[r.node] = { at: c.now(), fp };
      else delete links[r.node];
    }
    c.svc.store.set("nodeLinks", Object.keys(links).length ? JSON.stringify(links) : null);
  }

  const link: HostHandler<"telegram.nodes.link"> = async (a) => {
    requireDashboardKey(c.dashKey, a);
    const owner = c.svc.pairing.owner();
    const token = await c.svc.token.read();
    const botId = Number(c.svc.store.get("botId"));
    if (!token || !botId) throw new CliError("set the bot token first", CONFLICT, "conflict");
    if (!owner) throw new CliError("pair your Telegram account first", CONFLICT, "conflict");
    const { found, unknown } = pick(remotes(), a?.nodes);
    const body: NodeTgLink = {
      v: 1, token, chatId: owner.chatId, ownerUserId: owner.userId, botId, botUsername: c.svc.store.get("botUsername") ?? "",
      laptop: cleanLine(c.laptop ?? hostname(), REASON_MAX), linkedAt: c.now(),
    };
    const rows = await Promise.all(found.map((n) => call("telegram-link", n, JSON.stringify(body), token)));
    record(rows, `${botId}:${owner.chatId}`);
    c.log(`telegram: send-only link given to ${rows.filter((r) => r.ok).length} of ${rows.length} remote(s)`);
    return { results: [...rows, ...unknown] };
  };

  async function unlinkNodes(nodes: unknown): Promise<NodeLinkResult> {
    const { found, unknown } = pick(remotes(), nodes);
    const rows = await Promise.all(found.map((n) => call("telegram-unlink", n, undefined, null)));
    record(rows, null);
    c.log(`telegram: send-only link removed from ${rows.filter((r) => r.ok).length} of ${rows.length} remote(s)`);
    return { results: [...rows, ...unknown] };
  }

  const unlink: HostHandler<"telegram.nodes.unlink"> = async (a) => {
    requireDashboardKey(c.dashKey, a);
    return unlinkNodes(a?.nodes);
  };

  const handlers: { [V in keyof TelegramNodeVerbs]: HostHandler<V> } = { "telegram.nodes.link": link, "telegram.nodes.unlink": unlink };
  return {
    handlers: handlers as HostHandlers,
    linked: () => Object.keys(readLinks(c)).sort(),
    async unlinkAll() {
      const names = Object.keys(readLinks(c));
      return names.length ? (await unlinkNodes(names)).results : [];
    },
  };
}
