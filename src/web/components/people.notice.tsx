import { useCallback, useEffect, useRef, useState } from "react";
import { SendHorizontal, X } from "lucide-react";
import { TEXT_MAX_CHARS, type ChatSummary } from "../../people/people.types.ts";
import { CHAT_RING } from "../../sounds/sounds.ring.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { peopleDraftKey } from "@/components/people.composer.tsx";
import { openPeopleChat } from "@/components/people.float.tsx";
import { PeopleFace } from "@/components/people.list.tsx";
import { CARD_SECONDS } from "@/components/message.popup.tsx";
import { Button } from "@/components/ui/button.tsx";
import { loadDraft, saveDraft } from "@/lib/chat.draft.ts";
import { cn } from "@/lib/cn.ts";
import { couldnt } from "@/lib/error.copy.ts";
import { addKeys, CLOSED_KEY, couldNotPlay, onceAcrossTabs, readKeys, ring, tabPlays } from "@/lib/peer.notice.ts";
import { notifyChat } from "@/lib/peer.system.ts";
import { looking } from "@/lib/people.scroll.ts";
import { sendKey } from "@/lib/people.store.ts";
import { chatFrame, peopleChatChanged, peopleStore, usePeopleChat } from "@/lib/people.use.ts";
import { phoneHint, setBlocked } from "@/lib/peers.client.ts";
import { BLOCK_BODY, chatName, isJoined, joinedText, lastLine, listTime, unreadLine } from "@/lib/people.words.ts";
import { useDashboardPlace } from "@/lib/remote.only.ts";
import { useManagersSocket } from "@/lib/use.managers.ts";
import { audioUnlocked } from "@/lib/voice.browser.ts";
import { whyFailed } from "@/lib/workspace.files.ts";

// The card for a new message of a person. It joins the managers' message cards in their one stack (peer.notice.tsx), but unlike them
// it is private: `data-drive` keeps it out of the page snapshots managers read.

/** One card per person, with their newest message; a higher `seq` is newer. */
export interface PeopleCard { chat: ChatSummary; seq: number }
const cardKey = (c: ChatSummary): string => `p:${c.device}:${c.last?.seq ?? 0}`;

/** Chats with a message that came in since `before`; nothing on the first look, so opening the page brings no cards. */
export function freshChats(before: readonly ChatSummary[] | null, now: readonly ChatSummary[]): ChatSummary[] {
  if (!before) return [];
  const old = new Map(before.map((c) => [c.device, c.last?.seq ?? 0])); // not `at`: that is the writer's clock
  return now.filter((c) => c.last && !c.last.mine && c.last.kind !== "deleted" && !c.muted && c.unread > 0 && c.last.seq > (old.get(c.device) ?? 0));
}

/** Listens for the whole app: asks for the chats on every event, rings by its flag, and keeps the cards until read, closed or answered. */
export function usePeopleCards(): { cards: readonly PeopleCard[]; close: (card: PeopleCard) => void } {
  const { chats } = usePeopleChat();
  const socket = useManagersSocket();
  const [cards, setCards] = useState<readonly PeopleCard[]>([]);
  const before = useRef<readonly ChatSummary[] | null>(null);
  const seq = useRef(0);
  useEffect(() => socket.on("peopleChat", (ev: unknown) => {
    if (!chatFrame(ev)) return;
    peopleChatChanged(ev);
    if (tabPlays(ev, location, audioUnlocked())) void onceAcrossTabs(CHAT_RING.event, () => void ring(CHAT_RING).catch(couldNotPlay));
  }), [socket]);
  useEffect(() => {
    const fresh = freshChats(before.current, chats ?? []);
    before.current = chats;
    for (const c of fresh) void notifyChat(c.device, c.last!.at);
    const closed = readKeys(CLOSED_KEY);
    const add = fresh.filter((c) => !closed.includes(cardKey(c)) && !(peopleStore.isOpen(c.device) && looking())).map((chat) => ({ chat, seq: ++seq.current }));
    // Read here or on another device: its card has done its work. Privacy mode empties the list, and with it the cards.
    setCards((all) => [...all.filter((k) => !add.some((n) => n.chat.device === k.chat.device)), ...add]
      .flatMap((k) => { const chat = chats?.find((c) => c.device === k.chat.device); return chat && chat.unread > 0 ? [{ ...k, chat }] : []; }));
  }, [chats]);
  useEffect(() => {
    const elsewhere = (e: StorageEvent) => { if (e.key === CLOSED_KEY) { const closed = readKeys(CLOSED_KEY); setCards((all) => all.filter((k) => !closed.includes(cardKey(k.chat)))); } };
    addEventListener("storage", elsewhere);
    return () => removeEventListener("storage", elsewhere);
  }, []);
  const close = useCallback((card: PeopleCard) => {
    addKeys(CLOSED_KEY, [cardKey(card.chat)]);
    setCards((all) => all.filter((k) => k.chat.device !== card.chat.device));
  }, []);
  return { cards, close };
}

