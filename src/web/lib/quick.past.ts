import { useEffect, useRef, useSyncExternalStore } from "react";
import { call } from "@/lib/managers.client.ts";
import { getQuickRow, onQuickRow, useQuickRow, type QuickRowState } from "@/lib/quick.client.ts";
import { setScreenMode, useScreenMode } from "@/lib/screen.mode.ts";
import { voiceOrdersIn } from "../../tasks/pointing.line.ts";
import type { QuickMode, QuickPast } from "../../voice/quick.types.ts";

// The ended voice orders each chat keeps (T-2373), and the one decision where an order shows: the row above the box, or the chat.
// The chat hides an order exactly when a message it shows names it: read from the chat itself, so it holds after a failed send,
// a reload and on a second page.

/** How long an ended order stays in the row before it moves to the chat. */
export const ROW_STAYS_MS = 4_000;
/** The waits before the list is read again for an ended order it does not hold yet (1 s and 3 s after the end). */
const AGAIN_MS = [0, 1_000, 2_000];
/** How often the list is read while the dashboard says an order of the chat is not over. */
export const OPEN_READ_MS = 3_000;
const NONE: readonly QuickPast[] = [];

const lists = new Map<string, readonly QuickPast[]>();
/** The newest read asked for and applied, per chat: an older answer never replaces a newer one. */
const asked = new Map<string, number>(), applied = new Map<string, number>();
/** Chats with an order that may still add to their list. */
const openChats = new Set<string>();
/** Ended orders that have had their time in the row. */
const stayed = new Set<string>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const chasing = new Map<string, Promise<void>>();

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
    app: text(o.app) || undefined,
    end: o.end === "done" || o.end === "stopped" ? o.end : "handed",
    did: lines(o.did), unsure: lines(o.unsure), why: (text(o.why) || undefined) as QuickPast["why"],
    who: text(o.who) || undefined, about: text(o.about) || undefined,
    said: text(o.said) || undefined, typed: o.typed === true || undefined,
  };
}

function setOpen(managerId: string, open: boolean): void {
  if (openChats.has(managerId) === open) return;
  if (open) openChats.add(managerId);
  else openChats.delete(managerId);
  emit();
}

export async function loadPast(managerId: string): Promise<void> {
  const n = (asked.get(managerId) ?? 0) + 1;
  asked.set(managerId, n);
  const askedAt = performance.now();
  type Answer = { orders?: unknown; open?: unknown; mode?: QuickMode | null };
  let out: Answer | null = null;
  try {
    out = await call<Answer>("GET", `/api/quick?manager=${encodeURIComponent(managerId)}`);
  } catch {
    // Silent on purpose: an older dashboard answers 404, and what is held stays.
  }
  setScreenMode(managerId, out?.mode, askedAt);
  if (n < (applied.get(managerId) ?? 0)) return;
  // A read that failed ends the repeated reads.
  if (!Array.isArray(out?.orders)) return setOpen(managerId, false);
  applied.set(managerId, n);
  setOpen(managerId, out.open === true);
  const next = out.orders.map(orderOf).filter((o): o is QuickPast => o !== null);
  // The same list again draws nothing, so the chat does not move.
  if (JSON.stringify(next) === JSON.stringify(lists.get(managerId) ?? NONE)) return;
  lists.set(managerId, next);
  emit();
}

/** Reads the list again until it holds the order, or the tries are over; true when it holds it. One run per order, shared by all
 *  who wait. */
export function orderShown(managerId: string, key: string): Promise<boolean> {
  if (listed(managerId, key)) return Promise.resolve(true);
  let run = chasing.get(key);
  if (!run) {
    run = chase(managerId, key).finally(() => { chasing.delete(key); });
    chasing.set(key, run);
  }
  return run.then(() => listed(managerId, key));
}

async function chase(managerId: string, key: string): Promise<void> {
  for (const ms of AGAIN_MS) {
    if (ms) await new Promise<void>((r) => { setTimeout(r, ms); });
    await loadPast(managerId);
    if (listed(managerId, key)) break;
  }
}

let before: QuickRowState | null = null;

