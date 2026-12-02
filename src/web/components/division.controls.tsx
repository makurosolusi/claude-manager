import { useEffect, useRef } from "react";
import { Ellipsis, LayoutGrid, List } from "lucide-react";
import { closeMenu } from "@/components/manager.session.menu.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { cn } from "@/lib/cn.ts";
import type { Layout } from "@/lib/use.layout.pref.ts";

/** One menu entry: a link (`href`) or an action; `destructive` entries sit in their own section at the bottom. */
export interface MenuItem { id: string; label: string; href?: string; onSelect?: () => void; destructive?: boolean; disabled?: boolean }

const ITEM = "flex min-h-11 w-full items-center px-3 py-2 text-left text-sm outline-hidden hover:bg-surface-hover focus-visible:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-60 sm:min-h-9";

/** Index the focus moves to for a menu key, or null for other keys (wraps at both ends). */
export function menuStep(key: string, at: number, count: number): number | null {
  if (key === "ArrowDown") return (at + 1) % count;
  if (key === "ArrowUp") return (at - 1 + count) % count;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return null;
}

/** "More actions for <name>" menu on the native popover: the first item takes focus on open, arrows/Home/End move, Esc closes. */
export function DivisionMenu({ name, items, className }: { name: string; items: MenuItem[]; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const pop = ref.current?.closest<HTMLElement>("[popover]");
    if (!pop) return;
    const onToggle = (e: Event) => { if ((e as ToggleEvent).newState === "open") ref.current?.querySelector<HTMLElement>("[role=menuitem]:not(:disabled)")?.focus(); };
    pop.addEventListener("toggle", onToggle);
    return () => pop.removeEventListener("toggle", onToggle);
  }, []);
  const onKeyDown = (e: React.KeyboardEvent) => {
    const all = [...(ref.current?.querySelectorAll<HTMLElement>("[role=menuitem]:not(:disabled)") ?? [])];
    const next = menuStep(e.key, all.indexOf(document.activeElement as HTMLElement), all.length);
    if (next === null || !all.length) return;
    e.preventDefault();
    all[next]!.focus();
  };
  const item = (i: MenuItem) => i.href
    ? <a key={i.id} role="menuitem" href={i.href} className={ITEM} onClick={(e) => closeMenu(e, () => {})}>{i.label}</a>
    : <button key={i.id} type="button" role="menuitem" disabled={i.disabled} className={cn(ITEM, i.destructive && "text-tone-danger-fg")} onClick={(e) => closeMenu(e, i.onSelect ?? (() => {}))}>{i.label}</button>;
  const danger = items.filter((i) => i.destructive);
  if (!items.length) return null;
  return (
    <Popover label={`Actions for ${name}`} align="end" trigger={(t) => (
      <Button size="icon-sm" variant="ghost" aria-label={`More actions for ${name}`} aria-haspopup="menu" className={cn("max-sm:size-11", className)} {...t}><Ellipsis aria-hidden /></Button>
    )}>
      <div ref={ref} role="menu" aria-label={`Actions for ${name}`} onKeyDown={onKeyDown} className="flex w-56 flex-col py-1">
        {items.filter((i) => !i.destructive).map(item)}
        {danger.length > 0 && <div role="group" aria-label="Destructive" className="mt-1 flex flex-col border-t pt-1">{danger.map(item)}</div>}
      </div>
    </Popover>
  );
}

/** Grid | List switch as two pressed-state buttons (the Agents page's Cards | Table pattern). */
export function LayoutToggle({ value, onChange }: { value: Layout; onChange: (l: Layout) => void }) {
  const btn = (l: Layout, Icon: typeof List, label: string) => (
    <Button size="sm" variant={value === l ? "secondary" : "ghost"} aria-pressed={value === l} className="max-sm:min-h-11" onClick={() => onChange(l)}><Icon aria-hidden />{label}</Button>
  );
  return <div role="group" aria-label="Layout" className="flex shrink-0 gap-1">{btn("grid", LayoutGrid, "Grid")}{btn("list", List, "List")}</div>;
}
