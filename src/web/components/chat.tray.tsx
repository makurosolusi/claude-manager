import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { ChevronUp, X } from "lucide-react";
import { CLOSE_LABEL, restoreName, StatusDot, TrayBadge, TrayItemView } from "@/components/chat.tray.item.tsx";
import { closeMenu } from "@/components/workspace.header.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { Truncate } from "@/components/ui/truncate.tsx";
import { splitTray, TRAY_ANIM_MS, type TrayItem } from "@/lib/chat.tray.ts";
import { cn } from "@/lib/cn.ts";

/** Fade-and-rise on appearing (150 ms); none under prefers-reduced-motion. */
const ENTER = "motion-safe:transition motion-safe:duration-150 motion-safe:starting:translate-y-2 motion-safe:starting:opacity-0";
const SECTION = "flex-none border-t bg-background pb-[env(safe-area-inset-bottom)]";

interface Handlers { onRestore: (item: TrayItem) => void; onClose: (id: string) => void }

/** "+N": the items past the visible ones, as a menu (restore, or close the view). A needs-you chat in it shows on the button. */
function MoreMenu({ items, onRestore, onClose }: { items: TrayItem[] } & Handlers) {
  const needs = items.filter((i) => i.status === "needs").length;
  return (
    <Popover align="end" label="More minimized chats" trigger={(p) => (
      <button type="button" {...p} aria-haspopup="menu" aria-label={`${items.length} more minimized ${items.length === 1 ? "chat" : "chats"}${needs ? `, ${needs} need you` : ""}`}
        className="relative inline-flex min-h-11 flex-none items-center rounded-lg border bg-card px-3 text-sm font-medium hover:bg-accent aria-expanded:bg-accent focus-ring">
        +{items.length}
        {needs > 0 && <StatusDot status="needs" className="absolute top-1.5 right-1.5" />}
      </button>
    )}>
      <div role="menu" aria-label="More minimized chats" className="w-72 max-w-full py-1">
        {items.map((i) => (
          <div key={i.id} className="flex items-center">
            <button type="button" role="menuitem" aria-label={restoreName(i)} onClick={(e) => closeMenu(e, () => onRestore(i))} className="flex min-h-11 min-w-0 flex-1 flex-col justify-center gap-0.5 px-3 text-left outline-hidden hover:bg-surface-hover focus-visible:bg-surface-hover">
              <span className="flex min-w-0 items-center gap-2"><StatusDot status={i.status} /><Truncate className="min-w-0 flex-1 text-sm font-medium">{i.title}</Truncate><TrayBadge item={i} /></span>
              <Truncate className="text-xs text-muted-foreground">{i.line}</Truncate>
            </button>
            <button type="button" role="menuitem" aria-label={`${CLOSE_LABEL} (${i.title})`} onClick={() => onClose(i.id)} className="inline-flex size-11 flex-none items-center justify-center text-muted-foreground outline-hidden hover:bg-surface-hover focus-visible:bg-surface-hover"><X aria-hidden className="size-4" /></button>
          </div>
        ))}
      </div>
    </Popover>
  );
}

/** Below 768 px: one handle row; it opens the list of minimized chats right above it (in the flow, never over the message box). */
function SheetHandle({ items, onRestore, onClose, handle }: { items: TrayItem[]; handle: RefObject<HTMLButtonElement | null> } & Handlers) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const needs = items.filter((i) => i.status === "needs").length;
  const words = `${items.length} minimized ${items.length === 1 ? "chat" : "chats"}${needs ? ` · ${needs} need you` : ""}`;
  return (
    <section aria-label="Minimized chats" data-tray="sheet" className={cn(SECTION, ENTER)}>
      <div id={id} inert={!open} data-open={open} style={{ transitionDuration: `${TRAY_ANIM_MS}ms` }} className="grid grid-rows-[0fr] transition-[grid-template-rows] data-[open=true]:grid-rows-[1fr] motion-reduce:transition-none">
        <div className="min-h-0 overflow-hidden"><div className="flex max-h-[50dvh] flex-col gap-2 overflow-y-auto p-2">
          {items.map((i) => <TrayItemView key={i.id} item={i} onRestore={() => { setOpen(false); onRestore(i); }} onClose={() => onClose(i.id)} />)}
        </div></div>
      </div>
      <button ref={handle} type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)} className="relative flex min-h-11 w-full items-center justify-center gap-2 px-4 text-sm font-medium focus-ring-inset">
        <span aria-hidden className="absolute top-1 left-1/2 h-1 w-9 -translate-x-1/2 rounded-full bg-border" />
        {needs > 0 && <StatusDot status="needs" />}
        <span>{words}</span>
        <ChevronUp aria-hidden className={cn("size-4 text-muted-foreground motion-safe:transition-transform motion-safe:duration-150", open && "rotate-180")} />
      </button>
    </section>
  );
}

interface Props extends Handlers {
  items: TrayItem[];
  /** Below 768 px the tray is a bottom-sheet handle. */
  narrow?: boolean;
  /** The chat just minimized: its item takes the focus (the handle, on a narrow screen). */
  focusId?: string | null;
  onFocused?: () => void;
}

/**
 * The minimized chats, in the flow under the message box: the newest three side by side, the rest behind "+N". Absent when empty.
 * Chats in it keep running and notifying; they are only put away.
 */
export function ChatTray({ items, narrow, focusId, onFocused, onRestore, onClose }: Props) {
  const handle = useRef<HTMLButtonElement>(null);
  const row = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!focusId) return;
    const target = narrow ? handle.current : row.current?.querySelector<HTMLElement>(`[data-tray-restore="${CSS.escape(focusId)}"]`);
    if (!target) return; // the item shows once the chat on screen has left (the next render)
    target.focus();
    onFocused?.();
  }, [focusId, narrow, items, onFocused]);
  if (items.length === 0) return null;
  if (narrow) return <SheetHandle items={items} onRestore={onRestore} onClose={onClose} handle={handle} />;
  const { shown, more } = splitTray(items);
  return (
    <section ref={row} aria-label="Minimized chats" data-tray="dock" className={cn(SECTION, ENTER, "flex items-stretch gap-2 px-3 pt-2 pb-2")}>
      {shown.map((i) => <TrayItemView key={i.id} item={i} className="max-w-72 flex-1 basis-0" onRestore={() => onRestore(i)} onClose={() => onClose(i.id)} />)}
      {more.length > 0 && <MoreMenu items={more} onRestore={onRestore} onClose={onClose} />}
    </section>
  );
}
