import type { Database } from "bun:sqlite";
import { openNodesDb } from "../nodes/nodes.db.ts";
import { appendReport } from "../nodes/nodes.outbox.ts";
import { readRole } from "../nodes/nodes.role.ts";
import { allNodes, getNode, parseRemoteJson, sshFail, type NodeRow, type NodesCtx } from "../nodes/nodes.service.ts";
import { cleanLine } from "../nodes/nodes.text.ts";
import { issueTokens } from "./feedback.enroll.ts";
import { readRoles } from "./feedback.roles.ts";
import { deviceName, deviceNames, readDeviceMap, refuseSelfClash } from "./feedback.tokens.ts";
import { ADMIN_TOKEN_NAME, FEEDBACK_URL_DEFAULT } from "./feedback.types.ts";
import { readVaultValue } from "./feedback.vault.ts";
import type { QueueReason, QueueStatus, RemoteFeedback } from "./feedback.view.types.ts";

// Feedback tokens and the registered remotes. On the managing dashboard: which remotes have a device token in the map and
// which role, and "Apply" (one token per device, enrolled with the server when this computer is an Admin, over the existing
// ssh channel on stdin, never argv). On a node: one `alert` report when its feedback queue gets stuck, once per reason
// change. No function here logs, returns or throws a token.

/** One ssh call of Apply: storing a token takes a vault write on the remote, far below this. */
export const APPLY_TIMEOUT_MS = 30_000;
const ERR_MAX = 300;
/** Nodes meta key holding the reason last reported, so a stuck queue is reported once per change, not every tick. */
const ALERT_KEY = "feedbackAlertReason";
/** Reasons the owner must act on; "server-error" is the server's own trouble and clears by itself. */
const STUCK: readonly QueueReason[] = ["no-token", "unauthorized", "rate-limited", "unreachable", "bad-url"];
const FIX: Record<QueueReason, string> = {
  "no-token": "no device token here: on an Admin computer's dashboard open Settings › Feedback and press Enroll for this node (or Apply to all remotes)",
  unauthorized: "the server refused this device token (401): on an Admin computer's dashboard press Enroll for this node, or Apply to all remotes again",
  "rate-limited": "the server is rate-limiting this device (429); it retries by itself",
  unreachable: "the feedback server cannot be reached from this node; check its network or the server URL",
  "bad-url": "the feedback server URL on this node is not usable (https only); fix feedbackUrl in its Settings › Feedback",
  "server-error": "the feedback server answered an error; it retries by itself",
};

/** What Apply did on one remote; `reason` says why not, without the token. `sent`/`waiting`: its queue after it got the token (newer remotes). */
export interface ApplyResult { node: string; ok: boolean; reason?: string; sent?: number; waiting?: number }
/** Apply's answer: `line` is the full new FEEDBACK_DEVICE_TOKENS line, shown once, only when a token was made here (no enrollment). */
export interface ApplyAnswer { results: ApplyResult[]; line: string | null }

/** Every registered remote, whether the device map holds a token for it, and the role set for it (no ssh). */
export async function remoteTokens(db: Database | null): Promise<RemoteFeedback[]> {
  const nodes = db ? allNodes(db) : [];
  if (!nodes.length) return [];
  const [map, roles] = [await readDeviceMap(), readRoles(db)];
  return nodes.map((n) => ({ name: n.name, hasToken: Object.hasOwn(map, deviceName(n.name)), role: roles[n.name] ?? null }));
}

/** The reason one remote's call failed, as the owner reads it; `scrub` cuts every token sent out of anything the remote said. */
function failure(alias: string, r: Awaited<ReturnType<NodesCtx["ssh"]>>, withRole: boolean, scrub: (t: string) => string): string {
  // A release before roles reads the `{device, admin}` stdin as one malformed token.
  const old = /unknown nodes subcommand/.test(r.stderr) ? "this" : withRole && /not a device token/.test(r.stderr) ? "feedback roles" : null;
  const text = old ? `the claude-manager release on ${alias} is too old for ${old}; update it there` : sshFail(`nodes feedback-token on ${alias}`, r).message;
  return cleanLine(scrub(text), ERR_MAX);
}

/**
 * Pushes one remote's token on stdin. With a role the stdin is `{device, admin}` (admin: the admin token, or null to remove
 * it there); without one it stays the raw token, as older remotes expect. The remote answers {"stored":true, sent?, waiting?}.
 */
async function pushOne(c: Pick<NodesCtx, "ssh">, node: string, alias: string, token: string, admin?: string | null): Promise<ApplyResult> {
  const secrets = admin ? [token, admin] : [token];
  const scrub = (t: string) => secrets.reduce((s, x) => s.replaceAll(x, "[token]"), t);
  const withRole = admin !== undefined;
  const stdin = withRole ? JSON.stringify({ device: token, admin }) : token;
  try {
    const r = await c.ssh(alias, ["nodes", "feedback-token"], { timeoutMs: APPLY_TIMEOUT_MS, stdin });
    if (r.code !== 0) return { node, ok: false, reason: failure(alias, r, withRole, scrub) };
    const a = parseRemoteJson<{ stored?: unknown; sent?: unknown; waiting?: unknown }>(r.stdout, `nodes feedback-token on ${alias}`);
    if (a.stored !== true) return { node, ok: false, reason: `${alias} did not confirm the token was stored` };
    return { node, ok: true, ...(typeof a.sent === "number" ? { sent: a.sent } : {}), ...(typeof a.waiting === "number" ? { waiting: a.waiting } : {}) };
  } catch (err) {
    return { node, ok: false, reason: cleanLine(scrub((err as Error).message), ERR_MAX) };
  }
}

