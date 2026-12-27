import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronRight, LayoutDashboard, Menu, PanelLeft, X } from "lucide-react";
import { ProjectName } from "@/components/name.mark.tsx";
import { NeedsBadge } from "@/components/needs.badge.tsx";
import type { ChatActions } from "@/components/workspace.chat.menu.tsx";
import { COMPOSER_ID, focusComposer } from "@/components/workspace.composer.tsx";
import { ChatHeadContext, EditableTitle, FOCUS, IconButton, NO_CHAT_HEAD, type ChatHead } from "@/components/workspace.header.tsx";
import { HeaderTools } from "@/components/workspace.header.more.tsx";
import { PhoneButtons, type PhoneNeeds } from "@/components/workspace.phone.tsx";
import { AwayChip } from "@/components/shell.status.tsx";
import { ResizableRail } from "@/components/workspace.rail.resize.tsx";
import { SleepStrip } from "@/components/sleep.strip.tsx";
import { chatFlex, PanelSplit } from "@/components/workspace.split.tsx";
import { ChatTray } from "@/components/workspace.tray.tsx";
import { TASKS_DEFAULT_PX, TASKS_WIDTH_KEY } from "@/components/tasks.panel.tsx";
import { useWriteMode } from "@/lib/agent.write.ts";
import { CHAT_COLUMN_ID } from "@/lib/workspace.mention.ts";
import { lazyPage } from "@/lib/lazy.page.tsx";
import { takeEscape } from "@/lib/escape.ts";
import { hashHref, parseHash } from "@/lib/hash.route.ts";
import { useManagerRows } from "@/lib/managers.list.store.ts";
import { usePhone } from "@/lib/phone.use.ts";
import { isFilesKey, isNewChatKey } from "@/lib/shortcuts.ts";
import { useChatTray } from "@/lib/workspace.tray.use.ts";
import { useWide } from "@/lib/workspace.use.ts";
import { Z } from "@/lib/layers.ts";
import { words } from "../../lang/lang.ts";

/** Full screen below 1024 px; from there the whole canvas beside the dashboard's icon sidebar. */
// `--notes-dock` is the width of the docked Notes panel (set by notes.float.use), so the chat shrinks beside it instead of sitting under it.
const FRAME = `fixed inset-0 ${Z.nav} flex h-dvh flex-col bg-background pr-[var(--notes-dock,0px)] lg:static lg:z-auto lg:h-full lg:min-h-0 lg:flex-1 lg:flex-row lg:overflow-hidden`;
const MineDialog = lazyPage("MineDialog", () => import("@/components/workspace.mine.tsx").then((m) => m.MineDialog));
/** localStorage key of the rail's shown/hidden choice. */
export const RAIL_KEY = "cm-workspace-rail";

function useRailPref(key: string): [boolean, () => void] {
  const [shown, setShown] = useState(() => { try { return localStorage.getItem(key) !== "hidden"; } catch { return true; } });
  const toggle = () => setShown((s) => {
    try { localStorage.setItem(key, s ? "hidden" : "shown"); } catch { /* storage blocked: the choice holds for this page view */ }
    return !s;
  });
  return [shown, toggle];
}

const SAY = words(
  {
    skip: "Skip to chat", closeChats: "Close chats", dialog: "Projects and chats", region: "Chat", hide: "Hide chats", show: "Show chats", chats: "Chats",
    closeNamed: (name: string) => `Close ${name}`, hideNamed: (name: string) => `Hide ${name}`, showNamed: (name: string) => `Show ${name}`,
    waitingNamed: (name: string, n: number) => (n ? `${name}, ${n} waiting` : name),
  },
  {
    skip: "Lompat ke chat", closeChats: "Tutup list chat", dialog: "Proyek dan chat", region: "Chat", hide: "Sembunyikan list chat", show: "Tampilkan list chat", chats: "List chat",
    closeNamed: (name) => `Tutup ${name}`, hideNamed: (name) => `Sembunyikan ${name}`, showNamed: (name) => `Tampilkan ${name}`,
    waitingNamed: (name, n) => (n ? `${name}, ${n} menunggu` : name),
  },
);