const TAP = "min-h-11 sm:min-h-8";

export interface PeopleCardViewProps {
  card: PeopleCard; showText: boolean; now: number; replying: boolean; draft: string; busy: boolean; done: boolean; error: string | null;
  onReply: () => void; onDraft: (text: string) => void; onSend: () => void; onOpen: () => void; onClose: () => void;
  /** Someone who just joined can be blocked from the card; absent on a paired phone, which may not. */ onBlock?: () => void;
}

export function PeopleCardView(p: PeopleCardViewProps) {
  const { chat } = p.card;
  const name = chatName(chat);
  const joined = isJoined(chat.last?.kind ?? "");
  const title = joined ? joinedText(name) : `New message from ${name}`;
  return (
    <section role="status" aria-label={title} data-drive="private" data-companion-row="never"
      className="pointer-events-auto flex w-full min-w-0 flex-col gap-2 rounded-xl border bg-card p-3 text-sm text-card-foreground shadow-lg motion-safe:transition motion-safe:duration-200 motion-safe:starting:-translate-y-3 motion-safe:starting:opacity-0">
      <header className="flex items-start gap-2.5">
        <PeopleFace chat={chat} size={36} />
        <div className="min-w-0 flex-1">
          <h2 className="line-clamp-2 font-semibold [overflow-wrap:anywhere]">{title}</h2>
          <p className="text-xs text-muted-foreground">{listTime(chat.last?.at ?? p.now, p.now)}{chat.unread > 1 && ` · ${unreadLine(chat.unread)}`}</p>
        </div>
        <Button type="button" size="icon" variant="ghost" className="-mt-1 -mr-1 size-11 shrink-0 sm:size-8" aria-label="Close" onClick={p.onClose}><X aria-hidden /></Button>
      </header>
      {joined ? <p className="text-muted-foreground">You can write to each other now.</p>
        : p.showText ? <p dir="auto" className="line-clamp-3 [overflow-wrap:anywhere]">{lastLine(chat.last)}</p> : <p className="text-muted-foreground">Message text is hidden.</p>}
      {joined ? (
        <div className="flex gap-2">
          <Button type="button" size="sm" className={TAP} onClick={p.onOpen}>Say hello</Button>
          {p.onBlock && <Button type="button" size="sm" variant="ghost" className={cn(TAP, "text-tone-danger-fg")} disabled={p.busy} onClick={p.onBlock}>Block</Button>}
        </div>
      ) : p.done ? <p role="status" className="text-muted-foreground">Sent.</p> : (
        <>
          <div className="flex gap-2">
            {chat.link === "linked" && <Button type="button" size="sm" className={TAP} aria-expanded={p.replying} onClick={p.onReply}>Reply</Button>}
            <Button type="button" size="sm" variant="ghost" className={TAP} onClick={p.onOpen}>Open</Button>
          </div>
          {p.replying && (
            <div className="flex items-center gap-1">
              <input autoFocus value={p.draft} maxLength={TEXT_MAX_CHARS} aria-label={`Reply to ${name}`} placeholder={`Message ${name}`} onChange={(e) => p.onDraft(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); p.onSend(); } }}
                className="focus-ring h-11 min-w-0 flex-1 rounded-full border border-input bg-transparent px-4 text-base sm:h-9 sm:text-sm" />
              <Button type="button" size="icon" className="size-11 shrink-0 rounded-full sm:size-9" aria-label="Send reply" disabled={p.busy || !p.draft.trim()} onClick={p.onSend}><SendHorizontal aria-hidden /></Button>
            </div>
          )}
        </>
      )}
      {p.error && <p role="alert" className="text-xs text-tone-danger-fg">{p.error}</p>}
    </section>
  );
}

