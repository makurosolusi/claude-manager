import { useEffect, useSyncExternalStore } from "react";
import { call } from "./managers.client.ts";
import { postQuick } from "./quick.client.ts";
import { useManagersSocket } from "./use.managers.ts";
import { PAGE_ID } from "./voice.client.ts";
import type { AtOnceItem, AtOnceKind } from "../../voice/at.once.types.ts";

// "Answer at once" on the page (docs/plans/answer-at-once-build-t2801.md, W3): the sentences the app said for each chat's manager,
// and the warm-up that tells the server he is about to write.

/** One warm-up per chat in this time. */
export const WARM_EVERY_MS = 60_000;
const KINDS: Record<AtOnceKind, true> = { named: true, busy: true, state: true, follow: true, neutral: true };
const NONE: readonly AtOnceItem[] = [];

const lists = new Map<string, readonly AtOnceItem[]>();
/** The newest read or frame asked for and applied, per chat: an older answer never replaces a newer list. */
let seq = 0;
const applied = new Map<string, number>();
const subs = new Set<() => void>();
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };

function itemOf(v: unknown): AtOnceItem | null {
  const i = v as Partial<Record<keyof AtOnceItem, unknown>> | null;
  if (!i || typeof i.id !== "string" || typeof i.after !== "string" || typeof i.text !== "string" || !i.text.trim() || typeof i.at !== "string") return null;
  return typeof i.kind === "string" && Object.hasOwn(KINDS, i.kind) ? { id: i.id, after: i.after, text: i.text, at: i.at, kind: i.kind as AtOnceKind } : null;
}

function apply(managerId: string, n: number, items: unknown): void {
  if (n <= (applied.get(managerId) ?? 0)) return;
  applied.set(managerId, n);
  const next = Array.isArray(items) ? items.map(itemOf).filter((i): i is AtOnceItem => i !== null) : [];
  // The same list again draws nothing, so the chat does not move.
  if (JSON.stringify(next) === JSON.stringify(lists.get(managerId) ?? NONE)) return;
  lists.set(managerId, next);
  subs.forEach((f) => f());
}

export async function loadAtOnce(managerId: string): Promise<void> {
  const n = ++seq;
  let items: unknown;
  try {
    items = (await call<{ items?: unknown } | null>("GET", `/api/managers/${encodeURIComponent(managerId)}/at-once`))?.items;
  } catch (e) {
    // What he sees stays; the next frame or reconnect brings the list, so he has nothing to do about it.
    console.warn(`read the at-once sentences of ${managerId}: ${(e as Error).message}`);
    return;
  }
  apply(managerId, n, items);
}

/** A frame `atonce`: the whole list of one chat. */
export const takeAtOnce = (managerId: string, items: unknown): void => apply(managerId, ++seq, items);

export const atOnceOf = (managerId: string): readonly AtOnceItem[] => lists.get(managerId) ?? NONE;

export function useAtOnce(managerId: string): readonly AtOnceItem[] {
  const socket = useManagersSocket();
  useEffect(() => {
    void loadAtOnce(managerId);
    const offs = [
      socket.on("atonce", (f: { managerId: string; items: unknown }) => { if (f.managerId === managerId) takeAtOnce(managerId, f.items); }),
      socket.on("connection", (f: { up: boolean }) => { if (f.up) void loadAtOnce(managerId); }),
    ];
    return () => offs.forEach((off) => off());
  }, [socket, managerId]);
  const snapshot = () => atOnceOf(managerId);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

const timeOf = (iso: string | null | undefined): number => Date.parse(iso ?? "") || 0;

/** When the manager last wrote words in this chat; steps without words, his messages and system rows are not that. */
export function lastSaidAt(messages: readonly { role: string; text: string; ts?: string | null; at?: number }[]): string | undefined {
  const m = messages.findLast((x) => x.role === "assistant" && x.text.trim());
  return m?.ts ?? (m?.at ? new Date(m.at).toISOString() : undefined);
}

/** A follow-up says the manager is still at it and silent, so it goes once either stops being true. The rest stays. */
export const stillTrue = (items: readonly AtOnceItem[], { working, lastSaidAt }: { working: boolean; lastSaidAt?: string }): AtOnceItem[] =>
  items.filter((i) => i.kind !== "follow" || (working && timeOf(lastSaidAt) <= timeOf(i.at)));

const warmed = new Map<string, number>();

/** He is about to write in this chat: the model that names what is looked at may start. */
export function warmAtOnce(managerId: string, now = Date.now()): void {
  if (now - (warmed.get(managerId) ?? -Infinity) < WARM_EVERY_MS) return;
  warmed.set(managerId, now);
  // Only a head start: refused or unreachable, his message goes as usual, so there is nothing to say or repair.
  postQuick({ do: "ready", managerId, page: PAGE_ID, turn: 0 }).catch((e: Error) => console.debug(`warm at-once for ${managerId}: ${e.message}`));
}
