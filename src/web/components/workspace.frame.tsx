import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronRight, Menu, Minimize2, PanelLeft, PanelRight, X } from "lucide-react";
import { TRAY_SHORTCUT } from "@/lib/chat.tray.ts";
import { focusComposer } from "@/components/workspace.composer.tsx";
import { ChatMenu, EditableTitle, FOCUS, HEADER_ACTIONS_SLOT_ID, HEADER_MENU_SLOT_ID, HeaderSlot, IconButton, MENU_ITEM, closeMenu } from "@/components/workspace.header.tsx";
import { WorkspaceFloats } from "@/components/workspace.floats.tsx";
import { PresencePill } from "@/components/presence.pill.tsx";
import { PANEL_ID, PANEL_TOGGLE_ID } from "@/components/workspace.panel.tsx";
import { ResizableRail } from "@/components/workspace.rail.resize.tsx";
import { SleepStrip } from "@/components/sleep.strip.tsx";
import { SleepToggle } from "@/components/sleep.toggle.tsx";
import { PanelSplit } from "@/components/workspace.split.tsx";
import { TASKS_DEFAULT_PX, TASKS_WIDTH_KEY } from "@/components/tasks.panel.tsx";
import { CHAT_COLUMN_ID } from "@/lib/workspace.mention.ts";
import { ScrollFade } from "@/components/ui/scroll.fade.tsx";
import { cn } from "@/lib/cn.ts";
import { takeEscape } from "@/lib/escape.ts";
import { useWide } from "@/lib/workspace.use.ts";
import { Z } from "@/lib/layers.ts";

/** Full screen below 1024 px; from there the whole canvas beside the dashboard's icon sidebar. */
// `--notes-dock` is the width of the docked Notes panel (set by notes.float.use), so the chat shrinks beside it instead of sitting under it.
const FRAME = `fixed inset-0 ${Z.nav} flex h-dvh flex-col bg-background pr-[var(--notes-dock,0px)] lg:static lg:z-auto lg:h-full lg:min-h-0 lg:flex-1 lg:flex-row lg:overflow-hidden`;
/** localStorage key of the rail's shown/hidden choice. */
export const RAIL_KEY = "cm-workspace-rail";
const isMod = (e: KeyboardEvent) => (e.metaKey || e.ctrlKey) && !e.altKey;
/** One group of the header's right-hand icons; an empty group (no sleep state yet, read-only page) takes no room. */
const GROUP = "flex items-center gap-1 empty:hidden";
/** The thin line before a group, centered in the same gap the buttons keep. */
/** A ⋯ menu item that stands in for a header icon on phones (the icon shows from sm up). */
const PHONE_ITEM = `${MENU_ITEM} sm:hidden`;
const DIVIDED ="before:mr-1 before:h-5 before:w-px before:bg-border before:content-['']";

function useRailPref(): [boolean, () => void] {
  const [shown, setShown] = useState(() => { try { return localStorage.getItem(RAIL_KEY) !== "hidden"; } catch { return true; } });
  const toggle = () => setShown((s) => {
    try { localStorage.setItem(RAIL_KEY, s ? "hidden" : "shown"); } catch { /* storage blocked: the choice holds for this page view */ }
    return !s;
  });
  return [shown, toggle];
}

interface Props {
  rail: (close: () => void) => ReactNode;
  title: string;
  /** Project name shown as the crumb before the title. */
  project?: string;
  /** Set for a live chat: the title becomes click-to-rename. */
  onRename?: (name: string) => void;
  /** Set for a live chat: the More menu offers Delete. */
  onDelete?: () => void;
  /** Link to the manager page of this chat (the technical view). */
  details?: string;
  /** Where ⌘⇧O goes. */
  newChatHref: string;
  open: boolean;
  setOpen: (open: boolean) => void;
  children: ReactNode;
  /** The right panel (Files / Editor / Changes), rendered beside the chat; `toggle` is its header button. Absent: no panel (read-only dashboard). */
  panel?: { node: ReactNode; open: boolean; toggle: () => void; /** The panel is maximized: it takes the room of the rail and most of the chat. */ max?: boolean; /** The terminal is minimized: the panel is a slim bar and the rest of the workspace gets the room. */ min?: boolean };
  /** The Tasks panel: docked beside the chat in its own split (the Files panel steps aside), else `node` is its own modal drawer. */
  tasks?: { node: ReactNode; docked: boolean };
  /** Set for a live chat: the header's Minimize button puts the chat away in the tray. */
  minimize?: () => void;
  /** The tray of minimized chats, under the chat. */
  tray?: ReactNode;
}

