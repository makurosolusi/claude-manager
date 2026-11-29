import { closeSync, mkdirSync, openSync, readFileSync, rmSync, writeSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "../config/config.store.ts";
import { applyPolicy } from "../policy/policy.apply.ts";
import { askLiftUntil, clearOrders, listOrders, ordersDir, ORDER_TTL_MIN, readLiftMarker, writeLiftMarker } from "../policy/policy.orders.ts";
import type { Command } from "./command.types.ts";
import { usageError } from "./command.usage.ts";

const USAGE = `Usage: claude-manager orders [list [--json] | clear | sync]

  orders [list] [--json]   Active owner orders: what you told a session to push, release, publish, deploy or merge
  orders clear             Revoke every order now (the push-family ask rules come back)
  orders sync              Re-apply the policy so settings match the active orders (the prompt hook runs it)

An order is written when you type an explicit command such as "push dan buat release" in a session. For ${ORDER_TTL_MIN}
minutes that session's agents run that action without asking; host control, secrets and rm -r still ask.`;

/** A sync lock younger than this means another `orders sync` still runs: this one is skipped. */
export const SYNC_LOCK_STALE_MS = 60_000;
/** Hard cap on one sync's policy apply (a stuck config lock must not leave a detached sync behind forever). */
export const SYNC_TIMEOUT_MS = 30_000;
export const syncLockPath = () => join(ordersDir(), ".sync.lock");

const clock = (iso: string) => new Date(iso).toTimeString().slice(0, 5);

/** Takes `orders/.sync.lock` (O_EXCL, holding the start time); false while a live one (< SYNC_LOCK_STALE_MS) exists. */
function takeLock(now: number): boolean {
  mkdirSync(ordersDir(), { recursive: true, mode: 0o700 });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(syncLockPath(), "wx", 0o600);
      try {
        writeSync(fd, String(now));
      } finally {
        closeSync(fd);
      }
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw new Error(`take ${syncLockPath()}: ${(err as Error).message}`, { cause: err });
    }
    let started: number;
    try {
      started = Number(readFileSync(syncLockPath(), "utf8"));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") continue; // the holder just released it: try again
      throw new Error(`read ${syncLockPath()}: ${(err as Error).message}`, { cause: err });
    }
    if (now - started < SYNC_LOCK_STALE_MS) return false; // NaN (torn write) is not < 60 s: a broken lock counts as stale
    rmSync(syncLockPath(), { force: true });
  }
  return false;
}

/** The lift marker never outlasts the latest active ask-lift order; with none left it is clamped to now (expired). */
function clampLiftMarker(now: Date): void {
  const marker = readLiftMarker();
  if (marker === null || marker === "") return;
  const cap = askLiftUntil(now) ?? now.toISOString();
  if (Date.parse(marker) > Date.parse(cap)) writeLiftMarker(cap);
}

export interface SyncDeps {
  apply?: () => Promise<unknown>;
  timeoutMs?: number;
  now?: () => Date;
}

/**
 * Re-applies the stored policy unchanged; `applyPolicy` reads the orders for the ask rules and the lift marker. `lock`
 * (the detached `orders sync` the prompt hook starts) skips the run while another one holds the lock. Returns false
 * when skipped. Throws on a timeout or a failed apply.
 */
export async function syncOrders(o: { lock?: boolean } & SyncDeps = {}): Promise<boolean> {
  const now = o.now ?? (() => new Date());
  if (o.lock && !takeLock(now().getTime())) return false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const apply = o.apply ?? (async () => (await loadConfig()).policy?.enabled && applyPolicy((c) => c));
    const timeoutMs = o.timeoutMs ?? SYNC_TIMEOUT_MS;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`orders sync: policy apply did not finish within ${timeoutMs} ms`)), timeoutMs);
    });
    await Promise.race([apply(), timeout]);
    clampLiftMarker(now());
    return true;
  } finally {
    clearTimeout(timer);
    if (o.lock) rmSync(syncLockPath(), { force: true });
  }
}

export const ordersCommand: Command = {
  name: "orders",
  summary: "Owner orders typed in chat (push, release, ...): list or revoke",
  usage: USAGE,
  async run(args) {
    const [sub, ...rest] = args[0] === undefined || args[0] === "--json" ? ["list", ...args] : args;
    if (sub === "list" && rest.every((a) => a === "--json")) {
      const orders = listOrders();
      if (rest.length) return console.log(JSON.stringify({ orders }, null, 2)), 0;
      if (!orders.length) return console.log("No active owner orders."), 0;
      for (const { session, order } of orders) console.log(`${order.actions.join(", ")} until ${clock(order.until)} (session ${session.slice(0, 8)})`);
      return 0;
    }
    if (sub === "clear" && !rest.length) {
      const n = clearOrders();
      await syncOrders();
      console.log(n ? `Revoked ${n} owner order(s).` : "No active owner orders; nothing revoked.");
      return 0;
    }
    if (sub === "sync" && !rest.length) {
      if (!(await syncOrders({ lock: true }))) console.log("Another orders sync started under a minute ago; skipped.");
      return 0;
    }
    throw usageError("orders", `unknown arguments "${args.join(" ")}"`, USAGE);
  },
};
