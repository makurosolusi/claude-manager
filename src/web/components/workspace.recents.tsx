import { useState } from "react";
import { EllipsisVertical, LoaderCircle, Pencil, Trash2 } from "lucide-react";
import { RelativeTime } from "@/components/relative.time.tsx";
import { closeMenu, DeleteChatDialog, FOCUS, MENU_ITEM, TITLE_MAX } from "@/components/workspace.header.tsx";
import { Popover } from "@/components/ui/popover.tsx";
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

/** Time on hover or focus (always on touch), so the title gets the width. */
const Time = ({ iso }: { iso: string | null }) =>
  iso ? <span className="flex-none text-xs text-fg-subtle [@media(hover:hover)]:hidden [@media(hover:hover)]:group-focus-within/row:inline [@media(hover:hover)]:group-hover/row:inline"><RelativeTime iso={iso} /></span> : null;

interface LiveProps { m: ManagerRow; title: string; href: string; current: boolean; onNavigate: () => void; onRename: (name: string) => void; onDelete: () => void }

/** An open chat: state dot, title, time on hover, and a ⋮ menu with Rename and Delete. */
export function LiveRow({ m, title, href, current, onNavigate, onRename, onDelete }: LiveProps) {
  const [editing, setEditing] = useState(false);
  const [asking, setAsking] = useState(false);
  const state = stateOf(m.status);
  if (editing) {
    const done = (el: HTMLInputElement, save: boolean) => {
      setEditing(false);
      const name = el.value.trim().slice(0, TITLE_MAX);
      if (save && name && name !== title) onRename(name);
    };
    return (
      <li className="px-0.5">
        <input autoFocus aria-label="Chat name" defaultValue={title} maxLength={TITLE_MAX} onFocus={(e) => e.currentTarget.select()} onBlur={(e) => done(e.currentTarget, true)}
          onKeyDown={(e) => { if (e.key === "Enter") done(e.currentTarget, true); else if (e.key === "Escape") { e.preventDefault(); done(e.currentTarget, false); } }}
          className="h-8 w-full rounded-md border bg-background px-2 text-sm outline-hidden focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/30 max-sm:h-11" />
      </li>
    );
  }
  return (
    <li className="group/row relative">
      <a href={href} onClick={onNavigate} aria-current={current ? "page" : undefined} title={title} className={cn(ROW, "pr-9", current && "bg-accent font-medium")}>
        {state && <span role="img" aria-label={state.label} className={cn("size-1.5 flex-none rounded-full", state.dot)} />}
        <span className="min-w-0 flex-1 truncate">{title}{m.status === "suspended" && <span className="text-fg-subtle"> · paused</span>}</span>
        <Time iso={m.lastEventAt ?? m.createdAt} />
      </a>
      <Popover align="end" label={`Actions for ${title}`} trigger={(p) => (
        <button type="button" aria-haspopup="menu" aria-label={`More for ${title}`} {...p}
          className={`absolute top-1/2 right-1 inline-flex size-6 -translate-y-1/2 items-center justify-center rounded text-muted-foreground hover:bg-background hover:text-foreground aria-expanded:opacity-100 max-sm:size-9 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-focus-within/row:opacity-100 [@media(hover:hover)]:group-hover/row:opacity-100 ${FOCUS}`}>
          <EllipsisVertical aria-hidden className="size-3.5" />
        </button>
      )}>
        <div role="menu" aria-label="Chat actions" className="py-1">
          <button type="button" role="menuitem" className={MENU_ITEM} onClick={(e) => closeMenu(e, () => setEditing(true))}><Pencil aria-hidden className="size-4 text-muted-foreground" />Rename</button>
          <button type="button" role="menuitem" className={`${MENU_ITEM} text-tone-danger-fg`} onClick={(e) => closeMenu(e, () => setAsking(true))}><Trash2 aria-hidden className="size-4" />Delete</button>
        </div>
      </Popover>
      <DeleteChatDialog open={asking} onCancel={() => setAsking(false)} onConfirm={() => { setAsking(false); onDelete(); }} />
    </li>
  );
}

/** A past chat: no process behind it, a click reopens it. */
export function PastRow({ title, lastTs, busy, disabled, onOpen }: { title: string; lastTs: string | null; busy: boolean; disabled: boolean; onOpen: () => void }) {
  return (
    <li className="group/row">
      <button type="button" disabled={disabled} onClick={onOpen} title={title} className={cn(ROW, "disabled:opacity-60")}>
        <span className="min-w-0 flex-1 truncate">{title}</span>
        {busy ? <LoaderCircle aria-label="Opening" className="size-3.5 flex-none motion-safe:animate-spin" /> : <Time iso={lastTs} />}
      </button>
    </li>
  );
}
