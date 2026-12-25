import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent, type ReactNode } from "react";
import { DropLine } from "@/components/workspace.projects.row.tsx";
import { DRAG_TYPE } from "@/components/workspace.projects.tree.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { CHAT_ROW_ATTR, LiveRow, PastRow } from "@/components/workspace.recents.tsx";
import type { Select } from "@/components/workspace.recents.parts.tsx";
import { useDragAutoScroll } from "@/lib/drag.autoscroll.ts";
import { managerHash } from "@/lib/continue.session.ts";
import { hashHref } from "@/lib/hash.route.ts";
import type { RecentGroup } from "@/lib/workspace.model.ts";
import { terminalSessionOf, type ChatLine } from "@/lib/workspace.sidebar.model.ts";
import { LazyChatDetails } from "@/components/workspace.chat.details.lazy.ts";
import type { PastChat } from "@/lib/workspace.use.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    open: "Open", group: { Today: "Today", Yesterday: "Yesterday", "Previous 7 days": "Previous 7 days", Older: "Older" },
    archiveAll: "Archive all", archiveAllOf: (group: string) => `Archive all: ${group}`,
  },
  {
    open: "Terbuka", group: { Today: "Hari ini", Yesterday: "Kemarin", "Previous 7 days": "7 hari terakhir", Older: "Lebih lama" },
    archiveAll: "Arsipkan semua", archiveAllOf: (group) => `Arsipkan semua: ${group}`,
  },
);

// The one chat list of the project in view: "Open" (pinned first, then his order or newest first; drag, Alt+↑/↓), then the
// earlier chats by date. ↑/↓/Home/End walk the rows, Shift+F10 opens a row's menu.

type Edge = "before" | "after";
/** The open chats of the project in view and what can be done with their places; the projects pane builds it, the rail draws it. */
export interface ChatsView {
  lines: ChatLine[]; editable: boolean;
  hintOf: (c: ChatLine) => string;
  /** The project whose order a chat is in (a folder inside the open project has its own). */ homeOf: (chat: string) => string | undefined;
  onPin: (chat: string) => void; onMark: (c: ChatLine) => void;
  onMove: (chat: string, delta: -1 | 1) => void; onDrop: (chat: string, over: { id: string; edge: Edge }) => void;
}

export type LiveItem = { kind: "live"; c: ChatLine; title: string; at: string | null };
export type PastItem = { kind: "past"; o: PastChat; title: string; at: string | null };
export type Item = LiveItem | PastItem;
export const keyOf = (i: Item): string => (i.kind === "live" ? i.c.id : i.o.sessionId);

interface Props {
  view: ChatsView; open: readonly LiveItem[]; past: readonly { group: RecentGroup; items: PastItem[] }[];
  hrefOf: (chat: string) => string; chatId: string | undefined; onNavigate: () => void; busyId: string | null; byOf: (o: PastChat) => string | undefined;
  selectOf: (key: string) => Select; onOpenPast: (o: PastChat) => void; onRename: (i: Item, name: string) => void; onArchive: (i: Item) => void; onDelete: (i: Item) => void;
  onArchiveAll: (items: PastItem[]) => void;
  /** A chat was taken off the list from its details: read the list again. */
  onForgot?: () => void;
}

