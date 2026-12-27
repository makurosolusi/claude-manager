import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { ChevronUp, X } from "lucide-react";
import { ActMark } from "@/components/act.mark.tsx";
import { NEEDS_YOU_BG } from "@/components/approval.parts.tsx";
import { IconButton } from "@/components/ui/icon.button.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { Truncate } from "@/components/ui/truncate.tsx";
import { closeMenu } from "@/components/workspace.header.tsx";
import type { Act } from "@/lib/act.ts";
import { cn } from "@/lib/cn.ts";
import { fmtInt, plural } from "@/lib/format.ts";
import { badgeOf, splitTray, type TrayItem, type TrayStatus } from "@/lib/workspace.tray.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    list: "Minimized chats", moreList: "More minimized chats", close: "Close view: the manager keeps working", restore: (title: string, line: string, where: string) => `Restore ${title}, ${line}, ${where}`,
    more: (n: number, needs: number) => `${plural(n, "more minimized chat")}${needs ? `, ${needs} need you` : ""}`, count: (n: number, needs: number) => `${plural(n, "minimized chat")}${needs ? ` · ${needs} need you` : ""}`,
  },
  {
    list: "Chat yang dikecilkan", moreList: "Chat lain yang dikecilkan", close: "Tutup tampilan: manager tetap bekerja", restore: (title, line, where) => `Buka lagi ${title}, ${line}, ${where}`,
    more: (n, needs) => `${fmtInt(n)} chat lagi dikecilkan${needs ? `, ${fmtInt(needs)} menunggu Anda` : ""}`, count: (n, needs) => `${fmtInt(n)} chat dikecilkan${needs ? ` · ${fmtInt(needs)} menunggu Anda` : ""}`,
  },
);

/** Fade-and-rise on appearing (150 ms); none under prefers-reduced-motion. */
const ENTER = "motion-safe:transition motion-safe:duration-150 motion-safe:starting:translate-y-2 motion-safe:starting:opacity-0";
const SECTION = "flex-none border-t bg-background";
const ACT: Record<TrayStatus, Act> = { working: "think", needs: "you", idle: "idle" };

/** The words are in the button's name, so the mark is decoration; an idle chat with news shows as done. */
const StatusMark = ({ status, unread, className }: { status: TrayStatus; unread?: boolean; className?: string }) => (
  <span aria-hidden data-status={status} className={cn("inline-flex flex-none", className)}><ActMark act={status === "idle" && unread ? "done" : ACT[status]} size={12} still={status === "idle"} /></span>
);

/** "Needs you" or "New" beside the name; absent when there is nothing to tell. */
function Badge({ item }: { item: TrayItem }) {
  const text = badgeOf(item);
  return text ? <span data-badge={item.status === "needs" ? "needs" : "new"} className={cn("flex-none rounded-full px-1.5 text-[11px] font-medium", item.status === "needs" ? "bg-tone-warning-bg text-tone-warning-fg" : "bg-tone-info-bg text-tone-info-fg")}>{text}</span> : null;
}

const needing = (items: readonly TrayItem[]) => items.filter((i) => i.status === "needs").length;
const nameOf = (i: TrayItem) => SAY().restore(i.title, [i.line, i.status !== "needs" && badgeOf(i)].filter(Boolean).join(", "), i.where);

interface Handlers { onRestore: (item: TrayItem) => void; onClose: (id: string) => void }

/** One minimized chat: name and badge, where it runs and its last activity. The big button restores it; the X closes the view only. */
export function TrayItemView({ item, onRestore, onClose, className }: { item: TrayItem; onRestore: () => void; onClose: () => void; className?: string }) {
  return (
    <div role="group" aria-label={item.title} data-tray-item={item.id} className={cn("flex min-w-0 items-stretch rounded-lg bg-card text-card-foreground shadow-xs", item.status === "needs" && NEEDS_YOU_BG, className)}>
      <button type="button" data-tray-restore={item.id} aria-label={nameOf(item)} onClick={onRestore} className="flex min-h-11 min-w-0 flex-1 flex-col justify-center gap-0.5 rounded-l-lg px-3 py-1.5 text-left hover:bg-accent focus-ring-inset">
        <span className="flex min-w-0 items-center gap-2"><StatusMark status={item.status} unread={item.unread} /><Truncate className="min-w-0 flex-1 text-sm font-medium">{item.title}</Truncate><Badge item={item} /></span>
        <Truncate className="text-xs text-muted-foreground">{item.where}</Truncate>
        <Truncate className="text-xs text-muted-foreground">{item.line}</Truncate>
      </button>
      <IconButton label={SAY().close} onClick={onClose} className="size-8 flex-none self-center max-sm:size-11"><X aria-hidden className="size-4" /></IconButton>
    </div>
  );
}

