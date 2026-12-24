import { useEffect, useRef } from "react";
import type { SlashView } from "@/components/notes.editor.entry.ts";
import { cn } from "@/lib/cn.ts";
import { words } from "../../lang/lang.ts";

const MENU_WIDTH = 288;
const MENU_MAX_HEIGHT = 288;
const EDGE = 8;

const SAY = words(
  { nothing: "Nothing matches. Keep typing, or press Esc.", insert: "Insert" },
  { nothing: "Tidak ada yang cocok. Lanjutkan mengetik, atau tekan Esc.", insert: "Sisipkan" },
);

/** Where the menu sits: under the caret, or above it when there is no room below; kept inside the window (fixed coordinates). */
export function menuPlace(rect: DOMRect | null, win: { width: number; height: number }): { top: number; left: number } {
  if (!rect) return { top: EDGE, left: EDGE };
  const left = Math.max(EDGE, Math.min(rect.left, win.width - MENU_WIDTH - EDGE));
  const below = rect.bottom + 4;
  const top = below + MENU_MAX_HEIGHT > win.height - EDGE && rect.top - MENU_MAX_HEIGHT - 4 > EDGE ? rect.top - MENU_MAX_HEIGHT - 4 : below;
  return { top, left };
}

/** The "/" menu: a list under the caret in the browser's top layer (a manual popover), so no page layer can cover it. */
export function SlashMenu({ view, index, onHover }: { view: SlashView; index: number; onHover: (i: number) => void }) {
  const el = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = el.current;
    if (!node) return;
    if (!node.matches(":popover-open")) node.showPopover?.();
    return () => { if (node.matches(":popover-open")) node.hidePopover?.(); };
  }, []);
  useEffect(() => { el.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" }); }, [index]);
  const win = typeof window === "undefined" ? { width: 1024, height: 768 } : { width: window.innerWidth, height: window.innerHeight }; // no window when rendered on the server (tests)
  const { top, left } = menuPlace(view.rect, win);
  return (
    <div ref={el} popover="manual" id="notes-slash-menu" style={{ top, left, width: MENU_WIDTH, maxHeight: MENU_MAX_HEIGHT, margin: 0, inset: "auto auto auto auto" }}
      className="fixed overflow-y-auto rounded-lg border bg-popover p-1 text-popover-foreground shadow-lg">
      {view.items.length === 0 ? (
        <p className="px-2 py-2 text-meta text-muted-foreground">{SAY().nothing}</p>
      ) : (
        <div role="listbox" aria-label={SAY().insert}>
          {view.items.map((item, i) => (
            <div key={item.id} role="option" aria-selected={i === index} id={`notes-slash-${item.id}`}
              onMouseEnter={() => onHover(i)} onMouseDown={(e) => { e.preventDefault(); view.pick(item); }}
              className={cn("flex min-h-touch cursor-pointer flex-col justify-center rounded-md px-2 py-1.5 md:min-h-0", i === index && "bg-accent text-accent-foreground")}>
              <span className="text-ui font-medium">{item.label}</span>
              <span className="text-meta text-muted-foreground">{item.hint}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
