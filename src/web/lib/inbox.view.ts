import type { Conversation } from "./inbox.conversations.ts";
import { LIST_SAY } from "./inbox.words.ts";

// How the Inbox list reads and orders its rows: pure, so the page only draws them. Names and texts come from other devices and are
// handed on as plain strings.

export type InboxFilter = "all" | "needs" | "chat" | "friends" | "managers" | "telegram" | "feedback";
/** The tabs in order. Feedback has no conversations here: the page lists its own items under that tab. */
export const FILTERS: readonly { value: InboxFilter; label: string }[] = [
  { value: "all", label: "All" }, { value: "needs", label: "Needs you" }, { value: "chat", label: "Chat" }, { value: "friends", label: "Friends" },
  { value: "managers", label: "Managers" }, { value: "telegram", label: "Telegram" }, { value: "feedback", label: "Feedback" },
];

/** "Rusa · Nabila" for someone on another device, "Baru and Kambing" for managers here; the title when no one is named. */
export function rowName(c: Conversation): string {
  if (!c.people.length) return c.title;
  const names = LIST_SAY().names(c.people.map((p) => p.name));
  if (c.group === "local") return names;
  const places = [...new Set(c.people.map((p) => p.device))].filter((d) => d !== names);
  return places.length ? `${names} · ${places.join(", ")}` : names;
}

/** A reply was tried and failed, and nothing was written back. */
const failed = (c: Conversation): boolean => c.desk === "failed" && !c.last?.mine;

/** Someone on another device waits for it to go on. Two managers here that stopped by themselves wait for nobody. */
const held = (c: Conversation): boolean => c.paused && c.group !== "local";

/** "Sari: text"; the owner is named in the page's language. */
export const lastSaid = (last: NonNullable<Conversation["last"]>): string => {
  const t = LIST_SAY();
  return `${last.who.name === "You" ? t.you : last.who.name}: ${last.text || t.sentFile}`;
};

/** The one line under the name: what it needs from the owner, else what is happening, else who said what last. */
export function rowText(c: Conversation): string {
  const t = LIST_SAY();
  if (c.ask) return t.asks(c.ask);
  if (c.why === "busy") return t.readsLater;
  if (c.desk === "running") return t.replying;
  if (c.desk === "manager-running") return t.reading;
  if (c.paused) return held(c) ? t.paused : t.stopped;
  if (failed(c)) return t.notAnswered;
  return c.last ? lastSaid(c.last) : c.detail;
}

/** Only a request for work, a stop with another device and a failed reply need the owner; whatever goes in by itself does not. */
export const needsYou = (c: Conversation): boolean => c.waiting > 0 || held(c) || failed(c);
/** The badge: conversations that need the owner. */
export const needsCount = (list: readonly Conversation[]): number => list.filter(needsYou).length;

/** "Needs you" first, then newest (no date last), then by name. */
export const sortRows = (list: readonly Conversation[]): Conversation[] =>
  [...list].sort((a, b) => Number(needsYou(b)) - Number(needsYou(a)) || (b.lastAt ?? -Infinity) - (a.lastAt ?? -Infinity) || rowName(a).localeCompare(rowName(b)));

const IN_FILTER: Record<InboxFilter, (c: Conversation) => boolean> = {
  // A contact nobody wrote to yet waits under Chat; it is no conversation.
  all: (c) => c.kind !== "person" || c.last !== null,
  needs: needsYou,
  chat: (c) => c.group === "person",
  friends: (c) => c.group === "friend",
  managers: (c) => c.group === "local" || c.group === "mine",
  telegram: (c) => c.group === "telegram",
  feedback: () => false,
};
export const filterRows = (list: readonly Conversation[], filter: InboxFilter): Conversation[] => list.filter(IN_FILTER[filter]);

/** How much of a found message the list shows; the whole message is in the conversation. */
export const SNIPPET_MAX = 200;
/** The part of `text` around the first match of `q`, cut to SNIPPET_MAX characters, the match near its start. */
export function snippet(text: string, q: string): string {
  if (text.length <= SNIPPET_MAX) return text;
  const at = Math.max(0, text.toLowerCase().indexOf(q.trim().toLowerCase()));
  const start = Math.max(0, Math.min(at - SNIPPET_MAX / 4, text.length - SNIPPET_MAX));
  return `${start > 0 ? "…" : ""}${text.slice(start, start + SNIPPET_MAX)}${start + SNIPPET_MAX < text.length ? "…" : ""}`;
}

/** Rows whose names, places or title contain `query`; message text is searched by the server (/api/peers/search). */
export function searchRows(list: readonly Conversation[], query: string): Conversation[] {
  const q = query.trim().toLowerCase();
  return list.filter((c) => !q || [rowName(c), c.title].some((s) => s.toLowerCase().includes(q)));
}
