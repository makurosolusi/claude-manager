import { useCallback, useEffect, useMemo, useState } from "react";
import { Users } from "lucide-react";
import { EmptyState } from "@/components/empty.state.tsx";
import { rowLine } from "@/components/inbox.list.tsx";
import { openPeopleChat } from "@/components/people.float.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { SHOW_MORE_PANEL, SHOW_MORE_WIDGET, ShowMore, useShowMore } from "@/components/show.more.tsx";
import { COMPOSER_ID } from "@/components/workspace.composer.tsx";
import { closeDrawer, ContactRows } from "@/components/workspace.dock.contacts.tsx";
import { cardCount, countedWords, NothingNow, StaleNote, type CardCount, type CardView } from "@/components/workspace.dock.cards.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { isUnpaired } from "@/lib/api.write.ts";
import { cn } from "@/lib/cn.ts";
import { couldnt } from "@/lib/error.copy.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { buildConversations, conversationHref, INVITE_HREF, peopleRows, personOf, type Conversation } from "@/lib/inbox.conversations.ts";
import { needsYou, rowName, sortRows } from "@/lib/inbox.view.ts";
import { whyOf } from "@/lib/managers.client.ts";
import { fetchReview } from "@/lib/messages.client.ts";
import { useNow } from "@/lib/now.ts";
import { fetchPeers, fetchThreads, type PeerContact, type PeersOverview } from "@/lib/peers.client.ts";
import { usePeopleChat } from "@/lib/people.use.ts";
import { isLocalOnly } from "@/lib/remote.only.ts";
import { INBOX_PATH } from "@/lib/shell.routes.ts";
import { onPeerDirectory } from "@/lib/use.managers.ts";
import { useDockRead } from "@/lib/workspace.dock.read.ts";

/** The card is read again this often while the tab is visible. */
export const PEOPLE_POLL_MS = 30_000;

/** A part this page may not read (a phone or a remote) is no failure: there is nothing to show. */
const allowed = <T,>(read: Promise<T>): Promise<T | null> => read.catch((e: unknown) => { if (isLocalOnly(e) || isUnpaired(e)) return null; throw e; });

interface PeopleData { peers: PeersOverview | null; talks: Conversation[] }
async function readPeople(): Promise<PeopleData> {
  const [peers, threads, review] = await Promise.all([allowed(fetchPeers()), allowed(fetchThreads()), allowed(fetchReview("waiting"))]);
  return { peers, talks: buildConversations({ threads: threads?.threads ?? [], waiting: (review?.items ?? []).filter((w) => w.state === "waiting"), telegram: null }) };
}

/** The talks with something new or something that waits for the owner: those that wait first, then the newest. */
export const openTalks = (talks: readonly Conversation[]): Conversation[] => sortRows(talks.filter((c) => c.unread > 0 || needsYou(c)));

const asking = (contacts: readonly PeerContact[]) => contacts.filter((c) => c.state === "pending").length;

/** `talks`: the open ones; with them everybody who asks to join. */
export const peopleCount = (talks: readonly Conversation[], contacts: readonly PeerContact[]) =>
  cardCount(talks.length + asking(contacts), "unread or waiting", "unread or waiting", { warn: talks.some(needsYou) || asking(contacts) > 0 });

/** The closed card: "2 wait for you · 3 unread", else who is online. */
export function peopleMeta(talks: readonly Conversation[], contacts: readonly PeerContact[], count?: CardCount): string {
  const waiting = talks.filter(needsYou).length + asking(contacts);
  const unread = talks.reduce((n, c) => n + c.unread, 0);
  const news = [waiting ? countedWords(waiting, `${waiting === 1 ? "waits" : "wait"} for you`, count) : "", unread ? countedWords(unread, "unread", count) : ""].filter(Boolean).join(" · ");
  return news || friendsOnline(contacts) || "Nothing new";
}

/** "Budi online", "3 online": friends only, the owner's own devices are no news. */
export function friendsOnline(contacts: readonly PeerContact[]): string {
  const on = contacts.filter((c) => c.online && c.trust === "contact" && c.state === "active" && !c.blocked);
  return on.length === 0 ? "" : on.length === 1 ? `${on[0]!.name} online` : `${on.length} online`;
}

