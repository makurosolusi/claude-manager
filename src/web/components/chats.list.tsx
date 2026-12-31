// The owner's Telegram conversations as a list: in the Messages card and, longer, in its large layer.
import { useRef, useState } from "react";
import { BellOff, ChartBar, CircleAlert, Contact, Ellipsis, ExternalLink, File, Film, Image, MapPin, MessagesSquare, Mic, Music, Paperclip, Pin, Sticker, Unplug, Video, type LucideIcon } from "lucide-react";
import type { ChatMedia, ChatRow, ChatsState } from "../../chats/chats.types.ts";
import { ChatFace } from "@/components/chats.face.tsx";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { EmptyState } from "@/components/empty.state.tsx";
import { Pager, usePager } from "@/components/pager.tsx";
import { PeopleTick } from "@/components/people.list.tsx";
import { MenuRows } from "@/components/people.menu.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { CONTROL_BTN } from "@/components/workspace.dock.menu.tsx";
import { CHATS_SAY } from "@/lib/chats.say.ts";
import type { ChatsStore, ChatsView } from "@/lib/chats.store.ts";
import { chatTitle, eventText, mediaText, shortName } from "@/lib/chats.words.ts";
import { cn } from "@/lib/cn.ts";
import { COULDNT } from "@/lib/error.copy.ts";
import { shown } from "@/lib/inbox.thread.view.ts";
import { useNow } from "@/lib/now.ts";
import { badgeText, clock, listTime, tickLabel } from "@/lib/people.words.ts";
import { whyFailed } from "@/lib/workspace.files.ts";

export type ReadyChats = Extract<ChatsState, { step: "ready" }>;

const MEDIA: Record<ChatMedia["kind"], LucideIcon> = { photo: Image, video: Video, round: Video, voice: Mic, audio: Music, file: Paperclip, sticker: Sticker, gif: Film, location: MapPin, contact: Contact, poll: ChartBar, other: File };

/** Newest first, a conversation without a message last. */
export const newestFirst = (a: ChatRow, b: ChatRow): number => (b.last?.at ?? 0) - (a.last?.at ?? 0);
/** Pinned ones, then the others, each newest first. */
export const sortChats = (chats: readonly ChatRow[]): ChatRow[] => chats.toSorted((a, b) => Number(b.pinned) - Number(a.pinned) || newestFirst(a, b));

/** "You: on my way", "Ana: hello", "Voice message", "Ana joined". */
export function lastText({ kind, last }: Pick<ChatRow, "kind" | "last">): string {
  if (!last) return "";
  if (last.event) return eventText(last.event);
  const t = CHATS_SAY();
  const text = shown(last.text).replace(/\s+/g, " ").trim() || (last.media ? mediaText({ kind: last.media }) : "");
  if (last.mine) return kind === "self" ? text : t.you(text); // in his own notes every message is his
  const who = kind === "group" && last.from ? shortName(last.from) : "";
  return who ? t.said(who, text) : text;
}

const PRESS = "focus-ring-inset flex min-h-14 w-full min-w-0 items-center gap-2.5 rounded-md px-1.5 py-1.5 text-left hover:bg-accent/60 aria-[current=true]:bg-accent";
const SIGN = "size-3.5 shrink-0";

interface RowProps { chat: ChatRow; faces: ChatsView["faces"]; /** It holds a message that failed. */ unsent?: "failed" | "unsure"; store: ChatsStore; now: number; current: boolean; onOpen: () => void; main: (el: HTMLElement | null) => void }

