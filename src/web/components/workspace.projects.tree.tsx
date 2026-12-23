import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent } from "react";
import { dropOnPinned, dropOnTag } from "@/components/workspace.projects.tagdrop.tsx";
import { WorkspaceBoard } from "@/components/workspace.board.tsx";
import { useDragAutoScroll } from "@/lib/drag.autoscroll.ts";
import { GroupHeader, groupKey, type GroupDrag } from "@/components/workspace.projects.group.tsx";
import { TEMP_TREE_ID, TempGroup } from "@/components/workspace.projects.temp.tsx";
import { ProjectRow, type RowHandlers } from "@/components/workspace.projects.row.tsx";
import { dropEdit, moveGroupBy, moveProjectBy, renameGroup, type DragItem, type DropOver, type Edit } from "@/lib/workspace.sidebar.ops.ts";
import type { SidebarGroup } from "@/lib/workspace.sidebar.ops.ts";
import type { GroupNode, SidebarModel } from "@/lib/workspace.sidebar.model.ts";
import { chatDropEdit, chatHome, moveChatBy } from "@/lib/workspace.sidebar.order.ts";

// The projects tree (role="tree"): groups → projects → chats and worktrees. Keyboard: ↑/↓/Home/End move, ←/→ fold or go to
// the parent, Enter opens, F2 renames a group, Alt+↑/↓ moves the focused chat, project or group (the drag alternative), and
// Shift+F10 opens the row menu. Mouse: HTML5 drag and drop with a drop line, or a highlighted group to drop into; a chat
// drags only among the chats of its own project.

const DRAG_TYPE = "application/x-cm-sidebar";
export const groupTreeId = (key: string) => `group:${key}`;

interface Props {
  model: SidebarModel; selected: string | undefined; chatId: string | undefined; now: number; editable: boolean;
  folded: ReadonlySet<string>; onFold: (key: string, open: boolean) => void;
  renaming: string | null; setRenaming: (id: string | null) => void; apply: (edit: Edit) => void;
  /** A group's name box closed; `none`: without a name (Esc, or empty). */
  onNamed?: (group: string, none: boolean) => void;
  /** A drop between rows in Recent or Name sort switches to Manual, so the move shows. */
  onReorder: () => void;
  onGroupMenu: (at: { x: number; y: number }, g: GroupNode) => void;
  handlers: Omit<RowHandlers, "focusId" | "onFocusItem" | "drag" | "chatDrag">;
  /** The "Temporary & removed" group below the groups: open or folded, and the cleanup it offers (absent: folded, no button). */
  temp?: { open: boolean; onToggle: () => void; cleaning: boolean; onClean?: () => void };
  /** Every tag of the document: while a project is dragged the Workspace board opens as their drop target. */
  tags?: readonly SidebarGroup[];
}

const FOLDED_TEMP = { open: false, onToggle: () => {}, cleaning: false };
const shownOf = (m: SidebarModel) => m.groups.map((g) => ({ key: groupKey(g), projects: g.projects.map((p) => p.root.id) }));

