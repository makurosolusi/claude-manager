import { useEffect, useRef, type ReactNode } from "react";
import { Menu, PanelRight, X } from "lucide-react";
import { focusComposer } from "@/components/workspace.composer.tsx";
import { PANEL_ID, PANEL_TOGGLE_ID } from "@/components/workspace.panel.tsx";
import { useWide } from "@/lib/workspace.use.ts";

/** Same frame as a manager chat: full screen below 1024 px, a panel inside the shell above. */
const FRAME = "fixed inset-0 z-30 flex h-dvh flex-col bg-background lg:static lg:z-auto lg:h-[calc(100dvh-9.5rem)] lg:min-h-96 lg:overflow-hidden lg:rounded-lg lg:border lg:flex-row";
const FOCUS = "outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";

interface Props {
  rail: (close: () => void) => ReactNode;
  title: string;
  /** Link to the manager page of this chat (the technical view). */
  details?: string;
  open: boolean;
  setOpen: (open: boolean) => void;
  children: ReactNode;
  /** The right panel (Files / Editor / Changes), rendered beside the chat; `toggle` is its header button. Absent: no panel (read-only dashboard). */
  panel?: { node: ReactNode; open: boolean; toggle: () => void };
}

/** Rail beside the chat from 1024 px; below, the rail is a drawer behind a Chats button (Esc closes it, focus returns to the button). */
export function WorkspaceFrame({ rail, title, details, open, setOpen, children, panel }: Props) {
  const wide = useWide();
  const button = useRef<HTMLButtonElement>(null);
  const drawer = useRef<HTMLElement>(null);
  const shown = !wide && open;
  useEffect(() => {
    if (!shown) return;
    drawer.current?.querySelector<HTMLElement>("a,button")?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); button.current?.focus(); } };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [shown, setOpen]);
  const close = () => setOpen(false);
  return (
    <div className={FRAME}>
      <button type="button" onClick={focusComposer} className={`sr-only focus:not-sr-only focus:absolute focus:top-1 focus:left-1 focus:z-50 focus:rounded-md focus:bg-background focus:px-3 focus:py-2 focus:text-sm focus:shadow-md ${FOCUS}`}>Skip to chat</button>
      {/* With the panel open the chat needs the room: below 1536 px the rail steps aside until the panel closes. */}
      {wide && <aside className={`w-72 flex-none border-r ${panel?.open ? "max-[1535px]:hidden" : ""}`}>{rail(close)}</aside>}
      {shown && (
        <div className="fixed inset-0 z-40">
          <button type="button" aria-label="Close chats" tabIndex={-1} onClick={() => { close(); button.current?.focus(); }} className="absolute inset-0 bg-foreground/40" />
          <aside ref={drawer} role="dialog" aria-modal="true" aria-label="Chats" className="relative h-full w-80 max-w-[85vw] border-r shadow-lg">
            {rail(close)}
            <button type="button" aria-label="Close chats" onClick={() => { close(); button.current?.focus(); }} className={`absolute top-3 right-3 inline-flex size-9 items-center justify-center rounded-lg hover:bg-accent max-sm:size-11 ${FOCUS}`}><X aria-hidden className="size-4" /></button>
          </aside>
        </div>
      )}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="flex h-12 flex-none items-center gap-2 border-b px-2 pt-[env(safe-area-inset-top)] sm:px-3">
          {!wide && <button ref={button} type="button" aria-label="Chats" aria-expanded={open} onClick={() => setOpen(true)} className={`inline-flex size-9 items-center justify-center rounded-lg hover:bg-accent max-sm:size-11 ${FOCUS}`}><Menu aria-hidden className="size-5" /></button>}
          <h1 className="min-w-0 flex-1 truncate px-1 text-sm font-medium">{title}</h1>
          {panel && (
            <button id={PANEL_TOGGLE_ID} type="button" aria-label="Files and changes" aria-expanded={panel.open} aria-controls={PANEL_ID} onClick={panel.toggle} className={`inline-flex h-9 items-center gap-1.5 rounded-lg px-2.5 text-sm hover:bg-accent max-sm:min-h-11 ${panel.open ? "bg-accent" : ""} ${FOCUS}`}>
              <PanelRight aria-hidden className="size-4" /><span className="max-sm:sr-only">Files</span>
            </button>
          )}
          {details && <a href={details} className={`inline-flex min-h-8 items-center rounded-md px-2 text-xs text-muted-foreground hover:text-foreground max-sm:min-h-11 ${FOCUS}`}>Details</a>}
        </header>
        {children}
      </div>
      {panel?.node}
    </div>
  );
}
