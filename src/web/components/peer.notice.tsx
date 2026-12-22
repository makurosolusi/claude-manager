import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { cardTitle, MessagePopup } from "@/components/message.popup.tsx";
import { PeopleNotice, usePeopleCards, type PeopleCard } from "@/components/people.notice.tsx";
import { raiseRegion } from "@/components/toaster.tsx";
import { conversationHref } from "@/lib/inbox.conversations.ts";
import { revealHidden } from "@/lib/inbox.thread.view.ts";
import { Z } from "@/lib/layers.ts";
import { loadDetails } from "@/lib/peer.details.ts";
import { addKeys, CLOSED_KEY, usePopupCards, type PeerMessage, type PopupCard } from "@/lib/peer.notice.ts";
import { askPermission, getPrefs, INSECURE_LINE, notifySystem, usePermission, usePrefs, type Permission } from "@/lib/peer.system.ts";
import { usePrivacy } from "@/lib/privacy.ts";
import { useDashboardPlace } from "@/lib/remote.only.ts";
import { refreshCounts } from "@/lib/use.nav.live.ts";

/** How many cards are on screen; older ones wait under "N more in Inbox". */
export const CARDS_MAX = 3;
/** After a page is opened: by then the conversation has been read, so the unread count can be read again. */
const READ_SETTLE_MS = 1_000;

// A sheet from the top on a phone, the top right corner elsewhere; capped so the message box below stays free.
export const REGION = `pointer-events-none fixed inset-x-0 top-0 bottom-auto m-0 flex h-auto max-h-[65dvh] w-auto max-w-none flex-col gap-2 overflow-y-auto border-0 bg-transparent p-2 ${Z.toast} sm:top-14 sm:right-4 sm:left-auto sm:max-h-[calc(100dvh-13rem)] sm:w-[25rem] sm:p-1`;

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

/** A phone shows one card; the others wait behind this. */
export function FoldedCount({ count, onExpand }: { count: number; onExpand: () => void }) {
  return (
    <button type="button" style={{ order: 1 }} onClick={onExpand}
      className="focus-ring pointer-events-auto flex min-h-11 shrink-0 items-center justify-center rounded-xl border bg-card text-sm font-medium shadow-lg">
      {count} more
    </button>
  );
}

/**
 * One box above everything: in the top layer, and inside the open modal dialog when there is one (the rest of the page takes no
 * clicks then). The box is moved, not remounted, so a half-written reply survives. `raise` changing puts it back on top.
 */
function Region({ raise, children }: { raise: number; children: ReactNode }) {
  const [el] = useState(() => {
    const div = document.createElement("div");
    div.className = REGION;
    div.setAttribute("popover", "manual");
    div.setAttribute("aria-label", "Messages");
    return div;
  });
  useLayoutEffect(() => {
    const place = (again: boolean) => {
      const home = [...document.querySelectorAll("dialog:modal")].at(-1) ?? document.body;
      const active = el.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null;
      if (el.parentElement !== home) home.append(el);
      else if (!again || active) return;
      raiseRegion(el);
      active?.focus();
    };
    place(true);
    const watch = new MutationObserver((list) => place(list.some((r) => r.type === "attributes")));
    watch.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["open"] });
    return () => watch.disconnect();
  }, [el, raise]);
  useEffect(() => () => el.remove(), [el]);
  return createPortal(children, el);
}

/** What the first card says about notifications while the tab is behind; null when there is nothing to offer or explain. */
export const offerFor = (permission: Permission, system: boolean, onAsk: () => void): { onAsk?: () => void; note?: string } | null =>
  !system ? null : permission === "ask" ? { onAsk } : permission === "insecure" ? { note: INSECURE_LINE } : null;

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
  const permission = usePermission();
  const privacy = usePrivacy();
  const phone = useDashboardPlace();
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
  const offer = offerFor(permission, prefs.system, () => void askPermission());
  return (
    <Region raise={top.seq}>
      {people.cards.map((c) => {
        const thread = personThread(c);
        return (
          <PeopleNotice key={thread} card={c} showText={showText} order={-rankOf.get(thread)!} hidden={!visible.has(thread)} replying={replying === thread}
            onReply={() => setReplying((t) => (t === thread ? null : thread))} onClose={(card) => { setReplying((t) => (t === thread ? null : t)); people.close(card); }} />
        );
      })}
      {cards.map((c) => (
        <MessagePopup key={c.thread} card={{ ...c, seq: rankOf.get(c.thread)! }} showText={showText} phone={phone.local === false && !phone.tunnel} hidden={!visible.has(c.thread)}
          replying={replying === c.thread} offer={c.thread === top.thread ? offer : null} onReply={() => setReplying((t) => (t === c.thread ? null : c.thread))}
          onClose={(card) => { setReplying((t) => (t === card.thread ? null : t)); close(card); }} />
      ))}
      {folded && <FoldedCount count={count - 1} onExpand={() => setAll(true)} />}
      {!folded && count > CARDS_MAX && (
        <a href={conversationHref()} style={{ order: 1 }} onClick={() => { addKeys(CLOSED_KEY, cards.flatMap((c) => c.keys)); people.cards.forEach(people.close); }}
          className="focus-ring pointer-events-auto flex min-h-11 shrink-0 items-center justify-center rounded-xl border bg-card text-sm font-medium shadow-lg">
          {count - CARDS_MAX} more in Inbox
        </a>
      )}
    </Region>
  );
}
