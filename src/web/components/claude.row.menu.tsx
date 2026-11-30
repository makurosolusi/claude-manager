import { Ellipsis } from "lucide-react";
import { closeMenu } from "@/components/manager.session.menu.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { cn } from "@/lib/cn.ts";

/** One menu entry; `destructive` entries go in their own section at the bottom. */
export interface RowMenuItem { id: string; label: string; onSelect: () => void; destructive?: boolean; disabled?: boolean }

const ITEM = "flex min-h-11 w-full items-center px-3 py-2 text-left text-sm outline-hidden hover:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-60 sm:min-h-9";

/** Overflow "More actions for <name>" menu on the native popover; the trigger is 44px on phones. Renders nothing with no items. */
export function ClaudeRowMenu({ name, items }: { name: string; items: RowMenuItem[] }) {
  if (!items.length) return null;
  const item = (i: RowMenuItem) => (
    <button key={i.id} type="button" role="menuitem" disabled={i.disabled} className={cn(ITEM, i.destructive && "text-tone-danger-fg")} onClick={(e) => closeMenu(e, i.onSelect)}>
      {i.label}
    </button>
  );
  const danger = items.filter((i) => i.destructive);
  return (
    <Popover
      label={`Actions for ${name}`} align="end"
      trigger={(t) => (
        <Button size="icon-sm" variant="ghost" aria-label={`More actions for ${name}`} className="max-sm:size-11" {...t}>
          <Ellipsis aria-hidden />
        </Button>
      )}
    >
      <div role="menu" className="flex w-56 flex-col py-1">
        {items.filter((i) => !i.destructive).map(item)}
        {danger.length > 0 && <div role="group" aria-label="Destructive" className="mt-1 flex flex-col border-t pt-1">{danger.map(item)}</div>}
      </div>
    </Popover>
  );
}
