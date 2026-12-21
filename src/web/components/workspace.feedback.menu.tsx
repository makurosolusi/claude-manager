import { MessageSquareWarning } from "lucide-react";
import { cn } from "@/lib/cn.ts";
import type { InboxRow } from "@/lib/feedback.client.ts";

/** DOM id of one option, for `aria-activedescendant` on the textarea. */
export const fbOptionId = (listId: string, i: number): string => `${listId}-opt-${i}`;

interface Props {
  listId: string;
  items: readonly InboxRow[];
  active: number;
  loading: boolean;
  onPick: (row: InboxRow) => void;
  onHover: (i: number) => void;
}

/** The `#fb` menu: open feedback reports in a listbox the composer's combobox points at (focus stays in the textarea). */
export function FeedbackMenu({ listId, items, active, loading, onPick, onHover }: Props) {
  return (
    <ul id={listId} role="listbox" aria-label="Open feedback reports" className="absolute right-0 bottom-full left-0 z-20 mb-2 max-h-64 overflow-y-auto rounded-xl border bg-popover p-1 text-popover-foreground shadow-md">
      {items.length === 0 && <li role="presentation" className="px-3 py-2 text-sm text-muted-foreground">{loading ? "Loading reports…" : "No open reports"}</li>}
      {items.map((r, i) => (
        <li
          key={r.id}
          id={fbOptionId(listId, i)}
          role="option"
          aria-selected={i === active}
          // mousedown, not click: a click would blur the textarea first and close the menu.
          onMouseDown={(e) => { e.preventDefault(); onPick(r); }}
          onMouseMove={() => onHover(i)}
          className={cn("flex min-h-9 cursor-pointer items-center gap-2 rounded-lg px-3 py-1.5 text-sm max-sm:min-h-11", i === active && "bg-accent text-accent-foreground")}
        >
          <MessageSquareWarning aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span className="shrink-0 font-mono">#{r.id}</span>
          <span className="min-w-0 flex-1 truncate">{r.title}</span>
          <span className="shrink-0 text-xs text-muted-foreground">{r.kind}</span>
        </li>
      ))}
    </ul>
  );
}
