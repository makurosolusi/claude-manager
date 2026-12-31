import { useCallback, useEffect, useMemo, useState, type KeyboardEvent } from "react";
import { ArrowDown, Copy, Reply, RotateCw, Trash2 } from "lucide-react";
import { CHAT_TEXT_MAX } from "../../chats/chats.types.ts";
import type { QuoteView } from "../../people/people.types.ts";
import { ChatsHeader } from "@/components/chats.thread.header.tsx";
import { ChatBubble, ChatEventRow, mediaOf, personName, PHOTO } from "@/components/chats.thread.rows.tsx";
import type { BubbleActs } from "@/components/people.bubble.tsx";
import { isTouch, PeopleComposer } from "@/components/people.composer.tsx";
import { AnchoredMenu, Notice, type MenuAction } from "@/components/people.menu.tsx";
import { CHATS_SAY } from "@/lib/chats.say.ts";
import type { ChatsStore, ChatsView, ChatThread, ShownChatMessage } from "@/lib/chats.store.ts";
import { chatsStore } from "@/lib/chats.use.ts";
import { chatTitle, eventText, mediaText } from "@/lib/chats.words.ts";
import { copyText } from "@/lib/copy.text.ts";
import { COULDNT } from "@/lib/error.copy.ts";
import { freshEscape } from "@/lib/escape.ts";
import { useNow } from "@/lib/now.ts";
import { PEOPLE_SAY } from "@/lib/people.say.ts";
import { useAboveKeyboard, useChatScroll } from "@/lib/people.scroll.ts";
import { chatDays, rowKey } from "@/lib/people.text.ts";
import { troubleText, unreadLine } from "@/lib/people.words.ts";
import type { BoxRect } from "@/lib/tooltip.place.ts";
import { whyFailed } from "@/lib/workspace.files.ts";

const FLASH_MS = 1_500;
/** Unsent text is kept in this browser for each conversation. */
export const chatDraftKeyOf = (chat: string): string => `tg:${chat}`;
/** One of Telegram's own lines stands alone; the rest is told apart by who wrote it. */
const senderOf = (m: ShownChatMessage): string => (m.event ? `event ${m.id}` : m.from?.id ?? "");
/** As an answer quotes it: a voice message without words says "Voice message", a photo "Photo". */
const quotable = (m: ShownChatMessage): ShownChatMessage => { const media = m.file ? PHOTO : mediaOf(m); return { ...m, file: null, text: m.text || (media ? mediaText(media) : "") }; };

export interface ChatMenuFor { canWrite: boolean; onReply: () => void; onCopy: () => void; onRetry: () => void; onDiscard: () => void }
/** What can be done with a message: only what works for it. */
export function chatActions(m: ShownChatMessage, f: ChatMenuFor): MenuAction[] {
  if (m.event) return [];
  const t = PEOPLE_SAY();
  const failed = m.state === "failed" && !!m.local;
  return [
    ...(failed ? [{ label: t.tryAgain, icon: RotateCw, onClick: f.onRetry }] : []),
    ...(!m.local && f.canWrite ? [{ label: t.reply, icon: Reply, onClick: f.onReply }] : []),
    ...(m.text ? [{ label: t.copy, icon: Copy, onClick: f.onCopy }] : []),
    ...(failed ? [{ label: CHATS_SAY().discard, icon: Trash2, danger: true, onClick: f.onDiscard }] : []),
  ];
}

export interface ChatsThreadProps {
  view: ChatsView;
  store?: ChatsStore;
  /** Back to the list. */
  onBack?: () => void;
  /** Class of the back arrow, to hide it where the list stands beside. */
  backClass?: string;
  /** Shows the same conversation in the card's large layer; left out where it already is large. */
  onExpand?: () => void;
}

