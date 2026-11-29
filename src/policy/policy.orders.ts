// Owner orders (v2.0.0): an owner-typed imperative ("push dan buat release", "izinkan ...") lifts that session's `push`
// and/or `control` cap to Allow for the rest of that session (no fixed expiry; the owner revokes any time, SessionEnd and
// `pruneOrders` clean up), for the main or manager session and the workers it sends (same
// `session_id`; `decide` logs those as `order-worker:<cap>`). The UserPromptSubmit hook writes `source: "prompt"` orders, the host writes `source: "host"` ones (the
// app-dir floor keeps agents from writing here). A prompt order counts only after the transcript check
// (policy.orders.verify.ts). An order never lifts an owner Deny: `decide` enforces that. Hook fast path: one file read;
// never the prompt text.
import { closeSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { nodePolicyFs } from "./policy.eval.paths.ts";
import { verifyPrompt } from "./policy.orders.verify.ts";
import type { Capability, PolicyFs } from "./policy.types.ts";

export const ORDER_CAPS = ["push", "control"] as const;
export type OrderCap = (typeof ORDER_CAPS)[number];
const MIN_MS = 60_000;
/** An order whose session shows no activity for this long is pruned (see `pruneOrders`). */
export const ORDER_STALE_MS = 24 * 60 * MIN_MS;

export type OrderSource = "prompt" | "host";
/** One order file; the prompt text itself is never stored. `verified`: the cached transcript verdict (false = not checked yet). */
export interface Order {
  caps: OrderCap[];
  at: string;
  /** Legacy (<= v2.1.1): written then, ignored now. */
  until?: string;
  source: OrderSource;
  prompt_hash?: string;
  prompt_id?: string;
  transcript_path?: string;
  verified?: boolean | "rejected";
}

export const ordersDir = () => join(appDir(), "orders");
/** Session ids name files, so only a plain id (Claude Code uses UUIDs) is accepted. */
const SESSION_RE = /^[A-Za-z0-9_-]{1,64}$/;
export const orderPath = (sessionId: unknown): string | null =>
  typeof sessionId === "string" && SESSION_RE.test(sessionId) ? join(ordersDir(), `${sessionId}.json`) : null;

const isCap = (c: unknown): c is OrderCap => ORDER_CAPS.includes(c as OrderCap);

/** A well-formed order, or null. A legacy `until` is ignored. */
export function parseOrder(text: string | null): Order | null {
  if (!text) return null;
  let o: Partial<Order>;
  try {
    o = JSON.parse(text) as Partial<Order>;
  } catch {
    return null; // a torn or hand-broken file grants nothing
  }
  if (!o || typeof o !== "object") return null;
  const at = Date.parse(o.at ?? "");
  if (!Array.isArray(o.caps) || !o.caps.length || !o.caps.every(isCap)) return null;
  if (Number.isNaN(at)) return null;
  if (o.source !== "host" && (o.source !== "prompt" || typeof o.prompt_hash !== "string")) return null;
  if ((o.transcript_path !== undefined && typeof o.transcript_path !== "string") || (o.prompt_id !== undefined && typeof o.prompt_id !== "string")) return null;
  if (![undefined, true, false, "rejected"].includes(o.verified)) return null;
  return o as Order;
}

const activeAt = (o: Order | null, now: Date): o is Order => !!o && Date.parse(o.at) <= now.getTime() + MIN_MS;

/** The session's order (it lasts until the session ends or the owner revokes it), else null. */
export function activeOrder(fs: Pick<PolicyFs, "readText">, sessionId: unknown, now: Date): Order | null {
  const path = orderPath(sessionId);
  const o = path ? parseOrder(fs.readText(path)) : null;
  return activeAt(o, now) ? o : null;
}

/** The caps (push, control) this session's active, trusted order lifts to Allow; [] when none. */
export function orderedCaps(fs: Pick<PolicyFs, "readText">, sessionId: unknown, now: Date): Capability[] {
  const o = activeOrder(fs, sessionId, now);
  return o && trusted(o, sessionId as string) === true ? o.caps : [];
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
  /** Epoch ms; default Date.now(). */
  now?: number;
}

/**
 * Replaces the session's order (no expiry). `source: "host"` is trusted as is; `source: "prompt"` needs
 * `promptHash` and is honoured only after the transcript check. Throws on a bad id, cap or missing hash, or an I/O error.
 */
export function writeOrder(sessionId: string, caps: OrderCap[], opts: WriteOrderOpts): void {
  const path = orderPath(sessionId);
  if (!path) throw new Error("write order: bad session id");
  if (!caps.length || !caps.every(isCap)) throw new Error(`write order ${sessionId}: bad caps`);
  const now = opts.now ?? Date.now();
  const base = { caps: [...new Set(caps)], at: new Date(now).toISOString() };
  let order: Order;
  if (opts.source === "host") order = { ...base, source: "host" };
  else if (opts.source === "prompt" && typeof opts.promptHash === "string") {
    order = {
      ...base, source: "prompt", prompt_hash: opts.promptHash, verified: false,
      ...(opts.promptId === undefined ? {} : { prompt_id: opts.promptId }),
      ...(opts.transcriptPath === undefined ? {} : { transcript_path: opts.transcriptPath }),
    };
  } else throw new Error(`write order ${sessionId}: a prompt order needs its prompt hash`);
  writePrivate(path, `${JSON.stringify(order)}\n`);
  pruneOrders(new Date(now), sessionId);
}

/** Removes the session's order file (SessionEnd). */
export function dropOrder(sessionId: unknown): void {
  const path = orderPath(sessionId);
  if (path) rmSync(path, { force: true });
}

/**
 * Removes the orders of sessions with no activity for ORDER_STALE_MS (crashed or killed sessions never reach SessionEnd);
 * `keep` is spared. Activity = the newer of the order file and its transcript (touched on every turn), so a live session's order stays.
 * Host orders are never pruned by time: they carry no transcript to show activity, and the host deletes one when its
 * manager is forgotten (`drop`). ponytail: a host order of a manager removed while the host was down stays until `orders clear`.
 */
export function pruneOrders(now = new Date(), keep?: string): number {
  let n = 0;
  for (const f of orderFiles()) {
    const session = f.slice(0, -5);
    if (session === keep) continue;
    const path = join(ordersDir(), f);
    try {
      const o = parseOrder(readOrNull(path));
      if (o?.source === "host") continue;
      const last = Math.max(mtime(path), o?.transcript_path ? mtime(o.transcript_path) : 0);
      if (now.getTime() - last > ORDER_STALE_MS) {
        rmSync(path, { force: true });
        n++;
      }
    } catch (err) {
      process.stderr.write(`orders: pruning ${session} failed (${(err as Error).message})\n`);
    }
  }
  return n;
}

/** Epoch ms of the file's last change; 0 when it is gone. */
function mtime(path: string): number {
  try {
    return statSync(path).mtimeMs;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw err;
  }
}

/** Drops `caps` from the session's order ("jangan push dulu"); deletes the file when nothing is left. Returns the caps removed. */
export function revokeOrder(sessionId: string, caps: OrderCap[]): OrderCap[] {
  const path = orderPath(sessionId);
  const o = path ? parseOrder(readOrNull(path)) : null;
  if (!path || !o) return [];
  const removed = o.caps.filter((c) => caps.includes(c));
  const left = o.caps.filter((c) => !caps.includes(c));
  if (!removed.length) return [];
  if (left.length) writePrivate(path, `${JSON.stringify({ ...o, caps: left })}\n`);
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

/** Every active order, oldest first. */
export function listOrders(now = new Date()): { session: string; order: Order }[] {
  return orderFiles()
    .map((n) => ({ session: n.slice(0, -5), order: parseOrder(readOrNull(join(ordersDir(), n))) }))
    .filter((e): e is { session: string; order: Order } => activeAt(e.order, now))
    .sort((a, b) => Date.parse(a.order.at) - Date.parse(b.order.at));
}

/** Removes every order file (active or not); returns how many active ones were revoked. */
export function clearOrders(now = new Date()): number {
  const active = listOrders(now).length;
  for (const n of orderFiles()) rmSync(join(ordersDir(), n), { force: true });
  return active;
}