function Row({ chat, faces, unsent, store, now, current, onOpen, main }: RowProps) {
  const t = CHATS_SAY();
  const { last, unread, marked, muted, pinned, topics } = chat;
  const title = chatTitle(chat);
  const line = lastText(chat);
  const time = last && listTime(last.at, now);
  const tick = last?.mine && !last.event ? last.state : null;
  const lost = unsent && (unsent === "unsure" ? t.maybeNotSent : t.notSent);
  const Media = last?.media && !last.event ? MEDIA[last.media] : null;
  const news = unread > 0 ? t.unread(unread) : marked ? t.marked : null;
  const label = [title, news, line, lost || (tick && tickLabel(tick)), time, pinned && t.pinned, muted && t.muted, topics && t.outside].filter(Boolean).join(" · ");
  const pill = muted ? "bg-muted-foreground text-background" : "bg-brand text-background";
  const body = (
    <>
      <ChatFace chat={chat} faces={faces} store={store} />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex min-w-0 items-center gap-1.5">
          <span dir="auto" title={title} className={cn("min-w-0 flex-1 truncate text-left text-sm", news ? "font-semibold" : "font-medium")}>{title}</span>
          {muted && <span title={t.muted}><BellOff aria-hidden className={cn(SIGN, "text-muted-foreground")} /></span>}
          {pinned && <span title={t.pinned}><Pin aria-hidden className={cn(SIGN, "text-muted-foreground")} /></span>}
          {topics && <span title={t.outside}><ExternalLink aria-hidden className={cn(SIGN, "text-muted-foreground")} /></span>}
          {last && <time dateTime={new Date(last.at).toISOString()} className={cn("shrink-0 text-xs tabular-nums", news && !muted ? "font-medium text-brand" : "text-muted-foreground")}>{time}</time>}
        </span>
        <span className="flex min-h-5 min-w-0 items-center gap-1 text-xs text-muted-foreground">
          {lost ? <span role="img" aria-label={lost} title={lost} className="inline-flex shrink-0 text-tone-danger-fg"><CircleAlert aria-hidden className={SIGN} /></span> : tick && <PeopleTick state={tick} />}
          {Media && <Media aria-hidden className={SIGN} />}
          <span dir="auto" className={cn("min-w-0 flex-1 truncate text-left", last?.event && "italic")}>{line}</span>
          {unread > 0 ? <span data-unread="" className={cn("ml-1 inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full px-1.5 font-semibold tabular-nums", pill)}>{badgeText(unread)}</span>
            : marked && <span data-marked="" title={t.marked} className={cn("ml-1 size-2.5 shrink-0 rounded-full", pill)} />}
        </span>
      </span>
    </>
  );
  return (
    <li className="min-w-0">
      {topics
        ? <a ref={main} href={chat.web} target="_blank" rel="noopener noreferrer" aria-label={label} data-chat-row={chat.id} className={PRESS}>{body}</a>
        : <button ref={main} type="button" onClick={onOpen} aria-label={label} aria-current={current ? "true" : undefined} data-chat-row={chat.id} className={PRESS}>{body}</button>}
    </li>
  );
}

/** The heading with its "⋯": there he signs this computer out, after one question. */
export function ChatsHeading({ store }: { store: ChatsStore }) {
  const t = CHATS_SAY();
  const [sure, setSure] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** At once, unlike `busy`: a second click may come before the next drawing. */
  const running = useRef(false);
  const disconnect = async () => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError(null);
    try {
      await store.unlink();
    } catch (e) {
      setError(COULDNT()(t.couldntDisconnect, whyFailed(e)));
    } finally {
      running.current = false;
      setBusy(false);
      setSure(false);
    }
  };
  return (
    <>
      <div className="flex min-w-0 items-center gap-2">
        <h3 className="min-w-0 flex-1 text-xs font-medium text-muted-foreground">{t.list}</h3>
        <Popover label={t.more} align="end" trigger={(p) => <button {...p} type="button" aria-label={t.more} className={cn(CONTROL_BTN, "pointer-coarse:size-11")}><Ellipsis aria-hidden className="size-3.5" /></button>}>
          <MenuRows label={t.more} items={[{ label: t.disconnect, icon: Unplug, danger: true, onClick: () => { setError(null); setSure(true); } }]} />
        </Popover>
      </div>
      {error && <p role="alert" className="text-xs break-words text-tone-danger-fg">{error}</p>}
      <ConfirmDialog open={sure} title={t.disconnectSure} body={t.disconnectBody} confirmLabel={t.disconnectDo} destructive busy={busy} onConfirm={() => void disconnect()} onCancel={() => setSure(false)} />
    </>
  );
}

export interface ChatsListProps {
  state: ReadyChats;
  view: ChatsView;
  store: ChatsStore;
  /** Rows of one page. */
  size: number;
  onOpen: (chat: string) => void;
  /** The conversation that stands beside the list. */
  current?: string | null;
  /** Where the rows of this page put their elements, in their order. */
  mains: Map<string, HTMLElement>;
}

/** The conversations, pinned ones first, a page at a time. */
export function ChatsList({ state, view, store, size, onOpen, current = null, mains }: ChatsListProps) {
  const t = CHATS_SAY();
  const now = useNow();
  const { visible, pager } = usePager(sortChats(state.chats), size);
  // Away from Telegram, or this page from its server: the list stays as it was, with its time.
  const old = state.since ?? (view.trouble ? view.okAt : null);
  return (
    <section aria-label={t.title} data-drive="private" className="flex min-w-0 flex-col gap-1">
      <ChatsHeading store={store} />
      {old !== null && <p role="status" className="text-xs text-muted-foreground">{t.asOf(clock(old))}</p>}
      {visible.length === 0 ? <EmptyState size="compact" icon={MessagesSquare} title={t.none} line={t.noneLine} /> : (
        <ul aria-label={t.list} className="flex min-w-0 flex-col">
          {visible.map((c) => (
            <Row key={c.id} chat={c} faces={view.faces} unsent={view.unsent?.get(c.id)} store={store} now={now} current={c.id === current} onOpen={() => onOpen(c.id)}
              main={(el) => { if (el) mains.set(c.id, el); else mains.delete(c.id); }} />
          ))}
        </ul>
      )}
      <Pager {...pager} label={t.list} />
    </section>
  );
}
