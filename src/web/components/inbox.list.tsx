import { useEffect, useState, type Ref } from "react";
import { BellOff, Lock, Search, Send } from "lucide-react";
import { ManagerAvatar, animalOf } from "@/components/manager.avatar.tsx";
import { PeopleFace } from "@/components/people.list.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Input } from "@/components/ui/input.tsx";
import { ScrollFade } from "@/components/ui/scroll.fade.tsx";
import { cn } from "@/lib/cn.ts";
import type { ToneKey } from "@/lib/color.tokens.ts";
import { couldnt } from "@/lib/error.copy.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { personOf, type Conversation } from "@/lib/inbox.conversations.ts";
import { filterRows, FILTERS, needsYou, rowName, rowText, searchRows, snippet, sortRows, type InboxFilter } from "@/lib/inbox.view.ts";
import { PEERS_PATH } from "@/lib/peers.client.ts";
import { apiJson } from "@/lib/workspace.files.ts";

const SEARCH_DEBOUNCE_MS = 300;
/** A row of the list pane; the open one is tinted with a bar on its left edge. */
export const INBOX_ROW = "focus-ring-inset relative flex min-h-11 items-center gap-3 px-3 py-2 hover:bg-accent/50 aria-[current=true]:bg-tone-info-bg aria-[current=true]:before:absolute aria-[current=true]:before:inset-y-0 aria-[current=true]:before:left-0 aria-[current=true]:before:w-[3px] aria-[current=true]:before:bg-tone-info-fg";

/** `#/inbox?show=&c=`; "all" and no conversation are left out of the address. */
export const listHref = (show: InboxFilter, c?: string): string => hashHref("/inbox", { show: show === "all" ? undefined : show, c });

/** The one state a row shows as a chip; an "Asks: …" line already says its state. */
export function rowState(c: Conversation): { tone: ToneKey; label: string } | null {
  if (c.ask) return null;
  const text = rowText(c);
  if (text === "Replying…" || text === "Reading…") return { tone: "info", label: text };
  if (text === "Paused") return { tone: "warning", label: text };
  if (text === "Not answered") return { tone: "danger", label: text };
  return c.waiting > 0 ? { tone: "warning", label: "Waiting" } : null;
}

/** The second line of a row: who said what when the chip already says the state, and never a member count. */
export function rowLine(c: Conversation): string {
  const text = rowText(c);
  if (rowState(c)?.label === text) return c.last ? `${c.last.who.name}: ${c.last.text || "sent a file"}` : "";
  return !c.ask && !c.last && c.kind === "thread" ? "No messages yet" : text;
}

/** An animal's face, else the first letter of the name. Decoration: the name is written beside it. */
export function Face({ animal, name, size = 36 }: { animal?: string | null; name: string; size?: number }) {
  return (
    <span aria-hidden className="shrink-0">
      {animalOf(animal) ? <ManagerAvatar animal={animal} call={name} size={size} /> : (
        <span style={{ width: size, height: size, fontSize: size * 0.4 }} className="flex items-center justify-center rounded-full bg-muted font-semibold text-muted-foreground">{(name.trim().charAt(0) || "?").toUpperCase()}</span>
      )}
    </span>
  );
}

/** Who a conversation is with: the first one's face, or the Telegram mark. */
export function ConversationFace({ c }: { c: Conversation }) {
  if (c.kind === "telegram") return <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground"><Send className="size-4" /></span>;
  const device = personOf(c.id);
  if (device) return <PeopleFace chat={{ device, name: c.title, nickname: null }} size={36} />;
  return <Face animal={c.people[0]?.animal} name={rowName(c)} />;
}

/** True when `id` names this row; a request without a thread here is "w:", and a notice links to it as "t:". */
const isOpen = (c: Conversation, id: string | undefined): boolean => c.id === id || (c.threadId !== undefined && id === `t:${c.threadId}`);

/** The sign on a chat between people. */
const PRIVATE = "Private: your managers don't see this";

