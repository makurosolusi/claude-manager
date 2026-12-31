import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { cardTitle, MessagePopup } from "@/components/message.popup.tsx";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { PeopleNotice, usePeopleCards, type PeopleCard } from "@/components/people.notice.tsx";
import { inToaster } from "@/components/toaster.tsx";
import { conversationHref } from "@/lib/inbox.conversations.ts";
import { revealHidden } from "@/lib/inbox.thread.view.ts";
import { loadDetails } from "@/lib/peer.details.ts";
import { addKeys, CLOSED_KEY, usePopupCards, type PeerMessage, type PopupCard } from "@/lib/peer.notice.ts";
import { askPermission, getPrefs, INSECURE_LINE, markOffered, notifySystem, OFFER_LINE, useOffered, usePermission, usePrefs, type Permission } from "@/lib/peer.system.ts";
import { usePrivacy } from "@/lib/privacy.ts";
import { refreshCounts } from "@/lib/use.nav.live.ts";
import { words } from "../../lang/lang.ts";

/** How many cards are on screen; older ones wait under "N more in Inbox". One place of the three stays for another notice. */
export const CARDS_MAX = 2;
/** After a page is opened: by then the conversation has been read, so the unread count can be read again. */
const READ_SETTLE_MS = 1_000;

/** Ids of the cards to show: the newest CARDS_MAX, and always the one being replied to. */
export function onScreen(cards: readonly Pick<PopupCard, "thread" | "seq">[], replying: string | null, max = CARDS_MAX): Set<string> {
  const newest = [...cards].sort((a, b) => Number(b.thread === replying) - Number(a.thread === replying) || b.seq - a.seq);
  return new Set(newest.slice(0, max).map((c) => c.thread));
}

/** Below the `sm` breakpoint, where the box is a sheet over the page. */
const PHONE_QUERY = "(max-width: 639px)";
const onPhoneWidth = (changed: () => void) => {
  const mq = matchMedia(PHONE_QUERY);
  mq.addEventListener("change", changed);
  return () => mq.removeEventListener("change", changed);
};
const usePhoneWidth = (): boolean => useSyncExternalStore(onPhoneWidth, () => matchMedia(PHONE_QUERY).matches, () => false);

const SAY = words(
  { more: (n: number) => `${n} more`, moreInInbox: (n: number) => `${n} more in Inbox`, turnOn: "Turn on" },
  { more: (n) => `${n} lagi`, moreInInbox: (n) => `${n} lagi di Inbox`, turnOn: "Nyalakan" },
);

/** A phone shows one card; the others wait behind this. */
export function FoldedCount({ count, onExpand }: { count: number; onExpand: () => void }) {
  return (
    <button type="button" onClick={onExpand}
      className="focus-ring pointer-events-auto flex min-h-11 shrink-0 items-center justify-center rounded-xl border bg-card text-sm font-medium shadow-lg">
      {SAY().more(count)}
    </button>
  );
}

/** What to say about notifications while the tab is behind; null when there is nothing to offer or explain. */
export const offerFor = (permission: Permission, system: boolean, onAsk: () => void): { onAsk?: () => void; note?: string } | null =>
  !system ? null : permission === "ask" ? { onAsk } : permission === "insecure" ? { note: INSECURE_LINE } : null;

/** The question about background notifications, once in this browser: a notice of its own under the message cards. */
export function NotifyOffer({ system }: { system: boolean }) {
  const permission = usePermission();
  const offered = useOffered();
  const offer = offered ? null : offerFor(permission, system, () => { markOffered(); void askPermission(); });
  if (!offer) return null;
  return (
    <div className="pointer-events-auto w-full min-w-0">
      <NoticeBar floating tone="info" onClose={markOffered} action={offer.onAsk && { label: SAY().turnOn, onClick: offer.onAsk }}>
        {offer.note ?? OFFER_LINE()}
      </NoticeBar>
    </div>
  );
}

