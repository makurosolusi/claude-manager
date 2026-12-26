import { Ellipsis, LayoutGrid, List } from "lucide-react";
import { closeMenu } from "@/components/manager.session.menu.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { cn } from "@/lib/cn.ts";
import { DIV_SAY } from "@/lib/divisions.words.ts";
import { SELECTED_BUTTON } from "@/lib/selected.style.ts";
import type { Layout } from "@/lib/use.layout.pref.ts";

export { menuStep } from "@/components/ui/popover.tsx";

/** One menu entry: a link (`href`) or an action; `destructive` entries sit in their own section at the bottom. */
export interface MenuItem { id: string; label: string; href?: string; onSelect?: () => void; destructive?: boolean; disabled?: boolean }

const ITEM = "flex min-h-11 w-full items-center px-3 py-2 text-left text-sm outline-hidden hover:bg-surface-hover focus-visible:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-60 sm:min-h-9";

/** "More actions for <name>" menu on the native popover: the first item takes focus on open, arrows/Home/End move, Esc closes. */
export function DivisionMenu({ name, items, className }: { name: string; items: MenuItem[]; className?: string }) {
  const item = (i: MenuItem) => i.href
    ? <a key={i.id} role="menuitem" href={i.href} className={ITEM} onClick={(e) => closeMenu(e, () => {})}>{i.label}</a>
    : <button key={i.id} type="button" role="menuitem" disabled={i.disabled} className={cn(ITEM, i.destructive && "text-tone-danger-fg")} onClick={(e) => closeMenu(e, i.onSelect ?? (() => {}))}>{i.label}</button>;
  const danger = items.filter((i) => i.destructive);
  if (!items.length) return null;
  const say = DIV_SAY();
  return (
    <Popover label={say.actionsFor(name)} align="end" trigger={(t) => (
      <Button size="icon-sm" variant="ghost" aria-label={say.moreActionsFor(name)} aria-haspopup="menu" className={cn("max-sm:size-11", className)} {...t}><Ellipsis aria-hidden /></Button>
    )}>
      <div role="menu" aria-label={say.actionsFor(name)} className="flex w-56 flex-col py-1">
        {items.filter((i) => !i.destructive).map(item)}
        {danger.length > 0 && <div role="group" aria-label={say.destructive}className="mt-1 flex flex-col border-t pt-1">{danger.map(item)}</div>}
      </div>
    </Popover>
  );
}

/** Grid | List switch as two pressed-state buttons in a bordered track (the same look as on the Agents page). */
export function LayoutToggle({ value, onChange }: { value: Layout; onChange: (l: Layout) => void }) {
  const btn = (l: Layout, Icon: typeof List, label: string) => (
    <Button size="sm" variant="ghost" aria-pressed={value === l} className={cn("h-7 max-sm:min-h-11", value === l && SELECTED_BUTTON)} onClick={() => onChange(l)}><Icon aria-hidden />{label}</Button>
  );
  const say = DIV_SAY();
  return <div role="group" aria-label={say.layout} className="flex shrink-0 rounded-md bg-foreground/[0.04] p-0.5">{btn("grid", LayoutGrid, say.grid)}{btn("list", List, say.list)}</div>;
}