function follow(row: QuickRowState | null): void {
  const was = before;
  before = row;
  // The row went to another order or away: this one is now the chat's to show.
  if (was && (!row || keyOf(row) !== keyOf(was))) void orderShown(was.managerId, keyOf(was));
  if (!row) return;
  const key = keyOf(row);
  if (!row.end) { // also a stop that did not arrive: it runs again
    clearTimeout(timers.get(key));
    timers.delete(key);
    stayed.delete(key);
    return;
  }
  if (!timers.has(key)) timers.set(key, setTimeout(() => { stayed.add(key); emit(); }, ROW_STAYS_MS));
  void orderShown(row.managerId, key);
}
onQuickRow(() => follow(getQuickRow()));

/** The one decision, for the row above the box, the balloon and the chat of `managerId`: an order is in the row or in the chat,
 *  never in both. An ended one moves once the list holds it and it has had its time in the row; a typed one does not wait. */
export function voiceOrders(managerId: string, row: QuickRowState | null): { row: QuickRowState | null; orders: readonly QuickPast[] } {
  const held = lists.get(managerId) ?? NONE;
  if (row?.managerId !== managerId) return { row: null, orders: held };
  const key = keyOf(row);
  const moved = !!row.end && !row.inTurn && (!!row.typed || stayed.has(key)) && held.some((o) => keyOf(o) === key);
  return moved ? { row: null, orders: held } : { row, orders: held.filter((o) => keyOf(o) !== key) };
}

export function useVoiceOrders(managerId: string): ReturnType<typeof voiceOrders> {
  useSyncExternalStore(subscribe, getVersion, getVersion);
  return voiceOrders(managerId, useQuickRow());
}

const seen = (): boolean => typeof document !== "undefined" && document.visibilityState === "visible";

/** How often the list is read while the on screen mode is on in this chat, to learn that it ended. */
export const MODE_READ_MS = 5_000;

/** The orders the chat of `managerId` shows: all but those a loaded message of his or a `pending` one names. Read when it opens,
 *  when he has a new message, when the manager's turn ends (`working` goes false: it may have turned the on screen mode on),
 *  when the tab is looked at again, and repeatedly while an order is not over. `earlier`: older messages can still be loaded, so
 *  orders from before the first of the loaded `messages` wait for them. */
export function useChatOrders(
  managerId: string, earlier: boolean, messages: readonly { id?: string; role?: string; text?: string; at?: number; ts?: string | null }[],
  pending: readonly { text: string; context?: string }[], working = false,
): readonly QuickPast[] {
  const newest = messages.findLast((m) => m.role === "user")?.id;
  useEffect(() => { void loadPast(managerId); }, [managerId, newest]);
  const worked = useRef(working);
  useEffect(() => {
    if (worked.current && !working) void loadPast(managerId);
    worked.current = working;
  }, [managerId, working]);
  const on = useScreenMode(managerId) !== null;
  const every = openChats.has(managerId) ? OPEN_READ_MS : on ? MODE_READ_MS : null;
  useEffect(() => {
    if (every === null) return;
    const reads = setInterval(() => { if (seen()) void loadPast(managerId); }, every);
    return () => clearInterval(reads);
  }, [managerId, every]);
  useEffect(() => {
    if (typeof document === "undefined") return;
    const onSeen = () => { if (document.visibilityState === "visible") void loadPast(managerId); };
    document.addEventListener("visibilitychange", onSeen);
    return () => document.removeEventListener("visibilitychange", onSeen);
  }, [managerId]);
  const { orders } = useVoiceOrders(managerId);
  if (!orders.length) return orders; // the chat draws often while an answer streams
  const said = [
    ...messages.flatMap((m) => (m.role === "user" ? [m.text ?? ""] : [])),
    ...pending.map((p) => (p.context ? `${p.text}\n\n[${p.context}]` : p.text)),
  ];
  const named = new Set(said.flatMap(voiceOrdersIn));
  const unsaid = orders.filter((o) => !named.has(keyOf(o)));
  if (!earlier) return unsaid;
  const first = messages.map((m) => m.at ?? Date.parse(m.ts ?? "")).find((t) => Number.isFinite(t));
  return first === undefined ? unsaid : unsaid.filter((o) => !(Date.parse(o.at) < first));
}
