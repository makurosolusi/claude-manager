import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { SquareArrowOutUpRight } from "lucide-react";
import { Z } from "@/lib/layers.ts";
import { TERMINAL_DRAG_TYPE, type Point } from "@/lib/terminal.drag.ts";
import { CHAT_COLUMN_ID } from "@/lib/workspace.mention.ts";
import { words } from "../../lang/lang.ts";

// The chat beside the panel, as the place where a dragged terminal gets a window of its own.

const SAY = words({ drop: "Drop to open in its own window" }, { drop: "Lepaskan untuk membukanya di jendela sendiri" });

/** The chat under a dragged terminal. Anything else is the chat's own to take: the end of the terminal's drag may have been lost. */
const chatAt = (e: DragEvent) => (e.dataTransfer?.types.includes(TERMINAL_DRAG_TYPE) && (e.target as Element | null)?.closest?.(`#${CHAT_COLUMN_ID}`)) || null;

/** While `on` (a terminal of this page is dragged): the chat's box while the pointer is over it, else null. `onDrop` hears the point on the screen. */
export function useChatDrop(on: boolean, onDrop: (at: Point) => void): DOMRect | null {
  const [zone, setZone] = useState<DOMRect | null>(null);
  const cb = useRef(onDrop);
  cb.current = onDrop;
  useEffect(() => {
    if (!on) return;
    let last: EventTarget | null = null;
    let lit = false;
    const light = (chat: Element | null) => { if (!!chat !== lit) { lit = !!chat; setZone(chat?.getBoundingClientRect() ?? null); } };
    // Entering counts as being over it: a quick hand lets go before the first dragover.
    const enter = (e: DragEvent) => { last = e.target; over(e); };
    // The next element is entered before the last one is left, so only a pointer that leaves the page leaves the last one entered.
    const leave = (e: DragEvent) => { if (e.target === last) light(null); };
    const over = (e: DragEvent) => {
      const chat = chatAt(e);
      light(chat);
      if (!chat) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
    };
    const drop = (e: DragEvent) => {
      if (!chatAt(e)) return;
      e.preventDefault();
      light(null);
      cb.current({ x: e.screenX, y: e.screenY });
    };
    // No pointer moves during a drag: it is over, also when the dragged tab was gone and nobody heard its end.
    const moved = () => light(null);
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragleave", leave);
    window.addEventListener("dragover", over);
    window.addEventListener("drop", drop);
    window.addEventListener("pointermove", moved);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("dragover", over);
      window.removeEventListener("drop", drop);
      window.removeEventListener("pointermove", moved);
      setZone(null);
    };
  }, [on]);
  return zone;
}

/** Drawn over the chat as for a file dragged onto it (MentionDropZone). */
export function ChatDropZone({ zone }: { zone: DOMRect | null }) {
  if (!zone) return null;
  return createPortal(
    <div role="presentation" data-landing="window" style={{ top: zone.top, left: zone.left, width: zone.width, height: zone.height }}
      className={`pointer-events-none fixed ${Z.toast} flex items-center justify-center border-2 border-dashed border-ring bg-primary/10`}>
      <p className="flex items-center gap-2 rounded-2xl border bg-card px-6 py-4 text-base font-medium shadow-md"><SquareArrowOutUpRight aria-hidden className="size-4 flex-none text-muted-foreground" />{SAY().drop}</p>
    </div>,
    document.body,
  );
}
