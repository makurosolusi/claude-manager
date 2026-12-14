import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Search } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import type { FolderDialogKind } from "@/components/workspace.folder.dialogs.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { RemoveProjectDialog, RenameProjectDialog } from "@/components/workspace.projects.dialogs.tsx";
import { ProjectsHeader } from "@/components/workspace.projects.header.tsx";
import { SidebarMenus, type MenuState } from "@/components/workspace.projects.menus.tsx";
import { RAIL_COLLAPSED_ATTR } from "@/components/workspace.rail.resize.tsx";
import { ProjectsStrip } from "@/components/workspace.projects.strip.tsx";
import { groupTreeId, ProjectsTree } from "@/components/workspace.projects.tree.tsx";
import { ChatsDivider } from "@/components/workspace.chats.divider.tsx";
import { CHATS_PANEL_ID, type ChatsPanel } from "@/lib/workspace.chats.panel.ts";
import { useTeams } from "@/components/managers.persona.ts";
import { useManagersSocket } from "@/lib/use.managers.ts";
import { useLiveWorkers, workingFor } from "@/lib/agents.live.ts";
import { boardLineOf } from "@/lib/board.line.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { forgetRoute } from "@/lib/workspace.sidebar.forget.ts";
import { plural } from "@/lib/format.ts";
import { addGroup, deleteGroup, hideRows, markSeen, newGroupId, nextColor, removeProjects, restoreGroup, restoreProjects, setAlias, type Edit, type SidebarGroup } from "@/lib/workspace.sidebar.ops.ts";
import { buildSidebar, isWorking, nextNeedsYou, type ChatLine, type ProjectNode } from "@/lib/workspace.sidebar.model.ts";
import { whyFailed } from "@/lib/workspace.files.ts";
import { checkWorktree, cleanProjects, isLinkedWorktree, removeWorktree, type WorktreeState } from "@/lib/workspace.worktree.ts";
import { placeOf, SIDEBAR_ATTR, sidebarKey } from "@/lib/workspace.sidebar.keys.ts";
import { useHeldModel, useProjectFacts, useSidebarDoc, useSidebarPrefs } from "@/lib/workspace.sidebar.use.ts";
import { sortByRecent } from "@/lib/workspace.sidebar.order.ts";
import { useWide } from "@/lib/workspace.use.ts";
import type { WorkspaceRoot } from "@/lib/workspace.client.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import type { ManagerRecord } from "../../host/host.types.ts";
import type { OutsideSession } from "../../managers/outside.sessions.ts";

// The Workspace projects pane (PLAN/workspace.projects-sidebar): header, project search, the grouped tree; collapsed, an
// icon strip beside the chats. Groups, order, pins and unread live on the server; the collapsed and folded state, sort
// and filters in this browser. Markers come from the live chats list and the managers socket, never a per-project poll.

const UNDO_MS = 8000;
/** Key in the folded list that means "Temporary & removed" is open (the group is folded unless it is listed). */
const TEMP_OPEN = "~temp:open";
export const FIND_ID = "workspace-find-project";

interface Props {
  roots: WorkspaceRoot[]; root: WorkspaceRoot | undefined; chatId: string | undefined;
  /** Every live chat (all projects). */ managers: ManagerRow[]; titleOf: (m: ManagerRow) => string;
  /** Sessions running in the owner's own terminal (all projects), from the same poll. */ terminal?: OutsideSession[];
  /** Folded state and tree height of the chats panel below the tree (absent: the fixed layout). */ chats?: ChatsPanel;
  onNavigate: () => void; onFolder?: (kind: FolderDialogKind) => void;
  /** The list of projects removed from the Workspace changed (here or in another tab): read `roots` again. */
  onRootsChanged?: () => void;
  /** Archive / Delete of an open chat from its sub-row menu; the rail owns both (confirm, trash, Undo). */
  onArchiveChat?: (chat: ChatLine) => void; onDeleteChat?: (chat: ChatLine) => void;
  /** The chats of the selected project, shown below the tree, or beside the strip when collapsed. */
  children: ReactNode;
}