/** One conversation: face, who, what, how new, what it needs. Every name and text was written elsewhere: plain text nodes only. */
function Row({ c, current, show }: { c: Conversation; current: boolean; show: InboxFilter }) {
  const state = rowState(c);
  const line = rowLine(c);
  return (
    <li data-drive={c.kind === "person" ? "private" : undefined}>
      <a href={listHref(show, c.id)} data-inbox-row data-companion-row="" aria-current={current ? "true" : undefined} className={INBOX_ROW}>
        <ConversationFace c={c} />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-baseline gap-2">
            <span className={cn("min-w-0 flex-1 truncate text-sm", c.unread > 0 && "font-bold")}>{rowName(c)}</span>
            {c.kind === "person" && <span role="img" aria-label={PRIVATE} title={PRIVATE} className="shrink-0 self-center text-muted-foreground"><Lock aria-hidden className="size-3" /></span>}
            <span className="shrink-0 text-xs text-muted-foreground">{c.lastAt === null ? null : <RelativeTime iso={new Date(c.lastAt).toISOString()} />}</span>
          </span>
          <span className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
            <span className={cn("min-w-0 flex-1 truncate", c.ask ? "text-tone-warning-fg" : c.unread > 0 && "font-medium text-foreground")}>{line}</span>
            {state && <ToneBadge tone={state.tone}>{state.label}</ToneBadge>}
            {c.muted && <span role="img" aria-label="Muted" title="Muted"><BellOff aria-hidden className="size-3.5" /></span>}
            {c.unread > 0 && (
              <span role="img" aria-label={`${c.unread} unread`} className="inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-primary px-1.5 font-medium text-primary-foreground">{c.unread}</span>
            )}
          </span>
        </span>
      </a>
    </li>
  );
}

/** All and Needs you always show, the chosen one too; the rest only when there is something under them. */
const ALWAYS: readonly InboxFilter[] = ["all", "needs"];

/** The filter chips on one line, each with its count. `feedbackNew`: new reports, or undefined on a computer that reads none. */
export function InboxChips({ items, show, feedbackNew }: { items: readonly Conversation[]; show: InboxFilter; feedbackNew?: number }) {
  const chips = FILTERS.map((f) => ({ ...f, count: f.value === "feedback" ? feedbackNew : filterRows(items, f.value).length }))
    .filter((f) => ALWAYS.includes(f.value) || f.value === show || (f.value === "feedback" ? f.count !== undefined : f.count));
  return (
    <ScrollFade keep="[aria-current=true]" keepKey={`${show} ${chips.map((f) => f.count ?? "").join()}`} className="shrink-0 pb-2">
      <nav aria-label="Filter conversations" className="flex w-max gap-1 px-3 py-0.5">
        {chips.map((f) => (
          <a key={f.value} href={listHref(f.value)} aria-current={f.value === show ? "true" : undefined}
            className="focus-ring inline-flex min-h-8 shrink-0 scroll-mx-6 items-center gap-1.5 rounded-full border px-2.5 text-xs whitespace-nowrap max-md:min-h-11 font-medium text-muted-foreground hover:bg-accent/50 aria-[current=true]:border-tone-info-border aria-[current=true]:bg-tone-info-bg aria-[current=true]:text-tone-info-fg">
            {f.label}{f.count ? <span className="tabular-nums">{f.count}</span> : null}
          </a>
        ))}
      </nav>
    </ScrollFade>
  );
}

/** Rows under "Needs you" first, then the rest; a filter that only holds one of the two shows no heading for it. */
export function InboxRows({ items, show, current }: { items: readonly Conversation[]; show: InboxFilter; current?: string }) {
  const sorted = sortRows(items);
  const need = sorted.filter(needsYou);
  const rest = sorted.filter((c) => !needsYou(c));
  const list = (label: string, rows: Conversation[]) => (
    <ul aria-label={label} className="divide-y border-t">{rows.map((c) => <Row key={c.id} c={c} current={isOpen(c, current)} show={show} />)}</ul>
  );
  const heading = (text: string) => <h2 className="border-t bg-muted/40 px-3 py-1 text-xs font-semibold text-muted-foreground uppercase">{text}</h2>;
  if (!need.length) return list("Conversations", rest);
  return <>{heading("Needs you")}{list("Needs you", need)}{rest.length > 0 && <>{heading("Recent")}{list("Recent", rest)}</>}</>;
}

