import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { PenSquare, Users } from "lucide-react";
import { EmptyState } from "@/components/empty.state.tsx";
import { InboxFeedback } from "@/components/inbox.feedback.tsx";
import { InboxChips, InboxList, listHref } from "@/components/inbox.list.tsx";
import { InboxNew } from "@/components/inbox.new.tsx";
import { InboxPeople } from "@/components/inbox.people.tsx";
import { InboxThread } from "@/components/inbox.thread.tsx";
import { RemoteOnly } from "@/components/remote.only.tsx";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { couldnt } from "@/lib/error.copy.ts";
import { useNewCount } from "@/lib/feedback.client.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { loadConversations, type InboxLoad } from "@/lib/inbox.conversations.ts";
import { FILTERS, needsCount, needsYou, sortRows, type InboxFilter } from "@/lib/inbox.view.ts";
import { isTyping } from "@/lib/memory.model.ts";
import { fetchPeers, type PeersOverview } from "@/lib/peers.client.ts";
import { startVisiblePoll } from "@/lib/poll.visible.ts";
import { TelegramView } from "@/pages/telegram.page.tsx";

export const INBOX_POLL_MS = 5_000;

export interface InboxAddress {
  c: string | null;
  show: InboxFilter;
  people: boolean;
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
export const PEOPLE_HREF = "#/inbox?people=1";
export const INVITE_HREF = "#/inbox?people=1&add=1";
export const CODE_HREF = "#/inbox?people=1&add=1&join=";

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
  rows[nextRow(rows.indexOf(document.activeElement as HTMLElement), step, rows.length)]?.focus();
}

/** True when there is no friend and no Telegram yet: the page then explains how to start. */
export const isFirstRun = (data: InboxLoad, peers: PeersOverview | null): boolean =>
  peers !== null && !peers.contacts.some((c) => c.trust !== "mine") && !data.conversations.some((c) => c.group === "friend" || c.group === "telegram");

/** The pane with nothing chosen. */
export function NothingChosen({ data, peers, show }: { data: InboxLoad; peers: PeersOverview | null; show: InboxFilter }) {
  const need = needsCount(data.conversations);
  if (need > 0) {
    const first = sortRows(data.conversations).find(needsYou)!;
    return <EmptyState title={need === 1 ? "1 needs you" : `${need} need you`} size="compact" action={{ label: "Open the first", href: listHref(show, first.id) }} />;
  }
  if (isFirstRun(data, peers)) {
    return <EmptyState title="Talk with a friend's computer" size="compact" line="Send them a code. Once they join, you can message each other."
      action={{ label: "Invite a friend", href: INVITE_HREF }} secondary={{ label: "I have a code", href: CODE_HREF }} />;
  }
  return <EmptyState title="Nothing needs you" size="compact" action={{ label: "New message", href: composeHref(show) }} />;
}

/** The page fills what is left of the window below wherever it starts. */
function useFillHeight() {
  const ref = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(48);
  useLayoutEffect(() => {
    const measure = () => { if (ref.current) setTop(Math.round(ref.current.getBoundingClientRect().top + scrollY)); };
    measure();
    addEventListener("resize", measure);
    return () => removeEventListener("resize", measure);
  });
  return { ref, height: `calc(100dvh - ${top}px)` };
}

const PANE = "flex min-h-0 min-w-0 flex-col";

