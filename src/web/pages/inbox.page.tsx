import { useCallback, useEffect, useRef, useState } from "react";
import { Check, CircleHelp, MessagesSquare, PenSquare, Users } from "lucide-react";
import { words } from "../../lang/lang.ts";
import { notChecked } from "@/components/workspace.team.tsx";
import { ApiWriteError } from "@/lib/api.write.ts";
import { ManagersApiError } from "@/lib/managers.client.ts";
import { failOf } from "@/lib/workspace.dock.read.ts";
import { EmptyState } from "@/components/empty.state.tsx";
import { InboxFeedback } from "@/components/inbox.feedback.tsx";
import { ConversationFace, InboxChips, InboxList, listHref, rowLine } from "@/components/inbox.list.tsx";
import { InboxNew, newTargets } from "@/components/inbox.new.tsx";
import { InboxPeople } from "@/components/inbox.people.tsx";
import { InboxThread } from "@/components/inbox.thread.tsx";
import { PeopleList } from "@/components/people.list.tsx";
import { PeopleThread } from "@/components/people.thread.tsx";
import { RemoteOnly } from "@/components/remote.only.tsx";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { COULDNT } from "@/lib/error.copy.ts";
import { LIST_SAY, PAGE_SAY } from "@/lib/inbox.words.ts";
import { useNewCount } from "@/lib/feedback.client.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { NAV_ICON } from "@/lib/icon.map.ts";
import { CODE_HREF, INVITE_HREF, loadConversations, peopleRows, personHref, personOf, type InboxLoad } from "@/lib/inbox.conversations.ts";
import { FILTERS, needsCount, needsYou, rowName, sortRows, type InboxFilter } from "@/lib/inbox.view.ts";
import { isTyping } from "@/lib/memory.model.ts";
import { fetchPeers, type PeersOverview } from "@/lib/peers.client.ts";
import { heldKey, peek } from "@/lib/api.store.ts";
import { useHeld } from "@/lib/held.use.ts";
import { usePeopleChat } from "@/lib/people.use.ts";
import { startVisiblePoll } from "@/lib/poll.visible.ts";
import { publishNeeds } from "@/lib/use.nav.live.ts";
import { useNavPresenceValue } from "@/lib/use.nav.presence.ts";
import { TelegramView } from "@/pages/telegram.page.tsx";

export const INBOX_POLL_MS = 5_000;

const SAY = words(
  { partUnread: "Part of the inbox could not be read, so something may need you.", away: "Couldn't load the inbox. The app is not answering; it tries again by itself.", broke: "Couldn't load the inbox. Something went wrong." },
  { partUnread: "Sebagian Inbox tidak bisa dibaca, jadi mungkin ada yang perlu Anda.", away: "Tidak bisa memuat Inbox. Aplikasi tidak menjawab; dicoba lagi otomatis.", broke: "Tidak bisa memuat Inbox. Ada yang salah." },
);

/** The page's own failed load: plain words to read (`text`), the exception's own for the tooltip (`raw`). */
export function loadError(e: unknown): { text: string; raw: string } {
  const raw = e instanceof Error ? e.message : String(e);
  if (failOf(e).offline) return { text: SAY().away, raw };
  const said = (e instanceof ManagersApiError && !e.unanswered) || e instanceof ApiWriteError;
  return { text: said ? COULDNT()(PAGE_SAY().load, e.serverMessage) : SAY().broke, raw };
}

export interface InboxAddress {
  c: string | null;
  show: InboxFilter;
  people: boolean;
  /** The code of a join link; "" opens the empty form. */
  join?: string;
  add: boolean;
  /** New message is open; `to` is a handle chosen elsewhere. */
  compose: boolean;
  to?: string;
}

/** Everything the page shows comes from the address, so links, Back and reload work. */
export function inboxAddress(params: URLSearchParams): InboxAddress {
  const show = FILTERS.find((f) => f.value === params.get("show"))?.value ?? "all";
  const fresh = params.get("new");
  return {
    c: params.get("c"), show, add: params.has("add"), join: params.get("join") ?? undefined,
    people: ["people", "join", "add"].some((k) => params.has(k)),
    compose: fresh !== null, to: fresh && fresh !== "1" ? fresh : undefined,
  };
}

export const composeHref = (show: InboxFilter, to = "1"): string => hashHref("/inbox", { show: show === "all" ? undefined : show, new: to });
/** People over whatever is open: closing it leads back there. */
export const peopleHref = (show: InboxFilter, c?: string): string => hashHref("/inbox", { show: show === "all" ? undefined : show, c, people: "1" });
export { CODE_HREF, INVITE_HREF };

