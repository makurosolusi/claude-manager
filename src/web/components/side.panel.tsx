import { useEffect, useId, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import { useReturnFocus } from "@/lib/focus.return.ts";
import { words } from "../../lang/lang.ts";

const SAY = words({ close: "Close" }, { close: "Tutup" });

/** Props of the side panel. */
export interface SidePanelProps {
  /** Shown while true; false closes it. */
  open: boolean;
  /** Heading, also the dialog's accessible name. */
  title: string;
  /** Muted line under the title. */
  description?: ReactNode;
  /** Esc, the X and a backdrop click call this; it may confirm before closing. */
  onClose: () => void;
  /** The body: a scrolling area and an optional sticky footer. */
  children: ReactNode;
}

/**
 * Right-side panel (sheet, peek) on a native modal `<dialog>` (the page behind is inert, so focus stays inside; the browser returns it to the
 * opener on close). Full screen below `sm`. Esc, the X and a backdrop click all ask `onClose`, which may confirm first.
 * `children` fill the rest of the height: put a scrolling body and a sticky footer in them.
 */
export function SidePanel({ open, title, description, onClose, children }: SidePanelProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useReturnFocus(open); // the native return is lost when the whole panel is unmounted on close
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    else if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} aria-labelledby={`${id}-t`} aria-describedby={description ? `${id}-d` : undefined}
      // React bubbles `cancel`: a dialog inside the panel answers its own Escape.
      onCancel={(e) => { if (e.target !== e.currentTarget) return; e.preventDefault(); onClose(); }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
      className="m-0 ml-auto h-dvh max-h-dvh w-full max-w-none overflow-clip border-l bg-background p-0 text-foreground backdrop:bg-black/40 sm:w-[36rem] motion-safe:transition-transform motion-safe:duration-200 motion-safe:starting:open:translate-x-full">
      {open && (
        <div className="flex h-full flex-col">
          {/* The floating avatar rests in its free stretch (companion.layer), so the words are only as wide as they are. */}
          <header data-companion-rest="" className="flex shrink-0 items-start gap-3 border-b px-4 py-3 sm:px-6">
            <div className="min-w-0 flex-1">
              <h2 id={`${id}-t`} className="w-fit max-w-full text-base font-semibold">{title}</h2>
              {description && <p id={`${id}-d`} className="w-fit max-w-full text-sm text-muted-foreground">{description}</p>}
            </div>
            <button type="button" data-panel-close="" aria-label={SAY().close} onClick={onClose}
              className="-mr-2 inline-flex size-11 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-hidden hover:bg-surface-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring sm:size-9">
              <X aria-hidden className="size-4" />
            </button>
          </header>
          {children}
        </div>
      )}
    </dialog>
  );
}