/** Pushes each of `nodes` its token from the map, with its role when one is set; an Admin role needs this computer's admin token. */
async function pushAll(c: Pick<NodesCtx, "db" | "ssh">, nodes: NodeRow[], failed: Record<string, string>): Promise<ApplyResult[]> {
  const [map, roles, admin] = [await readDeviceMap(), readRoles(c.db), await readVaultValue(ADMIN_TOKEN_NAME)];
  return Promise.all(nodes.map((n) => {
    const device = deviceName(n.name);
    const token = map[device];
    const role = roles[n.name];
    if (failed[device]) return { node: n.name, ok: false, reason: cleanLine(failed[device]!, ERR_MAX) };
    if (!token) return { node: n.name, ok: false, reason: "no token in the device map; press Generate first" };
    if (role === "admin" && !admin) return { node: n.name, ok: false, reason: `this computer holds no admin token, so it cannot make ${n.name} an Admin` };
    return pushOne(c, n.name, n.alias, token, role === undefined ? undefined : role === "admin" ? admin : null);
  }));
}

/**
 * Gives every registered remote (or only `only`) its own device token and role: a remote missing from the map (or every one
 * of `reenroll`) gets a token first, enrolled with the server when this computer is an Admin, else made here (the answer's
 * `line` then holds the full server line). Then each is pushed over ssh in parallel. `self` is this computer's device name:
 * a remote that would share it is refused before anything is enrolled, generated or sent.
 */
export async function applyToRemotes(c: Pick<NodesCtx, "db" | "ssh">, self: string, opts: { only?: string; reenroll?: boolean } = {}): Promise<ApplyAnswer> {
  const nodes = opts.only === undefined ? allNodes(c.db) : [getNode(c.db, opts.only)];
  if (!nodes.length) return { results: [], line: null };
  refuseSelfClash(self, nodes.map((n) => n.name));
  const devices = deviceNames(nodes.map((n) => n.name));
  const map = await readDeviceMap();
  const { line, failed } = await issueTokens(devices.filter((d) => opts.reenroll || !Object.hasOwn(map, d)), self);
  const results = await pushAll(c, nodes, failed);
  if (!opts.reenroll) return { results, line };
  // The server replaces a token the moment it issues the new one (it has no two-step swap), so a failed push leaves the
  // remote holding a revoked token: say so instead of letting the owner believe the old one still works.
  const after = await readDeviceMap();
  return {
    results: results.map((r) => {
      const d = deviceName(r.node);
      const revoked = !r.ok && !failed[d] && Object.hasOwn(map, d) && after[d] !== map[d];
      return revoked ? { ...r, reason: `${r.reason}; the server already replaced ${r.node}'s old token, so it has no working token until the next Apply succeeds` } : r;
    }),
    line,
  };
}

/** What Use on all remotes did on one remote: `url` is the server it uses now. */
export interface UrlResult { node: string; ok: boolean; url?: string; reason?: string }

/** Sets one remote's feedbackUrl (`value` null = its built-in default); the remote checks the URL and answers its new value. */
async function setUrlOne(c: Pick<NodesCtx, "ssh">, node: string, alias: string, value: string | null): Promise<UrlResult> {
  const what = `nodes feedback-url on ${alias}`;
  try {
    const r = await c.ssh(alias, ["nodes", "feedback-url", value ?? FEEDBACK_URL_DEFAULT], { timeoutMs: APPLY_TIMEOUT_MS });
    if (r.code !== 0) {
      const old = /unknown nodes subcommand/.test(r.stderr);
      return { node, ok: false, reason: cleanLine(old ? `the claude-manager release on ${alias} is too old for this; update it there` : sshFail(what, r).message, ERR_MAX) };
    }
    const answer = parseRemoteJson<{ feedbackUrl?: unknown }>(r.stdout, what);
    return typeof answer.feedbackUrl === "string" ? { node, ok: true, url: answer.feedbackUrl } : { node, ok: false, reason: `${alias} did not confirm the new address` };
  } catch (err) {
    return { node, ok: false, reason: cleanLine(`${what}: ${(err as Error).message}`, ERR_MAX) };
  }
}

/** Gives every registered remote this computer's feedback server (null = the built-in default), in parallel, one result per remote. */
export async function urlToRemotes(c: Pick<NodesCtx, "db" | "ssh">, value: string | null): Promise<UrlResult[]> {
  return Promise.all(allNodes(c.db).map((n) => setUrlOne(c, n.name, n.alias, value)));
}

/**
 * On a node: one `alert` report to the laptop when the queue gets stuck for a new reason; nothing while the reason stays the
 * same, and the stored reason clears once the queue drains. No-op on a machine that is not a node.
 */
export function reportStuckQueue(queue: QueueStatus, now = Date.now()): void {
  if (!readRole()) return;
  const reason = queue.waiting > 0 && queue.reason && STUCK.includes(queue.reason) ? queue.reason : null;
  const db = openNodesDb();
  try {
    const last = db.query<{ value: string }, [string]>("SELECT value FROM meta WHERE key = ?").get(ALERT_KEY)?.value ?? null;
    if (reason === last) return;
    if (reason === null) {
      db.run("DELETE FROM meta WHERE key = ?", [ALERT_KEY]);
      return;
    }
    db.run("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [ALERT_KEY, reason]);
    const body = [`${queue.waiting} feedback report(s) wait on this node.`, FIX[reason], ...(queue.lastError ? [`Last error: ${queue.lastError}`] : [])].join("\n");
    appendReport(db, { kind: "alert", title: `Feedback queue stuck: ${reason}`, body }, now);
  } finally {
    db.close();
  }
}