interface Props {
  rail: (close: () => void) => ReactNode;
  title: string;
  /** Project name shown as the crumb before the title. */
  project?: string;
  /** Set for a live chat: the title becomes click-to-rename. */
  onRename?: (name: string) => void;
  /** What More's menu can do with the chat on screen (Rename edits the title here). */
  chat?: Omit<ChatActions, "onRename" | "onBoard">;
  /** Where ⌘⇧O goes. */
  newChatHref: string;
  open: boolean;
  setOpen: (open: boolean) => void;
  children: ReactNode;
  /** The right panel (Files / Editor / Changes), rendered beside the chat; `toggle` is its header button. Absent: no panel (read-only dashboard). */
  panel?: { node: ReactNode; open: boolean; toggle: () => void; /** The panel is maximized: it takes the room of the rail and most of the chat. */ max?: boolean; /** The terminal is minimized: the panel is a slim bar and the rest of the workspace gets the room. */ min?: boolean };
  /** The Tasks panel: docked beside the chat in its own split (the Files panel steps aside), else `node` is its own modal drawer. */
  tasks?: { node: ReactNode; docked: boolean };
  /** The Undo line of what the header's menu just did, under the chat. */
  notice?: ReactNode;
  /** On a phone: whether the list of what waits stands over the chat, and its switch. */
  needs?: PhoneNeeds;
  /**
   * The rail holds something else than the chat list (Central's overview): its name, the key that remembers it hidden, and the number
   * waiting in it. The header then has no New chat and no Minimize: the page has one chat.
   */
  railAs?: { label: string; key: string; count?: number };
  /** The line is lost and no chat is on screen whose own strip says so. */
  away?: boolean;
}