/** The talks: who, when, and what it needs or who said what last. A person's opens over the chat, the others open in the Inbox. Every text is another device's: plain text only. */
export function TalkRows({ talks, panel = false }: { talks: readonly Conversation[]; panel?: boolean }) {
  const { visible, left, more } = useShowMore(talks, { initial: panel ? SHOW_MORE_PANEL : SHOW_MORE_WIDGET });
  if (!talks.length) return null;
  const row = cn("flex min-h-9 w-full min-w-0 flex-col gap-0.5 px-2 py-1.5 text-left text-xs hover:bg-accent/50 max-sm:min-h-11", FOCUS);
  return (
    <>
      <ul aria-label="Conversations" className="flex flex-col divide-y rounded-md border">
        {visible.map((c) => {
          const device = personOf(c.id);
          const body = (
            <>
              <span className="flex w-full min-w-0 items-center gap-1.5">
                {c.unread > 0 && <span role="img" aria-label={`${c.unread} unread`} className="size-2 shrink-0 rounded-full bg-primary" />}
                <span title={rowName(c)} className={cn("min-w-0 flex-1 truncate", c.unread > 0 && "font-semibold")}>{rowName(c)}</span>
                {c.lastAt !== null && <span className="shrink-0 text-[11px] text-muted-foreground"><RelativeTime iso={new Date(c.lastAt).toISOString()} /></span>}
              </span>
              <span className={cn("w-full min-w-0 truncate text-[11px]", needsYou(c) ? "text-tone-warning-fg" : "text-muted-foreground")}>{c.paused ? "Paused. Open to go on." : rowLine(c)}</span>
            </>
          );
          return (
            <li key={c.id} className="min-w-0">
              {device ? <button type="button" onClick={(e) => { closeDrawer(e); openPeopleChat(device); }} className={row}>{body}</button> : <a href={conversationHref(c.id)} className={row}>{body}</a>}
            </li>
          );
        })}
      </ul>
      <ShowMore left={left} onMore={more} />
    </>
  );
}

function usePeople(on: boolean) {
  const read = useDockRead(readPeople, { on, ms: PEOPLE_POLL_MS });
  const { reload } = read;
  useEffect(() => (on ? onPeerDirectory(() => void reload()) : undefined), [on, reload]);
  const chats = usePeopleChat().chats;
  const talks = useMemo(() => [...(read.data?.talks ?? []), ...peopleRows((chats ?? []).filter((c) => c.last !== null && !c.muted))], [read.data, chats]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const act = useCallback(async (what: string, fn: () => Promise<unknown>) => {
    setBusy(true);
    setProblem(null);
    try {
      await fn();
      await reload();
    } catch (e) {
      setProblem(couldnt(what, whyOf(e)));
    }
    setBusy(false);
  }, [reload]);
  return { read, talks, contacts: read.data?.peers?.contacts ?? [], busy, problem, act };
}

/** Talks that need a look, then the people. `panel`: every talk and everybody. */
function PeopleBody({ s, panel = false }: { s: ReturnType<typeof usePeople>; panel?: boolean }) {
  const now = useNow();
  const { peers } = s.read.data ?? { peers: null };
  const open = panel ? sortRows(s.talks) : openTalks(s.talks);
  return (
    <>
      <StaleNote what="people" facts={s.read} onRetry={() => void s.read.reload()} />
      {s.problem && <p role="alert" className="text-xs break-words text-tone-danger-fg">{s.problem}</p>}
      {!s.read.data && !s.read.fail && <p role="status" className="text-xs text-muted-foreground">Loading…</p>}
      <TalkRows talks={open} panel={panel} />
      {s.contacts.length > 0 && (
        <ContactRows contacts={s.contacts} now={now} panel={panel} busy={s.busy} myProjects={peers?.me.projects.map((p) => p.project)} hidden={peers?.me.hidden}
          conversations={s.read.data?.talks} canMention={!!document.getElementById(COMPOSER_ID)} onAct={(what, fn) => void s.act(what, fn)} />
      )}
      {s.read.data && !open.length && !s.contacts.length && (panel
        ? <EmptyState size="compact" icon={Users} title="No people yet" line="Send someone a code. Once they join, you can write to each other." action={{ label: "Connect someone", href: INVITE_HREF }} />
        : <NothingNow>No people yet. <a href={INVITE_HREF} className="underline">Connect someone</a></NothingNow>)}
      {panel && <ShowMore left={0} onMore={() => {}} seeAll={{ href: hashHref(INBOX_PATH), label: "Open Inbox" }} />}
    </>
  );
}

/** The People card: shows when a talk is unread or waits, or somebody asks to join; a friend who is only online makes one line. */
export function usePeopleCard(on: boolean): CardView {
  const s = usePeople(on);
  const open = openTalks(s.talks);
  const count = !s.read.data || s.read.fail ? undefined : peopleCount(open, s.contacts);
  return {
    facts: {
      content: open.length > 0 || s.contacts.some((c) => c.state === "pending"), line: friendsOnline(s.contacts) || undefined,
      loading: on && !s.read.data && !s.read.fail, fail: s.read.fail, okAt: s.read.okAt,
    },
    count, meta: peopleMeta(open, s.contacts, count), body: <PeopleBody s={s} />,
  };
}

/** The expanded layer: every conversation and everybody, with its own reading. */
export function PeoplePanel() {
  return <PeopleBody s={usePeople(true)} panel />;
}