export type InboxKey = "down" | "up" | "new" | "search" | "back";
const KEYS: Record<string, InboxKey> = { j: "down", k: "up", n: "new", "/": "search", Escape: "back" };

/** The Inbox's single keys; none while typing or with a modifier held. Enter is the focused row's own. */
export function inboxKey(e: { key: string; metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean }, typing: boolean): InboxKey | null {
  return typing || e.metaKey || e.ctrlKey || e.altKey ? null : KEYS[e.key] ?? null;
}

/** The row to focus after J or K: from nothing, J takes the first and K the last; the ends hold. */
export const nextRow = (at: number, step: 1 | -1, length: number): number =>
  at < 0 ? (step > 0 ? 0 : length - 1) : Math.min(length - 1, Math.max(0, at + step));

function moveRow(root: HTMLElement | null, step: 1 | -1) {
  const rows = [...(root?.querySelectorAll<HTMLElement>("[data-inbox-row]") ?? [])];
  const at = rows.indexOf(document.activeElement as HTMLElement);
  // From nothing focused, start at the open conversation.
  rows[nextRow(at < 0 ? rows.findIndex((r) => r.ariaCurrent === "true") : at, step, rows.length)]?.focus();
}

/** An open menu or dialog takes the keys: Esc closes it, not the conversation behind it. */
const OVERLAY = "dialog:modal, [popover='']:popover-open, [popover=auto]:popover-open";

/** True when there is no friend and no Telegram yet: the page then explains how to start. */
export const isFirstRun = (data: InboxLoad, peers: PeersOverview | null): boolean =>
  peers !== null && !peers.contacts.some((c) => c.trust !== "mine") && !data.conversations.some((c) => c.group === "friend" || c.group === "telegram");

/** Where "New message" leads: to the connect step while New message would have nothing at all to show. */
export function newMessageHref(peers: PeersOverview | null, show: InboxFilter): string {
  if (!peers) return composeHref(show);
  const { groups, unavailable } = newTargets(peers);
  return groups.length || unavailable.length ? composeHref(show) : INVITE_HREF;
}

/** The header's button steps back while the first-run card carries the page's one main action. */
export const headerIsSecondary = (data: InboxLoad | null, peers: PeersOverview | null): boolean =>
  !!data && !data.failed.length && isFirstRun(data, peers) && !data.conversations.some(needsYou);

/** Conversations named beside "2 need you". */
const NEED_SHOWN = 3;

/** The pane with nothing chosen. */
export function NothingChosen({ data, peers, show, unread }: { data: InboxLoad; peers: PeersOverview | null; show: InboxFilter; /** The page's own load failed. */ unread?: boolean }) {
  const need = sortRows(data.conversations).filter(needsYou);
  if (need.length > 0) {
    return (
      <section aria-label={PAGE_SAY().needs} className="flex flex-col gap-3">
        <h2 className="text-center text-base font-semibold">{PAGE_SAY().needYou(need.length)}</h2>
        <ul className="flex flex-col gap-2">
          {need.slice(0, NEED_SHOWN).map((c) => (
            <li key={c.id}>
              <a href={listHref(show, c.id)} className="focus-ring flex min-h-14 min-w-0 items-center gap-3 rounded-lg border bg-card px-3 py-2 hover:bg-accent/50">
                <ConversationFace c={c} />
                <span className="flex min-w-0 flex-col">
                  <span className="truncate text-sm font-medium">{rowName(c)}</span>
                  <span className="truncate text-xs text-muted-foreground">{rowLine(c)}</span>
                </span>
              </a>
            </li>
          ))}
        </ul>
        {need.length > NEED_SHOWN && <a href={listHref("needs")} className="focus-ring self-center rounded-md px-2 py-1 text-sm text-muted-foreground underline max-md:min-h-11">{PAGE_SAY().seeAll(need.length)}</a>}
      </section>
    );
  }
  if (unread || data.failed.length > 0) return <EmptyState title={notChecked()} size="compact" icon={CircleHelp} line={SAY().partUnread} />;
  if (isFirstRun(data, peers)) {
    return <EmptyState title={PAGE_SAY().noPeople} size="compact" icon={Users} line={PAGE_SAY().noPeopleLine} className="max-sm:[&_a]:min-h-11"
      action={{ label: PAGE_SAY().connect, href: INVITE_HREF }} secondary={{ label: PAGE_SAY().haveCode, href: CODE_HREF }} />;
  }
  return <EmptyState title={PAGE_SAY().allClear} size="compact" icon={Check} line={PAGE_SAY().allClearLine} action={{ label: PAGE_SAY().newMessage, href: newMessageHref(peers, show) }} />;
}