const Section = ({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) => (
  <section aria-label={title} className="pt-2">
    <div className="flex items-center justify-between px-2 pb-1"><h3 className="text-xs font-medium text-fg-subtle">{title}</h3>{action}</div>
    <ul className="flex flex-col gap-px">{children}</ul>
  </section>
);

export function ChatsList({ view, open, past, hrefOf, chatId, onNavigate, busyId, byOf, selectOf, onOpenPast, onRename, onArchive, onDelete, onArchiveAll, onForgot }: Props) {
  const t = SAY();
  const [detailsOf, setDetailsOf] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLElement | null>(null);
  const [drag, setDrag] = useState<string | null>(null);
  const [over, setOver] = useState<{ id: string; edge: Edge } | null>(null);
  useEffect(() => { scroller.current = box.current?.parentElement ?? null; });
  useDragAutoScroll(scroller, drag !== null);

  const end = () => { setDrag(null); setOver(null); };
  const edgeY = (e: DragEvent): Edge => { const r = e.currentTarget.getBoundingClientRect(); return e.clientY < r.top + r.height / 2 ? "before" : "after"; };
  const dragOf = (id: string) => (view.editable ? {
    draggable: true,
    onDragStart: (e: DragEvent) => { e.dataTransfer.setData(DRAG_TYPE, id); e.dataTransfer.effectAllowed = "move"; setDrag(id); },
    onDragOver: (e: DragEvent) => {
      if (!drag || view.homeOf(drag) !== view.homeOf(id)) return; // a chat stays in its project: elsewhere is no drop target
      e.preventDefault(); e.dataTransfer.dropEffect = "move";
      setOver({ id, edge: edgeY(e) });
    },
    onDrop: (e: DragEvent) => { e.preventDefault(); if (drag) view.onDrop(drag, { id, edge: edgeY(e) }); end(); },
    onDragEnd: end,
  } : undefined);

  const rows = () => [...(box.current?.querySelectorAll<HTMLElement>(`[${CHAT_ROW_ATTR}]`) ?? [])];
  const focusRow = (li: HTMLElement | undefined) => li?.querySelector<HTMLElement>("a,button")?.focus();
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    const li = target.closest<HTMLElement>(`[${CHAT_ROW_ATTR}]`);
    if (!li || target.closest("[popover],dialog,input") || e.metaKey || e.ctrlKey) return;
    if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) { e.preventDefault(); li.querySelector<HTMLButtonElement>("button[aria-haspopup=menu]")?.click(); return; }
    if (e.shiftKey) return;
    const all = rows();
    const at = all.indexOf(li);
    const id = li.getAttribute(CHAT_ROW_ATTR)!;
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (e.altKey) {
      if (!step || !view.editable || !view.homeOf(id)) return;
      e.preventDefault();
      view.onMove(id, step);
      requestAnimationFrame(() => focusRow(rows().find((r) => r.getAttribute(CHAT_ROW_ATTR) === id))); // moving the row in the page drops its focus
      return;
    }
    const to = step ? at + step : e.key === "Home" ? 0 : e.key === "End" ? all.length - 1 : null;
    if (to === null) return;
    e.preventDefault();
    focusRow(all[Math.max(0, Math.min(to, all.length - 1))]);
  };

  const actions = (i: Item) => ({ select: selectOf(keyOf(i)), ...(view.editable && { onRename: (name: string) => onRename(i, name), onArchive: () => onArchive(i), onDelete: () => onDelete(i) }) });
  const alone = (c: ChatLine) => view.lines.filter((x) => view.homeOf(x.id) === view.homeOf(c.id)).length < 2;
  return (
    <>
    {detailsOf && <LazyChatDetails id={detailsOf} onClose={() => setDetailsOf(null)} onForgot={onForgot} />}
    <div ref={box} onKeyDown={onKey}>
      {open.length > 0 && (
        <Section title={t.open}>
          {open.map((i) => (
            <LiveRow key={i.c.id} c={i.c} hint={view.hintOf(i.c)} href={hrefOf(i.c.id)} current={i.c.id === chatId} onNavigate={onNavigate} {...actions(i)}
              drag={dragOf(i.c.id)} edge={<DropLine edge={over?.id === i.c.id && drag !== i.c.id ? over.edge : null} />}
              open={{ onBoard: () => { location.hash = hashHref("/workspace", { chat: i.c.id, board: "1" }); onNavigate(); }, details: managerHash(i.c.id), onDetails: terminalSessionOf(i.c.id) ? undefined : () => setDetailsOf(i.c.id), pinned: i.c.pinned, unread: i.c.unread,
                ...(view.editable && { onPin: () => view.onPin(i.c.id), onMark: () => view.onMark(i.c), ...(!alone(i.c) && { onMove: (d: -1 | 1) => view.onMove(i.c.id, d) }) }) }} />
          ))}
        </Section>
      )}
      {past.map((g) => (
        <Section key={g.group} title={t.group[g.group]} action={view.editable &&
          <button type="button" aria-label={t.archiveAllOf(t.group[g.group])} onClick={() => onArchiveAll(g.items)}
            className={`rounded px-1.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground max-sm:h-11 max-sm:px-3 ${FOCUS}`}>{t.archiveAll}</button>}>
          {g.items.map((i) => <PastRow key={i.o.sessionId} id={i.o.sessionId} title={i.title} agent={i.o.agent} by={byOf(i.o)} lastTs={i.o.lastTs} busy={busyId === i.o.sessionId} disabled={busyId !== null} onOpen={() => onOpenPast(i.o)} {...actions(i)} />)}
        </Section>
      ))}
    </div>
    </>
  );
}