export function ProjectsTree({ model, selected, chatId, now, editable, folded, onFold, renaming, setRenaming, onNamed, apply, onReorder, onGroupMenu, handlers, temp = FOLDED_TEMP, tags }: Props) {
  const tree = useRef<HTMLUListElement>(null);
  const scroller = useRef<HTMLElement | null>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [drag, setDrag] = useState<DragItem | null>(null);
  const [over, setOver] = useState<DropOver | null>(null);
  const [chatDrag, setChatDrag] = useState<{ project: string; chat: string } | null>(null);
  const [chatOver, setChatOver] = useState<{ id: string; edge: "before" | "after" } | null>(null);
  useEffect(() => { scroller.current = tree.current?.closest<HTMLElement>("[data-projects-scroll]") ?? null; });
  useDragAutoScroll(scroller, drag !== null || chatDrag !== null);
  const single = model.groups.length === 1 && model.groups[0]!.group === null;
  const isOpen = (g: GroupNode) => single || !folded.has(groupKey(g));
  const items = () => [...(tree.current?.querySelectorAll<HTMLElement>("[role=treeitem]") ?? [])];
  // The roving tab stop: the focused item, else the selected project, else the first item.
  const stop = focusId ?? (selected && model.flat.some((p) => p.root.id === selected) ? selected : model.groups[0] ? (single ? model.flat[0]?.root.id ?? null : groupTreeId(groupKey(model.groups[0]))) : null);
  const focusTo = (id: string) => requestAnimationFrame(() => tree.current?.querySelector<HTMLElement>(`[data-tree-id="${CSS.escape(id)}"]`)?.focus());

  const end = () => { setDrag(null); setOver(null); setChatDrag(null); setChatOver(null); };
  const edgeY = (e: DragEvent): "before" | "after" => { const r = e.currentTarget.getBoundingClientRect(); return e.clientY < r.top + r.height / 2 ? "before" : "after"; };
  const accept = (e: DragEvent) => { if (!drag) return false; e.preventDefault(); e.dataTransfer.dropEffect = "move"; return true; };
  const drop = (e: DragEvent, to: DropOver) => {
    e.preventDefault();
    const edit = drag && dropEdit(drag, to, shownOf(model));
    if (edit) { apply(edit); if (to.kind === "project") onReorder(); }
    end();
  };
  const start = (e: DragEvent, item: DragItem) => { e.stopPropagation(); e.dataTransfer.setData(DRAG_TYPE, item.id); e.dataTransfer.effectAllowed = "move"; setDrag(item); };
  const rowDrag: RowHandlers["drag"] = editable ? {
    draggable: true,
    onDragStart: (e, id) => start(e, { kind: "project", id }),
    onDragOver: (e, id) => { if (drag?.kind === "project" && accept(e)) setOver({ kind: "project", id, edge: edgeY(e) }); },
    onDrop: (e, id) => drop(e, { kind: "project", id, edge: edgeY(e) }),
    onDragEnd: end,
    edgeOf: (id) => (over?.kind === "project" && over.id === id && drag?.id !== id ? over.edge : null),
  } : undefined;
  const rowChatDrag: RowHandlers["chatDrag"] = editable ? {
    onDragStart: (e, project, chat) => { e.stopPropagation(); e.dataTransfer.setData(DRAG_TYPE, chat); e.dataTransfer.effectAllowed = "move"; setChatDrag({ project, chat }); },
    onDragOver: (e, project, chat) => {
      e.stopPropagation();
      if (chatDrag?.project !== project) return; // a chat stays in its project: elsewhere is no drop target
      e.preventDefault(); e.dataTransfer.dropEffect = "move";
      setChatOver({ id: chat, edge: edgeY(e) });
    },
    onDrop: (e, project, chat) => {
      e.stopPropagation(); e.preventDefault();
      const edit = chatDrag?.project === project ? chatDropEdit(project, chatDrag.chat, { id: chat, edge: edgeY(e) }, chatHome(model, chatDrag.chat)?.chats.map((c) => c.id) ?? []) : null;
      if (edit) apply(edit);
      end();
    },
    onDragEnd: end,
    edgeOf: (chat) => (chatOver?.id === chat && chatDrag?.chat !== chat ? chatOver.edge : null),
  } : undefined;
  const groupDrag: GroupDrag | undefined = editable ? {
    draggable: true,
    onDragStart: (e, key) => start(e, { kind: "group", id: key }),
    onDragOver: (e, key) => { if (accept(e)) setOver({ kind: "group", key, edge: drag?.kind === "group" ? edgeY(e) : null }); },
    onDrop: (e, key) => drop(e, { kind: "group", key, edge: drag?.kind === "group" ? edgeY(e) : null }),
    onDragEnd: end,
    stateOf: (key) => over?.kind === "group" && over.key === key
      ? { edge: drag?.kind === "group" && drag.id !== key ? over.edge : null, into: drag?.kind === "project" }
      : { edge: null, into: false },
  } : undefined;

  const onKey = (e: KeyboardEvent<HTMLUListElement>) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>("[role=treeitem]");
    if (!el || (e.target as HTMLElement).tagName === "INPUT") return;
    const id = el.dataset.treeId!;
    const list = items();
    const i = list.indexOf(el);
    const go = (n: number) => { const t = list[Math.max(0, Math.min(n, list.length - 1))]; if (t) { e.preventDefault(); t.focus(); } };
    if (id === TEMP_TREE_ID && ((e.key === "ArrowRight" && !temp.open) || (e.key === "ArrowLeft" && temp.open))) { e.preventDefault(); temp.onToggle(); return; }
    if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown") && id.startsWith("chat:")) {
      const chat = id.slice("chat:".length);
      const home = chatHome(model, chat);
      if (!editable || !home) return;
      e.preventDefault();
      apply(moveChatBy(home.root.id, chat, e.key === "ArrowUp" ? -1 : 1, home.chats.map((c) => c.id)));
      focusTo(id);
      return;
    }
    const isGroup = id.startsWith("group:");
    const group = isGroup ? model.groups.find((g) => groupTreeId(groupKey(g)) === id) : model.groups.find((g) => g.projects.some((p) => p.root.id === id));
    if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      if (!editable) return;
      e.preventDefault();
      const delta = e.key === "ArrowUp" ? -1 : 1;
      if (isGroup && group?.group) { apply(moveGroupBy(group.group.id, delta, model.groups.flatMap((g) => (g.group ? [g.group.id] : [])))); focusTo(id); }
      else if (!isGroup && group) { apply(moveProjectBy(id, delta, group.projects.map((p) => p.root.id), model.flat.map((p) => p.root.id))); onReorder(); focusTo(id); }
      return;
    }
    if (e.key === "ArrowDown") go(i + 1);
    else if (e.key === "ArrowUp") go(i - 1);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(list.length - 1);
    else if (e.key === "ArrowRight") {
      if (el.getAttribute("aria-expanded") === "false" && group) { e.preventDefault(); onFold(groupKey(group), true); }
      else if (el.getAttribute("aria-expanded") === "true") go(i + 1);
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      if (isGroup && group && isOpen(group)) onFold(groupKey(group), false);
      else {
        // To the parent: the nearest earlier item one level up.
        const level = Number(el.getAttribute("aria-level"));
        const parent = list.slice(0, i).reverse().find((x) => Number(x.getAttribute("aria-level")) < level);
        parent?.focus();
      }
    }
  };

  const h: RowHandlers = { ...handlers, focusId: stop, onFocusItem: setFocusId, drag: rowDrag, chatDrag: rowChatDrag };
  const rows = (g: GroupNode, level: number) => g.projects.map((p) => <ProjectRow key={p.root.id} node={p} level={level} selected={selected} chatId={chatId} now={now} h={h} />);
  return (
    <ul ref={tree} role="tree" aria-label="Projects" onKeyDown={onKey} className="flex flex-col gap-px" onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(null); }}>
      {model.groups.map((g) => {
        const key = groupKey(g);
        return (
          <GroupHeader key={key || "ungrouped"} g={g} open={isOpen(g)} single={single} renaming={renaming === key && !!g.group} editable={editable} h={h} drag={groupDrag}
            onToggle={() => onFold(key, !isOpen(g))} onStartRename={() => setRenaming(key)} onMenu={(at) => onGroupMenu(at, g)}
            onRename={(name, none) => { setRenaming(null); if (name && g.group) apply(renameGroup(g.group.id, name)); onNamed?.(key, none); focusTo(groupTreeId(key)); }}>
            {rows(g, single ? 1 : 2)}
          </GroupHeader>
        );
      })}
      {model.temp.length > 0 && <TempGroup items={model.temp} open={temp.open} onToggle={temp.onToggle} cleaning={temp.cleaning} onClean={temp.onClean} selected={selected} chatId={chatId} now={now} h={h} />}
      {editable && tags && drag?.kind === "project" && (
        <WorkspaceBoard tags={tags} projects={model.flat} now={now} editable={editable} dragId={drag.id} onClose={end}
          onTag={(project, group) => { dropOnTag(apply, project, group); end(); }} onPin={(project) => { dropOnPinned(apply, project); end(); }} />
      )}
    </ul>
  );
}