/** A place in the stack for every card: managers' and people's cards count on their own, so the order they came in is kept here. */
export function rankCards(ranks: Map<string, { seq: number; rank: number }>, cards: readonly Pick<PopupCard, "thread" | "seq">[]): { thread: string; seq: number }[] {
  return cards.map(({ thread, seq }) => {
    let at = ranks.get(thread);
    if (at?.seq !== seq) ranks.set(thread, at = { seq, rank: Math.max(0, ...[...ranks.values()].map((r) => r.rank)) + 1 });
    return { thread, seq: at!.rank };
  });
}
const personThread = (c: PeopleCard): string => `p:${c.chat.device}`;

/** Mounted once in the app shell: the managers' message cards and the people's chat cards, one stack with one limit. */
export function PeerNotices() {
  const prefs = usePrefs();
  const privacy = usePrivacy();
  const [replying, setReplying] = useState<string | null>(null);
  const showText = prefs.text && privacy === false;
  const hideRef = useRef(showText);
  hideRef.current = showText;

  const arrived = (m: PeerMessage) => {
    refreshCounts();
    void notifySystem(m, async () => {
      const d = await loadDetails(m);
      // The card may be about an older request; the notification tells of the message that just came.
      const latest = d.requestId && d.requestId !== m.id ? m.preview : d.text;
      const text = getPrefs().text && hideRef.current ? revealHidden(latest).text : "";
      return { title: cardTitle(d), body: text, animal: d.animal };
    });
  };
  const { cards, close } = usePopupCards(arrived);
  const people = usePeopleCards();
  const ranks = useRef(new Map<string, { seq: number; rank: number }>());
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const reread = () => { clearTimeout(timer); timer = setTimeout(refreshCounts, READ_SETTLE_MS); };
    addEventListener("hashchange", reread);
    return () => { clearTimeout(timer); removeEventListener("hashchange", reread); };
  }, []);

  const small = usePhoneWidth();
  const [all, setAll] = useState(false);
  const count = cards.length + people.cards.length;
  const several = count > 1;
  useEffect(() => { if (!several) setAll(false); }, [several]);

  if (!prefs.popup || !count) return null;
  const folded = small && !all && several;
  const stack = rankCards(ranks.current, [...cards, ...people.cards.map((c) => ({ thread: personThread(c), seq: c.seq }))]);
  const rankOf = new Map(stack.map((c) => [c.thread, c.seq]));
  const visible = onScreen(stack, replying, folded ? 1 : CARDS_MAX);
  const top = stack.reduce((a, b) => (b.seq > a.seq ? b : a));
  const rest = folded ? <FoldedCount count={count - 1} onExpand={() => setAll(true)} />
    : count > CARDS_MAX ? (
      <a href={conversationHref()} onClick={() => { addKeys(CLOSED_KEY, cards.flatMap((c) => c.keys)); people.cards.forEach(people.close); }}
        className="focus-ring pointer-events-auto flex min-h-11 shrink-0 items-center justify-center rounded-xl border bg-card text-sm font-medium shadow-lg">
        {SAY().moreInInbox(count - CARDS_MAX)}
      </a>
    ) : null;
  const messages = inToaster("messages", (
    <>
      {people.cards.map((c) => {
        const thread = personThread(c);
        return (
          <PeopleNotice key={thread} card={c} showText={showText} order={-rankOf.get(thread)!} hidden={!visible.has(thread)} replying={replying === thread}
            onReply={() => setReplying((t) => (t === thread ? null : thread))} onClose={(card) => { setReplying((t) => (t === thread ? null : t)); people.close(card); }} />
        );
      })}
      {cards.map((c) => (
        <MessagePopup key={c.thread} card={{ ...c, seq: rankOf.get(c.thread)! }} showText={showText} hidden={!visible.has(c.thread)}
          replying={replying === c.thread} onReply={() => setReplying((t) => (t === c.thread ? null : c.thread))}
          onClose={(card) => { setReplying((t) => (t === card.thread ? null : t)); close(card); }} />
      ))}
      {/* The cards' order is negative, so this stays under them. */}
      {cards.some((c) => visible.has(c.thread)) && <NotifyOffer system={prefs.system} />}
    </>
  ), top.seq);
  return <>{messages}{rest && inToaster("more", rest)}</>;
}