/** Rail (collapsible) | chat | resizable panel from 1024 px; below, rail and panel are sheets. ⌘B toggles the panel, ⌘⇧O starts a new chat. */
export function WorkspaceFrame({ rail, title, project, onRename, onDelete, details, newChatHref, open, setOpen, children, panel, tasks, minimize, tray }: Props) {
  const wide = useWide();
  const [railShown, toggleRail] = useRailPref();
  const [editing, setEditing] = useState(false);
  /** A chat's ⋯ menu (Rename, technical view, Delete); a full-page view has none. */
  const chatMenu = !!(details || onRename || onDelete);
  const button = useRef<HTMLButtonElement>(null);
  const drawer = useRef<HTMLElement>(null);
  const shown = !wide && open;
  useEffect(() => {
    if (!shown) return;
    drawer.current?.querySelector<HTMLElement>("a,button")?.focus();
    const onKey = (e: KeyboardEvent) => { if (takeEscape(e)) { setOpen(false); button.current?.focus(); } };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [shown, setOpen]);
  const toggle = panel?.toggle;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isMod(e)) return;
      const k = e.key.toLowerCase();
      if (k === "b" && !e.shiftKey && toggle) { e.preventDefault(); toggle(); }
      else if (k === "o" && e.shiftKey) { e.preventDefault(); location.hash = newChatHref; focusComposer(); }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [toggle, newChatHref]);
  const close = () => setOpen(false);
  return (
    <div className={FRAME} data-night-surface="">
      <button type="button" onClick={focusComposer} className={`sr-only focus:not-sr-only focus:absolute focus:top-1 focus:left-1 focus:z-(--z-toast) focus:rounded-md focus:bg-background focus:px-3 focus:py-2 focus:text-sm focus:shadow-md ${FOCUS}`}>Skip to chat</button>
      {/* With the panel open below 1280 px the chat needs the room: the rail steps aside until the panel closes. */}
      {wide && railShown && !(panel?.open && panel.max) && <ResizableRail className={panel?.open || tasks ? "max-[1279px]:hidden" : ""}>{rail(close)}</ResizableRail>}
      {shown && (
        <div className={`fixed inset-0 ${Z.overlay}`}>
          <button type="button" aria-label="Close chats" tabIndex={-1} onClick={() => { close(); button.current?.focus(); }} className="absolute inset-0 bg-foreground/40" />
          <aside ref={drawer} role="dialog" aria-modal="true" aria-label="Chats" className="relative h-full w-80 max-w-[85vw] border-r bg-background shadow-lg">
            {rail(close)}
            <button type="button" aria-label="Close chats" onClick={() => { close(); button.current?.focus(); }} className={`absolute top-2 right-2 inline-flex size-11 items-center justify-center rounded-md hover:bg-accent ${FOCUS}`}><X aria-hidden className="size-4" /></button>
          </aside>
        </div>
      )}
      <div id={CHAT_COLUMN_ID} className="flex min-h-0 min-w-0 flex-1 flex-col">
        {/* Two zones that never overlap: the left one keeps the chats button and a few letters of the title (truncated, clipped); the right one
            takes its full size when it fits, else scrolls its icons sideways inside itself, so the page never scrolls (phones, 280 px). */}
        <header className="grid h-12 flex-none grid-cols-[minmax(6rem,1fr)_minmax(0,auto)] items-center gap-3 border-b px-2 pt-[env(safe-area-inset-top)] sm:px-3">
          <div className="flex min-w-0 items-center gap-1 overflow-hidden">
            {wide
              ? <IconButton label={railShown ? "Hide chats" : "Show chats"} onClick={toggleRail}><PanelLeft aria-hidden className="size-4" /></IconButton>
              : <button ref={button} type="button" aria-label="Chats" aria-expanded={open} onClick={() => setOpen(true)} className={`inline-flex size-11 flex-none items-center justify-center rounded-md hover:bg-accent ${FOCUS}`}><Menu aria-hidden className="size-5" /></button>}
            <div className="flex min-w-0 items-center gap-1 px-1 overflow-hidden">
              {project && <span className="hidden max-w-48 truncate text-sm text-muted-foreground lg:inline">{project}</span>}
              {project && <ChevronRight aria-hidden className="hidden size-3.5 flex-none text-fg-subtle lg:inline" />}
              <EditableTitle title={title} onRename={onRename} editing={editing} setEditing={setEditing} className="min-w-0" />
            </div>
          </div>
          {/* A box that scrolls sideways also cuts above and below: it takes the header's whole height, so the badges on the buttons' corners stay whole. */}
          <ScrollFade className="-my-0.5 py-0.5 sm:-my-1.5 sm:py-1.5">
            {/* Groups, left to right: status, my tools, sleep, layout; a thin line before each group after the first. The row's icon buttons are 36 px
                (44 px on phones, as high as the header nearly is, so a badge sits inside its button there). */}
            <div className="flex flex-none items-center gap-1 sm:[--spacing-hit:2.25rem] max-sm:[&_[data-badge]]:top-0.5 max-sm:[&_[data-badge]]:right-0.5">
              <div role="group" aria-label="Status" data-header-group="status" className={GROUP}>
                <div id={HEADER_ACTIONS_SLOT_ID} className="flex items-center gap-1 empty:hidden" />
                {/* The app hides its top bar here, so the working menu (and ⌥⇧W) lives in this header. */}
                <PresencePill compact />
              </div>
              <div role="group" aria-label="My tools" data-header-group="tools" className={cn(GROUP, DIVIDED)}>
                <WorkspaceFloats />
              </div>
              <div role="group" aria-label="Sleep" data-header-group="sleep" className={cn(GROUP, DIVIDED)}>
                <SleepToggle />
              </div>
              <div role="group" aria-label="Layout" data-header-group="layout" className={cn(GROUP, DIVIDED)}>
                {/* With a chat menu, below sm Minimize and Files move into the ⋯ menu (PHONE_ITEM) so the phone row fits at 280 px.
                    Without one (a full-page view) they stay in the row at every width: a ⋯ menu would hold nothing else. */}
                <div className={cn("contents", chatMenu && "max-sm:hidden")}>
                  {minimize && <IconButton label="Minimize chat" kbd={TRAY_SHORTCUT} onClick={minimize}><Minimize2 aria-hidden className="size-4" /></IconButton>}
                  {panel && (
                    <IconButton id={PANEL_TOGGLE_ID} label={panel.open ? "Hide files" : "Show files"} kbd="⌘B" pressed={panel.open} aria-expanded={panel.open} aria-controls={PANEL_ID} onClick={panel.toggle}>
                      <PanelRight aria-hidden className="size-4" />
                    </IconButton>
                  )}
                </div>
                {chatMenu && <ChatMenu details={details} onRename={onRename && (() => setEditing(true))} onDelete={onDelete} />}
                {chatMenu && (minimize || panel) && (
                  <HeaderSlot target={HEADER_MENU_SLOT_ID}>
                    {minimize && <button type="button" role="menuitem" className={PHONE_ITEM} onClick={(e) => closeMenu(e, minimize)}><Minimize2 aria-hidden className="size-4 text-muted-foreground" />Minimize chat</button>}
                    {panel && <button type="button" role="menuitem" className={PHONE_ITEM} onClick={(e) => closeMenu(e, panel.toggle)}><PanelRight aria-hidden className="size-4 text-muted-foreground" />{panel.open ? "Hide files" : "Show files"}</button>}
                  </HeaderSlot>
                )}
              </div>
            </div>
          </ScrollFade>
        </header>
        <SleepStrip />
        {children}
        {tray}
      </div>
      {panel && <PanelSplit wide={wide} open={panel.open && !tasks?.docked} max={panel.max} min={panel.min}>{panel.node}</PanelSplit>}
      {tasks?.docked && <PanelSplit wide open widthKey={TASKS_WIDTH_KEY} defaultWidth={TASKS_DEFAULT_PX}>{tasks.node}</PanelSplit>}
      {tasks && !tasks.docked && tasks.node}
    </div>
  );
}