function Thread({ view, thread, store, onBack, backClass, onExpand }: ChatsThreadProps & { thread: ChatThread; store: ChatsStore }) {
  const { chat, row, loaded, more, older, firstUnread, trouble } = thread;
  const now = useNow();
  const [section, setSection] = useState<HTMLElement | null>(null);
  const [reply, setReply] = useState<ShownChatMessage | null>(null);
  const [menu, setMenu] = useState<{ m: ShownChatMessage; anchor: BoxRect } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [goal, setGoal] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [stop, setStop] = useState<string | null>(null);
  useAboveKeyboard(section);

  // The first page can still grow back to the first unread message: shown before that, it would jump. His own new ones show at once.
  const readable = loaded || trouble !== null;
  const messages = useMemo(() => (readable ? thread.messages : thread.messages.filter((m) => m.local)), [thread.messages, readable]);
  const t = PEOPLE_SAY();
  const say = CHATS_SAY();
  const name = row ? chatTitle(row) : t.them;
  const canWrite = row !== null && row.canSend && !thread.noWrite;
  const readOnly = row !== null && !canWrite;
  const onOlder = useCallback(() => void store.older(), [store]);
  const onSeen = useCallback((seq: number) => store.seen(chat, seq), [store, chat]);
  const scroll = useChatScroll({ messages, loaded, firstUnread, unread: row !== null && (row.unread > 0 || row.marked), more, older, onOlder, onSeen });

  // By the section, not by the page: the large layer can show the same conversation over the card.
  const rowOf = (key: string): HTMLElement | null => [...(section?.querySelectorAll<HTMLElement>("[data-people-msg]") ?? [])].find((el) => el.dataset.peopleMsg === key) ?? null;
  // One object for the life of the conversation, or every bubble would draw again. The rows only ever hand back messages they were given.
  const acts = useMemo((): BubbleActs => ({
    menu: (m, el) => {
      const from = el.tagName === "BUTTON" ? el : el.closest("[data-bubble]") ?? el.querySelector("[data-bubble]") ?? el;
      const { left, right, top, bottom } = from.getBoundingClientRect();
      setMenu({ m: m as ShownChatMessage, anchor: { left, right, top, bottom } });
    },
    jump: (q: QuoteView) => {
      setError(null);
      void store.reach((m) => m.id === q.id).then((found) => {
        const now = store.snapshot().thread;
        const m = now?.messages.find((x) => x.id === q.id);
        if (found && m) setGoal(rowKey(m));
        else if (!now?.trouble) setError(CHATS_SAY().gone); // a page that did not come has its own sentence
      });
    },
    retry: (m) => { if (m.local) store.retry(chat, m.local.key); },
    file: store.photo,
  }), [store, chat]);

  // The message may only just have loaded, so the jump waits for its row.
  useEffect(() => {
    if (!goal || !scroll.show(rowOf(goal))) return;
    setGoal(null);
    setFlash(goal);
  }, [goal, messages]);
  useEffect(() => {
    if (!flash) return;
    const timer = setTimeout(() => setFlash(null), FLASH_MS);
    return () => clearTimeout(timer);
  }, [flash]);
  // Without a typing box the keys would go nowhere: the messages take them.
  useEffect(() => {
    if (readOnly && !isTouch() && (!document.activeElement || document.activeElement === document.body)) scroll.box.current?.focus({ preventScroll: true });
  }, [readOnly]);

  const newest = messages.at(-1);
  const today = new Date(now).toDateString();
  const lineSeq = scroll.line?.seq ?? null;
  const days = useMemo(() => chatDays(messages, now, lineSeq, senderOf), [messages, today, lineSeq]);

  const send = (text: string) => { setError(null); store.send(chat, text, reply); setReply(null); };
  const closeMenu = () => { const key = menu && rowKey(menu.m); setMenu(null); if (key) rowOf(key)?.focus({ preventScroll: true }); };
  const actionsFor = (m: ShownChatMessage): MenuAction[] => chatActions(m, {
    canWrite,
    onReply: () => setReply(quotable(m)),
    onCopy: () => { setError(null); copyText(m.text).catch((e: unknown) => setError(COULDNT()(t.copyIt, whyFailed(e)))); },
    onRetry: () => acts.retry(m),
    onDiscard: () => { store.discard(chat, m.local!.key); section?.querySelector("textarea")?.focus(); },
  });

  /** Arrow keys walk through the messages, Enter opens the menu of one. */
  const onLogKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    const at = target.closest<HTMLElement>("[data-people-msg]");
    if (target !== at && target !== e.currentTarget) return;
    const rows = [...e.currentTarget.querySelectorAll<HTMLElement>("[data-people-msg]")];
    const i = at ? rows.indexOf(at) : rows.length;
    const next = e.key === "ArrowUp" ? Math.max(0, i - 1) : e.key === "ArrowDown" ? Math.min(rows.length - 1, i + 1) : e.key === "End" ? rows.length - 1 : e.key === "Home" ? 0 : null;
    if (next !== null && rows[next]) { e.preventDefault(); rows[next].focus(); return; }
    const m = at && messages.find((x) => rowKey(x) === at.dataset.peopleMsg);
    if (m && (e.key === "Enter" || e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) && actionsFor(m).length) { e.preventDefault(); acts.menu(m, at); }
  };
  const onEscape = (e: KeyboardEvent<HTMLElement>) => {
    if (!freshEscape(e.nativeEvent) || !(reply || onBack)) return;
    const dialog = (e.target as HTMLElement).closest("dialog");
    if (dialog && e.currentTarget.contains(dialog)) return; // the large picture closes itself; a dialog around all of this is not in the way
    e.preventDefault();
    if (reply) setReply(null); else onBack!();
  };
  const stopKey = messages.some((m) => rowKey(m) === stop) ? stop : newest && rowKey(newest);
  const heard = !newest || newest.mine || !scroll.atBottom ? ""
    : newest.event ? eventText(newest.event)
    : `${row?.kind === "group" ? personName(newest.from?.name) : name}: ${newest.text.slice(0, 200) || mediaText(newest.file ? PHOTO : newest.media ?? { kind: "other" })}`;
  const wrong = trouble ?? view.trouble;

  return (
    <section ref={setSection} aria-label={t.chatWith(name)} data-drive="private" onKeyDown={onEscape} className="relative flex h-full min-h-0 min-w-0 flex-col bg-background">
      <ChatsHeader view={view} store={store} onBack={onBack} backClass={backClass} onExpand={onExpand} />
      {wrong && wrong.kind !== "absent" && wrong.kind !== "watched" && <Notice tone={wrong.kind === "offline" ? "warning" : "danger"}>{troubleText(wrong)}</Notice>}
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div ref={scroll.box} tabIndex={-1} onScroll={scroll.onScroll} onKeyDown={onLogKey} onFocus={(e) => { const key = (e.target as HTMLElement).dataset.peopleMsg; if (key) setStop(key); }}
          role="log" aria-live="off" aria-busy={!loaded} aria-label={t.log(name)} className="focus-ring-inset min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain bg-muted/50 [overflow-anchor:none]">
          <div ref={scroll.inner} className="mx-auto flex min-h-full max-w-4xl flex-col justify-end pb-3">
            {more && readable && <p className="flex h-10 items-center justify-center text-xs text-muted-foreground">{t.older}</p>}
            {!loaded && !wrong && <p role="status" className="py-6 text-center text-sm text-muted-foreground">{t.loading}</p>}
            {loaded && !messages.length && <p className="my-auto px-4 py-6 text-center text-sm text-muted-foreground">{t.noMessages}</p>}
            {days.map((day) => (
              <section key={day.key} aria-label={day.label} className="flex flex-col">
                <h3 className="pointer-events-none sticky top-2 z-(--z-raised) mx-auto mt-3 mb-1 rounded-lg bg-popover px-3 py-1 text-xs text-muted-foreground shadow-md">{day.label}</h3>
                <ul className="flex flex-col">
                  {day.rows.flatMap(({ msg: { id, msg }, tight, tail }) => [
                    msg.seq === lineSeq && <li key="unread" className="my-2 bg-background/70 py-1.5 text-center text-xs font-medium text-foreground">{unreadLine(scroll.line!.count)}</li>,
                    msg.event ? <ChatEventRow key={id} message={msg} stop={stopKey === id} />
                      : <ChatBubble key={id} message={msg} name={name} group={row?.kind === "group"} web={row?.web} menu={actionsFor(msg).length > 0} tight={tight} tail={tail} flash={flash === id} stop={stopKey === id} acts={acts} />,
                  ])}
                </ul>
              </section>
            ))}
          </div>
        </div>
        {!scroll.atBottom && (
          <button type="button" onClick={() => scroll.toBottom(true)} aria-label={scroll.unseen ? t.newestN(scroll.unseen) : t.newest}
            className="focus-ring absolute right-4 bottom-3 flex h-10 min-w-10 items-center justify-center gap-1.5 rounded-full border bg-popover px-2.5 text-sm font-medium shadow-overlay hover:bg-accent pointer-coarse:h-11 pointer-coarse:min-w-11">
            <ArrowDown aria-hidden className="size-4" />{scroll.unseen > 0 && <span className="pr-1 tabular-nums">{t.nNew(scroll.unseen)}</span>}
          </button>
        )}
        <p role="status" className="sr-only">{heard}</p>
      </div>
      {error && <Notice tone="danger" role="alert">{error}</Notice>}
      {readOnly && <div className="shrink-0 border-t bg-muted pb-[env(safe-area-inset-bottom)]"><Notice>{say.onlyAdmins}</Notice></div>}
      {canWrite && <PeopleComposer device={chat} draftKey={chatDraftKeyOf(chat)} max={CHAT_TEXT_MAX} name={name} reply={reply} replyName={reply && row.kind === "group" ? personName(reply.from?.name) : name} onCancelReply={() => setReply(null)} onSend={send} />}
      {menu && <AnchoredMenu anchor={menu.anchor} label={t.messageOptions} items={actionsFor(menu.m)} onClose={closeMenu} />}
    </section>
  );
}

/** The open conversation (`view.thread`), filling the height it gets; nothing while none is open. Keyed, so a quote, a text and the place never carry over to another one. */
export function ChatsThread({ store = chatsStore, ...props }: ChatsThreadProps) {
  const { thread } = props.view;
  return thread && <Thread key={thread.chat} {...props} thread={thread} store={store} />;
}
