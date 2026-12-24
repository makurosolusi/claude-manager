// Asking a manager about an item that waits (docs/plans/needs-ask.md): who answers, and how the question gets there. A question is never
// an answer to the item. What the host keeps comes with the list; what only the page knows (side questions, a send on its way or refused)
// is kept here.
import { useCallback, useSyncExternalStore } from "react";
import type { NeedAsk, NeedItem, NeedKind } from "../../needs/needs.types.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import { isCentralRow } from "./central.ts";
import { askAside, call, ManagersApiError, whyOf } from "./managers.client.ts";
import { NEEDS_PATH, refreshNeeds } from "./needs.store.ts";
import { words } from "../../lang/lang.ts";

/** Longest question the host takes about an item, and longest side question with its context. */
export const ASK_MAX = 1000;
const ASIDE_MAX = 2000;
/** The chat stands still for the item itself, so a turn could not run there: the side question reads it instead. */
const STANDS: readonly NeedKind[] = ["approval", "crash", "budget"];

const SAY = words(
  {
    about: (title: string) => `About this item that waits for me: “${title}”.`,
    noAnswer: "No answer came. Try again.", busy: "Another side question is being answered. Try again in a moment.", limit: "The spending limit is reached, so this question has to wait.",
    empty: "This chat has no messages to answer from yet.", down: "The app's background part is not running.",
  },
  {
    about: (title) => `Tentang hal yang menunggu saya ini: “${title}”.`,
    noAnswer: "Belum ada jawaban. Coba lagi.", busy: "Pertanyaan sampingan lain sedang dijawab. Coba lagi sebentar.", limit: "Batas belanja sudah tercapai, jadi pertanyaan ini menunggu dulu.",
    empty: "Chat ini belum punya pesan untuk dijadikan jawaban.", down: "Bagian latar aplikasi sedang tidak berjalan.",
  },
);

const HOST_DOWN = "claude-manager host is not running";
/** The server's and host's sentences for the failures the owner should read in his own language. */
const KNOWN = [
  ["noAnswer", /^Claude could not answer|^The dashboard did not answer|^the manager wrote no answer|^the manager's turn ended with an error|^the host restarted before|^no answer after|^the chat stopped before/],
  ["busy", /^Another side question is being answered/],
  ["limit", /spending limit/],
  ["empty", /has no messages to answer from/],
  ["down", new RegExp(`^${HOST_DOWN}`)],
] as const;

/** Why a question failed, in the owner's words; a reason not known here stays as it was said. */
export function plainWhy(why: string): string {
  const known = KNOWN.find(([, said]) => said.test(why));
  return known ? SAY()[known[0]] : why;
}

const failedWhy = (e: unknown): string => (e instanceof ManagersApiError && e.startHost ? HOST_DOWN : whyOf(e));

export interface Asked extends Omit<NeedAsk, "key"> {
  /** Asked beside the chat: `stands` = it stands still for this item, `old` = the host has no other way. */
  aside?: "stands" | "old";
  /** Kept by the page, not by the host. */
  local?: true;
}

const canTake = (m: ManagerRow): boolean => m.status !== "exited" && !m.closing && !m.outside;
const newestFirst = (a: ManagerRow, b: ManagerRow) => (b.lastEventAt ?? b.createdAt).localeCompare(a.lastEventAt ?? a.createdAt);

/** Who answers unless he picks another: the item's chat, else the open one, else the newest. */
export function askTarget(item: Pick<NeedItem, "managerId">, chats: readonly ManagerRow[], open?: string): ManagerRow | undefined {
  return chats.find((c) => c.id === item.managerId) ?? chats.find((c) => c.id === open && canTake(c))
    ?? chats.filter((c) => canTake(c) && !isCentralRow(c)).sort(newestFirst)[0];
}

/** The chats he can pick instead of `to`, those of its project first. */
export const otherChats = (chats: readonly ManagerRow[], to: ManagerRow): ManagerRow[] =>
  chats.filter((c) => c.id !== to.id && canTake(c)).sort((a, b) => Number(b.cwd === to.cwd) - Number(a.cwd === to.cwd) || newestFirst(a, b));

const NONE: readonly Asked[] = [];
const store = new Map<string, readonly Asked[]>();
const listeners = new Set<() => void>();
let ids = 0;

function put(key: string, id: number, next: Asked | null): void {
  const rest = (store.get(key) ?? NONE).filter((a) => a.id !== id);
  store.set(key, next ? [...rest, next] : rest);
  listeners.forEach((fn) => fn());
}
const subscribe = (fn: () => void) => { listeners.add(fn); return () => void listeners.delete(fn); };

/** For tests: forgets what the page alone keeps. */
export const forgetAsks = (): void => store.clear();

/** What was asked about `item`, oldest first: the host's and the page's own. */
export function useAsks(item: NeedItem): readonly Asked[] {
  const read = useCallback(() => store.get(item.key) ?? NONE, [item.key]);
  const own = useSyncExternalStore(subscribe, read, read);
  return own.length ? [...(item.asks ?? []), ...own].sort((a, b) => a.at - b.at) : (item.asks ?? NONE);
}

/** The route is not there: an older host or dashboard. */
const noRoute = (e: unknown): boolean => e instanceof ManagersApiError && (e.status === 404 || e.status === 501 || /unknown verb/.test(e.serverMessage));

async function aside(key: string, entry: Asked, title: string, detail: string | undefined): Promise<void> {
  const context = [SAY().about(title), detail].filter(Boolean).join(" ").slice(0, ASIDE_MAX - entry.text.length - 2);
  try {
    const { answer } = await askAside(entry.managerId, `${context}\n\n${entry.text}`, new AbortController().signal);
    put(key, entry.id, { ...entry, state: "answered", answer });
  } catch (e) {
    put(key, entry.id, { ...entry, state: "failed", why: failedWhy(e) });
  }
}

export interface AskArgs { item: NeedItem; to: string; text: string; title: string; detail?: string }

/** Sends one question to the chat `to`. It never answers or removes the item. */
export async function askNeed({ item, to, text, title, detail }: AskArgs): Promise<void> {
  const own = to === item.managerId;
  const entry: Asked = { id: --ids, managerId: to, text, at: Date.now(), state: "sent", answer: null, why: null, local: true };
  const stands = own && STANDS.includes(item.kind);
  put(item.key, entry.id, stands ? { ...entry, aside: "stands" } : entry);
  if (stands) return aside(item.key, { ...entry, aside: "stands" }, title, detail);
  try {
    await call("POST", `${NEEDS_PATH}/ask`, { key: item.key, text, ...(own ? {} : { to }) });
    await refreshNeeds(); // the host's row is there before the page's own goes
    put(item.key, entry.id, null);
  } catch (e) {
    if (noRoute(e)) {
      put(item.key, entry.id, { ...entry, aside: "old" });
      return aside(item.key, { ...entry, aside: "old" }, title, detail);
    }
    put(item.key, entry.id, { ...entry, state: "failed", why: failedWhy(e) });
    void refreshNeeds();
  }
}

/** Takes a refused question of the page off the row, before it is asked again. */
export const dropAsk = (key: string, a: Asked): void => { if (a.local) put(key, a.id, null); };
