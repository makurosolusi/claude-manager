import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { MessageSquare, MessagesSquare, Users } from "lucide-react";
import { ActMark } from "@/components/act.mark.tsx";
import { EmptyState } from "@/components/empty.state.tsx";
import { listHref, rowLine } from "@/components/inbox.list.tsx";
import { openPeopleChat } from "@/components/people.float.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { Pager, usePager } from "@/components/pager.tsx";
import { SHOW_MORE_PANEL, SHOW_MORE_WIDGET, ShowMore } from "@/components/show.more.tsx";
import { COMPOSER_ID } from "@/components/workspace.composer.tsx";
import { closeDrawer, ContactRows, SAY as CONTACT_SAY } from "@/components/workspace.dock.contacts.tsx";
import { cardCount, NothingNow, StaleNote, type CardView } from "@/components/workspace.dock.cards.tsx";
import { Group, PartHead, ReachList } from "@/components/workspace.dock.reach.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { isUnpaired } from "@/lib/api.write.ts";
import { cn } from "@/lib/cn.ts";
import { fmtInt } from "@/lib/format.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { words } from "../../lang/lang.ts";
import { buildConversations, conversationHref, INVITE_HREF, peopleRows, personOf, type Conversation } from "@/lib/inbox.conversations.ts";
import { LOOP_STOP } from "@/lib/inbox.thread.view.ts";
import { TALK_SAY } from "@/lib/inbox.words.ts";
import { betweenRow, goneMark, placeNames, recentBetween, splitTalks, type PlaceName } from "@/lib/workspace.dock.talks.ts";
import { needsYou, rowName, sortRows } from "@/lib/inbox.view.ts";
import { whyOf } from "@/lib/managers.client.ts";
import { fetchReview } from "@/lib/messages.client.ts";
import { useNow } from "@/lib/now.ts";
import { fetchPeers, fetchThreads, type PeerContact, type PeersOverview } from "@/lib/peers.client.ts";
import { usePeopleChat } from "@/lib/people.use.ts";
import { isLocalOnly } from "@/lib/remote.only.ts";
import { INBOX_PATH } from "@/lib/shell.routes.ts";
import { onPeerDirectory } from "@/lib/use.managers.ts";
import { COULDNT, useDockRead } from "@/lib/workspace.dock.read.ts";
import { ownRows } from "@/lib/workspace.dock.reach.ts";
import type { DockFacts } from "@/lib/workspace.dock.rule.ts";
import { useSidebarModel } from "@/lib/workspace.sidebar.mine.ts";

/** The card is read again this often while the tab is visible. */
export const PEOPLE_POLL_MS = 30_000;

const SAY = words(
  {
    count: "unread or waiting", waits: (n: number) => (n === 1 ? "waits for you" : "wait for you"), unread: "unread", nothing: "Nothing new",
    online: (name: string) => `${name} online`, onlineCount: (n: number) => `${n} online`, list: "Conversations", unreadOf: (n: number) => `${n} unread`,
    paused: "Stopped. Continue?", loop: (n: number) => `Stopped after ${n} automatic messages. Continue?`, stale: "people", unchecked: "Not checked yet", noPeople: "No people yet", how: "Send someone a code. Once they join, you can write to each other.",
    connect: "Connect someone", noPeopleShort: "No people yet.", inbox: "Open Inbox",
  },
  {
    count: "belum dibaca atau menunggu", waits: () => "menunggu Anda", unread: "belum dibaca", nothing: "Tidak ada yang baru",
    online: (name) => `${name} online`, onlineCount: (n) => `${fmtInt(n)} online`, list: "Percakapan", unreadOf: (n) => `${fmtInt(n)} belum dibaca`,
    paused: "Berhenti. Lanjutkan?", loop: (n) => `Berhenti setelah ${fmtInt(n)} pesan otomatis. Lanjutkan?`, stale: "orang", unchecked: "Belum dicek", noPeople: "Belum ada orang", how: "Kirim kode ke seseorang. Setelah bergabung, kalian bisa saling berkirim pesan.",
    connect: "Hubungkan seseorang", noPeopleShort: "Belum ada orang.", inbox: "Buka Inbox",
  },
);