const DONE_MS = 1_500;

export interface PeopleNoticeProps {
  card: PeopleCard; showText: boolean;
  /** Its place in the shared stack. */
  order: number;
  /** Behind "N more": kept, but not on screen. */
  hidden: boolean;
  replying: boolean; onReply: () => void; onClose: (card: PeopleCard) => void;
}

/** One person's card. It goes by itself after a while in which the owner could see it; the badge stays. */
export function PeopleNotice({ card, showText, order, hidden, replying, onReply, onClose }: PeopleNoticeProps) {
  const { device } = card.chat;
  const [draft, setDraft] = useState(() => loadDraft(peopleDraftKey(device))?.text ?? "");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [held, setHeld] = useState(false);
  const key = useRef<string | null>(null);
  const close = useRef(() => {});
  close.current = () => onClose(card);
  useEffect(() => { setDone(false); setError(null); }, [card.seq]);
  const [blocking, setBlocking] = useState(false);
  const phone = phoneHint(useDashboardPlace());
  const waits = held || replying || hidden || busy || blocking;
  useEffect(() => {
    if (done) { const t = setTimeout(() => close.current(), DONE_MS); return () => clearTimeout(t); }
    if (waits) return;
    let left = CARD_SECONDS;
    const t = setInterval(() => { if (looking() && --left <= 0) close.current(); }, 1_000);
    return () => clearInterval(t);
  }, [waits, done, card.seq]);
  const write = (text: string) => { setDraft(text); saveDraft(peopleDraftKey(device), text, []); };
  const send = async () => {
    if (busy || !draft.trim()) return;
    setBusy(true);
    setError(null);
    key.current ??= sendKey(); // the same for another try
    try {
      await peopleStore.reply(device, draft.trim(), key.current);
      key.current = null;
      write("");
      setDone(true);
    } catch (e) {
      setError(couldnt("send the message", whyFailed(e)));
    } finally {
      setBusy(false);
    }
  };
  const block = async () => {
    setBlocking(false);
    setBusy(true);
    setError(null);
    try {
      await setBlocked(device, true);
      void peopleStore.changed();
      onClose(card);
    } catch (e) {
      setError(couldnt("block them", whyFailed(e)));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={cn("w-full", hidden && "hidden")} style={{ order }} onPointerEnter={() => setHeld(true)} onPointerLeave={() => setHeld(false)}
      onKeyDown={(e) => { if (e.key === "Escape" && !blocking) { e.preventDefault(); e.stopPropagation(); onClose(card); } }}>
      <PeopleCardView card={card} showText={showText} now={Date.now()} replying={replying} draft={draft} busy={busy} done={done} error={error} onReply={onReply}
        onDraft={(text) => { key.current = null; write(text); }} onSend={() => void send()} onOpen={() => { openPeopleChat(device); onClose(card); }} onClose={() => onClose(card)} onBlock={phone ? undefined : () => setBlocking(true)} />
      <ConfirmDialog open={blocking} destructive title={`Block ${chatName(card.chat)}?`} confirmLabel="Block" body={BLOCK_BODY} onCancel={() => setBlocking(false)} onConfirm={() => void block()} />
    </div>
  );
}
