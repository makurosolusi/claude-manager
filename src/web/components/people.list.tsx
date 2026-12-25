import { useState } from "react";
import { BellOff, Check, CheckCheck, CircleAlert, Clock, EyeOff, MessagesSquare, MoreVertical, Paperclip, Search } from "lucide-react";
import type { ChatSummary, SendState } from "../../people/people.types.ts";
import { EmptyState } from "@/components/empty.state.tsx";
import { IconButton } from "@/components/ui/icon.button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { cn } from "@/lib/cn.ts";
import { ROLE_CLASSES } from "@/lib/color.tokens.ts";
import { COULDNT } from "@/lib/error.copy.ts";
import { PEOPLE_SAY } from "@/lib/people.say.ts";
import { useNow } from "@/lib/now.ts";
import type { PeopleStore } from "@/lib/people.store.ts";
import { usePeopleChat } from "@/lib/people.use.ts";
import { badgeText, chatName, lastLine, listTime, NO_CONTACTS, receiptsHint, tickLabel, troubleText } from "@/lib/people.words.ts";
import { whyFailed } from "@/lib/workspace.files.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    muted: "Muted", unread: (n: number) => `${n} unread`, chats: "Chats", search: "Search chats by name", byName: "Search by name", settings: "Chat settings", receipts: "Read receipts",
    loading: "Loading chats", invite: "Invite someone", code: "I have a code", noMatch: (q: string) => `No name matches "${q}".`, newest: "Chats, newest first", change: "change read receipts",
  },
  {
    muted: "Disenyapkan", unread: (n) => `${n} belum dibaca`, chats: "Chat", search: "Cari chat menurut nama", byName: "Cari nama", settings: "Pengaturan chat", receipts: "Tanda sudah dibaca",
    loading: "Memuat chat", invite: "Undang seseorang", code: "Saya punya kode", noMatch: (q) => `Tidak ada nama yang cocok dengan "${q}".`, newest: "Chat, terbaru di atas", change: "mengubah tanda sudah dibaca",
  },
);

