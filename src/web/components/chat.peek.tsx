import { useEffect, useRef, useState } from "react";
import { words } from "../../lang/lang.ts";
import { lastSaid } from "@/lib/chat.search.client.ts";
import { Z } from "@/lib/layers.ts";
import { tooltipAt } from "@/lib/tooltip.place.ts";

/** How long he rests on a chat before the peek shows. */
export const PEEK_MS = 500;
interface Last { role: "user" | "assistant"; line: string }

const SAY = words({ you: "You: " }, { you: "Anda: " });

/** What a peek shows:the state first, then the last thing said, then who runs the chat. */
export const PeekText = ({ words, last, hint }: { words: string; last: Last | null; hint: string }) => (
  <>
    {words && <span className="block font-medium">{words}</span>}
    {last && <span className="block">{last.role === "user" && <span className="text-muted-foreground">{SAY().you}</span>}{last.line}</span>}
    <span className="block whitespace-pre-line text-muted-foreground">{hint}</span>
  </>
);

/**
 * Resting on a chat row (pointer or keyboard) shows its last sentence and its state beside the column. It lies in its row and listens
 * to it, so nothing in the row moves; it takes no clicks, and a finger never opens it.
 */
export function ChatPeek({ session, words, hint }: { session: string; words: string; hint: string }) {
  const spot = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const [last, setLast] = useState<Last | null>(null);
  useEffect(() => {
    const row = spot.current?.closest("li");
    if (!row) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let asked = 0;
    const hide = () => { clearTimeout(timer); asked++; setOpen(false); };
    const show = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const n = ++asked;
        // Without an answer (still reading, an older dashboard) the state and who runs it are worth showing alone.
        lastSaid(session).then((r) => r.last, () => null).then((l) => { if (n === asked) { setLast(l); setOpen(true); } });
      }, PEEK_MS);
    };
    const over = (e: PointerEvent) => { if (e.pointerType === "mouse") show(); };
    const focus = (e: FocusEvent) => { if ((e.target as HTMLElement).matches("a:focus-visible,button:first-of-type:focus-visible")) show(); };
    row.addEventListener("pointerenter", over);
    row.addEventListener("focusin", focus);
    for (const gone of ["pointerleave", "focusout", "pointerdown", "keydown"]) row.addEventListener(gone, hide);
    return () => {
      hide();
      row.removeEventListener("pointerenter", over);
      row.removeEventListener("focusin", focus);
      for (const gone of ["pointerleave", "focusout", "pointerdown", "keydown"]) row.removeEventListener(gone, hide);
    };
  }, [session]);
  useEffect(() => {
    const el = spot.current;
    const row = el?.closest("li");
    if (!el || !row || typeof el.showPopover !== "function") return;
    if (!open) { if (el.matches(":popover-open")) el.hidePopover(); return; }
    if (!el.matches(":popover-open")) el.showPopover();
    const at = tooltipAt(row.getBoundingClientRect(), { width: el.offsetWidth, height: el.offsetHeight }, { width: innerWidth, height: innerHeight }, "right");
    el.style.left = `${Math.min(at.left, innerWidth - el.offsetWidth - 8)}px`;
    el.style.top = `${at.top}px`;
  }, [open, last]);
  return (
    <span ref={spot} role="tooltip" popover="manual" className={`pointer-events-none hidden ${Z.toast} w-max max-w-72 rounded-md border bg-popover px-2.5 py-1.5 text-left text-xs text-popover-foreground shadow-md open:fixed open:inset-auto open:m-0 open:block`}>
      {open && <PeekText words={words} last={last} hint={hint} />}
    </span>
  );
}
