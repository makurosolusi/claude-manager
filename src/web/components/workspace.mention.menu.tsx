import { ManagerAvatar } from "@/components/manager.avatar.tsx";
import { ListMenu } from "@/components/workspace.feedback.menu.tsx";
import type { ManagerChoice } from "@/lib/workspace.mention.manager.ts";

interface Props { listId: string; items: readonly ManagerChoice[]; active: number; onPick: (c: ManagerChoice) => void; onHover: (i: number) => void }

/** The `@` menu: managers to mention, in the same listbox as `#fb`. */
export function ManagerMenu({ listId, items, active, onPick, onHover }: Props) {
  return (
    <ListMenu listId={listId} label="Managers to mention" items={items} active={active} itemKey={(c) => c.handle} onPick={onPick} onHover={onHover}>
      {(c) => (
        <>
          <span aria-hidden="true" className="flex size-5 shrink-0 justify-center"><ManagerAvatar animal={c.animal} size={20} /></span>
          <span title={c.name} className="max-w-[50%] shrink-0 truncate">{c.name}</span>
          <span title={`${c.project} · ${c.device}`} className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{c.project} · {c.device}</span>
        </>
      )}
    </ListMenu>
  );
}