/** "+2": the items past the visible ones, as a menu. A chat in it that needs him shows on the button. */
function MoreMenu({ items, onRestore, onClose }: { items: TrayItem[] } & Handlers) {
  const needs = needing(items);
  return (
    <Popover align="end" label={SAY().moreList} trigger={(p) => (
      <button type="button" {...p} aria-haspopup="menu" aria-label={SAY().more(items.length, needs)} className="relative inline-flex min-h-11 flex-none items-center rounded-lg bg-card px-3 text-sm font-medium hover:bg-accent aria-expanded:bg-accent focus-ring">
        +{items.length}{needs > 0 && <StatusMark status="needs" className="absolute top-1.5 right-1.5" />}
      </button>
    )}>
      <div role="menu" aria-label={SAY().moreList} className="w-72 max-w-full py-1">
        {items.map((i) => (
          <div key={i.id} className="flex items-center">
            <button type="button" role="menuitem" aria-label={nameOf(i)} onClick={(e) => closeMenu(e, () => onRestore(i))} className="flex min-h-11 min-w-0 flex-1 flex-col justify-center gap-0.5 px-3 text-left outline-hidden hover:bg-surface-hover focus-visible:bg-surface-hover">
              <span className="flex min-w-0 items-center gap-2"><StatusMark status={i.status} unread={i.unread} /><Truncate className="min-w-0 flex-1 text-sm font-medium">{i.title}</Truncate><Badge item={i} /></span>
              <Truncate className="text-xs text-muted-foreground">{i.line}</Truncate>
            </button>
            <button type="button" role="menuitem" aria-label={`${SAY().close} (${i.title})`} onClick={() => onClose(i.id)} className="inline-flex size-11 flex-none items-center justify-center text-muted-foreground outline-hidden hover:bg-surface-hover focus-visible:bg-surface-hover"><X aria-hidden className="size-4" /></button>
          </div>
        ))}
      </div>
    </Popover>
  );
}

/** On a phone: one handle; it opens the list right above it (in the flow, never over the message box). */
function SheetHandle({ items, onRestore, onClose, handle }: { items: TrayItem[]; handle: RefObject<HTMLButtonElement | null> } & Handlers) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const needs = needing(items);
  return (
    <section aria-label={SAY().list} data-tray="sheet" className={cn(SECTION, ENTER)}>
      <div id={id} inert={!open} data-open={open} className="grid grid-rows-[0fr] transition-[grid-template-rows] duration-150 data-[open=true]:grid-rows-[1fr] motion-reduce:transition-none">
        <div className="min-h-0 overflow-hidden"><div className="flex max-h-[50dvh] flex-col gap-2 overflow-y-auto p-2">
          {items.map((i) => <TrayItemView key={i.id} item={i} onRestore={() => { setOpen(false); onRestore(i); }} onClose={() => onClose(i.id)} />)}
        </div></div>
      </div>
      <button ref={handle} type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)} className="flex min-h-11 w-full items-center justify-center gap-2 px-4 text-sm font-medium focus-ring-inset">
        {needs > 0 && <StatusMark status="needs" />}<span>{SAY().count(items.length, needs)}</span>
        <ChevronUp aria-hidden className={cn("size-4 text-muted-foreground motion-safe:transition-transform motion-safe:duration-150", open && "rotate-180")} />
      </button>
    </section>
  );
}

interface Props extends Handlers {
  items: TrayItem[];
  /** On a phone the row is one handle. */ phone?: boolean;
  /** The chat just minimized: its item takes the focus (the handle, on a phone). */ focusId?: string | null;
  onFocused?: () => void;
}

/** The minimized chats, in the flow under the message box: the newest three side by side, the rest behind "+2". Absent when there are none. */
export function ChatTray({ items, phone, focusId, onFocused, onRestore, onClose }: Props) {
  const handle = useRef<HTMLButtonElement>(null);
  const row = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!focusId) return;
    const target = phone ? handle.current : row.current?.querySelector<HTMLElement>(`[data-tray-restore="${CSS.escape(focusId)}"]`);
    if (!target) return; // the item shows once the chat on screen has left (the next render)
    target.focus();
    onFocused?.();
  }, [focusId, phone, items, onFocused]);
  if (items.length === 0) return null;
  if (phone) return <SheetHandle items={items} onRestore={onRestore} onClose={onClose} handle={handle} />;
  const { shown, more } = splitTray(items);
  return (
    <section ref={row} aria-label={SAY().list} data-tray="dock" className={cn(SECTION, ENTER, "flex items-stretch gap-2 px-3 py-2")}>
      {shown.map((i) => <TrayItemView key={i.id} item={i} className="max-w-72 flex-1 basis-0" onRestore={() => onRestore(i)} onClose={() => onClose(i.id)} />)}
      {more.length > 0 && <MoreMenu items={more} onRestore={onRestore} onClose={onClose} />}
    </section>
  );
}
