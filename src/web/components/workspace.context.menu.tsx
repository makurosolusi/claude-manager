import { Fragment, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Ellipsis } from "lucide-react";
import { menuStep } from "@/components/ui/popover.tsx";
import { words } from "../../lang/lang.ts";

const SAY = words({ more: "More" }, { more: "Lainnya" });

const EDGE_PX = 8;
const ITEM = "flex min-h-8 w-full items-center gap-2.5 rounded-sm px-2 text-left text-[13px] outline-hidden hover:bg-accent focus-visible:bg-accent disabled:pointer-events-none disabled:opacity-50 max-sm:min-h-11 [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground";

/** One entry; `danger` entries sit after a separator in red; `disabled` is the reason the entry is off, shown under its label. */
export interface MenuItem { id: string; label: string; icon: ReactNode; onSelect: () => void; danger?: boolean; hint?: string; disabled?: string; /** A separator is drawn above this entry. */ separated?: boolean; /** Kept under "More" until that is picked. */ more?: boolean }

/** A menu at a point (right-click) or under a button (kebab, Shift+F10), on the native popover: Esc and outside clicks close it,
 *  arrows / Home / End move, Enter picks. `onClose` runs once however it closes, so the caller can put focus back. */
export function ContextMenu({ at, label, items, onClose }: { at: { x: number; y: number } | null; label: string; items: MenuItem[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [full, setFull] = useState<typeof at>(null); // the opening (its point) whose More was picked
  const all = full !== null && full === at;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !at) return;
    if (!el.matches(":popover-open")) el.showPopover();
    el.style.left = `${Math.max(EDGE_PX, Math.min(at.x, innerWidth - el.offsetWidth - EDGE_PX))}px`;
    el.style.top = `${Math.max(EDGE_PX, at.y + el.offsetHeight > innerHeight - EDGE_PX ? Math.min(at.y, innerHeight - EDGE_PX) - el.offsetHeight : at.y)}px`;
    el.querySelector<HTMLElement>(all ? "[data-more]:not(:disabled)" : "[role=menuitem]")?.focus();
  }, [at, all]);
  if (!at) return null;

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const all = [...e.currentTarget.querySelectorAll<HTMLElement>("[role=menuitem]:not(:disabled)")];
    const next = e.key === "Tab" ? -1 : menuStep(e.key, all.indexOf(document.activeElement as HTMLElement), all.length);
    if (next === null) return;
    e.preventDefault();
    if (next < 0) e.currentTarget.hidePopover();
    else all[next]!.focus();
  };
  const pick = (i: MenuItem) => { ref.current?.hidePopover(); i.onSelect(); };
  const rule = <div role="separator" className="-mx-1 my-1 h-px bg-border" />;
  const row = (i: MenuItem) => (
    <Fragment key={i.id}>{i.separated && rule}<button type="button" role="menuitem" data-more={i.more ? "" : undefined} disabled={i.disabled !== undefined} title={i.disabled} onClick={() => pick(i)} className={`${ITEM} ${i.disabled ? "py-1" : ""} ${i.danger ? "text-tone-danger-fg [&_svg]:text-tone-danger-fg" : ""}`}>
      {i.icon}<span className="flex-1">{i.label}{i.disabled && <span className="block text-xs whitespace-normal text-muted-foreground">{i.disabled}</span>}</span>{i.hint && <kbd className="text-xs text-muted-foreground">{i.hint}</kbd>}
    </button></Fragment>
  );
  const safe = items.filter((i) => !i.danger && !i.more);
  const more = items.filter((i) => i.more);
  const danger = items.filter((i) => i.danger);
  return (
    <div ref={ref} popover="auto" role="menu" aria-label={label} onKeyDown={onKey} onToggle={(e) => { if (e.newState === "closed") onClose(); }}
      className="fixed inset-auto m-0 max-h-[calc(100dvh-1rem)] w-52 overflow-y-auto rounded-md border bg-popover p-1 text-popover-foreground shadow-lg">
      {safe.map(row)}
      {more.length > 0 && (all ? <>{rule}{more.map(row)}</>
        : <button type="button" role="menuitem" aria-haspopup="menu" onClick={() => setFull(at)} className={ITEM}><Ellipsis aria-hidden /><span className="flex-1">{SAY().more}</span></button>)}
      {danger.length > 0 && <>{rule}{danger.map(row)}</>}
    </div>
  );
}