const PANE = "flex min-h-0 min-w-0 flex-col";

/** `#/inbox`: the list of conversations beside the open one; on a phone one at a time. Its panes scroll, the page does not (app.tsx). */
export function InboxPage({ dataVersion, params }: { dataVersion: number; params: URLSearchParams }) {
  // Private messages: held between pages only (view.tab.allow.ts lists none of these names).
  const { data = null, hold: holdData } = useHeld<InboxLoad>("page:inbox");
  const { data: peers = null, hold: holdPeers } = useHeld<PeersOverview>("page:inbox.peers");
  const [error, setError] = useState<ReturnType<typeof loadError> | null>(null);
  const at = inboxAddress(params);
  const { chats } = usePeopleChat();
  const newReports = useNewCount(dataVersion);
  // Reports only have a place here on a computer with a reader token.
  const feedbackNew = useNavPresenceValue().feedback ? newReports ?? 0 : undefined;
  const root = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const peopleRef = useRef<HTMLButtonElement>(null);

  const load = useCallback(async () => {
    try {
      const next = await loadConversations();
      // A part that did not answer keeps the rows it showed before, so the list never flickers.
      const prev = peek(heldKey("page:inbox"))?.data as InboxLoad | undefined;
      holdData(prev && next.failed.length ? { ...next, conversations: [...next.conversations, ...prev.conversations.filter((p) => !next.conversations.some((n) => n.id === p.id))] } : next);
      setError(null);
    } catch (e) {
      setError(loadError(e));
    }
  }, [holdData]);
  useEffect(() => { void load(); }, [load, dataVersion]);
  useEffect(() => startVisiblePoll(load, INBOX_POLL_MS), [load]);
  useEffect(() => { if (data) publishNeeds(needsCount(data.conversations)); }, [data]);
  // Only the first-run text and where New message leads need the contacts; the dialogs read their own.
  const loadPeers = useCallback(async () => {
    try {
      holdPeers(await fetchPeers());
    } catch (e) {
      console.warn(`inbox: contacts not loaded: ${e instanceof Error ? e.message : String(e)}`);
    }
  }, [holdPeers]);
  useEffect(() => { void loadPeers(); }, [loadPeers, dataVersion, at.people]);
  const newHref = newMessageHref(peers, at.show);
  // With nobody to write to, keep looking, so the page changes by itself when someone joins.
  const alone = newHref === INVITE_HREF;
  useEffect(() => (alone ? startVisiblePoll(loadPeers, INBOX_POLL_MS) : undefined), [alone, loadPeers]);

  const go = (hash: string) => { location.hash = hash; };
  const home = listHref(at.show);
  const under = listHref(at.show, at.c ?? undefined);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const hit = inboxKey(e, isTyping(e.target));
      if (!hit || e.defaultPrevented || document.querySelector(OVERLAY)) return;
      if (hit === "down" || hit === "up") moveRow(root.current, hit === "down" ? 1 : -1);
      else if (hit === "new") go(newHref);
      else if (hit === "search") searchRef.current?.focus();
      else if (at.c || at.compose) go(home);
      else return;
      e.preventDefault();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [at.show, at.c, at.compose, home, newHref]);
  // The panel is removed, not closed, so its focus is handed back to the button that opens it.
  const wasPeople = useRef(at.people);
  useEffect(() => {
    if (wasPeople.current && !at.people && document.activeElement === document.body) peopleRef.current?.focus();
    wasPeople.current = at.people;
  }, [at.people]);

  if (data?.refused) return <div className="p-4"><RemoteOnly what="Inbox" /></div>;
  // The private chats join the list here, on the page only: the counts, "Needs you" and the message search never see them.
  const items = [...(data?.conversations ?? []), ...peopleRows(chats ?? [])];
  const feedback = at.show === "feedback" && !at.compose;
  const chat = at.show === "chat";
  const person = personOf(at.c);
  // On a phone the pane takes the screen once something is open, and on a first run with an empty list (the chat list has its own words for that).
  const paneOpen = !!at.c || at.compose || (!!data && !data.conversations.length && !chats?.length && !feedback && !chat);
  const listClass = cn(PANE, "border-r pt-2 max-md:border-r-0", paneOpen && "max-md:hidden");
  const paneClass = cn(PANE, !paneOpen && "max-md:hidden");
  const openConversation = (id: string) => { go(listHref(at.show, id)); void load(); };
  const openPerson = (device: string) => go(personHref(device));
  const thread = at.c && /^[tw]:/.test(at.c) ? at.c.slice(2) : null;

  const pane = at.compose ? <InboxNew key={at.to ?? "new"} conversations={items} handle={at.to} onPerson={openPerson} onOpen={openConversation} onClose={() => go(home)} />
    : person ? <PeopleThread device={person} onBack={() => go(home)} backClass="md:hidden" />
    : chat ? <div className="flex flex-1 items-center justify-center bg-muted/50"><EmptyState size="compact" icon={MessagesSquare} title={PAGE_SAY().chooseChat} line={PAGE_SAY().chooseChatLine} /></div>
    : at.c === "telegram" ? <TelegramView onBack={() => go(home)} />
    : thread ? <InboxThread key={thread} id={thread} onBack={() => go(home)} onChanged={() => void load()} />
    : data ? <div className="min-h-0 flex-1 overflow-y-auto"><div className="mx-auto flex min-h-full w-full max-w-md flex-col justify-center p-4"><NothingChosen data={data} peers={peers} show={at.show} unread={!!error} /></div></div> : null;

  return (
    <div ref={root} data-companion-clear="" className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header className={cn("flex shrink-0 items-center gap-2 border-b px-3 py-2", (at.c || at.compose) && "max-md:hidden")}>
        <h1 className="flex min-w-0 flex-1 items-center gap-2 text-title font-semibold">
          <NAV_ICON.messages aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span className="truncate">Inbox</span>
        </h1>
        <Button ref={peopleRef} type="button" variant="outline" size="sm" className="max-md:min-h-11" aria-haspopup="dialog" onClick={() => go(peopleHref(at.show, at.c ?? undefined))}><Users aria-hidden />{PAGE_SAY().people}</Button>
        <Button type="button" variant={!error && headerIsSecondary(data, peers) ? "outline" : "default"} size="sm" className="max-md:min-h-11 max-md:min-w-11" aria-label={PAGE_SAY().newMessage} title={PAGE_SAY().newMessageKey} onClick={() => go(newHref)}>
          <PenSquare aria-hidden /><span className="max-sm:sr-only">{PAGE_SAY().newMessage}</span>
        </Button>
      </header>
      {[...(error ? [error] : []), ...(data?.failed.map((f) => ({ text: COULDNT()(PAGE_SAY().read(f), PAGE_SAY().noAnswer), raw: undefined })) ?? [])].map(({ text, raw }) => (
        <div key={text} role="alert" title={raw} className="flex shrink-0 flex-wrap items-center gap-2 border-b px-3 py-1 text-sm text-tone-danger-fg">{text}<Button size="sm" variant="outline" className="min-h-11" onClick={() => void load()}>{PAGE_SAY().tryAgain}</Button></div>
      ))}
      <div className="grid min-h-0 flex-1 grid-cols-1 grid-rows-1 md:grid-cols-[minmax(17rem,23rem)_minmax(0,1fr)]">
        {feedback ? (
          <InboxFeedback current={at.c} chips={<InboxChips items={items} show={at.show} feedbackNew={feedbackNew} />} listClass={listClass} paneClass={paneClass} />
        ) : (
          <>
            <div className={listClass}>
              {chat ? (
                <>
                  <InboxChips items={items} show={at.show} feedbackNew={feedbackNew} />
                  <PeopleList current={person} onOpen={openPerson} inviteHref={INVITE_HREF} codeHref={CODE_HREF} className="h-auto flex-1 border-t" />
                </>
              ) : !data && !error ? <p role="status" className="px-3 text-sm text-muted-foreground">{PAGE_SAY().loading}</p>
                : <InboxList items={items} show={at.show} current={at.c ?? undefined} feedbackNew={feedbackNew} searchRef={searchRef} unread={!!error || !!data?.failed.length} />}
            </div>
            <section aria-label={LIST_SAY().conversation} className={paneClass}>{pane}</section>
          </>
        )}
      </div>
      {at.people && (
        <InboxPeople join={at.join} add={at.add} onUsed={() => location.replace(peopleHref(at.show, at.c ?? undefined))} onClose={() => go(under)}
          onWrite={({ device, threadId, handle }) => (device ? openPerson(device) : threadId ? openConversation(`t:${threadId}`) : go(composeHref(at.show, handle)))} />
      )}
    </div>
  );
}
