import { useEffect, useState, type Ref } from "react";
import { BellOff, CircleHelp, Clock, Lock, Search, Send, type LucideIcon } from "lucide-react";
import { ActMark } from "@/components/act.mark.tsx";
import type { Act } from "@/lib/act.ts";
import { FilterChips } from "@/components/filter.chips.tsx";
import { SearchField } from "@/components/search.field.tsx";
import { LIST_SAY } from "@/lib/inbox.words.ts";
import { ManagerAvatar, hasFace } from "@/components/manager.avatar.tsx";
import { PeopleFace } from "@/components/people.list.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { notChecked } from "@/components/workspace.team.tsx";
import { ScrollFade } from "@/components/ui/scroll.fade.tsx";
import { cn } from "@/lib/cn.ts";
import type { ToneKey } from "@/lib/color.tokens.ts";
import { COULDNT } from "@/lib/error.copy.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { personOf, type Conversation } from "@/lib/inbox.conversations.ts";
import { filterRows, FILTERS, lastSaid, needsYou, rowName,rowText, searchRows, snippet, sortRows, type InboxFilter } from "@/lib/inbox.view.ts";
import { PEERS_PATH } from "@/lib/peers.client.ts";
import { apiJson } from "@/lib/workspace.files.ts";

const SEARCH_DEBOUNCE_MS = 300;
const LIST_HEADING = "flex items-center gap-1.5 bg-muted/40 px-3 py-1 text-xs font-semibold text-muted-foreground uppercase";
/** A row of the list pane; the open one is tinted and in stronger text. */
export const INBOX_ROW = "focus-ring-inset relative flex min-h-11 items-center gap-3 px-3 py-2 hover:bg-accent/50 aria-[current=true]:bg-tone-info-bg aria-[current=true]:font-semibold aria-[current=true]:hover:bg-tone-info-bg";

/** `#/inbox?show=&c=`; "all" and no conversation are left out of the address. */
export const listHref = (show: InboxFilter, c?: string): string => hashHref("/inbox", { show: show === "all" ? undefined : show, c });

/** The one state a row shows as a chip; an "Asks: …" line already says its state. */
export function rowState(c: Conversation): { tone: ToneKey; label: string } | null {
  if (c.ask) return null;
  const text = rowText(c);
  const t = LIST_SAY();
  if (text === t.replying || text === t.reading) return { tone: "info", label: text };
  if (text === t.paused) return { tone: "warning", label: text };
  if (text === t.notAnswered) return { tone: "danger", label: text };
  return c.waiting > 0 ? { tone: "warning", label: t.waiting } : null;
}

const stateAct = ({ tone, label }: { tone: ToneKey; label: string }): Act => (tone === "info" ? "think" : tone === "danger" ? "failed" : label === LIST_SAY().paused ? "paused" : "you");

/** The second line of a row: who said what when the chip already says the state, and never a member count. */
export function rowLine(c: Conversation): string {
  const text = rowText(c);
  if (rowState(c)?.label === text) return c.last ? lastSaid(c.last) : "";
  return !c.ask && !c.last && c.kind === "thread" ? LIST_SAY().noMessages : text;
}

