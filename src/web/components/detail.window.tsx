// The window an item's details open in, so the list behind it never moves. It knows nothing of what it shows.
import { useEffect, useId, useRef, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { close: "Close", previous: "Previous", next: "Next", at: (n: number, of: number) => `${n} of ${of}` },
  { close: "Tutup", previous: "Sebelumnya", next: "Berikutnya", at: (n, of) => `${n} dari ${of}` },
);

/** Where the item stands in the list it was opened from. */
export interface DetailWalk {
  /** From 0. */
  at: number;
  of: number;
  onStep: (by: -1 | 1) => void;
  /** Next is the obvious move now, so it is drawn as the main button. */
  nextMain?: boolean;
}

export interface DetailWindowProps {
  open: boolean;
  onClose: () => void;
  /** Over the title: the short name it goes by elsewhere. */
  about?: ReactNode;
  /** Names the window. */
  title: ReactNode;
  /** Under the title: how it stands and since when. */
  state?: ReactNode;
  /** The only part that scrolls. */
  children: ReactNode;
  /** Always in sight: the item's own buttons. */
  footer?: ReactNode;
  walk?: DetailWalk;
  /** Something is typed: a click outside then does not close. */
  guard?: boolean;
  /** What gets the focus on closing; absent or gone: what had it when the window opened. */
  opener?: () => HTMLElement | null | undefined;
}

/** Arrow keys belong to whatever is being written in or chosen from. */
const usesArrows = (el: Element | null): boolean => !!el?.closest?.("input, textarea, select, [contenteditable=true], [role=menu], [role=listbox]");

/** Native `<dialog>`: centred from `sm`, a sheet from the bottom on a phone. Esc, Close and a click outside ask `onClose`. */
export function DetailWindow({ open, onClose, about, title, state, children, footer, walk, guard, opener }: DetailWindowProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const id = useId();
  const t = SAY();
  const before = useRef<HTMLElement | null>(null);
  const back = useRef(opener);
  back.current = opener;
  // A drag that starts inside and ends outside (selecting text) is not a click outside.
  const pressedOutside = useRef(false);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      before.current = document.activeElement as HTMLElement | null;
      d.showModal();
      // A field that asks for something takes the focus; else the window itself, so no link or button lights up unasked.
      (d.querySelector?.<HTMLElement>("textarea, input:not([type=hidden])") ?? d).focus();
    } else if (!open && d.open) {
      d.close();
      (back.current?.() ?? before.current)?.focus();
    }
  }, [open]);
  const nav = useRef<HTMLElement>(null);
  // Another item starts at its top. The focus stays inside when what had it went with the last item or became disabled at an end.
  useEffect(() => {
    if (body.current) body.current.scrollTop = 0;
    const d = ref.current;
    if (!d?.open) return;
    const had = document.activeElement as (HTMLElement & { disabled?: boolean }) | null;
    if (had && d.contains(had) && !had.disabled) return;
    (nav.current?.querySelector?.<HTMLElement>("button:not(:disabled)") ?? d).focus();
  }, [walk?.at]);
  const step = (by: -1 | 1) => { if (walk && walk.at + by >= 0 && walk.at + by < walk.of) walk.onStep(by); };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    const by = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : null;
    if (by === null || usesArrows(e.target as Element)) return;
    e.preventDefault();
    step(by);
  };
  const onClick = (e: MouseEvent) => { if (pressedOutside.current && e.target === ref.current && !guard) onClose(); };
  return (
    <dialog ref={ref} tabIndex={-1} aria-labelledby={id} onCancel={(e) => { e.preventDefault(); onClose(); }} onKeyDown={onKeyDown}
      onMouseDown={(e) => { pressedOutside.current = e.target === ref.current; }} onClick={onClick}
      className="m-auto max-h-[min(90dvh,48rem)] flex-col overflow-hidden rounded-lg border border-border bg-card p-0 text-card-foreground shadow-lg outline-hidden backdrop:bg-black/50 open:flex max-sm:mb-0 max-sm:max-h-[92dvh] max-sm:w-full max-sm:max-w-none max-sm:rounded-b-none motion-safe:max-sm:transition-transform motion-safe:max-sm:starting:open:translate-y-full sm:w-[min(40rem,calc(100vw-1.5rem))]">
      {open && (
        <>
          <header className="flex shrink-0 items-start gap-2 border-b px-4 py-3">
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              {about}
              {/* Not an <h2>: the title may be a field or a form while it is renamed. */}
              <div role="heading" aria-level={2} id={id} className="text-base font-semibold break-words">{title}</div>
              {state}
            </div>
            <Button type="button" size="icon-sm" variant="ghost" className="shrink-0 max-sm:size-11" aria-label={t.close} title={t.close} onClick={onClose}><X aria-hidden /></Button>
          </header>
          <div ref={body} className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-3">{children}</div>
          {(footer || walk) && (
            // Walk stays by the bottom line when the buttons grow into a form or a line is said above them.
            <footer className="flex shrink-0 flex-wrap items-end justify-between gap-2 border-t px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
              <div className="flex min-h-8 min-w-0 flex-1 basis-60 flex-col justify-center">{footer}</div>
              {walk && walk.of > 1 && (
                <nav ref={nav} className="ml-auto flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
                  <Button type="button" size="sm" variant="ghost" className="max-sm:size-11" aria-label={t.previous} title={t.previous} disabled={walk.at <= 0} onClick={() => step(-1)}><ChevronLeft aria-hidden /></Button>
                  <span aria-live="polite">{t.at(walk.at + 1, walk.of)}</span>
                  <Button type="button" size="sm" variant={walk.nextMain ? "default" : "ghost"} className="max-sm:h-11 max-sm:min-w-11" aria-label={t.next} title={t.next} disabled={walk.at >= walk.of - 1} onClick={() => step(1)}>{walk.nextMain && t.next}<ChevronRight aria-hidden /></Button>
                </nav>
              )}
            </footer>
          )}
        </>
      )}
    </dialog>
  );
}