/** A part this page may not read (a phone or a remote) is no failure: there is nothing to show. */
const allowed = <T,>(read: Promise<T>): Promise<T | null> => read.catch((e: unknown) => { if (isLocalOnly(e) || isUnpaired(e)) return null; throw e; });

interface PeopleData { peers: PeersOverview | null; talks: Conversation[] }
async function readPeople(): Promise<PeopleData> {
  const [peers, threads, review] = await Promise.all([allowed(fetchPeers()), allowed(fetchThreads()), allowed(fetchReview("waiting"))]);
  return { peers, talks: buildConversations({ threads: threads?.threads ?? [], waiting: (review?.items ?? []).filter((w) => w.state === "waiting"), telegram: null }) };
}

/** The talks with something new or something that waits for the owner: those that wait first, then the newest. */
export const openTalks = (talks: readonly Conversation[]): Conversation[] => sortRows(talks.filter((c) => c.unread > 0 || needsYou(c)));

/** Every talk: what waits for the owner, what is unread, then the latest. */
export const latestTalks = (talks: readonly Conversation[]): Conversation[] => { const open = openTalks(talks); return [...open, ...sortRows(talks.filter((c) => !open.includes(c)))]; };

const asking = (contacts: readonly PeerContact[]) => contacts.filter((c) => c.state === "pending").length;

/** `talks`: the open ones; with them everybody who asks to join. */
export const peopleCount = (talks: readonly Conversation[], contacts: readonly PeerContact[]) =>
  cardCount(talks.length + asking(contacts), SAY().count, SAY().count, { warn: talks.some(needsYou) || asking(contacts) > 0 });

/** The closed card: "2 wait for you · 3 unread", else who is online. `known`: the talks were all read, so "nothing new" can be said. */
export function peopleMeta(talks: readonly Conversation[], contacts: readonly PeerContact[], known = true): string {
  const waiting = talks.filter(needsYou).length + asking(contacts);
  const unread = talks.reduce((n, c) => n + c.unread, 0);
  const t = SAY();
  const news = [waiting ? `${waiting} ${t.waits(waiting)}` : "", unread ? `${unread} ${t.unread}` : ""].filter(Boolean).join(" · ");
  return news || friendsOnline(contacts) || (known ? t.nothing : t.unchecked);
}

/** "Budi online", "3 online": friends only, the owner's own devices are no news. */
export function friendsOnline(contacts: readonly PeerContact[]): string {
  const on = contacts.filter((c) => c.online && c.trust === "contact" && c.state === "active" && !c.blocked);
  return on.length === 0 ? "" : on.length === 1 ? SAY().online(on[0]!.name) : SAY().onlineCount(on.length);
}

