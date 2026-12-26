import { useEffect, useRef, useState } from "react";
import type { useSessionActions } from "@/components/manager.session.actions.tsx";
import type { SessionData } from "@/components/manager.session.state.tsx";
import { placeOf, placeTop } from "@/lib/chat.place.ts";

// Fills the turns a chat missed while it was away, without moving what he is reading.

/** The rows of the chat that can name a reading place (as in chat.place.ts). */
const CHAT_ROWS = '[data-select-source="chat"] > li[id]';
/** A catch-up quicker than this says nothing. */
export const CATCH_UP_QUIET_MS = 1000;

interface Scroll { ref: { current: HTMLElement | null }; atBottom: boolean; hold: (where: (el: HTMLElement) => number | null) => void }

/** `error` with `retry` when the read failed; `slow` while the chat has been catching up long enough to say so. */
export function useCatchUp(s: SessionData, act: ReturnType<typeof useSessionActions>, scroll: Scroll) {
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const now = useRef({ act, scroll });
  now.current = { act, scroll };
  /** Where he reads now; null when he follows the end. */
  const place = () => {
    const { ref, atBottom } = now.current.scroll;
    const box = ref.current;
    return box && !atBottom ? placeOf(box, [...box.querySelectorAll<HTMLElement>(CHAT_ROWS)], null) : null;
  };
  const gap = s.view.gap;
  useEffect(() => {
    if (!gap) return;
    let alive = true;
    setError(null);
    const { earlier } = now.current.act;
    const held = new Set([...gap.stale, ...earlier.items.map((m) => m.id)]);
    const row = place()?.rows[0]?.[0];
    const until = (ids: Set<string>) =>
      (gap.anchor ? ids.has(gap.anchor) : earlier.items.some((m) => ids.has(m.id))) && (!row || !held.has(row) || ids.has(row));
    const swap = () => {
      const at = place();
      s.rebase(gap);
      if (at) now.current.scroll.hold((el) => placeTop(at, el, (id) => document.getElementById(id)));
    };
    void now.current.act.catchUp(until, swap, () => alive).then((why) => { if (alive) setError(why); });
    return () => { alive = false; };
  }, [gap, attempt]);

  const behind = !s.fresh || !!gap;
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!behind) return;
    const timer = setTimeout(() => setSlow(true), CATCH_UP_QUIET_MS);
    return () => { clearTimeout(timer); setSlow(false); };
  }, [behind]);

  return { error: gap ? error : null, retry: () => setAttempt((n) => n + 1), slow: behind && slow };
}
