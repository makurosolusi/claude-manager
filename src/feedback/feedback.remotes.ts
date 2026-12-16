import { openNodesDb } from "../nodes/nodes.db.ts";
import { appendReport } from "../nodes/nodes.outbox.ts";
import { readRole } from "../nodes/nodes.role.ts";
import { allNodes, parseRemoteJson, sshFail, type NodesCtx } from "../nodes/nodes.service.ts";
import { cleanLine } from "../nodes/nodes.text.ts";
import { FEEDBACK_URL_DEFAULT } from "./feedback.types.ts";
import type { QueueReason, QueueStatus } from "./feedback.view.types.ts";

// The registered remotes and the feedback server address ("Use on all remotes", one ssh call each), and, on a node, one
// `alert` report when its feedback queue gets stuck, once per reason change. No token is involved: sending is open.

/** One ssh call: setting an address takes a config write on the remote, far below this. */
export const APPLY_TIMEOUT_MS = 30_000;
const ERR_MAX = 300;
/** Nodes meta key holding the reason last reported, so a stuck queue is reported once per change, not every tick. */
const ALERT_KEY = "feedbackAlertReason";
/** The only reason the owner must act on; every other one clears by itself, and nothing else nags. */
const STUCK: readonly QueueReason[] = ["bad-url"];
const FIX = "the feedback server URL on this node is not usable (https only); fix feedbackUrl in its Settings › Feedback";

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
    const body = [`${queue.waiting} feedback report(s) wait on this node.`, FIX, ...(queue.lastError ? [`Last error: ${queue.lastError}`] : [])].join("\n");
    appendReport(db, { kind: "alert", title: `Feedback queue stuck: ${reason}`, body }, now);
  } finally {
    db.close();
  }
}