/** The talks: who (between managers: about what), when, and what it needs or who said what last. A person's opens over the chat, the others open in the Inbox. Every text is another device's: plain text only. */
export function TalkRows({ talks, panel = false, label = SAY().list, place }: { talks: readonly Conversation[]; panel?: boolean; label?: string; place?: PlaceName }) {
  const mark = goneMark();
  const muted = (text: string) => text.split(mark).flatMap((part, i) => (i ? [<span key={i} className="font-normal text-muted-foreground">{mark}</span>, part] : [part]));
  const { visible, pager } = usePager(talks, panel ? SHOW_MORE_PANEL : SHOW_MORE_WIDGET);
  if (!talks.length) return null;
  const row = "focus-ring-inset flex min-h-9 w-full min-w-0 flex-col gap-0.5 rounded-md px-2 py-1.5 text-left text-xs hover:bg-accent/50 max-sm:min-h-11";
  return (
    <>
      {/* A box like a computer's, without a head; the pager stays below it. */}
      <div className="min-w-0 rounded-lg border py-1">
      <ul aria-label={label} className="flex flex-col gap-1">
        {visible.map((c) => {
          const device = personOf(c.id);
          const between = splitTalks([c]).between.length ? betweenRow(c, place) : null;
          const title = between?.title ?? rowName(c);
          const time = c.lastAt === null ? null : <RelativeTime iso={new Date(c.lastAt).toISOString()} />;
          const line = between
            ? [between.names, between.state].filter(Boolean).join(" · ")
            : c.paused && needsYou(c) ? (c.why === "loop" ? SAY().loop(LOOP_STOP) : SAY().paused) : rowLine(c);
          // The line says "stopped" between managers unless a message waits for him there, and on a person's talk only when he is asked to go on.
          const stopped = c.paused && (between ? !c.waiting : needsYou(c));
          const lineAct = stopped ? "paused" : needsYou(c) ? "you" : null;
          const body = (
            <>
              <span className="flex w-full min-w-0 items-center gap-1.5">
                {c.unread > 0 && <span role="img" aria-label={SAY().unreadOf(c.unread)} className="size-2 shrink-0 rounded-full bg-primary" />}
                <span title={title} className={cn("min-w-0 flex-1 truncate", c.unread > 0 && "font-semibold")}>{between ? muted(title) : title}</span>
                {time && <span className="shrink-0 text-[11px] text-muted-foreground">{time}</span>}
              </span>
              {line && (
                <span className={cn("w-full min-w-0 truncate text-[11px]", needsYou(c) ? "text-tone-warning-fg" : "text-muted-foreground")}>
                  {lineAct && <ActMark act={lineAct} size={12} still className="mr-1 align-[-2px] text-current" />}
                  {between ? muted(line) : line}
                </span>
              )}
            </>
          );
          return (
            <li key={c.id} className="min-w-0">
              {device ? <button type="button" onClick={(e) => { closeDrawer(e); openPeopleChat(device); }} className={row}>{body}</button> : <a href={conversationHref(c.id)} className={row}>{body}</a>}
            </li>
          );
        })}
      </ul>
      </div>
      <Pager {...pager} label={label} />
    </>
  );
}

function usePeople(on: boolean) {
  const read = useDockRead(readPeople, { on, ms: PEOPLE_POLL_MS, name: "card:people" });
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
      setProblem(COULDNT()(what, whyOf(e)));
    }
    setBusy(false);
  }, [reload]);
  return { read, talks, chatsRead: chats !== null, contacts: read.data?.peers?.contacts ?? [], busy, problem, act };
}

/** A link under a part's rows, its text lined up with theirs. */
const OLDER = "focus-ring inline-flex min-h-8 items-center self-start rounded-md px-2 text-meta font-medium text-muted-foreground hover:bg-accent hover:text-foreground max-sm:min-h-touch";

/**
 * The talks with people, then those between managers: on the card only the last day's, the rest behind one link; `panel` lists all.
 * `asking` and `others` are the contacts listed before and after the talks with people; `empty` stands there when there is nobody.
 */
export function TalkParts({ talks, now, panel = false, asking, others, empty, place }: { talks: readonly Conversation[]; now: number; panel?: boolean; asking?: ReactNode; others?: ReactNode; empty?: ReactNode; place?: PlaceName }) {
  const { people, between } = splitTalks(latestTalks(talks));
  const { listed, older } = panel ? { listed: between, older: 0 } : recentBetween(between, now);
  const t = TALK_SAY();
  const part = "flex min-w-0 flex-col gap-1";
  return (
    <>
      {(people.length > 0 || !!asking || !!others || !!empty) && (
        <section aria-label={t.people} className={part}>
          <PartHead icon={MessageSquare}>{t.people}</PartHead>
          {asking}
          <TalkRows talks={people} panel={panel} />
          {others && (
            <Group name={CONTACT_SAY().contacts} label={CONTACT_SAY().contacts} icon={Users} className={people.length > 0 || asking ? "mt-1" : undefined}>
              {others}
            </Group>
          )}
          {empty}
        </section>
      )}
      {between.length > 0 && (
        <section aria-label={t.label} className={part}>
          <PartHead icon={MessagesSquare}>{t.label}</PartHead>
          <TalkRows talks={listed} panel={panel} label={t.label} place={place} />
          {older > 0 && <a href={listHref("managers")} className={OLDER}>{t.older(older)}</a>}
        </section>
      )}
    </>
  );
}

/**
 * Contact rows are 8 px in, as the boxed rows around them. In a box the pager and links get the same 8 px.
 */
