import { useState, type MouseEvent } from "react";
import { LoaderCircle } from "lucide-react";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { isSelectClick, RenameField, RowMenu, SelectMark, type Select } from "@/components/workspace.recents.parts.tsx";
import { cn } from "@/lib/cn.ts";
import type { ManagerRow } from "../../server/managers.types.ts";

/** One Recents row: 32 px (44 px on phones), hover and current states. */
export const ROW = `flex h-8 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-sm hover:bg-accent max-sm:h-11 ${FOCUS}`;

/** The state dot of a live chat and what it means; null for an idle chat (a suspended one says "· paused" in words instead). */
export function stateOf(status: ManagerRow["status"]): { label: string; dot: string } | null {
  if (status === "working" || status === "starting") return { label: "Working", dot: "bg-primary motion-safe:animate-pulse" };
  if (status === "needs_you") return { label: "Needs you", dot: "bg-tone-warning" };
  if (status === "stuck") return { label: "Paused", dot: "bg-muted-foreground" };
  return null;
}

/** The manager's face on a chat a team runs; the face is decorative, the row's text says it is a team chat. */
const TeamMark = () => <><AgentAvatar role="manager" size={16} manager decorative className="flex-none" /><span className="sr-only">Team chat: </span></>;

/** The time that tells apart chats with the same title; it never truncates and stands in for the hover time. */
const Stamp = ({ text }: { text: string }) => <span className="flex-none text-xs text-fg-subtle">{text}</span>;

/** Time on hover or focus (always on touch), so the title gets the width. */
const Time = ({ iso }: { iso: string | null }) =>
  iso ? <span className="flex-none text-xs text-fg-subtle [@media(hover:hover)]:hidden [@media(hover:hover)]:group-focus-within/row:inline [@media(hover:hover)]:group-hover/row:inline"><RelativeTime iso={iso} /></span> : null;

/** Right-click opens the row's ⋮ menu (the same menu, anchored to its button). */
const openMenu = (e: MouseEvent<HTMLLIElement>) => { e.preventDefault(); e.currentTarget.querySelector<HTMLButtonElement>("button[aria-haspopup=menu]")?.click(); };

/** The confirm of a row's Delete: the transcript goes to the trash, never erased, and Undo follows. */
const DeleteDialog = ({ open, onCancel, onConfirm }: { open: boolean; onCancel: () => void; onConfirm: () => void }) => (
  <ConfirmDialog open={open} destructive title="Delete this chat?" confirmLabel="Delete chat" onCancel={onCancel} onConfirm={onConfirm}
    body="Claude stops working on it if it is open, and the chat is removed from the list. Its conversation file moves to claude-manager's trash, not erased, and Undo brings it back." />
);

interface LiveProps { m: ManagerRow; title: string; /** The time shown after the title when another chat has the same one. */ stamp?: string | null; /** Run by a team: the manager's face leads the row. */ team?: boolean; href: string; current: boolean; onNavigate: () => void; onRename: (name: string) => void; onArchive: () => void; onDelete: () => void; /** Why Delete is off (a running turn or workers). */ block?: string | null; select: Select }

/** An open chat: state dot, title, time on hover, and a ⋮ menu with Rename, Select, Archive and Delete. */
export function LiveRow({ m, title, stamp, team, href, current, onNavigate, onRename, onArchive, onDelete, block, select }: LiveProps) {
  const [editing, setEditing] = useState(false);
  const [asking, setAsking] = useState(false);
  const state = stateOf(m.status);
  if (editing) return <RenameField title={title} onDone={(name) => { setEditing(false); if (name) onRename(name); }} />;
  return (
    <li className="group/row relative" onContextMenu={openMenu}>
      <a href={href} role={select.mode ? "button" : undefined} aria-current={current ? "page" : undefined} aria-pressed={select.mode ? select.on : undefined} title={stamp ? `${title} · ${stamp}` : title} className={cn(ROW, "pr-9", (current || select.on) && "bg-accent", current && "font-medium")}
        onClick={(e) => { if (select.mode || isSelectClick(e)) { e.preventDefault(); select.pick(e.shiftKey); } else onNavigate(); }}>
        {select.mode && <SelectMark on={select.on} />}
        {state && <span role="img" aria-label={state.label} className={cn("size-1.5 flex-none rounded-full", state.dot)} />}
        {team && <TeamMark />}
        <span className="min-w-0 flex-1 truncate">{title}{m.status === "suspended" && <span className="text-fg-subtle"> · paused</span>}</span>
        {stamp ? <Stamp text={stamp} /> : <Time iso={m.lastEventAt ?? m.createdAt} />}
      </a>
      <RowMenu title={title} block={block} onRename={() => setEditing(true)} onSelect={() => select.pick(false)} onArchive={onArchive} onDelete={() => setAsking(true)} />
      <DeleteDialog open={asking} onCancel={() => setAsking(false)} onConfirm={() => { setAsking(false); onDelete(); }} />
    </li>
  );
}

interface PastProps { title: string; stamp?: string | null; team?: boolean; lastTs: string | null; busy: boolean; disabled: boolean; onOpen: () => void; onRename: (name: string) => void; onArchive: () => void; onDelete: () => void; select: Select }

/** A past chat: no process behind it. A click reopens it; the ⋮ menu renames it (kept on this device), archives it out of Recents or deletes it to the trash. */
export function PastRow({ title, stamp, team, lastTs, busy, disabled, onOpen, onRename, onArchive, onDelete, select }: PastProps) {
  const [editing, setEditing] = useState(false);
  const [asking, setAsking] = useState(false);
  if (editing) return <RenameField title={title} onDone={(name) => { setEditing(false); if (name) onRename(name); }} />;
  return (
    <li className="group/row relative" onContextMenu={openMenu}>
      <button type="button" disabled={disabled} aria-pressed={select.mode ? select.on : undefined} title={stamp ? `${title} · ${stamp}` : title} className={cn(ROW, "pr-9 disabled:opacity-60", select.on && "bg-accent")}
        onClick={(e) => { if (select.mode || isSelectClick(e)) select.pick(e.shiftKey); else onOpen(); }}>
        {select.mode && <SelectMark on={select.on} />}
        {team && <TeamMark />}
        <span className="min-w-0 flex-1 truncate">{title}</span>
        {busy ? <LoaderCircle aria-label="Opening" className="size-3.5 flex-none motion-safe:animate-spin" /> : stamp ? <Stamp text={stamp} /> : <Time iso={lastTs} />}
      </button>
      <RowMenu title={title} onRename={() => setEditing(true)} onSelect={() => select.pick(false)} onArchive={onArchive} onDelete={() => setAsking(true)} />
      <DeleteDialog open={asking} onCancel={() => setAsking(false)} onConfirm={() => { setAsking(false); onDelete(); }} />
    </li>
  );
}