/** One or two letters for a name: first letters of its first and last word. */
export function initials(name: string): string {
  const words = name.split(/[\s._-]+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
  const first = (w: string | undefined) => [...(w?.replace(/^[^\p{L}\p{N}]+/u, "") ?? "")][0] ?? "";
  return (first(words[0]) + (words.length > 1 ? first(words.at(-1)) : "")).toUpperCase() || "?";
}

/** The same device always gets the same colour, whatever it is called. */
export const faceColor = (device: string): string => ROLE_CLASSES[[...device].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % ROLE_CLASSES.length]!.badge;

/** Initials on the device's colour. Decoration: the name is written beside it. */
export function PeopleFace({ chat, size = 44 }: { chat: Pick<ChatSummary, "device" | "name" | "nickname">; size?: number }) {
  return (
    <span aria-hidden data-people-face="" style={{ width: size, height: size, fontSize: size * 0.36 }} className={cn("flex shrink-0 items-center justify-center rounded-full border font-semibold select-none", faceColor(chat.device))}>
      {initials(chatName(chat))}
    </span>
  );
}

const TICK = { waiting: Clock, sent: Check, delivered: CheckCheck, read: CheckCheck, failed: CircleAlert } as const;

/** How far one of the owner's messages got: a small sign with its word for screen readers. */
export function PeopleTick({ state, className }: { state: SendState; className?: string }) {
  const Icon = TICK[state];
  return (
    <span role="img" aria-label={tickLabel(state)} title={tickLabel(state)} data-tick={state} className={cn("inline-flex shrink-0", state === "read" ? "text-brand" : state === "failed" ? "text-tone-danger-fg" : "", className)}>
      <Icon aria-hidden className={state === "waiting" ? "size-3" : "size-4"} />
    </span>
  );
}

/** Newest message first, in the order they arrived here (`at` is the writer's clock), then the contacts nobody wrote to yet, by name. */
export function sortChats(chats: readonly ChatSummary[], query = ""): ChatSummary[] {
  const q = query.trim().toLowerCase();
  return chats.filter((c) => !q || chatName(c).toLowerCase().includes(q) || c.name.toLowerCase().includes(q))
    .toSorted((a, b) => (b.last?.seq ?? 0) - (a.last?.seq ?? 0) || chatName(a).localeCompare(chatName(b)));
}

function Row({ chat, current, now, onOpen }: { chat: ChatSummary; current: boolean; now: number; onOpen: () => void }) {
  const { last, unread } = chat;
  const t = SAY();
  return (
    <li>
      <button type="button" onClick={onOpen} aria-current={current ? "true" : undefined} data-people-row={chat.device} data-inbox-row="" data-companion-row=""
        className="focus-ring-inset flex min-h-16 w-full items-center gap-3 px-3 py-2 text-left hover:bg-accent/60 aria-[current=true]:bg-accent">
        <PeopleFace chat={chat} />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-baseline gap-2">
            <span className={cn("min-w-0 flex-1 truncate text-[15px] leading-5", unread > 0 ? "font-semibold" : "font-medium")}>{chatName(chat)}</span>
            {last && <time dateTime={new Date(last.at).toISOString()} className={cn("shrink-0 text-xs tabular-nums", unread > 0 && !chat.muted ? "font-medium text-brand" : "text-muted-foreground")}>{listTime(last.at, now)}</time>}
          </span>
          <span className="flex min-h-5 min-w-0 items-center gap-1 text-[13px] leading-5 text-muted-foreground">
            {last?.mine && last.state && <PeopleTick state={last.state} />}
            {last?.fileName && last.kind === "msg" && <Paperclip aria-hidden className="size-3.5 shrink-0" />}
            <span dir="auto" className={cn("min-w-0 flex-1 truncate text-left", !last && "italic", last && last.kind !== "msg" && "italic")}>{lastLine(last)}</span>
            {chat.muted && <span role="img" aria-label={t.muted} title={t.muted}><BellOff aria-hidden className="size-3.5" /></span>}
            {unread > 0 && (
              <span role="img" aria-label={t.unread(unread)} className={cn("ml-1 inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full px-1.5 text-xs font-semibold tabular-nums", chat.muted ? "bg-muted-foreground text-background" : "bg-brand text-background")}>{badgeText(unread)}</span>
            )}
          </span>
        </span>
      </button>
    </li>
  );
}

const SKELETON_ROWS = [0, 1, 2, 3];
export function PeopleLoading({ label }: { label: string }) {
  return (
    <div role="status" aria-label={label} className="flex flex-col">
      {SKELETON_ROWS.map((i) => (
        <div key={i} aria-hidden className="flex min-h-16 items-center gap-3 px-3 motion-safe:animate-pulse">
          <span className="size-11 rounded-full bg-muted" /><span className="flex flex-1 flex-col gap-2"><span className="h-3 w-1/3 rounded bg-muted" /><span className="h-3 w-2/3 rounded bg-muted" /></span>
        </div>
      ))}
    </div>
  );
}

/** Privacy mode: nothing of the chat shows, not even who is in it. */
export function PeopleHidden() {
  return <div className="flex flex-1 items-center justify-center"><EmptyState size="compact" icon={EyeOff} title={PEOPLE_SAY().privacy} /></div>;
}

export interface PeopleListProps {
  /** Device of the open conversation. */
  current?: string | null;
  onOpen: (device: string) => void;
  /** Where "Invite someone" and "I have a code" go. */
  inviteHref: string;
  codeHref: string;
  className?: string;
  store?: PeopleStore;
}

/** The chats, newest on top, with a search by name. Fills the height it gets and scrolls inside. */
export function PeopleList({ current = null, onOpen, inviteHref, codeHref, className, store }: PeopleListProps) {
  const { chats, trouble, settings, store: people } = usePeopleChat(null, store);
  const now = useNow();
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const t = SAY();
  if (trouble?.kind === "privacy") return <section aria-label={t.chats} data-drive="private" className={cn("flex h-full min-h-0 flex-col", className)}><PeopleHidden /></section>;
  const rows = sortChats(chats ?? [], query);
  const setReceipts = (on: boolean) => { setError(null); people.receipts(on).catch((e: unknown) => setError(COULDNT()(t.change, whyFailed(e)))); };
  return (
    <section aria-label={t.chats} data-drive="private" className={cn("flex h-full min-h-0 flex-col", className)}>
      {!!chats?.length && (
        <div className="flex shrink-0 items-center gap-1 p-2">
          <div role="search" className="relative min-w-0 flex-1">
            <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input type="search" aria-label={t.search} placeholder={t.byName} value={query} maxLength={100} onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Escape" && query) { e.preventDefault(); e.stopPropagation(); setQuery(""); } }} className="rounded-full pl-9" />
          </div>
          {settings && (
            <Popover align="end" label={t.settings} trigger={(p) => <IconButton label={t.settings} {...p}><MoreVertical aria-hidden className="size-4" /></IconButton>}>
              <label className="flex max-w-72 cursor-pointer items-start gap-3 p-3 text-sm">
                <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-primary" checked={settings.receipts} onChange={(e) => setReceipts(e.target.checked)} />
                <span className="flex flex-col gap-0.5"><span className="font-medium">{t.receipts}</span><span className="text-xs text-muted-foreground">{receiptsHint()}</span></span>
              </label>
            </Popover>
          )}
        </div>
      )}
      {(error || trouble) && <p role={error ? "alert" : "status"} className={cn("shrink-0 px-3 py-2 text-xs", error || trouble?.kind === "error" ? "text-tone-danger-fg" : "bg-tone-warning-bg text-tone-warning-fg")}>{error ?? troubleText(trouble!)}</p>}
      <div className="min-h-0 flex-1 overflow-y-auto pb-[env(safe-area-inset-bottom)]">
        {!chats ? !trouble && <PeopleLoading label={t.loading} />
          : !chats.length ? (
            <EmptyState size="compact" icon={MessagesSquare} className="py-12" title={NO_CONTACTS.title} line={NO_CONTACTS.line}
              action={{ label: t.invite, href: inviteHref }} secondary={{ label: t.code, href: codeHref }} />
          )
          : !rows.length ? <p role="status" className="px-4 py-6 text-center text-sm text-muted-foreground">{t.noMatch(query.trim())}</p>
          : <ul aria-label={t.newest}>{rows.map((c) => <Row key={c.device} chat={c} current={c.device === current} now={now} onOpen={() => onOpen(c.device)} />)}</ul>}
      </div>
    </section>
  );
}
