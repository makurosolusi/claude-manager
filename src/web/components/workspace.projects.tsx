import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { SquarePen } from "lucide-react";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import type { FolderDialogKind } from "@/components/workspace.folder.dialogs.tsx";
import { FIND_ID, ProjectsFind } from "@/components/workspace.projects.find.tsx";
import { ProjectsNotice } from "@/components/workspace.projects.notice.tsx";
import type { ChatRowType } from "@/components/workspace.projects.row.tsx";
import { lazyPage } from "@/lib/lazy.page.tsx";
import { RenameProjectDialog } from "@/components/workspace.projects.dialogs.tsx";
import { ProjectsBoard } from "@/components/workspace.projects.board.tsx";
import type { BoardMove } from "@/lib/workspace.board.ts";
import { ProjectsHeader, SIDEBAR_MORE_ID } from "@/components/workspace.projects.header.tsx";
import { SidebarMenus, type MenuState } from "@/components/workspace.projects.menus.tsx";
import { RAIL_COLLAPSED_ATTR } from "@/components/workspace.rail.resize.tsx";
import { ChatsRailContext, RAIL_COMPACT_ATTR, RAIL_READY_ATTR, useChatsRail } from "@/lib/workspace.chats.rail.ts";
import type { ChatsView } from "@/components/workspace.chats.list.tsx";
import { TidyOffer } from "@/components/workspace.projects.tidy.tsx";
import { ProjectsStrip } from "@/components/workspace.projects.strip.tsx";
import { groupTreeId, ProjectsTree } from "@/components/workspace.projects.tree.tsx";
import { useWorktrees } from "@/components/workspace.projects.worktrees.tsx";
import { ChatsDivider } from "@/components/workspace.chats.divider.tsx";
import { CHATS_PANEL_ID, listFolded, pressHistory, type ChatsPanel } from "@/lib/workspace.chats.panel.ts";
import { useTeams } from "@/components/managers.persona.ts";
import { useManagersSocket } from "@/lib/use.managers.ts";
import { useLiveWorkers, workingFor } from "@/lib/agents.live.ts";
import { boardLineOf } from "@/lib/board.line.ts";
import { nextWaiting, waitingChats, waitingHref } from "@/lib/chat.next.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { getNeeds } from "@/lib/needs.store.ts";
import { forgetRoute } from "@/lib/workspace.sidebar.forget.ts";
import { fmtInt, plural } from "@/lib/format.ts";
import { managerMarkOf } from "@/lib/workspace.manager.mark.ts";
import { chatHint } from "@/lib/workspace.sidebar.words.ts";
import { addGroup, deleteGroup, hideRows, markSeen, markUnread, newGroupId, nextColor, removeProjects, restoreGroup, restoreProjects, setAlias, takeBackGroup, togglePinChat, type Edit, type SidebarGroup } from "@/lib/workspace.sidebar.ops.ts";
import { chatToOpen, rememberChat } from "@/lib/workspace.sidebar.last.ts";
import { buildSidebar, chatsUnder, isWorking, nextNeedsYou, nodeById, type ProjectNode } from "@/lib/workspace.sidebar.model.ts";
import { inSight, leftovers, tidyDue, tidyShown } from "@/lib/workspace.sidebar.others.ts";
import { placeOf, SIDEBAR_ATTR, sidebarKey } from "@/lib/workspace.sidebar.keys.ts";
import { useProjectFacts, useSidebarDoc, useSidebarPrefs } from "@/lib/workspace.sidebar.use.ts";
import { prefActions, useHeldModel } from "@/lib/workspace.sidebar.pane.ts";
import { revealed, useReveal } from "@/lib/workspace.sidebar.reveal.ts";
import { chatDropEdit, chatHome, moveChatBy } from "@/lib/workspace.sidebar.order.ts";
import { useWide } from "@/lib/workspace.use.ts";
import type { WorkspaceRoot } from "@/lib/workspace.client.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import type { ManagerRecord } from "../../host/host.types.ts";
import type { OutsideSession } from "../../managers/outside.sessions.ts";
import { words } from "../../lang/lang.ts";
import { KeyHint } from "@/components/ui/key.hint.tsx";
import { ariaKeys, useKeyLabel } from "@/lib/shortcuts.keys.ts";

