import type { Database } from "bun:sqlite";
import { openNodesDb } from "../nodes/nodes.db.ts";
import { appendReport } from "../nodes/nodes.outbox.ts";
import { readRole } from "../nodes/nodes.role.ts";
import { allNodes, parseRemoteJson, sshFail, type NodesCtx } from "../nodes/nodes.service.ts";
import { cleanLine } from "../nodes/nodes.text.ts";
import { deviceName, ensureDeviceTokens, readDeviceMap } from "./feedback.tokens.ts";
import { FEEDBACK_URL_DEFAULT } from "./feedback.types.ts";
import type { QueueReason, QueueStatus } from "./feedback.view.types.ts";

// Feedback tokens and the registered remotes. On the laptop: which remotes have a device token in the map, and "Apply to
// all remotes" (one token per device over the existing ssh channel, on stdin, never argv). On a node: one `alert` report
// when its feedback queue gets stuck, once per reason change. No function here logs, returns or throws a token.

/** One ssh call of Apply: storing a token takes a vault write on the remote, far below this. */
export const APPLY_TIMEOUT_MS = 30_000;
const ERR_MAX = 300;
/** Nodes meta key holding the reason last reported, so a stuck queue is reported once per change, not every tick. */
const ALERT_KEY = "feedbackAlertReason";
/** Reasons the owner must act on; "server-error" is the server's own trouble and clears by itself. */
const STUCK: readonly QueueReason[] = ["no-token", "unauthorized", "rate-limited", "unreachable", "bad-url"];
const FIX: Record<QueueReason, string> = {
  "no-token": "no device token here: on the laptop open Settings › Feedback and press Apply to all remotes",
  unauthorized: "the server refused this device token (401): add the device line to the server env, or press Apply to all remotes again",
  "rate-limited": "the server is rate-limiting this device (429); it retries by itself",
  unreachable: "the feedback server cannot be reached from this node; check its network or the server URL",
  "bad-url": "the feedback server URL on this node is not usable (https only); fix feedbackUrl in its Settings › Feedback",
  "server-error": "the feedback server answered an error; it retries by itself",
};

/** What Apply did on one remote; `reason` says why not, without the token. */
export interface ApplyResult { node: string; ok: boolean; reason?: string }
/** Apply's answer: `line` is the full new FEEDBACK_DEVICE_TOKENS line, shown once, only when a remote got a new token. */
export interface ApplyAnswer { results: ApplyResult[]; line: string | null }

/** Every registered remote and whether the device map holds a token for it (no ssh). */
export async function remoteTokens(db: Database | null): Promise<{ name: string; hasToken: boolean }[]> {
  const nodes = db ? allNodes(db) : [];
  if (!nodes.length) return [];
  const map = await readDeviceMap();
  return nodes.map((n) => ({ name: n.name, hasToken: Object.hasOwn(map, deviceName(n.name)) }));
}

/** The reason one remote's call failed, as the owner reads it; the token is cut out of anything the remote said. */
function failure(alias: string, r: Awaited<ReturnType<NodesCtx["ssh"]>>, token: string): string {
  const text = /unknown nodes subcommand/.test(r.stderr) ? `the claude-manager release on ${alias} is too old for this; update it there` : sshFail(`nodes feedback-token on ${alias}`, r).message;
  return cleanLine(text.replaceAll(token, "[token]"), ERR_MAX);
}

/** Pushes one remote's token: stdin carries it, the remote answers {"stored":true}. */
async function pushOne(c: Pick<NodesCtx, "ssh">, node: string, alias: string, token: string): Promise<ApplyResult> {
  try {
    const r = await c.ssh(alias, ["nodes", "feedback-token"], { timeoutMs: APPLY_TIMEOUT_MS, stdin: token });
    if (r.code !== 0) return { node, ok: false, reason: failure(alias, r, token) };
    const answer = parseRemoteJson<{ stored?: unknown }>(r.stdout, `nodes feedback-token on ${alias}`);
    return answer.stored === true ? { node, ok: true } : { node, ok: false, reason: `${alias} did not confirm the token was stored` };
  } catch (err) {
    return { node, ok: false, reason: cleanLine((err as Error).message.replaceAll(token, "[token]"), ERR_MAX) };
  }
}

/**
 * Gives every registered remote its own device token: a remote missing from the map gets a new one first (the answer's
 * `line` then holds the full server line), then each is pushed over ssh in parallel. Results are per remote. `self` is this
 * computer's device name: a remote that would share it is refused before anything is generated or sent.
 */
export async function applyToRemotes(c: Pick<NodesCtx, "db" | "ssh">, self: string): Promise<ApplyAnswer> {
  const nodes = allNodes(c.db);
  if (!nodes.length) return { results: [], line: null };
  const { line } = await ensureDeviceTokens(nodes.map((n) => n.name), self);
  const map = await readDeviceMap();
  const results = await Promise.all(nodes.map((n) => {
    const token = map[deviceName(n.name)];
    return token ? pushOne(c, n.name, n.alias, token) : Promise.resolve({ node: n.name, ok: false, reason: "no token in the device map; press Generate first" });
  }));
  return { results, line };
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
