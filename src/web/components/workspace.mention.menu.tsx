import { Face } from "@/components/inbox.list.tsx";
import { ListMenu } from "@/components/workspace.feedback.menu.tsx";
import type { ManagerChoice } from "@/lib/workspace.mention.manager.ts";

interface Props { listId: string; items: readonly ManagerChoice[]; lines: readonly string[]; active: number; onPick: (c: ManagerChoice) => void; onHover: (i: number) => void }

/** The `@` menu: managers to mention, in the same listbox as `#fb`, and under them lines that only say something. */
export function ManagerMenu({ listId, items, lines, active, onPick, onHover }: Props) {
  const status = (
    <li role="presentation">
      <div role="status">
        {lines.map((line) => <p key={line} title={line} className="flex min-h-9 items-center px-3 py-1.5 text-sm text-muted-foreground max-sm:min-h-11"><span className="truncate">{line}</span></p>)}
      </div>
    </li>
  );
  return (
    <ListMenu listId={listId} label="Managers to mention" items={items} active={active} status={status} itemKey={(c) => c.handle} onPick={onPick} onHover={onHover}>
      {(c) => (
        <>
          <Face animal={c.animal} name={c.name} size={20} />
          <span title={c.name} className="max-w-[50%] shrink-0 truncate">{c.name}</span>
          <span title={`${c.project} · ${c.device}`} className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{c.project} · {c.device}</span>
        </>
      )}
    </ListMenu>
  );
}