const SAY = words(
  {
    newGroup: "New group", region: "Projects", empty: "No projects yet", noMatch: (q: string) => `No project matches “${q}”.`, noFiltered: "No project matches the filters.",
    deleted: (name: string, n: number) => `Deleted “${name}”. ${plural(n, "project")} moved to Ungrouped.`, removed: (name: string) => `Removed “${name}” from the Workspace. Its folder is untouched.`,
    took: (n: number) => `Took ${plural(n, "project")} off the list. Their folders are untouched.`,
    newChat: "New chat", newIn: (name: string | undefined) => `New chat${name ? ` in ${name}` : ""}`,
  },
  {
    newGroup: "Grup baru", region: "Proyek", empty: "Belum ada proyek", noMatch: (q) => `Tidak ada proyek yang cocok dengan “${q}”.`, noFiltered: "Tidak ada proyek yang cocok dengan filter.",
    deleted: (name, n) => `“${name}” dihapus. ${fmtInt(n)} proyek dipindah ke Tanpa grup.`, removed: (name) => `“${name}” dikeluarkan dari Workspace. Foldernya tidak disentuh.`,
    took: (n) => `${fmtInt(n)} proyek dikeluarkan dari list. Foldernya tidak disentuh.`,
    newChat: "Chat baru", newIn: (name) => `Chat baru${name ? ` di ${name}` : ""}`,
  },
);

/** The one New chat button: at the end of the "Projects" heading line, or in the chats header while the projects are a strip. */
export function NewChatLink({ root, onNavigate, className }: { root: WorkspaceRoot | undefined; onNavigate: () => void; className: string }) {
  useKeyLabel("newChat"); // draws the link again when the key changes
  return (
    <Tooltip side="bottom" content={<span className="flex items-center gap-2">{SAY().newIn(root?.name)}<KeyHint id="newChat" /></span>}>
      <a data-new-chat="" href={hashHref("/workspace", { root: root?.id })} onClick={onNavigate} aria-keyshortcuts={ariaKeys("newChat")} className={`inline-flex flex-none items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium text-foreground hover:bg-accent ${FOCUS} ${className}`}><SquarePen aria-hidden className="size-3.5" />{SAY().newChat}</a>
    </Tooltip>
  );
}

/** After the chats panel closed under the keyboard: to the button that opens it again, else to the projects' "…". */
export const focusChatsToggle = (): number => requestAnimationFrame(() => (document.querySelector<HTMLElement>("[data-chats-toggle]") ?? document.getElementById(SIDEBAR_MORE_ID))?.focus());

// The Workspace projects pane (PLAN/workspace.projects-sidebar): header, project search, the grouped tree; collapsed, an
// icon strip beside the chats. Groups, order, pins and unread live on the server; the collapsed and folded state, sort
// and filters in this browser. Markers come from the live chats list and the managers socket, never a per-project poll.

const UNDO_MS = 8000;
/** The ⋮ of the tree's chat rows, downloaded after first paint. */
export const LazyTreeChats = lazyPage("TreeChats", () => import("@/components/workspace.projects.chat.menu.tsx").then((m) => m.TreeChats), { quiet: true });

interface Props {
  roots: WorkspaceRoot[]; root: WorkspaceRoot | undefined; chatId: string | undefined;
  /** Every live chat (all projects). */ managers: ManagerRow[]; titleOf: (m: ManagerRow) => string;
  /** Sessions running in the owner's own terminal (all projects), from the same poll. */ terminal?: OutsideSession[];
  /** The live list was read since the page loaded. */ fresh?: boolean;
  /** Folded state and tree height of the chats panel below the tree (absent: the fixed layout). */ chats?: ChatsPanel;
  onNavigate: () => void; onFolder?: (kind: FolderDialogKind) => void;
  /** The list of projects removed from the Workspace changed (here or in another tab): read `roots` again. */
  onRootsChanged?: () => void;
  /** A chat was renamed, archived or deleted from a row here: read Recents again. */
  onChanged?: () => void;
  /** The chats of the selected project, shown below the tree, or beside the strip when collapsed. */
  children: (chats: ChatsView) => ReactNode;
  /** Shown instead of `children` beside the collapsed strip while the chats column is the compact rail. */
  compactChats?: ReactNode;
  /** The chats entries of the "…" menu: the archive, and archiving older chats. */
  onArchived?: () => void; onOlder?: () => void;
}

