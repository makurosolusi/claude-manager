// Owner orders (v1.0.0): an explicit owner command typed in chat ("push dan buat release") lifts that owner-only family
// for the agents of that one session, for ORDER_TTL_MIN. The UserPromptSubmit hook writes `source: "prompt"` orders and
// the host writes `source: "host"` ones (the app-dir floor keeps agents from writing here); the PreToolUse floor and
// `applyPolicy` read them. UserPromptSubmit also fires for turns no human typed, so a prompt order is honoured (and lifts
// the settings ask rules) only after the transcript check (policy.orders.verify.ts), run by the prompt hook and again
// at grant time while undecided. Hook fast path: node:fs/path and the bash text
// helpers only; never the prompt text.
import { closeSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { nodePolicyFs } from "./policy.eval.paths.ts";
import { isTagRef, readGitRemotes, remotePinned } from "./policy.orders.remotes.ts";
import { commandFamilies, isRemoteName, orderShape, pushTarget } from "./policy.orders.scope.ts";
import { verifyPrompt } from "./policy.orders.verify.ts";
import type { PolicyFs } from "./policy.types.ts";

export const ORDER_ACTIONS = ["push", "tags", "release", "publish", "deploy", "merge"] as const;
export type OrderAction = (typeof ORDER_ACTIONS)[number];
/** Families covered by the push-family settings ask rules (`OWNER_ASK_RULES`); `merge` (`gh pr merge`) has none. */
export const ASK_RULE_ACTIONS: readonly OrderAction[] = ["push", "tags", "release", "publish", "deploy"];
export const ORDER_TTL_MIN = 60;
const MIN_MS = 60_000;

export type OrderSource = "prompt" | "host";
/**
 * One order file; the prompt text itself is never stored. `prompt_hash` = `promptHash` of the prompt, `prompt_id` = the
 * hook's `prompt_id` and `transcript_path` = the hook's transcript, for the transcript check, whose cached verdict is
 * `verified` (false = not checked yet). `remote`: the remote the owner named ("push ke origin"); a push must name it.
 * Host orders carry none of these. `remotes`: the repo's push URLs when the order was written
 * (policy.orders.remotes.ts); a push must still go there.
 */
export interface Order {
  actions: OrderAction[];
  at: string;
  until: string;
  source: OrderSource;
  prompt_hash?: string;
  prompt_id?: string;
  transcript_path?: string;
  remote?: string;
  remotes?: Record<string, string>;
  verified?: boolean | "rejected";
}

/** Ask reason when an ordered push would go to a URL other than the one recorded with the order. */
export const REMOTE_CHANGED_REASON = "claude-manager policy: the remote URL changed since your order, so this push asks the owner again.";

export const ordersDir = () => join(appDir(), "orders");
/** Written by `applyPolicy` while orders keep the push-family ask rules out of settings: `{ until }`. */
export const liftMarkerPath = () => join(ordersDir(), ".lifted.json"); // the dot keeps it out of the session-id names
/** Session ids name files, so only a plain id (Claude Code uses UUIDs) is accepted. */
const SESSION_RE = /^[A-Za-z0-9_-]{1,64}$/;
export const orderPath = (sessionId: unknown): string | null =>
  typeof sessionId === "string" && SESSION_RE.test(sessionId) ? join(ordersDir(), `${sessionId}.json`) : null;

const isAction = (a: unknown): a is OrderAction => ORDER_ACTIONS.includes(a as OrderAction);

/** A well-formed order, or null. A hand-edited window longer than ORDER_TTL_MIN is rejected too. */
export function parseOrder(text: string | null): Order | null {
  if (!text) return null;
  let o: Partial<Order>;
  try {
    o = JSON.parse(text) as Partial<Order>;
  } catch {
    return null; // a torn or hand-broken file grants nothing
  }
  if (!o || typeof o !== "object") return null;
  const at = Date.parse(o.at ?? ""), until = Date.parse(o.until ?? "");
  if (!Array.isArray(o.actions) || !o.actions.length || !o.actions.every(isAction)) return null;
  if (Number.isNaN(at) || Number.isNaN(until) || until <= at || until - at > ORDER_TTL_MIN * MIN_MS) return null;
  if (o.source !== "host" && (o.source !== "prompt" || typeof o.prompt_hash !== "string")) return null;
  if ((o.transcript_path !== undefined && typeof o.transcript_path !== "string") || (o.prompt_id !== undefined && typeof o.prompt_id !== "string")) return null;
  if (o.remote !== undefined && (typeof o.remote !== "string" || !isRemoteName(o.remote))) return null;
  const r = o.remotes as unknown;
  if (r !== undefined && (!r || typeof r !== "object" || Array.isArray(r) || !Object.values(r).every((u) => typeof u === "string"))) return null;
  if (![undefined, true, false, "rejected"].includes(o.verified)) return null;
  return o as Order;
}

const activeAt = (o: Order | null, now: Date): o is Order => !!o && Date.parse(o.at) <= now.getTime() + MIN_MS && Date.parse(o.until) > now.getTime();

/** The session's order while it is active, else null. */
export function activeOrder(fs: Pick<PolicyFs, "readText">, sessionId: unknown, now: Date): Order | null {
  const path = orderPath(sessionId);
  const o = path ? parseOrder(fs.readText(path)) : null;
  return activeAt(o, now) ? o : null;
}

/**
 * The families `cmd` needs when this session's active order covers it: no other owner-only word (commandFamilies), a
 * command shape an order lifts (orderShape: push scope, whitelists), every family ordered, and a trusted order. A push
 * from `cwd` must also go to the URL recorded with the order (remotePinned); otherwise REMOTE_CHANGED_REASON (ask).
 */
export function orderFor(
  fs: Pick<PolicyFs, "readText" | "lexists">, sessionId: unknown, cmd: string, tokens: Set<string>, now: Date, cwd?: string,
): OrderAction[] | typeof REMOTE_CHANGED_REASON | null {
  if (!commandFamilies(cmd, tokens)) return null;
  const o = activeOrder(fs, sessionId, now);
  const need = o ? orderShape(cmd, o.remote, (ref) => !!cwd && isTagRef(fs, cwd, ref)) : null;
  if (!o || !need || !need.every((a) => o.actions.includes(a)) || trusted(o, sessionId as string) !== true) return null;
  return need.includes("push") && !remotePinned(fs, o.remotes, cwd, pushTarget(cmd)) ? REMOTE_CHANGED_REASON : need;
}

/**
 * Host orders are trusted; a prompt order once the transcript check passed. Unverified: checked now and a decided
 * verdict cached (true / false = "rejected"); null = still undecided (the transcript lags), checked again next time.
 */
function trusted(o: Order, sessionId: string): boolean | null {
  if (o.source === "host" || o.verified === true) return true;
  if (o.verified === "rejected") return false;
  const ok = verifyPrompt(o.transcript_path, o.prompt_hash, o.prompt_id);
  if (ok !== null) cacheVerdict(sessionId, o, ok ? true : "rejected");
  return ok;
}

/** The transcript check of the session's active order (see `trusted`); null without an order or while undecided. */
export function checkOrder(sessionId: string, now = new Date()): boolean | null {
  const o = activeOrder(nodePolicyFs, sessionId, now);
  return o ? trusted(o, sessionId) : null;
}

/** Stores the verdict in the order file unless a newer order replaced it meanwhile. A failed write only costs a re-check. */
function cacheVerdict(sessionId: string, o: Order, verified: true | "rejected"): void {
  const path = orderPath(sessionId)!;
  try {
    const cur = parseOrder(readOrNull(path));
    // ponytail: read-compare-rename, not a lock; a prompt landing between the read and the rename loses its order (re-type it).
    if (cur && cur.at === o.at && cur.prompt_hash === o.prompt_hash) writePrivate(path, `${JSON.stringify({ ...cur, verified })}\n`);
  } catch (err) {
    process.stderr.write(`claude-manager policy: caching the order verdict for ${sessionId} failed (${(err as Error).message}); it is re-checked next time\n`);
  }
}

/** Writes `path` atomically with mode 0600 (dir 0700): tmp file opened exclusively, then rename. */
function writePrivate(path: string, text: string): void {
  mkdirSync(ordersDir(), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.${crypto.randomUUID()}.tmp`;
  try {
    const fd = openSync(tmp, "wx", 0o600);
    try {
      writeSync(fd, text);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, path);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw new Error(`write ${path}: ${(err as Error).message}`, { cause: err });
  }
}

export interface WriteOrderOpts {
  source: OrderSource;
  transcriptPath?: string;
  promptHash?: string;
  /** The hook's `prompt_id`; without it a prompt order can't be verified, so it never lifts anything. */
  promptId?: string;
  remote?: string;
  /** The repo whose remote URLs are recorded (`remotes`): the hook's cwd, or the manager's. Omitted: none are, so pushes ask. */
  cwd?: string;
  /** Epoch ms; default Date.now(). */
  now?: number;
}

/**
 * Replaces the session's order for ORDER_TTL_MIN (a new order never extends an old one's actions). `source: "host"` is
 * trusted as is; `source: "prompt"` needs `promptHash` and is honoured only after the transcript check. Throws on a bad
 * id, action, remote or missing hash, or an I/O error.
 */
export function writeOrder(sessionId: string, actions: OrderAction[], opts: WriteOrderOpts): void {
  const path = orderPath(sessionId);
  if (!path) throw new Error("write order: bad session id");
  if (!actions.length || !actions.every(isAction)) throw new Error(`write order ${sessionId}: bad actions`);
  if (opts.remote !== undefined && !isRemoteName(opts.remote)) throw new Error(`write order ${sessionId}: bad remote`);
  const now = opts.now ?? Date.now();
  const base = { actions: [...new Set(actions)], at: new Date(now).toISOString(), until: new Date(now + ORDER_TTL_MIN * MIN_MS).toISOString() };
  const extra = {
    ...(opts.remote === undefined ? {} : { remote: opts.remote }),
    ...(opts.cwd === undefined ? {} : { remotes: readGitRemotes(nodePolicyFs, opts.cwd)?.remotes ?? {} }),
  };
  let order: Order;
  if (opts.source === "host") order = { ...base, source: "host", ...extra };
  else if (opts.source === "prompt" && typeof opts.promptHash === "string") {
    const transcript = {
      ...(opts.promptId === undefined ? {} : { prompt_id: opts.promptId }),
      ...(opts.transcriptPath === undefined ? {} : { transcript_path: opts.transcriptPath }),
    };
    order = { ...base, source: "prompt", prompt_hash: opts.promptHash, ...transcript, ...extra, verified: false };
  } else throw new Error(`write order ${sessionId}: a prompt order needs its prompt hash`);
  writePrivate(path, `${JSON.stringify(order)}\n`);
}

/**
 * Drops `actions` from the session's order (M3: the owner said "jangan push dulu"); deletes the file when nothing is
 * left. Returns the actions actually removed ([] when there was no order or none of them was in it).
 */
export function revokeOrder(sessionId: string, actions: OrderAction[]): OrderAction[] {
  const path = orderPath(sessionId);
  const o = path ? parseOrder(readOrNull(path)) : null;
  if (!path || !o) return [];
  const removed = o.actions.filter((a) => actions.includes(a));
  const left = o.actions.filter((a) => !actions.includes(a));
  if (!removed.length) return [];
  if (left.length) writePrivate(path, `${JSON.stringify({ ...o, actions: left })}\n`);
  else rmSync(path, { force: true });
  return removed;
}

const readOrNull = (path: string): string | null => {
  try {
    return readFileSync(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(`read ${path}: ${(err as Error).message}`, { cause: err });
  }
};

const orderFiles = (): string[] => {
  try {
    return readdirSync(ordersDir()).filter((n) => n.endsWith(".json") && orderPath(n.slice(0, -5)) !== null);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error(`list ${ordersDir()}: ${(err as Error).message}`, { cause: err });
  }
};

/** Every active order, soonest expiry first. */
export function listOrders(now = new Date()): { session: string; order: Order }[] {
  return orderFiles()
    .map((n) => ({ session: n.slice(0, -5), order: parseOrder(readOrNull(join(ordersDir(), n))) }))
    .filter((e): e is { session: string; order: Order } => activeAt(e.order, now))
    .sort((a, b) => Date.parse(a.order.until) - Date.parse(b.order.until));
}

/** Removes every order file (active or not); returns how many active ones were revoked. */
export function clearOrders(now = new Date()): number {
  const active = listOrders(now).length;
  for (const n of orderFiles()) rmSync(join(ordersDir(), n), { force: true });
  return active;
}

/**
 * Latest `until` of the trusted active orders (host, or prompt orders that passed the transcript check) that need the
 * push-family ask rules out of settings; null when none does. An unverified order never lifts them.
 */
export function askLiftUntil(now = new Date()): string | null {
  const ends = listOrders(now)
    .filter((e) => (e.order.source === "host" || e.order.verified === true) && e.order.actions.some((a) => ASK_RULE_ACTIONS.includes(a)))
    .map((e) => e.order.until);
  return ends.length ? ends.sort().at(-1)! : null;
}

/** `until` of the lift `applyPolicy` last wrote, or null when settings hold the ask rules. */
export function readLiftMarker(): string | null {
  const o = (() => {
    try {
      return JSON.parse(readOrNull(liftMarkerPath()) ?? "null") as { until?: unknown } | null;
    } catch {
      return { until: "" }; // broken marker: treated as expired, so the next prompt re-syncs settings
    }
  })();
  return o === null ? null : typeof o.until === "string" ? o.until : "";
}

/** Records (or with null removes) the lift marker. */
export function writeLiftMarker(until: string | null): void {
  if (until === null) rmSync(liftMarkerPath(), { force: true });
  else writePrivate(liftMarkerPath(), `${JSON.stringify({ until })}\n`);
}