const CONTACTS = "flex min-w-0 flex-col gap-1.5 [[role=group]_&>div]:px-2";

/** The managers, the talks with people (who asks to join first), then those between managers. `panel`: longer pages and everybody. */
function PeopleBody({ s, panel = false }: { s: ReturnType<typeof usePeople>; panel?: boolean }) {
  const now = useNow();
  const { peers } = s.read.data ?? { peers: null };
  const canMention = typeof document !== "undefined" && !!document.getElementById(COMPOSER_ID);
  const contacts = (list: readonly PeerContact[]) => list.length > 0 && (
    <div className={CONTACTS}>
      <ContactRows contacts={list} now={now} panel={panel} busy={s.busy} myProjects={peers?.me.projects.map((p) => p.project)} hidden={peers?.me.hidden}
        conversations={s.read.data?.talks} canMention={canMention} onAct={(what, fn) => void s.act(what, fn)} />
    </div>
  );
  const t = SAY();
  const nobody = !!s.read.data && !splitTalks(s.talks).people.length && !s.contacts.length;
  // This computer's managers are those of the project list; with none of a listed project, they or the projects may not be read yet.
  const { model, rows } = useSidebarModel(now);
  const own = ownRows(model, rows, now);
  const place = peers && own.some((r) => r.choice.project) ? placeNames(peers, own, now) : undefined;
  const empty = panel
    ? <EmptyState size="compact" icon={Users} title={t.noPeople} line={t.how} action={{ label: t.connect, href: INVITE_HREF }} />
    : <NothingNow>{t.noPeopleShort} <a href={INVITE_HREF} className="underline">{t.connect}</a></NothingNow>;
  return (
    <div className="flex min-w-0 flex-col gap-4 [&>section+section]:border-t [&>section+section]:pt-4">
      <StaleNote what={t.stale} facts={s.read} onRetry={() => void s.read.reload()} />
      {s.problem && <p role="alert" className="text-xs break-words text-tone-danger-fg">{s.problem}</p>}
      {((!s.read.data && !s.read.fail) || (nobody && !s.chatsRead)) && <p role="status" aria-busy className="text-xs text-muted-foreground">{t.unchecked}</p>}
      {peers && <ReachList peers={peers} own={own.filter((r) => !r.archived)} now={now} canMention={canMention} conversations={s.read.data?.talks ?? []} />}
      <TalkParts talks={s.talks} now={now} panel={panel} place={place} asking={contacts(s.contacts.filter((c) => c.state === "pending"))}
        others={contacts(s.contacts.filter((c) => c.state !== "pending"))} empty={nobody && s.chatsRead && empty} />
      {panel && <ShowMore left={0} onMore={() => {}} seeAll={{ href: hashHref(INBOX_PATH), label: t.inbox }} />}
    </div>
  );
}

/** `talks`: the open ones. Always worth its place once the managers and people were read: they are how he reaches everybody. A phone that may not read them has only its talks. */
export const peopleFacts = ({ peers, talks, contacts, ...read }: Omit<DockFacts, "content" | "still"> & { peers: PeersOverview | null; talks: readonly Conversation[]; contacts: readonly PeerContact[] }): DockFacts =>
  ({ content: peers !== null || talks.length > 0, still: talks.length === 0 && asking(contacts) === 0, ...read });

/** The People card: on screen until he hides it himself. */
export function usePeopleCard(on: boolean): CardView {
  const s = usePeople(on);
  const open = openTalks(s.talks);
  const count = !s.read.data || s.read.fail ? undefined : peopleCount(open, s.contacts);
  return {
    facts: peopleFacts({ peers: s.read.data?.peers ?? null, talks: open, contacts: s.contacts, loading: on && !s.read.data && !s.read.fail, fail: s.read.fail, okAt: s.read.okAt }),
    count, meta: peopleMeta(open, s.contacts, !!s.read.data && s.chatsRead), privateMeta: true, unread: SAY().unchecked, body: <PeopleBody s={s} />,
  };
}

/** The expanded layer: every conversation and everybody, with its own reading. */
export function PeoplePanel() {
  return <PeopleBody s={usePeople(true)} panel />;
}