/** `#/inbox`: the list of conversations beside the open one; on a phone one at a time. */
export function InboxPage({ dataVersion, params }: { dataVersion: number; params: URLSearchParams }) {
  const [data, setData] = useState<InboxLoad | null>(null);
  const [peers, setPeers] = useState<PeersOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const at = inboxAddress(params);
  const feedbackNew = useNewCount(dataVersion);
  const searchRef = useRef<HTMLInputElement>(null);
  const { ref, height } = useFillHeight();

  const load = useCallback(async () => {
    try {
      const next = await loadConversations();
      // A part that did not answer keeps the rows it showed before, so the list never flickers.
      setData((prev) => (prev && next.failed.length ? { ...next, conversations: [...next.conversations, ...prev.conversations.filter((p) => !next.conversations.some((n) => n.id === p.id))] } : next));
      setError(null);
    } catch (e) {
      setError(couldnt("load the inbox", e instanceof Error ? e.message : String(e)));
    }
  }, []);
  useEffect(() => { void load(); }, [load, dataVersion]);
  useEffect(() => startVisiblePoll(load, INBOX_POLL_MS), [load]);
  // Only the first-run text needs the contacts; New message and People read their own.
  useEffect(() => {
    fetchPeers().then(setPeers, (e: unknown) => console.warn(`inbox: contacts not loaded: ${e instanceof Error ? e.message : String(e)}`));
  }, [dataVersion, at.people]);

  const go = (hash: string) => { location.hash = hash; };
  const home = listHref(at.show);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const hit = inboxKey(e, isTyping(e.target));
      if (!hit || e.defaultPrevented) return;
      if (hit === "down" || hit === "up") moveRow(ref.current, hit === "down" ? 1 : -1);
      else if (hit === "new") go(composeHref(at.show));
      else if (hit === "search") searchRef.current?.focus();
      else if (at.c || at.compose || at.people) go(home);
      else return;
      e.preventDefault();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [at.show, at.c, at.compose, at.people, home, ref]);

  if (data?.refused) return <RemoteOnly what="Inbox" />;
  const items = data?.conversations ?? [];
  const feedback = at.show === "feedback" && !at.people && !at.compose;
  // On a phone the pane takes the screen once something is open, and on a first run with an empty list.
  const paneOpen = !!at.c || at.people || at.compose || (!!data && items.length === 0 && !feedback);
  const listClass = cn(PANE, "border-r max-md:border-r-0", paneOpen && "max-md:hidden");
  const paneClass = cn(PANE, !paneOpen && "max-md:hidden");
  const openConversation = (id: string) => { go(listHref(at.show, id)); void load(); };
  const thread = at.c && /^[tw]:/.test(at.c) ? at.c.slice(2) : null;

  const pane = at.people ? (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <InboxPeople join={at.join} add={at.add} onClose={() => go(home)}
        onWrite={({ threadId, handle }) => (threadId ? openConversation(`t:${threadId}`) : go(composeHref(at.show, handle)))} />
    </div>
  ) : at.compose ? <InboxNew key={at.to ?? "new"} conversations={items} handle={at.to} onOpen={openConversation} onClose={() => go(home)} />
    : at.c === "telegram" ? <TelegramView onBack={() => go(home)} />
    : thread ? <InboxThread key={thread} id={thread} onBack={() => go(home)} onChanged={() => void load()} />
    : data ? <div className="m-auto w-full max-w-md p-4"><NothingChosen data={data} peers={peers} show={at.show} /></div> : null;

  return (
    <div ref={ref} style={{ height }} className="-mx-4 -my-6 flex min-h-96 min-w-0 flex-col sm:-mx-6">
      <header className={cn("flex items-center gap-2 border-b px-3 py-2", (at.c || at.compose) && "max-md:hidden")}>
        <h1 className="min-w-0 flex-1 truncate text-xl font-semibold">Inbox</h1>
        <Button type="button" variant="outline" size="sm" className="max-md:min-h-11" aria-pressed={at.people} onClick={() => go(at.people ? home : PEOPLE_HREF)}><Users aria-hidden />People</Button>
        <Button type="button" size="sm" className="max-md:min-h-11 max-md:min-w-11" aria-label="New message" title="New message (N)" onClick={() => go(composeHref(at.show))}>
          <PenSquare aria-hidden /><span className="max-sm:sr-only">New message</span>
        </Button>
      </header>
      {[...(error ? [error] : []), ...(data?.failed.map((f) => couldnt(`read ${f}`, "it did not answer")) ?? [])].map((m) => (
        <div key={m} role="alert" className="flex flex-wrap items-center gap-2 border-b px-3 py-1 text-sm text-tone-danger-fg">{m}<Button size="sm" variant="outline" className="min-h-11" onClick={() => void load()}>Try again</Button></div>
      ))}
      <div className="grid min-h-0 flex-1 grid-cols-1 grid-rows-1 md:grid-cols-[minmax(17rem,23rem)_minmax(0,1fr)]">
        {feedback ? (
          <InboxFeedback current={at.c} chips={<InboxChips items={items} show={at.show} feedbackNew={feedbackNew} />} listClass={cn(listClass, "pt-2")} paneClass={paneClass} />
        ) : (
          <>
            <div className={cn(listClass, "pt-2")}>
              {!data && !error ? <p role="status" className="px-3 text-sm text-muted-foreground">Loading the inbox…</p>
                : <InboxList items={items} show={at.show} current={at.c ?? undefined} feedbackNew={feedbackNew} searchRef={searchRef} />}
            </div>
            <section aria-label="Conversation" className={paneClass}>{pane}</section>
          </>
        )}
      </div>
    </div>
  );
}
