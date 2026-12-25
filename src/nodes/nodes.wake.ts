import type { Database } from "bun:sqlite";
import { markTick } from "../host/host.lag.ts";
import { maskText } from "../claude/secret.mask.ts";
import type { UiEvent } from "../host/chat.events.ts";
import type { HostEvent } from "../host/host.types.ts";
import { parsePeer } from "../managers/peer.message.ts";
import { APP_MARK } from "../policy/policy.orders.delivered.ts";
import { countTurn, getThread, moveThreads, resetTurns, setLaptopManager } from "./nodes.threads.ts";
import { dropPending, due, holdUntil, markFailed, markSent, offer, replyWakeText, reportWakeText, type WakeBatch } from "./nodes.wake.gate.ts";
import { type OutboxItem, TITLE_MAX, WAKE_GAP_MS, WAKE_KINDS } from "./nodes.types.ts";
import { TELEGRAM_LABEL } from "../telegram/telegram.label.ts";
import { chatSafe } from "./nodes.text.ts";

// Delivers the wake gate's batches: on the laptop a node ask wakes the manager that answers its thread (else the default target), and
// a done, blocker or alert wakes only a manager that already answers its thread; on a node a laptop reply wakes the asking manager (offered by `nodes inbound`). The gate
// decides when; this runner counts the turns, offers, and injects the text through the host. The loop-guard counter of a
// laptop manager's threads resets when the owner writes to it (dashboard chat or Telegram) or an Agent worker's result
// arrives; the host's own marked turns, another manager's message and a background shell's end do not.

/** How often due batches are read. */
export const WAKE_TICK_MS = 5000;
/** Gate peer of the laptop, as a node names it. */
export const LAPTOP_PEER = "laptop";
const NODE_PREFIX = "node:";
/** How long a held batch (paused manager, nobody to wake) waits before it is tried again. */
const HOLD_RETRY_MS = WAKE_GAP_MS;
/** Running Agent workers remembered across managers; past it the oldest is forgotten (its result then resets nothing). */
const AGENT_TASKS_MAX = 1000;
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
  /** The laptop manager woken about a report whose thread has none (or whose manager is gone); null = nobody to wake. */
  defaultTarget: () => string | null;
  /** Whether the host still has this manager. */
  known: (id: string) => boolean;
  /** The chat that goes on for a handed-over manager (`goesOnAs`); the id itself otherwise. */
  goesOn: (id: string) => string;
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

/**
 * True when the owner's own words reached this manager: an unmarked user turn, or one that opens with the Telegram owner
 * label (a forwarded text has another label; a `managers message` opens with the command-line mark). A turn whose pending
 * app note rides ahead of the owner's words does not count.
 */
export const ownerWords = (text: string): boolean => !parsePeer(text) && (!text.startsWith(APP_MARK) || text.startsWith(TELEGRAM_LABEL));

/** The turn for a batch: another machine wrote parts of it, so it names no file to attach. */
const textOf = (b: WakeBatch): string =>
  chatSafe(b.peer.startsWith(NODE_PREFIX) ? reportWakeText(b.peer.slice(NODE_PREFIX.length), b.items) : replyWakeText(b.items));

/** Starts the wake runner over an open nodes.db; never throws from its hooks (failures are logged). */
export function startWake(d: WakeDeps): WakeRunner {
  let running = false;
  let disposed = false;
  const held = new Set<string>();
  /** `managerId\ntaskId` of Agent workers that started and have not ended. */
  const agents = new Set<string>();

  /** The default target, never a replaced chat. */
  function fallbackTarget(): string | null {
    const id = d.defaultTarget();
    return id && d.goesOn(id);
  }

  function onIngest(node: string, items: OutboxItem[]): void {
    for (const it of items) {
      if (!WAKE_KINDS.includes(it.kind)) continue;
      try {
        const now = d.now();
        const thread = it.thread ?? it.id;
        moveThreads(d.db, d.goesOn);
        // only an ask, or a thread the laptop already answers, is worth a turn; the rest is read in the dashboard
        if (it.kind !== "ask" && !getThread(d.db, node, thread)?.laptopManagerId) continue;
        const title = maskText(it.title, { prose: true }).text.slice(0, TITLE_MAX);
        if (!countTurn(d.db, node, { thread, title, nodeManagerId: it.managerId, nodeLabel: it.label }, now).allowed) continue;
        const answering = getThread(d.db, node, thread)?.laptopManagerId;
        const target = (answering && d.known(answering) ? answering : null) ?? fallbackTarget();
        if (!target) { d.log(`nodes wake: no manager to wake for a report from ${node}`); continue; }
        // The woken manager now answers this thread (also when its manager was deleted), so the owner's next message to it resets the counter.
        if (target !== answering) setLaptopManager(d.db, node, thread, target);
        offer(d.db, nodePeer(node), target, { id: it.id, kind: it.kind, title, ...(it.label ? { label: it.label } : {}) }, now);
      } catch (err) {
        d.log(`nodes wake: report ${it.id} from ${node} not offered: ${msg(err)}`);
      }
    }
  }

  /**
   * True when the owner stepped in on this manager: their own words, or the result of an Agent worker. Background shells
   * also end in a task notification; only a task that started without a shell `kind` (an Agent) counts, so an unknown
   * task (one started before a host restart) resets nothing.
   */
  function ownerStep(managerId: string, ev: UiEvent): boolean {
    if (ev.type === "user") return ownerWords(ev.text);
    if (ev.type !== "task") return false;
    const key = `${managerId}\n${ev.taskId}`;
    if (ev.phase === "started" && !ev.kind) {
      agents.add(key);
      if (agents.size > AGENT_TASKS_MAX) agents.delete(agents.values().next().value!);
    }
    return ev.phase === "notification" && agents.delete(key);
  }

  function onHostEvent(e: HostEvent): void {
    if (disposed || e.type !== "ev" || !ownerStep(e.managerId, e.ev as UiEvent)) return;
    try {
      moveThreads(d.db, d.goesOn);
      resetTurns(d.db, { laptopManagerId: e.managerId });
    } catch (err) {
      d.log(`nodes wake: turn reset for manager ${e.managerId} failed: ${msg(err)}`);
    }
  }

  /** Keeps this target's batch queued for HOLD_RETRY_MS (other targets still go); logs once per held episode. */
  function hold(b: WakeBatch, why: string): void {
    holdUntil(d.db, b.peer, b.target, d.now() + HOLD_RETRY_MS);
    const key = `${b.peer}\n${b.target}`;
    if (!held.has(key)) d.log(`nodes wake: ${b.items.length} wake item(s) for ${b.peer} held: ${why}`);
    held.add(key);
  }

  async function deliver(b: WakeBatch): Promise<void> {
    const ids = b.items.map((i) => i.id);
    // A reply offered without a manager (`nodes inbound` with no --manager) goes to the default one; the row keeps its key.
    const target = b.target ? d.goesOn(b.target) : fallbackTarget();
    if (!target) return hold(b, "no manager to wake");
    moveThreads(d.db, d.goesOn);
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
      const fallback = fallbackTarget();
      if (fallback && fallback !== target) for (const i of b.items) offer(d.db, b.peer, fallback, i, d.now());
      d.log(`nodes wake: manager ${target} is gone; ${ids.length} wake item(s) for ${b.peer} ${fallback && fallback !== target ? `moved to manager ${fallback}` : "dropped (still in the digest)"}`);
      return;
    }
    markSent(d.db, b.peer, b.target, ids, d.now());
  }

  async function tick(): Promise<void> {
    if (running || disposed) return;
    running = true;
    markTick("nodes.wake");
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