/** Status frames of the shared socket (chats someone has open), merged over the polled list. Mounted after the first paint only: a static render must not open a socket. */
function LiveStatus({ onStatus }: { onStatus: (m: ManagerRecord) => void }) {
  const socket = useManagersSocket();
  useEffect(() => socket.on("status", (f: { manager: ManagerRecord }) => onStatus(f.manager)), [socket, onStatus]);
  return null;
}

export function ProjectsPane({ roots, root, chatId, managers, titleOf, terminal, chats, onNavigate, onFolder, onRootsChanged, onArchiveChat, onDeleteChat, children }: Props) {
  const editable = onFolder !== undefined; // absent in a read-only dashboard
  const { doc, loaded, error, apply, reload: reloadDoc, clearError } = useSidebarDoc(onRootsChanged);
  // The project list changed (Open Folder, a reload after a removal): the server may have dropped a project from the removed list, so read the document again or it keeps hiding it.
  const rootsKey = roots.map((r) => r.id).join("\n");
  const firstKey = useRef(true);
  useEffect(() => { if (firstKey.current) { firstKey.current = false; return; } reloadDoc(); }, [rootsKey, reloadDoc]);
  const [prefs, setPrefs] = useSidebarPrefs();
  const wide = useWide(); // below 1024 px the rail is a drawer: always the full pane
  const facts = useProjectFacts();
  const [q, setQ] = useState("");
  const [renaming, setRenaming] = useState<string | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [ask, setAsk] = useState<SidebarGroup | null>(null);
  const [undo, setUndo] = useState<{ text: string; edit?: Edit; /** Runs after the edit when Undo is clicked. */ then?: () => void } | null>(null);
  const [worktree, setWorktree] = useState<WorktreeState | null>(null);
  const [cleaning, setCleaning] = useState(false);
  const [removing, setRemoving] = useState<ProjectNode | null>(null);
  const [renamingProject, setRenamingProject] = useState<ProjectNode | null>(null);
  const [forgetting, setForgetting] = useState<ProjectNode | null>(null);
  const [mounted, setMounted] = useState(false);
  const [patch, setPatch] = useState<Record<string, ManagerRecord>>({});
  const lastFocus = useRef<HTMLElement | null>(null);
  const onStatus = useCallback((m: ManagerRecord) => setPatch((p) => ({ ...p, [m.id]: m })), []);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { setMounted(true); const t = setInterval(() => setNow(Date.now()), 60_000); return () => clearInterval(t); }, []);
  useEffect(() => setPatch((p) => (Object.keys(p).length ? {} : p)), [managers]); // a fresh list replaces the socket's patches (same object when none: no render loop)
  const live = managers.map((m) => (patch[m.id] ? { ...m, ...patch[m.id] } : m));
  const liveWorkers = useLiveWorkers(managers);
  const teams = useTeams();

  const [pointing, setPointing] = useState(false); // rows never move under the pointer (useHeldModel)
  const model = useHeldModel(buildSidebar({ roots, doc, managers: live, titleOf, terminal, git: facts.git, cost: facts.cost, lastActive: facts.lastActive, sort: prefs.sort, filters: prefs.filters, query: q.trim(), now }), doc, pointing || menu !== null);
  const folded = new Set(q.trim() ? [] : prefs.folded); // a search opens every group
  const open = (r: string, chat?: string) => { location.hash = hashHref("/workspace", { root: r, chat }); onNavigate(); };
  const collapse = (on: boolean) => setPrefs((p) => ({ ...p, collapsed: on }));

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
  const latest = useRef({ model, collapsed: prefs.collapsed, chatId, chats });
  latest.current = { model, collapsed: prefs.collapsed, chatId, chats };
  const collapsed = prefs.collapsed && wide;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const k = sidebarKey(e, placeOf(e.target as HTMLElement | null, document.body));
      if (!k || document.querySelector("dialog[open]")) return;
      const { model: m, collapsed, chatId: cur, chats: panel } = latest.current;
      e.preventDefault();
      if (k.kind === "find") { collapse(false); requestAnimationFrame(() => document.getElementById(FIND_ID)?.focus()); }
      else if (k.kind === "chats") panel?.toggle();
      else if (k.kind === "collapse") collapse(!collapsed);
      else if (k.kind === "jump") { const p = m.flat[k.n - 1]; if (p) open(p.root.id); }
      else { const a = nextNeedsYou(m.attention, cur); if (a) open(a.root, a.chat); }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []); // reads `latest`: one listener for the pane's life

  const newGroup = (projects: string[] = []) => {
    const g = { id: newGroupId(), name: "New group", color: nextColor(doc) };
    apply(addGroup(g, projects));
    setPrefs((p) => ({ ...p, folded: p.folded.filter((k) => k !== g.id) }));
    setRenaming(g.id);
  };
  const removeGroup = (g: SidebarGroup) => {
    const members = Object.entries(doc.member).filter(([, id]) => id === g.id).map(([p]) => p);
    const at = doc.groups.findIndex((x) => x.id === g.id);
    apply(deleteGroup(g.id));
    setUndo({ text: `Deleted “${g.name}”. ${plural(members.length, "project")} moved to Ungrouped.`, edit: restoreGroup(g, at, members) });
  };
  useEffect(() => { if (!undo) return; const t = setTimeout(() => setUndo(null), UNDO_MS); return () => clearTimeout(t); }, [undo]);
  const memberCount = (g: SidebarGroup | null) => (g ? Object.values(doc.member).filter((id) => id === g.id).length : 0);

  // Opening a worktree's menu asks the server once whether it can be removed; the item says why not until it answers.
  const openMenu = (at: { x: number; y: number }, node: ProjectNode) => {
    setMenu({ kind: "project", at, node });
    if (!editable || !isLinkedWorktree(node)) return;
    const id = node.root.id;
    setWorktree({ id, check: "checking" });
    const done = (check: WorktreeState["check"]) => setWorktree((w) => (w?.id === id ? { id, check } : w));
    checkWorktree(id).then(done, (e: unknown) => done({ removable: false, reason: `Could not check: ${whyFailed(e)}` }));
  };
  const remove = (node: ProjectNode) => {
    const id = node.root.id;
    const name = node.git?.branch ?? node.root.name;
    removeWorktree(id).then(
      () => { apply(hideRows([id])); setUndo({ text: `Removed the worktree “${name}”. Its branch is kept.` }); }, // gone from disk: also off the list
      (e: unknown) => setUndo({ text: `Could not remove “${name}”: ${whyFailed(e)}` }),
    );
  };

  const forget = (node: ProjectNode) => {
    const id = node.root.id;
    apply(removeProjects([id]));
    // The open project is gone from the list: land on the next one, not on a project the sidebar no longer shows; Undo comes back to it.
    const route = forgetRoute(model.flat, id, { root: root?.id, chat: chatId });
    if (route) location.hash = route.away;
    const back = route && (() => { if (location.hash === route.away) location.hash = route.back; }); // not when the owner went elsewhere since
    setUndo({ text: `Removed “${node.root.name}” from the Workspace. Its folder is untouched.`, edit: restoreProjects([id]), then: back || undefined });
  };

  // "Clean up now": the outcome is one line in the status area below the tree, no popup.
  const cleanNow = () => {
    setCleaning(true);
    cleanProjects().then((r) => setUndo({ text: r.summary ? `${r.summary}.` : "Nothing to clean up." }), (e: unknown) => setUndo({ text: `Could not clean up: ${whyFailed(e)}` })).finally(() => setCleaning(false));
  };
  const toggleTemp = () => setPrefs((p) => ({ ...p, folded: p.folded.includes(TEMP_OPEN) ? p.folded.filter((k) => k !== TEMP_OPEN) : [...p.folded, TEMP_OPEN] })); // folded by default: "open" is what is stored

  const remember = () => { lastFocus.current = document.activeElement as HTMLElement | null; };

  if (collapsed) {
    return (
      <div {...{ [SIDEBAR_ATTR]: "", [RAIL_COLLAPSED_ATTR]: "" }} className="flex h-full min-h-0 w-full">
        {mounted && <LiveStatus onStatus={onStatus} />}
        <ProjectsStrip model={model} selected={root?.id} onOpen={(r) => open(r)} onExpand={() => collapse(false)}
          onInbox={() => { const a = model.attention[0]; if (a) open(a.root, a.chat); else collapse(false); }} />
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">{children}</div>
      </div>
    );
  }
  return (
    <div {...{ [SIDEBAR_ATTR]: "" }} className="flex h-full min-h-0 w-full flex-col">
      {mounted && <LiveStatus onStatus={onStatus} />}
      <section ref={tree} aria-label="Projects" style={chats?.open && wide && chats.height !== null ? { height: chats.height } : undefined}
        className={`flex min-h-0 flex-col border-b ${chats && !chats.open ? "flex-1" : chats?.height != null && wide ? "flex-none" : "max-h-[58%] flex-none"}`}>
        <ProjectsHeader attention={model.attention} now={now} filters={prefs.filters} sort={prefs.sort} groups={doc.groups} editable={editable}
          onFilters={(filters) => setPrefs((p) => ({ ...p, filters }))} onSort={(sort) => setPrefs((p) => ({ ...p, sort }))}
          onOpenItem={(a) => open(a.root, a.chat)} onCollapse={wide ? () => collapse(true) : undefined} onNewGroup={() => newGroup()} removed={doc.removed} onRestore={(id) => apply(restoreProjects([id]))} onFolder={onFolder} onNavigate={onNavigate}
          onSortRecent={() => { apply(sortByRecent(model)); setPrefs((p) => ({ ...p, sort: "manual" })); }} />
        <div className="px-2 pb-1.5">
          <label className="flex h-8 items-center gap-2 rounded-md border bg-background px-2 text-sm focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/30 max-sm:h-11">
            <Search aria-hidden className="size-3.5 flex-none text-muted-foreground" />
            <input id={FIND_ID} type="search" aria-label="Find a project" aria-keyshortcuts="Meta+P" placeholder="Find a project" value={q} onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => { if (e.key === "ArrowDown") { e.preventDefault(); document.querySelector<HTMLElement>('[role=tree][aria-label="Projects"] [role=treeitem]')?.focus(); } }}
              className="min-w-0 flex-1 bg-transparent outline-hidden placeholder:text-muted-foreground" />
            <kbd className="hidden flex-none font-sans text-[11px] text-muted-foreground sm:inline">⌘P</kbd>
          </label>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-1.5 pb-2" onKeyDownCapture={(e) => { if (e.key === "F10" || e.key === "ContextMenu") remember(); }} onContextMenuCapture={remember} onClickCapture={remember}
          onPointerEnter={() => setPointing(true)} onPointerLeave={() => setPointing(false)}>
          {(model.groups.length > 0 || model.temp.length > 0) && (
            <ProjectsTree model={model} selected={root?.id} chatId={chatId} now={now} editable={editable}
              folded={folded} onFold={(key, on) => setPrefs((p) => ({ ...p, folded: on ? p.folded.filter((k) => k !== key) : [...new Set([...p.folded, key])] }))}
              renaming={renaming} setRenaming={setRenaming} apply={apply}
              onReorder={() => { if (prefs.sort !== "manual") setPrefs((p) => ({ ...p, sort: "manual" })); }}
              onGroupMenu={(at, g) => setMenu({ kind: "group", at, g })}
              handlers={{ onOpen: open, onNewChat: (r) => open(r), onMenu: openMenu, onChatMenu: (at, chat) => setMenu({ kind: "chat", at, chat }), workingOf: (id) => workingFor(live, liveWorkers, id), lineOf: (id) => boardLineOf(live, id), teams,
                isExpanded: (id) => prefs.expanded.includes(id), onExpand: (id, on) => setPrefs((p) => ({ ...p, expanded: on ? [...new Set([...p.expanded, id])] : p.expanded.filter((x) => x !== id) })) }}
              temp={{ open: prefs.folded.includes(TEMP_OPEN), onToggle: toggleTemp, cleaning, onClean: editable ? cleanNow : undefined }} />
          )}
          {model.groups.length === 0 && model.temp.length === 0 && (
            <p className="px-2 py-3 text-sm text-muted-foreground">{roots.length === 0 ? "No projects yet" : q.trim() ? `No project matches “${q.trim()}”.` : "No project matches the filters."}</p>
          )}
          {(error || undo) && (
            <div role={error ? "alert" : "status"} className="mx-1 mt-2 flex items-center gap-2 rounded-md border bg-card px-2 py-1.5 text-xs">
              <span className={error ? "flex-1 text-tone-danger-fg" : "flex-1"}>{error ?? undo?.text}</span>
              {undo?.edit && !error && <button type="button" onClick={() => { if (undo.edit) apply(undo.edit); undo.then?.(); setUndo(null); }} className={`rounded px-1.5 py-0.5 font-medium text-primary hover:bg-accent ${FOCUS}`}>Undo</button>}
              <button type="button" aria-label="Dismiss" onClick={() => { clearError(); setUndo(null); }} className={`rounded px-1.5 py-0.5 text-muted-foreground hover:bg-accent ${FOCUS}`}>✕</button>
            </div>
          )}
        </div>
      </section>
      {chats?.open && wide && <ChatsDivider tree={tree} panel={chats} />}
      <div id={CHATS_PANEL_ID} className={`flex min-h-0 flex-col ${chats && !chats.open ? "flex-none" : "flex-1"}`}>{children}</div>
      <SidebarMenus menu={menu} doc={doc} model={model} editable={editable} setMenu={setMenu} apply={apply} worktree={worktree} onRemoveWorktree={setRemoving}
        onArchiveChat={(c) => onArchiveChat?.(c)} onDeleteChat={(c) => onDeleteChat?.(c)} onHidden={(text, edit) => setUndo({ text, edit })}
        onRenameProject={setRenamingProject} onRemoveProject={setForgetting} onCopied={(text) => setUndo({ text })}
        onReorder={() => { if (prefs.sort !== "manual") setPrefs((p) => ({ ...p, sort: "manual" })); }}
        onNewChat={(r) => open(r)} onNewGroup={newGroup} onRename={(id) => setRenaming(id)} onDelete={(g) => setAsk(g)}
        onClosed={() => lastFocus.current?.closest<HTMLElement>("[role=treeitem]")?.focus()} />
      <RenameProjectDialog node={renamingProject} current={renamingProject ? doc.alias[renamingProject.root.id] ?? "" : ""} onCancel={() => setRenamingProject(null)}
        onSave={(id, name) => { setRenamingProject(null); apply(setAlias(id, name)); }} />
      <RemoveProjectDialog node={forgetting} onCancel={() => setForgetting(null)} onConfirm={(n) => { setForgetting(null); forget(n); }} />
      <ConfirmDialog open={removing !== null} destructive title={`Remove the worktree “${removing?.git?.branch ?? removing?.root.name ?? ""}”?`} confirmLabel="Remove worktree"
        body={`This deletes its folder (${removing?.root.path_display ?? ""}) with git worktree remove. It has no uncommitted files and its commits are merged. The branch stays.`}
        onCancel={() => setRemoving(null)} onConfirm={() => { const n = removing; setRemoving(null); if (n) remove(n); }} />
      <ConfirmDialog open={ask !== null} destructive title={`Delete the group “${ask?.name ?? ""}”?`} confirmLabel="Delete group"
        body={`Its ${plural(memberCount(ask), "project")} move to Ungrouped. Nothing else changes, and you can undo right after.`}
        onCancel={() => setAsk(null)} onConfirm={() => { const g = ask; setAsk(null); if (g) { removeGroup(g); requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-tree-id="${CSS.escape(groupTreeId(""))}"]`)?.focus()); } }} />
    </div>
  );
}
