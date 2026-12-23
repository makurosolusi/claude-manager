import type { ChatSummary } from "../../people/people.types.ts";
import type { TgHistoryPage } from "../../telegram/telegram.verbs.types.ts";
import { chatName, lastLine } from "./people.words.ts";
import { isUnpaired } from "./api.write.ts";
import { fetchReview, senderLabel, type DeskState, type ReviewItem } from "./messages.client.ts";
import { hashHref } from "./hash.route.ts";
import { fetchThreads, type PeerLast, type PeerPerson, type PeerThread, type ThreadKind } from "./peers.client.ts";
import { goesByItself } from "./inbox.thread.view.ts";
import { needsCount } from "./inbox.view.ts";
import { isLocalOnly } from "./remote.only.ts";
import { chatRows, fetchPage, mediaLabel } from "./telegram.history.client.ts";

/** One line of the Inbox list: a thread, friends' messages waiting without a thread here, or the Telegram chat. */
export interface Conversation {
  /** "t:<thread>" | "w:<thread>" | "telegram" | "p:<device>" */
  id: string;
  /** "person": a private chat between people. The page adds these itself; no manager reads them and no count of this file holds them. */
  kind: "thread" | "waiting" | "telegram" | "person";
  title: string;
  detail: string;
  /** The newest message or waiting item (ms); null when there is none. */
  lastAt: number | null;
  unread: number;
  waiting: number;
  paused: boolean;
  muted: boolean;
  threadId?: string;
  /** Which tab it belongs to: a friend, the owner's other device, managers here, Telegram, or a private chat. */
  group: ThreadKind | "telegram" | "person";
  people: PeerPerson[];
  last: PeerLast | null;
  /** The newest waiting request, in one line. */
  ask: string | null;
  desk: DeskState | null;
}

/** `#/inbox?c=<id>`; no id is the list alone. */
export const conversationHref = (id?: string): string => hashHref("/inbox", { c: id });
/** The two ways to connect somebody, in the Inbox's People panel. */
export const INVITE_HREF = "#/inbox?people=1&add=1";
export const CODE_HREF = "#/inbox?people=1&join=";

const PERSON = "p:";
/** The chat with the person behind `device`, under the Inbox's Chat filter; without a device the list of chats. */
export const personHref = (device?: string | null): string => hashHref("/inbox", { show: "chat", c: device ? `${PERSON}${device}` : undefined });
/** The device a conversation id names, or null when it is no private chat. */
export const personOf = (id: string | null): string | null => (id?.startsWith(PERSON) && id.length > PERSON.length ? id.slice(PERSON.length) : null);

/** The private chats as rows of the list. */
export const peopleRows = (chats: readonly ChatSummary[]): Conversation[] => chats.map((c) => {
  const name = chatName(c);
  return {
    id: `${PERSON}${c.device}`, kind: "person", title: name, detail: "No messages yet", lastAt: c.last?.at ?? null, unread: c.unread, waiting: 0, paused: false, muted: c.muted, group: "person", people: [],
    last: c.last && { text: lastLine({ ...c.last, mine: false }), who: { name: c.last.mine ? "You" : name, animal: null, device: name, project: null }, mine: c.last.mine, auto: false }, ask: null, desk: null,
  };
});

const newest = (a: number | null, b: number | null): number | null => (a === null ? b : b === null ? a : Math.max(a, b));
/** A thread with how many of its undecided messages are queued for an answer, or getting one now. */
type CountedThread = PeerThread & { onItsWay?: number };
const members = (n: number): string => `${n} ${n === 1 ? "member" : "members"}`;

