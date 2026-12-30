import { useEffect, useLayoutEffect, useState } from "react";
import { flushSync } from "react-dom";
import { KEPT_HIDDEN, onScreen } from "@/components/keep.tsx";
import { Button } from "@/components/ui/button.tsx";
import { keepHeld, sendHeld, useHeld, useHeldAny, type HeldRow as Held } from "@/lib/held.client.ts";
import { FULL_PICTURE_SELECTOR } from "@/lib/layers.ts";
import { words } from "../../lang/lang.ts";

// Words that were heard and not sent (T-2469), above a voice order's row: what was heard, and Send. Where this row is not on
// screen one other place shows the same words (companion.layer.tsx picks it): the popped-out companion, else the companion's
// balloon (companion.balloon.tsx), else a notice (held.notice.tsx).

const SAY = words(
  { label: "Heard, not sent", hint: "Heard, not sent. Say it again to send.", send: "Send" },
  { label: "Terdengar, tidak dikirim", hint: "Terdengar, tidak dikirim. Ulangi untuk mengirim.", send: "Kirim" },
);
export const heldLabel = (): string => SAY().label;

/** Marks the row in a chat. */
export const HELD_ROW_ATTR = "data-held-row";
const FADE_MS = 160;

/** The pointer or the focus on an element with these props keeps the words. */
export function useKeepHeld() {
  // An element that goes away under the pointer gets no leave event.
  useEffect(() => () => { keepHeld("pointer", false); keepHeld("focus", false); }, []);
  return {
    onPointerEnter: () => keepHeld("pointer", true), onPointerLeave: () => keepHeld("pointer", false),
    onFocus: () => keepHeld("focus", true), onBlur: () => keepHeld("focus", false),
  };
}

export function HeldSend({ row }: { row: Held }) {
  return <Button type="button" variant="outline" size="sm" onClick={() => sendHeld(row.managerId)} className="flex-none text-foreground max-sm:h-11">{SAY().send}</Button>;
}

/** The words, the label and Send, as every place outside the chat shows them; the place around it is a column. */
export function HeldWords({ row }: { row: Held }) {
  return (
    <>
      <p className="relative line-clamp-2 whitespace-normal break-words font-semibold" title={row.text}>{row.text}</p>
      <div className="relative flex items-center justify-between gap-3">
        <span className="min-w-0 text-xs text-muted-foreground">{heldLabel()}</span>
        <HeldSend row={row} />
      </div>
    </>
  );
}

export const reduced = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** A picture lies over the whole page. One in a window of its own size does not count: the chat beside it is still seen. */
const covered = (): boolean => [...document.querySelectorAll(FULL_PICTURE_SELECTOR)].some((el) => {
  const r = el.getBoundingClientRect(), page = document.documentElement;
  return Math.ceil(r.width) >= page.clientWidth && Math.ceil(r.height) >= page.clientHeight;
});

/** The held words while no chat on screen shows them (none is open, or a full-screen picture lies over it), and for the exit after they were sent or their time was over.
 * `outside`: the place is a window of its own, so a chat in a hidden tab does not show them either. */
export function useHeldAway(outside = false): { row: Held; leaving: boolean } | null {
  const held = useHeldAny();
  const [away, setAway] = useState(false);
  const [last, setLast] = useState<Held | null>(null);
  useLayoutEffect(() => { // before the paint, so the words never show twice
    if (!held) { setAway(false); return; }
    const look = () => (outside && document.hidden) || ![...document.querySelectorAll(`[${HELD_ROW_ATTR}]`)].some(onScreen) || covered();
    let was = look();
    setAway(was);
    const again = () => { // drawn at once: a later draw could come after a paint with the row and these words
      const now = look();
      if (now !== was) { was = now; flushSync(() => setAway(now)); }
    };
    const watch = new MutationObserver(again); // another page, the chat's page hidden or shown again, or a picture over it (`open`: in a dialog)
    watch.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: [KEPT_HIDDEN, "open"] });
    document.addEventListener("visibilitychange", again);
    return () => { watch.disconnect(); document.removeEventListener("visibilitychange", again); };
  }, [held, outside]);
  const live = away ? held : null;
  useEffect(() => {
    if (live) { setLast(live); return; }
    if (held || reduced()) { setLast(null); return; } // its row in the chat took over: no exit beside it
    const t = setTimeout(() => setLast(null), FADE_MS);
    return () => clearTimeout(t);
  }, [live, held]);
  if (live) return { row: live, leaving: false };
  return last && !held ? { row: last, leaving: true } : null;
}

export function HeldRowView({ row, leaving = false }: { row: Held; leaving?: boolean }) {
  const t = SAY();
  const keep = useKeepHeld();
  return (
    <section aria-label={t.label} inert={leaving} {...{ [HELD_ROW_ATTR]: "" }} {...keep}
      className={`flex min-w-0 items-start gap-2 px-4 pt-3 text-xs text-muted-foreground transition-opacity duration-150 motion-reduce:transition-none starting:opacity-0 ${leaving ? "opacity-0" : ""}`}>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="truncate text-sm text-foreground" title={row.text}>{row.text}</p>
        <p role="status" aria-live="polite" className="min-w-0 break-words">{t.hint}</p>
      </div>
      <HeldSend row={row} />
    </section>
  );
}

/** The held words of `managerId`'s chat. Keeps the last row drawn while it fades out. */
function Fading({ managerId }: { managerId: string }) {
  const held = useHeld(managerId);
  const [last, setLast] = useState(held);
  if (held && held !== last) setLast(held);
  const leaving = !held && !!last;
  useEffect(() => {
    if (!leaving) return;
    const t = setTimeout(() => setLast(null), FADE_MS);
    return () => clearTimeout(t);
  }, [leaving]);
  const shown = held ?? last;
  return shown ? <HeldRowView row={shown} leaving={leaving} /> : null;
}

export const HeldRow = ({ managerId }: { managerId: string }) => <Fading key={managerId} managerId={managerId} />;