/** A manager's face, else the first letter of the name. Decoration: the name is written beside it. */
export function Face({ animal, name, size = 36 }: { animal?: string | null; name: string; size?: number }) {
  return (
    <span aria-hidden className="shrink-0">
      {hasFace(animal) ? <ManagerAvatar animal={animal} call={name} size={size} /> : (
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
            {c.kind === "person" && <span role="img" aria-label={LIST_SAY().private} title={LIST_SAY().private} className="shrink-0 self-center text-muted-foreground"><Lock aria-hidden className="size-3" /></span>}
            <span className="shrink-0 text-xs text-muted-foreground">{c.lastAt === null ? null : <RelativeTime iso={new Date(c.lastAt).toISOString()} />}</span>
          </span>
          <span className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
            <span className={cn("min-w-0 flex-1 truncate", c.ask ? "text-tone-warning-fg" : c.unread > 0 && "font-medium text-foreground")}>{line}</span>
            {state && <ToneBadge tone={state.tone} lead={<ActMark act={stateAct(state)} size={12} className="text-current" />}>{state.label}</ToneBadge>}
            {c.muted && <span role="img" aria-label={LIST_SAY().muted} title={LIST_SAY().muted}><BellOff aria-hidden className="size-3.5" /></span>}
            {c.unread > 0 && (
              <span role="img" aria-label={LIST_SAY().unread(c.unread)} className="inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-primary px-1.5 font-medium text-primary-foreground">{c.unread}</span>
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
  const t = LIST_SAY();
  const named: Partial<Record<InboxFilter, string>> = { all: t.all, needs: t.needs, friends: t.friends };
  const chips = FILTERS.map((f) => ({ value: f.value, label: named[f.value] ?? f.label, count: f.value === "feedback" ? feedbackNew : filterRows(items, f.value).length }))
    .filter((f) => ALWAYS.includes(f.value) || f.value === show || (f.value === "feedback" ? f.count !== undefined : f.count));
  if (!items.length && feedbackNew === undefined && show === "all") return null;
  return (
    <ScrollFade keep="[aria-pressed=true]" keepKey={`${show} ${chips.map((f) => f.count ?? "").join()}`} className="shrink-0 pb-2">
      {/* A count of 0 is not written, so "All" and "Needs you" stay in place. */}
      <FilterChips label={t.filter} className="w-max flex-nowrap px-3 py-0.5 whitespace-nowrap" value={show} options={chips.map((f) => ({ ...f, count: f.count || undefined }))}
        onChange={(v) => { location.hash = listHref(v); }} />
    </ScrollFade>
  );
}

/** Rows under "Needs you" first, then the rest; a filter that only holds one of the two shows no heading for it. */
export function InboxRows({ items, show, current }: { items: readonly Conversation[]; show: InboxFilter; current?: string }) {
  const sorted = sortRows(items);
  const need = sorted.filter(needsYou);
  const rest = sorted.filter((c) => !needsYou(c));
  const list = (label: string, rows: Conversation[]) => (
    <ul aria-label={label} className="flex flex-col gap-1">{rows.map((c) => <Row key={c.id} c={c} current={isOpen(c, current)} show={show} />)}</ul>
  );
  const heading = (text: string, Icon: LucideIcon) => <h2 className={LIST_HEADING}><Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />{text}</h2>;
  const t = LIST_SAY();
  if (!need.length) return list(t.conversations, rest);
  return <>{heading(t.needs, CircleHelp)}{list(t.needs, need)}{rest.length > 0 && <>{heading(t.recent, Clock)}{list(t.recent, rest)}</>}</>;
}

/** A message the server found (GET /api/peers/search); title, sender and text are other devices' words. */
export interface MessageHit { id: string; threadId: string; device: string; title: string; from: string; text: string }

export function MessageHits({ hits, show, query = "" }: { hits: readonly MessageHit[]; show: InboxFilter; query?: string }) {
  return (
    <>
      <h2 className={LIST_HEADING}><Search aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />{LIST_SAY().inMessages}</h2>
      {hits.length === 0 ? <p role="status" className="px-3 py-2 text-sm text-muted-foreground">{LIST_SAY().noHit}</p> : (
        <ul aria-label={LIST_SAY().found} className="flex flex-col gap-1">
          {hits.map((h) => (
            <li key={`${h.device}:${h.id}`}>
              <a href={listHref(show, `t:${h.threadId}`)} data-inbox-row data-companion-row="" className="focus-ring-inset flex min-h-11 min-w-0 flex-col justify-center px-3 py-2 hover:bg-accent/50">
                <span className="truncate text-xs text-muted-foreground">{h.from} · {h.title || LIST_SAY().conversation}</span>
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
        (e: unknown) => { if (live) setState({ query: q, hits: null, error: COULDNT()(LIST_SAY().searchMessages, e instanceof Error ? e.message : String(e)) }); },
      );
    }, SEARCH_DEBOUNCE_MS);
    return () => { live = false; clearTimeout(timer); };
  }, [q]);
  return q && state.query === q ? state : { hits: null, error: null };
}

interface Props { items: readonly Conversation[]; show: InboxFilter; current?: string; feedbackNew?: number; searchRef?: Ref<HTMLInputElement>; /** A read failed: an empty list is not known to be empty. */ unread?: boolean }

/** The list pane: search on top, the filter chips, then the conversations. Names filter at once, message text comes from the server. */
export function InboxList({ items, show, current, feedbackNew, searchRef, unread }: Props) {
  const [query, setQuery] = useState("");
  const { hits, error } = useMessageSearch(query);
  const rows = searchRows(filterRows(items, show), query);
  return (
    <>
      <div role="search" className="shrink-0 px-3 pb-2">
        <SearchField ref={searchRef} label={LIST_SAY().search} placeholder={LIST_SAY().searchShort} value={query} onChange={(v) => setQuery(v.slice(0, 100))} />
      </div>
      <InboxChips items={items} show={show} feedbackNew={feedbackNew} />
      <div className="min-h-0 flex-1 overflow-y-auto max-md:pb-20">
        {rows.length > 0 ? <InboxRows items={rows} show={show} current={current} />
          : <p role="status" className="px-3 py-4 text-sm text-muted-foreground">{query.trim() ? LIST_SAY().noName : unread ? notChecked() : show === "needs" ? LIST_SAY().nothingNeeds : items.length ? LIST_SAY().nothingHere : LIST_SAY().noConversations}</p>}
        {error && <p role="alert" className="px-3 py-2 text-sm text-tone-danger-fg">{error}</p>}
        {hits && <MessageHits hits={hits} show={show} query={query} />}
      </div>
    </>
  );
}
