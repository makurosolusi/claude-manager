import type { Database } from "bun:sqlite";
import { maskText } from "../claude/secret.mask.ts";
import type { UiEvent } from "../host/chat.events.ts";
import type { HostEvent } from "../host/host.types.ts";
import { APP_MARK } from "../policy/policy.orders.delivered.ts";
import { countTurn, getThread, resetTurns, setLaptopManager } from "./nodes.threads.ts";
import { dropPending, due, markFailed, markSent, offer, replyWakeText, reportWakeText, type WakeBatch } from "./nodes.wake.gate.ts";
import { type OutboxItem, TITLE_MAX, WAKE_KINDS } from "./nodes.types.ts";

// Delivers the wake gate's batches: on the laptop a node report (ask, done, blocker, alert) wakes the manager that answers its
// thread (else the default target); on a node a laptop reply wakes the asking manager (offered by `nodes inbound`). The gate
// decides when; this runner counts the turns, offers, and injects the text through the host. The loop-guard counter of a
// laptop manager's threads resets when the owner writes to it or a worker result arrives; the host's own marked turns do not.

/** How often due batches are read. */
export const WAKE_TICK_MS = 5000;
/** Gate peer of the laptop, as a node names it. */
export const LAPTOP_PEER = "laptop";
const NODE_PREFIX = "node:";
/** Gate peer of a node, as the laptop names it. */
export const nodePeer = (node: string): string => `${NODE_PREFIX}${node}`;

/**
 * Puts `text` in front of a manager: "turn" sent now, "note" queued for its next turn, "missing" no such manager, "held" not
 * delivered now (budget-paused: the batch stays queued and is tried again after the gap).
 */
export type PeerInject = (managerId: string, text: string) => Promise<"turn" | "note" | "missing" | "held">;

export interface WakeDeps {
  db: Database;
  inject: PeerInject;
  /** The laptop manager woken about a report whose thread has none yet; null = nobody to wake. */
  defaultTarget: () => string | null;
  now: () => number;
  log: (line: string) => void;
}

export interface WakeRunner {
  /** Reports newly stored from `node`: counted on their thread and offered to the gate (progress stays quiet). */
  onIngest(node: string, items: OutboxItem[]): void;
  /** A host event: an owner message or a worker result resets the loop guard of that manager's threads. */
  onHostEvent(e: HostEvent): void;
  /** Injects every due batch once; also run by the timer. */
  tick(): Promise<void>;
  dispose(): void;
}

const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** True when the owner stepped in on this manager: an unmarked user turn, or a worker's result. */
function ownerStep(e: HostEvent): boolean {
  if (e.type !== "ev") return false;
  const ev = e.ev as UiEvent;
  return (ev.type === "user" && !ev.text.startsWith(APP_MARK)) || (ev.type === "task" && ev.phase === "notification");
}

const textOf = (b: WakeBatch): string =>
  b.peer.startsWith(NODE_PREFIX) ? reportWakeText(b.peer.slice(NODE_PREFIX.length), b.items) : replyWakeText(b.items);

/** Starts the wake runner over an open nodes.db; never throws from its hooks (failures are logged). */
export function startWake(d: WakeDeps): WakeRunner {
  let running = false;
  let disposed = false;
  const held = new Set<string>();

  function onIngest(node: string, items: OutboxItem[]): void {
    for (const it of items) {
      if (!WAKE_KINDS.includes(it.kind)) continue;
      try {
        const now = d.now();
        const thread = it.thread ?? it.id;
        const title = maskText(it.title, { prose: true }).text.slice(0, TITLE_MAX);
        if (!countTurn(d.db, node, { thread, title, nodeManagerId: it.managerId, nodeLabel: it.label }, now).allowed) continue;
        const answering = getThread(d.db, node, thread)?.laptopManagerId;
        const target = answering ?? d.defaultTarget();
        if (!target) { d.log(`nodes wake: no manager to wake for a report from ${node}`); continue; }
        // The woken manager now answers this thread, so the owner's next message to it resets the thread's counter.
        if (!answering) setLaptopManager(d.db, node, thread, target);
        offer(d.db, nodePeer(node), target, { id: it.id, kind: it.kind, title, ...(it.label ? { label: it.label } : {}) }, now);
      } catch (err) {
        d.log(`nodes wake: report ${it.id} from ${node} not offered: ${msg(err)}`);
      }
    }
  }

  function onHostEvent(e: HostEvent): void {
    if (disposed || !ownerStep(e)) return;
    try {
      resetTurns(d.db, { laptopManagerId: (e as { managerId: string }).managerId });
    } catch (err) {
      d.log(`nodes wake: turn reset for manager ${(e as { managerId: string }).managerId} failed: ${msg(err)}`);
    }
  }

  /** Keeps the batch queued for the next gap; logs once per held episode of a (peer, target). */
  function hold(b: WakeBatch, why: string): void {
    markFailed(d.db, b.peer, b.target, d.now());
    const key = `${b.peer}\n${b.target}`;
    if (!held.has(key)) d.log(`nodes wake: ${b.items.length} wake item(s) for ${b.peer} held: ${why}`);
    held.add(key);
  }

  async function deliver(b: WakeBatch): Promise<void> {
    const ids = b.items.map((i) => i.id);
    // A reply offered without a manager (`nodes inbound` with no --manager) goes to the default one; the row keeps its key.
    const target = b.target || d.defaultTarget();
    if (!target) return hold(b, "no manager to wake");
    let got: Awaited<ReturnType<PeerInject>>;
    try {
      got = await d.inject(target, textOf(b));
    } catch (err) {
      markFailed(d.db, b.peer, b.target, d.now());
      d.log(`nodes wake: waking manager ${target} for ${b.peer} failed, retried after the gap: ${msg(err)}`);
      return;
    }
    if (got === "held") return hold(b, `manager ${target} is budget-paused; delivered after the pause`);
    held.delete(`${b.peer}\n${b.target}`);
    if (got === "missing") {
      dropPending(d.db, b.peer, ids);
      d.log(`nodes wake: manager ${target} is gone; ${ids.length} wake item(s) for ${b.peer} dropped (still in the digest)`);
      return;
    }
    markSent(d.db, b.peer, b.target, ids, d.now());
  }

  async function tick(): Promise<void> {
    if (running || disposed) return;
    running = true;
    try {
      for (const b of due(d.db, d.now())) await deliver(b);
    } catch (err) {
      d.log(`nodes wake: tick failed: ${msg(err)}`);
    } finally {
      running = false;
    }
  }

  const timer = setInterval(() => void tick(), WAKE_TICK_MS);
  timer.unref?.();
  return { onIngest, onHostEvent, tick, dispose() { disposed = true; clearInterval(timer); } };
}