/** Rail (collapsible) | chat | resizable panel from 1024 px; below, rail and panel are sheets. ⌘B toggles the panel, ⌘⇧O starts a new chat. */
export function WorkspaceFrame({ rail, title, project, onRename, chat, newChatHref, open, setOpen, children, panel, tasks, notice, needs, railAs, away }: Props) {
  const wide = useWide();
  const phone = usePhone();
  const [railShown, toggleRail] = useRailPref(railAs?.key ?? RAIL_KEY);
  const [editing, setEditing] = useState(false);
  const [head, setHead] = useState<ChatHead>(NO_CHAT_HEAD);
  /** The title on screen; held while he renames, so a request that starts meanwhile cannot change what he edits. */
  const shownTitle = useRef(title);
  if (!editing) shownTitle.current = head.title ?? title;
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
      if (isFilesKey(e) && toggle) { e.preventDefault(); toggle(); }
      else if (isNewChatKey(e)) { e.preventDefault(); location.hash = newChatHref; focusComposer(); }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [toggle, newChatHref]);
  const close = () => setOpen(false);
  const t = SAY();
  const closeLabel = railAs ? t.closeNamed(railAs.label) : t.closeChats;
  const waiting = railAs?.count ?? 0;
  // Which chat is on screen is in the address; `chat` says that it is one with a menu (a full-page view has none).
  const at = typeof location === "undefined" ? undefined : parseHash(location.hash).params.get("chat") ?? undefined;
  const managers = useManagerRows() ?? [];
  // The list of his messages is read by session, as a transcript is: a read-only dashboard has none.
  const session = at && (managers.find((m) => m.id === at)?.sessionId ?? at);
  const beside = wide && !!(tasks?.docked || panel?.open);
  const readable = useWriteMode() === true;
  const [mineOf, setMineOf] = useState<string>();
  const tray = useChatTray({
    managers, chat: chat ? at : undefined, root: parseHash(newChatHref).params.get("root") ?? undefined, composerId: COMPOSER_ID,
    hrefFor: (root, id) => hashHref("/workspace", { root, chat: id }),
  });
  return (
    <div className={FRAME} data-night-surface="">
      <button type="button" onClick={focusComposer} className={`sr-only focus:not-sr-only focus:absolute focus:top-1 focus:left-1 focus:z-(--z-toast) focus:rounded-md focus:bg-background focus:px-3 focus:py-2 focus:text-sm focus:shadow-md ${FOCUS}`}>{t.skip}</button>
      {/* With the panel open below 1280 px the chat needs the room: the rail steps aside until the panel closes. */}
      {wide && railShown && !(panel?.open && panel.max) && <ResizableRail label={railAs?.label} className={panel?.open || tasks ? "max-[1279px]:hidden" : ""}>{rail(close)}</ResizableRail>}
      {shown && (
        <div className={`fixed inset-0 ${Z.overlay}`}>
          <button type="button" aria-label={closeLabel} tabIndex={-1} onClick={() => { close(); button.current?.focus(); }} className="absolute inset-0 bg-foreground/40" />
          <aside ref={drawer} role="dialog" aria-modal="true" aria-label={railAs?.label ?? t.dialog} className="relative h-full w-80 max-w-[85vw] border-r bg-background shadow-lg">
            {rail(close)}
            <button type="button" aria-label={closeLabel} onClick={() => { close(); button.current?.focus(); }} className={`absolute top-2 right-2 inline-flex size-11 items-center justify-center rounded-md hover:bg-accent ${FOCUS}`}><X aria-hidden className="size-4" /></button>
          </aside>
        </div>
      )}
      <div id={CHAT_COLUMN_ID} role="region" aria-label={t.region} className={`flex min-h-0 min-w-0 ${chatFlex(beside, !tasks?.docked && !!panel?.max)} flex-col max-sm:pt-[env(safe-area-inset-top)]`}>
        {/* Two zones that never overlap: the title takes all the room the few buttons beside it leave (truncated, clipped); those are always
            whole. On a phone the same bar stands at the bottom, where a thumb reaches it: one bar, so it takes no height from the chat. */}
        <header className="@container flex h-12 flex-none items-center gap-2 border-b px-2 pt-[env(safe-area-inset-top)] max-sm:order-last max-sm:border-t max-sm:border-b-0 max-sm:pt-0 sm:px-3">
          <div className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden">
            {wide
              ? <IconButton label={railAs ? (railShown ? t.hideNamed : t.showNamed)(railAs.label) : railShown ? t.hide : t.show} onClick={toggleRail}><PanelLeft aria-hidden className="size-4" /></IconButton>
              : railAs ? <button ref={button} type="button" aria-label={t.waitingNamed(railAs.label, waiting)} aria-expanded={open} onClick={() => setOpen(true)} className={`relative inline-flex size-11 flex-none items-center justify-center rounded-md hover:bg-accent ${FOCUS}`}><LayoutDashboard aria-hidden className="size-5" />{waiting > 0 && <span aria-hidden className="absolute top-0.5 right-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-tone-danger px-1 text-[10px] leading-none font-semibold text-white tabular-nums dark:text-background">{waiting > 99 ? "99+" : waiting}</span>}</button>
              : <button ref={button} type="button" aria-label={t.chats} aria-expanded={open} onClick={() => setOpen(true)} className={`relative inline-flex size-11 flex-none items-center justify-center rounded-md hover:bg-accent ${FOCUS}`}><Menu aria-hidden className="size-5" />{/* A phone has the number on its bell. */}<NeedsBadge className="absolute top-0.5 right-0.5 max-sm:hidden" /></button>}
            <div className="flex min-w-0 items-center gap-1 px-1 overflow-hidden">
              {project && <ProjectName name={project} className="hidden max-w-48 flex-none text-sm text-muted-foreground lg:inline-flex" />}
              {project && <ChevronRight aria-hidden className="hidden size-3.5 flex-none text-fg-subtle lg:inline" />}
              <EditableTitle title={shownTitle.current} onRename={onRename} editing={editing} setEditing={setEditing} className="min-w-0" />
            </div>
          </div>
          <AwayChip away={!!away} />
          {!railAs && <div className="-mr-2 flex flex-none items-center sm:hidden"><PhoneButtons needs={needs} newChatHref={newChatHref} onNew={() => { if (needs?.shown) needs.toggle(); }} /></div>}
          <HeaderTools live={head.live} overview={head.overview} openBoard={head.openBoard} chat={chat && { ...chat, onMine: session && readable ? () => setMineOf(session) : undefined, onMinimize: railAs ? undefined : tray.minimize, onRename: onRename && (() => setEditing(true)) }} panel={panel} />
        </header>
        <SleepStrip />
        <ChatHeadContext.Provider value={setHead}>{children}</ChatHeadContext.Provider>
        {notice}
        {mineOf && mineOf === session && <MineDialog key={mineOf} session={mineOf} onClose={() => setMineOf(undefined)} />}
        <ChatTray items={tray.items} phone={phone} focusId={tray.focusId} onFocused={tray.focused} onRestore={tray.restore} onClose={tray.close} />
      </div>
      {panel && <PanelSplit wide={wide} open={panel.open && !tasks?.docked} max={panel.max} min={panel.min}>{panel.node}</PanelSplit>}
      {tasks?.docked && <PanelSplit wide open widthKey={TASKS_WIDTH_KEY} defaultWidth={TASKS_DEFAULT_PX}>{tasks.node}</PanelSplit>}
      {tasks && !tasks.docked && tasks.node}
    </div>
  );
}
