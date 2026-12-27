import type React from "react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, ListTodo, Maximize2, Minimize2, X } from "lucide-react";
import { FOCUS, ICON_BTN } from "@/components/workspace.header.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { closeHref, closeTasks, escClosesTasks, OVERLAY_OPEN, placeHref } from "@/lib/tasks.route.ts";
import { words } from "../../lang/lang.ts";

/** DOM id of the Tasks region: the sidebar toggle points at it with aria-controls. */
export const TASKS_REGION_ID = "workspace-tasks";
/** From this width the Tasks panel docks beside the chat; below it is a drawer over the chat. */
export const TASKS_DOCK_QUERY = "(min-width: 1100px)";
/** localStorage key and default of the docked panel's width (px). */
export const TASKS_WIDTH_KEY = "cm-workspace-tasks-width";
export const TASKS_DEFAULT_PX = 480;

/** True while the window is wide enough to dock the Tasks panel. */
export function useTasksDocked(): boolean {
  const [docked, setDocked] = useState(() => typeof matchMedia === "function" && matchMedia(TASKS_DOCK_QUERY).matches);
  useEffect(() => {
    const mq = matchMedia(TASKS_DOCK_QUERY);
    const on = () => setDocked(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return docked;
}

const isField = (el: EventTarget | null) => el instanceof HTMLElement && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
const overlayOpen = () => !!document.querySelector("dialog[open]") || (CSS.supports?.("selector(:popover-open)") === true && !!document.querySelector(OVERLAY_OPEN));

const SAY = words(
  { toChat: "Back to chat", back: "Back", tasks: "Tasks", full: "Full view", beside: "Show beside the chat", closeTip: "Close tasks (Esc)", close: "Close tasks" },
  { toChat: "Kembali ke chat", back: "Kembali", tasks: "Tasks", full: "Tampilan penuh", beside: "Tampilkan di samping chat", closeTip: "Tutup tugas (Esc)", close: "Tutup tugas" },
);

/** A link styled as the header's icon buttons, named by its tooltip. */
const IconLink = ({ href, label, children }: { href: string; label: string; children: ReactNode }) => (
  <Tooltip side="bottom" content={label}><a href={href} aria-label={label} className={ICON_BTN}>{children}</a></Tooltip>
);

/**
 * Tasks with its own bar: beside the chat (`panel`: Full view and Close) or filling the page (`full`: Back to chat and Side panel).
 * Esc closes it back to the chat unless a dialog or menu is open or the owner is typing outside Tasks. Opening and closing are links,
 * so browser Back undoes them.
 */
export function TasksPanel({ place, params, autoFocus, children }: { place: "panel" | "full"; params: URLSearchParams; /** Focus Close on open (the drawer). */ autoFocus?: boolean; children: ReactNode }) {
  const region = useRef<HTMLElement>(null);
  const close = closeHref(params);
  const say = SAY();
  const back = params.get("chat") ? say.toChat : say.back;
  // Links (so they can open in a new tab), but closing replaces the entry: browser Back must not reopen Tasks.
  const onClose = (e: React.MouseEvent) => { if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey) return; e.preventDefault(); location.replace(close); };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typingOutside = isField(e.target) && !region.current?.contains(e.target as Node);
      if (!escClosesTasks(e, overlayOpen(), typingOutside)) return;
      e.preventDefault();
      location.replace(close);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [close]);
  useEffect(() => { if (autoFocus) region.current?.querySelector<HTMLElement>("[data-tasks-close]")?.focus(); }, [autoFocus]);
  return (
    <section ref={region} id={TASKS_REGION_ID} aria-label={say.tasks}className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
      <div className="flex h-11 flex-none items-center gap-1 border-b px-2">
        {place === "full" && <a href={close} onClick={onClose} className={`inline-flex h-8 items-center gap-1.5 rounded-md px-2 text-sm text-muted-foreground hover:bg-accent hover:text-foreground max-sm:min-h-11 ${FOCUS}`}><ArrowLeft aria-hidden className="size-4" />{back}</a>}
        {place === "panel" && <h2 className="flex items-center gap-1.5 px-1.5 text-sm font-medium"><ListTodo aria-hidden className="size-4 shrink-0 text-muted-foreground" />{say.tasks}</h2>}
        <div className="ml-auto flex items-center gap-1">
          {place === "panel"
            ? <IconLink href={placeHref(params, "full")} label={say.full}><Maximize2 aria-hidden className="size-4" /></IconLink>
            : <IconLink href={placeHref(params, "panel")} label={say.beside}><Minimize2 aria-hidden className="size-4" /></IconLink>}
          <Tooltip side="bottom" content={say.closeTip}>
            <a href={close} onClick={onClose} data-tasks-close aria-label={say.close}aria-keyshortcuts="Escape" className={ICON_BTN}><X aria-hidden className="size-4" /></a>
          </Tooltip>
        </div>
      </div>
      <div className="flex min-h-0 flex-1 flex-col">{children}</div>
    </section>
  );
}

/**
 * The Tasks panel below 1100 px: a native modal `<dialog>` on the right (the chat behind is inert, focus stays inside, and it sits in
 * the top layer). Esc and a click on the dimmed backdrop close it back to the chat, replacing the history entry.
 */
export function TasksDrawer({ params, children }: { params: URLSearchParams; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);
  return (
    <dialog ref={ref} aria-label={SAY().tasks}
      onCancel={(e) => { e.preventDefault(); closeTasks(params); }}
      onClick={(e) => { if (e.target === e.currentTarget) closeTasks(params); }}
      className="m-0 ml-auto h-dvh max-h-none w-[min(560px,100vw)] max-w-none border-l bg-background p-0 text-foreground shadow-xl backdrop:bg-foreground/40">
      <div className="flex h-full flex-col">{children}</div>
    </dialog>
  );
}