/** A message the server found (GET /api/peers/search); title, sender and text are other devices' words. */
export interface MessageHit { id: string; threadId: string; device: string; title: string; from: string; text: string }

export function MessageHits({ hits, show, query = "" }: { hits: readonly MessageHit[]; show: InboxFilter; query?: string }) {
  return (
    <>
      <h2 className="border-t bg-muted/40 px-3 py-1 text-xs font-semibold text-muted-foreground uppercase">In messages</h2>
      {hits.length === 0 ? <p role="status" className="px-3 py-2 text-sm text-muted-foreground">No message holds that text.</p> : (
        <ul aria-label="Messages found" className="divide-y border-t">
          {hits.map((h) => (
            <li key={`${h.device}:${h.id}`}>
              <a href={listHref(show, `t:${h.threadId}`)} data-inbox-row data-companion-row="" className="focus-ring-inset flex min-h-11 min-w-0 flex-col justify-center px-3 py-2 hover:bg-accent/50">
                <span className="truncate text-xs text-muted-foreground">{h.from} · {h.title || "Conversation"}</span>
                <span className="line-clamp-2 text-sm [overflow-wrap:anywhere]">{snippet(h.text, query)}</span>
              </a>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** Message hits for `query`, asked for a moment after typing stops; null while there is nothing to show. */
function useMessageSearch(query: string): { hits: MessageHit[] | null; error: string | null } {
  const [state, setState] = useState<{ query: string; hits: MessageHit[] | null; error: string | null }>({ query: "", hits: null, error: null });
  const q = query.trim();
  useEffect(() => {
    if (!q) return;
    let live = true;
    const timer = setTimeout(() => {
      apiJson<{ hits: MessageHit[] }>("GET", `${PEERS_PATH}/search?q=${encodeURIComponent(q)}`).then(
        (r) => { if (live) setState({ query: q, hits: r.hits, error: null }); },
        (e: unknown) => { if (live) setState({ query: q, hits: null, error: couldnt("search the messages", e instanceof Error ? e.message : String(e)) }); },
      );
    }, SEARCH_DEBOUNCE_MS);
    return () => { live = false; clearTimeout(timer); };
  }, [q]);
  return q && state.query === q ? state : { hits: null, error: null };
}

interface Props { items: readonly Conversation[]; show: InboxFilter; current?: string; feedbackNew?: number; searchRef?: Ref<HTMLInputElement> }

/** The list pane: search on top, the filter chips, then the conversations. Names filter at once, message text comes from the server. */
export function InboxList({ items, show, current, feedbackNew, searchRef }: Props) {
  const [query, setQuery] = useState("");
  const { hits, error } = useMessageSearch(query);
  const rows = searchRows(filterRows(items, show), query);
  return (
    <>
      <div role="search" className="relative shrink-0 px-3 pb-2">
        <Search aria-hidden className="pointer-events-none absolute top-2.5 left-5.5 size-4 text-muted-foreground max-md:top-3.5" />
        <Input ref={searchRef} type="search" aria-label="Search conversations and messages" placeholder="Search" value={query} maxLength={100}
          onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") { setQuery(""); e.currentTarget.blur(); } }} className="pl-8 max-md:min-h-11" />
      </div>
      <InboxChips items={items} show={show} feedbackNew={feedbackNew} />
      <div className="min-h-0 flex-1 overflow-y-auto max-md:pb-20">
        {rows.length > 0 ? <InboxRows items={rows} show={show} current={current} />
          : <p role="status" className="border-t px-3 py-4 text-sm text-muted-foreground">{query.trim() ? "No name matches." : show === "needs" ? "Nothing needs you." : items.length ? "Nothing here." : "No conversations yet."}</p>}
        {error && <p role="alert" className="px-3 py-2 text-sm text-tone-danger-fg">{error}</p>}
        {hits && <MessageHits hits={hits} show={show} query={query} />}
      </div>
    </>
  );
}