/** The list, newest first (no date last, then by title). Waiting items join their thread; Telegram shows only when linked and the host runs. */
export function buildConversations(i: { threads: readonly CountedThread[]; waiting: readonly ReviewItem[]; telegram: TgHistoryPage | null }): Conversation[] {
  const byThread = Map.groupBy(i.waiting, (w) => w.threadId);
  const known = new Set(i.threads.map((t) => t.id));
  const waitingOf = (id: string) => byThread.get(id) ?? [];
  const latest = (items: readonly ReviewItem[]) => items.reduce<number | null>((m, w) => newest(m, w.at), null);
  const askOf = (items: readonly ReviewItem[]) => items.filter((w) => w.ask).sort((a, b) => b.at - a.at)[0]?.ask ?? null;
  // The server also counts what goes to the manager by itself: messages over the hourly limit, and an answer until the manager has it.
  const needing = (t: CountedThread): number => {
    const items = waitingOf(t.id), all = t.waiting ?? items.length;
    const answers = Math.max(0, all - items.length);
    return Math.max(0, all - items.filter(goesByItself).length - Math.min(answers, t.onItsWay ?? 0));
  };
  const out: Conversation[] = i.threads.map((t) => ({
    id: `t:${t.id}`, kind: "thread", title: t.title, detail: members(t.members), lastAt: newest(t.lastAt ?? null, latest(waitingOf(t.id))),
    unread: t.unread, waiting: needing(t), paused: t.paused, muted: t.mutedUntil != null, threadId: t.id,
    group: t.kind ?? "local", people: t.people ?? [], last: t.last ?? null, ask: askOf(waitingOf(t.id)), desk: t.desk ?? null,
  }));
  for (const [thread, items] of byThread) {
    if (known.has(thread)) continue;
    out.push({ id: `w:${thread}`, kind: "waiting", title: senderLabel(items[0]!), detail: "A friend's message", lastAt: latest(items), unread: 0, waiting: items.length, paused: false, muted: false, threadId: thread,
      group: "friend", people: [], last: null, ask: askOf(items), desk: null });
  }
  const tg = i.telegram;
  if (tg?.linked && !tg.hostDown) {
    const last = chatRows(tg).at(-1);
    const who = last && { name: last.from === "owner" ? "You" : "Bot", animal: null, device: "Telegram", project: null };
    out.push({ id: "telegram", kind: "telegram", title: "Telegram", detail: tg.bot?.username ? `@${tg.bot.username}` : "Your bot", lastAt: last ? Date.parse(last.at) || null : null, unread: 0, waiting: 0, paused: false, muted: false,
      group: "telegram", people: [], last: last && who ? { text: last.text.replace(/\*\*|`/g, "") || (last.media ? mediaLabel(last.media) : ""), who, mine: last.from === "owner", auto: false } : null, ask: null, desk: null });
  }
  return out.sort((a, b) => (b.lastAt ?? -Infinity) - (a.lastAt ?? -Infinity) || a.title.localeCompare(b.title));
}

/**
 * The threads as the Inbox reads them. A thread's `desk` is how the newest message's automatic reply went, also after the owner
 * decided on that message; "failed" and "off" stay only while a message there is still undecided. While an answer is on its way, the
 * messages it is for are counted (no result yet), so an older one that got none is not taken for one of them.
 */
async function readThreads(): Promise<CountedThread[]> {
  const { threads } = await fetchThreads();
  const unanswered = (t: PeerThread) => (t.desk === "failed" || t.desk === "off") && !t.last?.mine;
  const running = (t: PeerThread) => (t.desk === "running" || t.desk === "manager-running") && (t.waiting ?? 0) > 0;
  if (!threads.some((t) => unanswered(t) || running(t))) return threads;
  const open = Map.groupBy((await fetchReview("direct")).items, (i) => i.threadId);
  return threads.map((t) => {
    if (running(t)) return { ...t, onItsWay: (open.get(t.id) ?? []).filter((i) => !i.desk || i.desk === "running").length };
    return unanswered(t) && !open.has(t.id) ? { ...t, desk: null } : t;
  });
}

/** How many conversations need the owner, for the badges: the same rule as the list, without Telegram, which never does. */
export const loadNeeds = async (): Promise<number> => (await loadCounts()).needs;

/** The badge's count, and how many messages are unread (opening a conversation reads it). */
export async function loadCounts(): Promise<{ needs: number; unread: number }> {
  const [threads, review] = await Promise.all([readThreads(), fetchReview("waiting")]);
  return {
    needs: needsCount(buildConversations({ threads, waiting: review.items.filter((w) => w.state === "waiting"), telegram: null })),
    unread: threads.reduce((n, t) => n + (t.unread ?? 0), 0),
  };
}

export interface InboxLoad { conversations: Conversation[]; waiting: number; /** Every part was refused (a remote or unpaired browser). */ refused: boolean; /** What could not be read, worded for the page. */ failed: string[] }

const refusal = (e: unknown): boolean => isLocalOnly(e) || isUnpaired(e);

/** Reads threads, the waiting queue and Telegram together; one part failing leaves the rest. */
export async function loadConversations(): Promise<InboxLoad> {
  const parts = await Promise.allSettled([readThreads(), fetchReview("waiting"), fetchPage({ limit: 1 })]);
  const [threads, review, telegram] = parts;
  const failed: string[] = [];
  let refused = 0;
  const check = (what: string, r: PromiseSettledResult<unknown>) => {
    if (r.status === "fulfilled") return;
    if (refusal(r.reason)) refused++;
    else failed.push(what);
  };
  check("conversations", threads); check("messages waiting for review", review); check("Telegram", telegram);
  const waiting = review.status === "fulfilled" ? review.value.items.filter((w) => w.state === "waiting") : [];
  return {
    conversations: buildConversations({ threads: threads.status === "fulfilled" ? threads.value : [], waiting, telegram: telegram.status === "fulfilled" ? telegram.value : null }),
    waiting: waiting.length, refused: refused === parts.length, failed,
  };
}
