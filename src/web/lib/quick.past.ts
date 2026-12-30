import { useEffect, useSyncExternalStore } from "react";
import { call } from "@/lib/managers.client.ts";
import { getQuickRow, onQuickRow, useQuickRow, type QuickRowState } from "@/lib/quick.client.ts";
import type { QuickPast } from "../../voice/quick.types.ts";

// The ended voice orders each chat keeps (T-2373), and the one decision where an order shows: the row above the box, or the chat.

/** How long an ended order stays in the row before it moves to the chat. */
export const ROW_STAYS_MS = 4_000;
/** The waits before the list is read again for an ended order it does not hold yet (1 s and 3 s after the end). */
const AGAIN_MS = [0, 1_000, 2_000];
const NONE: readonly QuickPast[] = [];

const lists = new Map<string, readonly QuickPast[]>();
/** The newest read asked for and applied, per chat: an older answer never replaces a newer one. */
const asked = new Map<string, number>(), applied = new Map<string, number>();
/** Orders whose words are in a message of his, or on their way into one: the chat never shows them again. */
const sent = new Set<string>();
/** Ended orders that have had their time in the row. */
const stayed = new Set<string>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const chasing = new Set<string>();

let version = 0;
const subs = new Set<() => void>();
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
const getVersion = () => version;
const emit = () => { version++; subs.forEach((f) => f()); };

const keyOf = (o: { page: string; turn: number }): string => `${o.page}:${o.turn}`;
const listed = (managerId: string, key: string): boolean => !!lists.get(managerId)?.some((o) => keyOf(o) === key);

const text = (v: unknown): string => (typeof v === "string" ? v : "");
const lines = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/** One entry as the chat can draw it; null when it cannot be told apart from others. An end it does not know reads as handed on. */
function orderOf(v: unknown): QuickPast | null {
  const o = v as Partial<Record<keyof QuickPast, unknown>> | null;
  if (!o || typeof o.page !== "string" || typeof o.turn !== "number") return null;
  return {
    page: o.page, turn: o.turn, at: text(o.at), words: text(o.words), mac: text(o.mac),
    end: o.end === "done" || o.end === "stopped" ? o.end : "handed",
    did: lines(o.did), unsure: lines(o.unsure), why: (text(o.why) || undefined) as QuickPast["why"],
    who: text(o.who) || undefined, about: text(o.about) || undefined,
  };
}

export async function loadPast(managerId: string): Promise<void> {
  const n = (asked.get(managerId) ?? 0) + 1;
  asked.set(managerId, n);
  let out: { orders?: unknown } | null;
  try {
    out = await call<{ orders?: unknown }>("GET", `/api/quick?manager=${encodeURIComponent(managerId)}`);
  } catch {
    return; // Silent on purpose: an older dashboard answers 404, and what is held stays.
  }
  if (!Array.isArray(out?.orders) || n < (applied.get(managerId) ?? 0)) return;
  applied.set(managerId, n);
  const next = out.orders.map(orderOf).filter((o): o is QuickPast => o !== null);
  // The same list again draws nothing, so the chat does not move.
  if (JSON.stringify(next) === JSON.stringify(lists.get(managerId) ?? NONE)) return;
  lists.set(managerId, next);
  emit();
}

/** His message with the order's words is being sent (`on`), or was not accepted after all. */
export function markSent(page: string, turn: number, on: boolean): void {
  if (on) sent.add(keyOf({ page, turn }));
  else sent.delete(keyOf({ page, turn }));
  emit();
}

/** Reads the list again until it holds the order. */
async function chase(managerId: string, key: string): Promise<void> {
  if (chasing.has(key) || listed(managerId, key)) return;
  chasing.add(key);
  for (const ms of AGAIN_MS) {
    if (ms) await new Promise<void>((r) => { setTimeout(r, ms); });
    await loadPast(managerId);
    if (listed(managerId, key)) break;
  }
  chasing.delete(key);
}

let before: QuickRowState | null = null;

function follow(row: QuickRowState | null): void {
  const was = before;
  before = row;
  // The row went to another order or away: this one is now the chat's to show.
  if (was && (!row || keyOf(row) !== keyOf(was))) void chase(was.managerId, keyOf(was));
  if (!row) return;
  const key = keyOf(row);
  if (!row.end) { // also a stop that did not arrive: it runs again
    clearTimeout(timers.get(key));
    timers.delete(key);
    stayed.delete(key);
    return;
  }
  if (!timers.has(key)) timers.set(key, setTimeout(() => { stayed.add(key); emit(); }, ROW_STAYS_MS));
  void chase(row.managerId, key);
}
onQuickRow(() => follow(getQuickRow()));

/** The one decision, for the row above the box, the balloon and the chat of `managerId`: an order is in the row or in the chat,
 *  never in both. An ended one moves once the list holds it and it has had its time in the row. */
export function voiceOrders(managerId: string, row: QuickRowState | null): { row: QuickRowState | null; orders: readonly QuickPast[] } {
  const held = (lists.get(managerId) ?? NONE).filter((o) => !sent.has(keyOf(o)));
  if (row?.managerId !== managerId) return { row: null, orders: held };
  const key = keyOf(row);
  const moved = !!row.end && !row.inTurn && stayed.has(key) && held.some((o) => keyOf(o) === key);
  return moved ? { row: null, orders: held } : { row, orders: held.filter((o) => keyOf(o) !== key) };
}

export function useVoiceOrders(managerId: string): ReturnType<typeof voiceOrders> {
  useSyncExternalStore(subscribe, getVersion, getVersion);
  return voiceOrders(managerId, useQuickRow());
}

/** The orders the chat of `managerId` shows; read when it opens and when the tab is looked at again. `earlier`: older messages
 *  can still be loaded, so orders from before the first of the loaded `messages` wait for them. */
export function useChatOrders(managerId: string, earlier: boolean, messages: readonly { at?: number; ts?: string | null }[]): readonly QuickPast[] {
  useEffect(() => {
    void loadPast(managerId);
    if (typeof document === "undefined") return;
    const onSeen = () => { if (document.visibilityState === "visible") void loadPast(managerId); };
    document.addEventListener("visibilitychange", onSeen);
    return () => document.removeEventListener("visibilitychange", onSeen);
  }, [managerId]);
  const { orders } = useVoiceOrders(managerId);
  if (!earlier) return orders;
  const first = messages.map((m) => m.at ?? Date.parse(m.ts ?? "")).find((t) => Number.isFinite(t));
  return first === undefined ? orders : orders.filter((o) => !(Date.parse(o.at) < first));
}