/** Status frames of the shared socket (chats someone has open), merged over the polled list. Mounted after the first paint only: a static render must not open a socket. */
function LiveStatus({ onStatus }: { onStatus: (m: ManagerRecord) => void }) {
  const socket = useManagersSocket();
  useEffect(() => socket.on("status", (f: { manager: ManagerRecord }) => onStatus(f.manager)), [socket, onStatus]);
  return null;
}

/** A row with a fresher status frame over it. The host's own word (`board.state`) was made for the older facts: once the frame changes them, the facts speak until the next list. */
export const patched = (m: ManagerRow, frame: ManagerRecord): ManagerRow => {
  const row = { ...m, ...frame, cwd: m.cwd }; // the list writes the folder the way the projects do, the frame as the chat was started
  const same = row.status === m.status && row.exit?.at === m.exit?.at && row.lastTurnOk === m.lastTurnOk;
  return same || !m.board ? row : { ...row, board: { ...m.board, state: undefined } };
};

export function ProjectsPane({ roots, root, chatId, managers, titleOf, terminal, fresh: listed = false, chats, onNavigate, onFolder, onRootsChanged, onChanged, children, compactChats, onArchived, onOlder }: Props) {
  const editable = onFolder !== undefined; // absent in a read-only dashboard
  const { doc, loaded, error, apply, reload: reloadDoc, clearError } = useSidebarDoc(onRootsChanged);
  // The project list changed (Open Folder, a reload after a removal): the server may have dropped a project from the removed list, so read the document again or it keeps hiding it.
  const rootsKey = roots.map((r) => r.id).join("\n");
  const firstKey = useRef(true);
  useEffect(() => { if (firstKey.current) { firstKey.current = false; return; } reloadDoc(); }, [rootsKey, reloadDoc]);
  const [prefs, setPrefs] = useSidebarPrefs();
  const pa = prefActions(prefs, setPrefs);
  const wide = useWide(); // below 1024 px the rail is a drawer: always the full pane
  const facts = useProjectFacts();
  const [q, setQ] = useState("");
  const [renaming, setRenaming] = useState<string | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [undo, setUndo] = useState<{ text: string; edit?: Edit; /** Runs after the edit when Undo is clicked. */ then?: () => void } | null>(null);
  const [renamingProject, setRenamingProject] = useState<ProjectNode | null>(null);
  const [board, setBoard] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [patch, setPatch] = useState<Record<string, ManagerRecord>>({});
  const lastFocus = useRef<HTMLElement | null>(null);
  const onStatus = useCallback((m: ManagerRecord) => setPatch((p) => ({ ...p, [m.id]: m })), []);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { setMounted(true); const t = setInterval(() => setNow(Date.now()), 60_000); return () => clearInterval(t); }, []);
  useEffect(() => setPatch((p) => (Object.keys(p).length ? {} : p)), [managers]); // a fresh list replaces the socket's patches (same object when none: no render loop)
  const live = managers.map((m) => (patch[m.id] ? patched(m, patch[m.id]!) : m));
  const liveWorkers = useLiveWorkers(managers);
  const teams = useTeams();

  const [pointing, setPointing] = useState(false); // rows never move under the pointer (useHeldModel)
  const [ChatRow, setChatRow] = useState<ChatRowType>();
  const [held, setHeld] = useState(0); // open row menus and name boxes
  const onHold = useCallback((by: number) => setHeld((n) => n + by), []);
  const input = { roots, doc, managers: live, titleOf, terminal, git: facts.git, cost: facts.cost, lastActive: facts.lastActive, known: facts.known, sort: prefs.sort, filters: prefs.filters, query: q.trim(), now };
  const model = useHeldModel(buildSidebar(input),
    doc, pointing || menu !== null || held > 0, JSON.stringify([prefs.sort, prefs.filters, q.trim()]));
  const hold = { onPointerEnter: () => setPointing(true), onPointerLeave: () => setPointing(false) };
  const inOrder = inSight(model, pa.othersOpen, root?.id);
  const folded = new Set(q.trim() ? [] : prefs.folded); // a search opens every group
  const open = (r: string, chat?: string) => { location.hash = hashHref("/workspace", { root: r, chat }); onNavigate(); };
  // A project header selects the chat last open there, else its top chat; only a project without chats opens a new one.
  const openProject = (r: string, chat?: string) => open(r, chat ?? chatToOpen(nodeById(model, r)?.chats ?? [], prefs.lastChat[r]));
  useEffect(() => { if (root && chatId) setPrefs((p) => { const lastChat = rememberChat(p.lastChat, root.id, chatId); return lastChat === p.lastChat ? p : { ...p, lastChat }; }); }, [root?.id, chatId]);
  const rail = useChatsRail();
  const [opened, setOpened] = useState(false); // the owner opened the pane on a narrow viewport, where it is collapsed on its own and unsaved
  useEffect(() => { if (!rail.narrow) setOpened(false); }, [rail.narrow]);
  const collapse = (on: boolean) => { setOpened(!on); setPrefs((p) => ({ ...p, collapsed: on })); };

  // The open chat counts as seen: on opening, and whenever a turn ends while it is shown.
  const current = chatId ? live.find((m) => m.id === chatId) : undefined;
  const seenAt = current && (current.lastEventAt ?? current.createdAt);
  const busy = current ? isWorking(current) : false;
  useEffect(() => {
    if (!loaded || !editable || !chatId || !seenAt) return;
    const was = doc.seen[chatId];
    if (was === undefined || was === "" || (!busy && was < seenAt)) apply(markSeen(chatId, seenAt > new Date().toISOString() ? seenAt : new Date().toISOString()));
  }, [loaded, editable, chatId, seenAt, busy]); // doc is read, not watched: a save must not re-trigger it

  const tree = useRef<HTMLElement>(null);
  const wanted = prefs.collapsed || (rail.narrow && !opened);
  const latest = useRef({ model, inOrder, collapsed: wanted, chatId, chats, rail });
  latest.current = { model, inOrder, collapsed: wanted, chatId, chats, rail };
  const collapsed = wanted && wide;
  useEffect(() => (collapsed ? listFolded(() => collapse(false)) : undefined), [collapsed]);
  useReveal(model, chatId, (chat) => { if (collapsed) collapse(false); setQ(""); setPrefs((p) => revealed(p, model, chat)); });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const k = sidebarKey(e, placeOf(e.target as HTMLElement | null, document.body));
      if (!k || document.querySelector("dialog[open]")) return;
      const { model: m, inOrder, collapsed, chatId: cur, chats: panel, rail: r } = latest.current;
      e.preventDefault();
      if (k.kind === "find") { collapse(false); requestAnimationFrame(() => document.getElementById(FIND_ID)?.focus()); }
      else if (k.kind === "chats") {
        const inside = panel?.open && document.activeElement?.closest(`#${CHATS_PANEL_ID}`);
        if (panel) pressHistory();
        if (inside) focusChatsToggle();
      }
      else if (k.kind === "collapse") collapse(!collapsed);
      else if (k.kind === "rail") { if (collapsed) r.toggle(); } // the compact rail exists only beside the collapsed strip
      else if (k.kind === "jump") { const p = inOrder[k.n - 1]; if (p) open(p.root.id); }
      else {
        const to = nextWaiting(waitingChats(getNeeds().view?.items ?? []), cur); // the button's list; the rows' own marks when it has none
        const a = to ? undefined : nextNeedsYou(m.attention, cur);
        if (to) { location.hash = waitingHref(to); onNavigate(); } else if (a) open(a.root, a.chat);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []); // reads `latest`: one listener for the pane's life

  const fresh = useRef<{ id: string; back: Edit } | null>(null); // a group just made, still waiting for its first name
  const newGroup = (projects: string[] = []) => {
    const g = { id: newGroupId(), name: SAY().newGroup, color: nextColor(doc) };
    fresh.current = { id: g.id, back: takeBackGroup(g.id, Object.fromEntries(Object.entries(doc.member).filter(([p]) => projects.includes(p)))) };
    apply(addGroup(g, projects));
    setPrefs((p) => ({ ...p, folded: p.folded.filter((k) => k !== g.id) }));
    setRenaming(g.id);
  };
  const named = (id: string, none: boolean) => {
    const made = fresh.current?.id === id ? fresh.current : null;
    fresh.current = null;
    if (made && none) apply(made.back);
  };
  const removeGroup = (g: SidebarGroup) => {
    const members = Object.entries(doc.member).filter(([, id]) => id === g.id).map(([p]) => p);
    const at = doc.groups.findIndex((x) => x.id === g.id);
    apply(deleteGroup(g.id));
    setUndo({ text: SAY().deleted(g.name, members.length), edit: restoreGroup(g, at, members) });
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-tree-id="${CSS.escape(groupTreeId(""))}"]`)?.focus());
  };
  useEffect(() => { if (!undo) return; const t = setTimeout(() => setUndo(null), UNDO_MS); return () => clearTimeout(t); }, [undo]);
  const worktrees = useWorktrees({ say: (text) => setUndo({ text }), onRemoved: (id) => apply(hideRows([id])) });
  const openMenu = (at: { x: number; y: number }, node: ProjectNode) => { setMenu({ kind: "project", at, node }); if (editable) worktrees.check(node); };

  const forget = (node: ProjectNode) => {
    const id = node.root.id;
    apply(removeProjects([id]));
    // The open project is gone from the list: land on the next one, not on a project the sidebar no longer shows; Undo comes back to it.
    const route = forgetRoute(model.flat, id, { root: root?.id, chat: chatId });
    if (route) location.hash = route.away;
    const back = route && (() => { if (location.hash === route.away) location.hash = route.back; }); // not when the owner went elsewhere since
    setUndo({ text: SAY().removed(node.root.name), edit: restoreProjects([id]), then: back || undefined });
  };

  // Leftover projects: one offer a month. It is dated when it first shows, so it goes by itself after a day without an answer.
  const spare = editable && loaded && facts.known ? leftovers(model, root?.id, doc.removed).map((p) => p.root.id) : [];
  const offering = spare.length > 0 && tidyShown(prefs.tidy, now);
  useEffect(() => { if (offering) setPrefs((p) => (tidyDue(p.tidy, Date.now()) ? { ...p, tidy: { at: Date.now(), done: false } } : p)); }, [offering]);
  const answered = () => setPrefs((p) => ({ ...p, tidy: { at: p.tidy?.at ?? Date.now(), done: true } }));
  const tidy = () => {
    answered();
    apply(removeProjects(spare));
    setUndo({ text: SAY().took(spare.length), edit: restoreProjects(spare) });
  };

  const homeOf = (chat: string) => chatHome(model, chat);
  const view: ChatsView = {
    lines: chatsUnder(model, root?.id, prefs.sort), editable, homeOf: (chat) => homeOf(chat)?.root.id,
    hintOf: (c) => chatHint(c, { by: managerMarkOf(c.agent, teams)?.label, workers: c.bots ?? workingFor(live, liveWorkers, c.id), board: boardLineOf(live, c.id) }),
    onPin: (chat) => apply(togglePinChat(chat)),
    onMark: (c) => apply(c.unread ? markSeen(c.id, c.at ?? new Date().toISOString()) : markUnread(c.id)),
    onMove: (chat, delta) => { const n = homeOf(chat); if (n) { apply(moveChatBy(n.root.id, chat, delta, n.chats.map((c) => c.id))); pa.toManual(); } },
    onDrop: (chat, over) => { const n = homeOf(chat); const edit = n && chatDropEdit(n.root.id, chat, over, n.chats.map((c) => c.id)); if (edit) { apply(edit); pa.toManual(); } },
  };

  const remember = () => { lastFocus.current = document.activeElement as HTMLElement | null; };
  /** Back to the row, or the board card, the menu was opened from. */
  const refocus = () => {
    const card = lastFocus.current?.closest<HTMLElement>("[data-board-card]")?.dataset.boardCard;
    if (card) document.querySelector<HTMLElement>(`[data-board-card="${CSS.escape(card)}"] [data-board-open]`)?.focus();
    else lastFocus.current?.closest<HTMLElement>("[role=treeitem]")?.focus();
  };
  const feed = { live, workers: liveWorkers, fresh: listed };
  /** A card placed on the board: stored, shown in the owner's own order, and undoable. */
  const moved = (m: BoardMove) => { apply(m.edit); pa.toManual(); setUndo({ text: m.text, edit: m.undo }); };
  const notice = (error || undo) && <ProjectsNotice error={error} text={undo?.text} onUndo={undo?.edit ? () => { if (undo.edit) apply(undo.edit); undo.then?.(); setUndo(null); } : undefined} onDismiss={() => { clearError(); setUndo(null); }} />;

  if (collapsed) {
    return (
      <ChatsRailContext.Provider value={{ collapsed: true, compact: rail.compact, toggle: rail.toggle }}>
        <div {...{ [SIDEBAR_ATTR]: "", [RAIL_COLLAPSED_ATTR]: "", ...(rail.compact && { [RAIL_COMPACT_ATTR]: "" }), ...(rail.ready && { [RAIL_READY_ATTR]: "" }) }} className="flex h-full min-h-0 w-full overflow-hidden">
          {mounted && <LiveStatus onStatus={onStatus} />}
          <ProjectsStrip model={model} projects={inOrder} selected={root?.id} onOpen={(r) => openProject(r)} onExpand={() => collapse(false)}
            onInbox={() => { const a = model.attention[0]; if (a) open(a.root, a.chat); else collapse(false); }} />
          <div {...hold} className="flex min-h-0 min-w-0 flex-1 flex-col">{rail.compact && compactChats ? compactChats : children(view)}</div>
        </div>
      </ChatsRailContext.Provider>
    );
  }
  return (
    <div {...{ [SIDEBAR_ATTR]: "" }} className="flex h-full min-h-0 w-full flex-col">
      {mounted && <LiveStatus onStatus={onStatus} />}
      <section ref={tree} aria-label={SAY().region} style={chats?.open && wide && chats.height !== null ? { height: chats.height } : undefined}
        className={`flex min-h-0 flex-col ${chats && !chats.open ? "flex-1" : chats?.height != null && wide ? "flex-none border-b" : "max-h-[50%] flex-none border-b max-sm:max-h-[42%] lg:max-h-[62%]"}`}>
        <ProjectsHeader attention={model.attention} filters={prefs.filters} sort={prefs.sort} groups={doc.groups} editable={editable}
          onFilters={(filters) => setPrefs((p) => ({ ...p, filters }))} onSort={(sort) => setPrefs((p) => ({ ...p, sort }))}
          onOpenItem={(a) => open(a.root, a.chat)} onCollapse={wide ? () => collapse(true) : undefined} onNewGroup={() => newGroup()} onBoard={() => setBoard(true)} removed={doc.removed} onRestore={(id) => apply(restoreProjects([id]))} onFolder={onFolder} onNavigate={onNavigate}
          onClean={editable ? worktrees.askClean : undefined} cleaning={worktrees.cleaning} onArchived={onArchived} onOlder={editable ? onOlder : undefined} olderOff={!root} />
        {/* The negative margins keep the line as tall as its heading. A phone's taller button hangs 14 px below it; the padding there leaves 8 px to the search box. */}
        <div className="flex items-center gap-2 px-3.5 pt-3 max-sm:pb-2.5">
          <h2 className="min-w-0 flex-1 truncate text-xs font-semibold text-muted-foreground">{SAY().region}</h2>
          <NewChatLink root={root} onNavigate={onNavigate} className="-my-1.5 -mr-1.5 h-7 max-sm:-my-3.5 max-sm:h-11" />
        </div>
        <ProjectsFind value={q} onChange={setQ} />
        <div data-projects-scroll="" className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-1.5 pb-2" onKeyDownCapture={(e) => { if (e.key === "F10" || e.key === "ContextMenu") remember(); }} onContextMenuCapture={remember} onClickCapture={remember} {...hold}>
          {(model.groups.length > 0 || model.temp.length > 0) && (
            <ProjectsTree model={model} selected={root?.id} now={now} editable={editable}
              folded={folded} onFold={pa.onFold} othersOpen={pa.othersOpen} onOthers={pa.onOthers}
              renaming={renaming} setRenaming={setRenaming} onNamed={named} apply={apply}
              onReorder={pa.toManual} tags={doc.groups}
              onGroupMenu={(at, g) => setMenu({ kind: "group", at, g })}
              handlers={{ onOpen: openProject, onMenu: openMenu, chatId, chatsOpen: pa.chatsOpen, onChats: pa.onChats, ChatRow }}
              temp={{ open: pa.tempOpen, onToggle: pa.toggleTemp }} feed={feed} onMove={moved} />
          )}
          {offering && <TidyOffer count={spare.length} onHide={tidy} onLater={answered} />}
          {model.groups.length === 0 && model.temp.length === 0 && (
            <p className="px-2 py-3 text-sm text-muted-foreground">{roots.length === 0 ? SAY().empty : q.trim() ? SAY().noMatch(q.trim()) : SAY().noFiltered}</p>
          )}
          {!board && notice}
          {mounted && <LazyTreeChats view={view} homeOf={homeOf} live={live} rootId={root?.id} chatId={chatId} onChanged={onChanged} onNavigate={onNavigate} onHold={onHold} onRow={setChatRow} />}
        </div>
      </section>
      {board && <ProjectsBoard input={input} feed={feed} apply={apply} selected={root?.id} editable={editable} view={prefs.boardView} onView={(boardView) => setPrefs((p) => ({ ...p, boardView }))}
        onClose={() => setBoard(false)} onNavigate={onNavigate} onOpen={(id) => openProject(id)} onUndoable={(text, edit) => setUndo({ text, edit })} onMove={moved} notice={notice}
        onMenu={(at, node) => { remember(); openMenu(at, node); }} onAddProject={onFolder ? () => { setBoard(false); onNavigate(); onFolder("open"); } : undefined} />}
      {chats?.open && wide && <ChatsDivider tree={tree} panel={chats} />}
      <div id={CHATS_PANEL_ID} {...hold} className={`flex min-h-0 flex-col ${chats && !chats.open ? "flex-none" : "flex-1"}`}>{children(view)}</div>
      <SidebarMenus menu={menu} doc={doc} model={model} editable={editable} setMenu={setMenu} apply={apply} worktree={worktrees.state} onRemoveWorktree={worktrees.askRemove}
        onHidden={(text, edit) => setUndo({ text, edit })}
        onRenameProject={setRenamingProject} onRemoveProject={forget} onCopied={(text) => setUndo({ text })}
        onReorder={pa.toManual}
        onNewChat={(r) => { setBoard(false); open(r); }} onNewGroup={(projects) => { setBoard(false); newGroup(projects); }} onRename={(id) => setRenaming(id)} onDelete={removeGroup}
        onClosed={refocus} />
      <RenameProjectDialog node={renamingProject} current={renamingProject ? doc.alias[renamingProject.root.id] ?? "" : ""} onCancel={() => setRenamingProject(null)}
        onSave={(id, name) => { setRenamingProject(null); apply(setAlias(id, name)); }} />
      {worktrees.dialogs}
    </div>
  );
}
