import type { ReactNode } from "react";
import { MessageSquareWarning } from "lucide-react";
import { cn } from "@/lib/cn.ts";
import type { InboxRow } from "@/lib/feedback.client.ts";

/** DOM id of one option, for `aria-activedescendant` on the textarea. */
export const fbOptionId = (listId: string, i: number): string => `${listId}-opt-${i}`;

interface ListProps<T> {
  listId: string;
  label: string;
  items: readonly T[];
  active: number;
  /** Said when there is nothing to list. */
  empty?: string;
  /** Lines under the options that only say something; they are not options. */
  status?: ReactNode;
  itemKey: (item: T) => string | number;
  children: (item: T) => ReactNode;
  onPick: (item: T) => void;
  onHover: (i: number) => void;
}

interface OptionProps { id: string; active: boolean; className?: string; children: ReactNode; onPick: () => void; onHover: () => void }

/** One row of a listbox over the composer. */
export function ListOption({ id, active, className, children, onPick, onHover }: OptionProps) {
  return (
    <li
      id={id}
      role="option"
      aria-selected={active}
      // mousedown, not click: a click would blur the textarea first and close the menu.
      onMouseDown={(e) => { e.preventDefault(); onPick(); }}
      onMouseMove={onHover}
      className={cn("flex min-h-9 cursor-pointer items-center gap-2 rounded-lg px-3 py-1.5 text-sm max-sm:min-h-11", active && "bg-accent text-accent-foreground", className)}
    >
      {children}
    </li>
  );
}

/** A listbox over the composer that its combobox points at (focus stays in the textarea). */
export function ListMenu<T>({ listId, label, items, active, empty, status, itemKey, children, onPick, onHover }: ListProps<T>) {
  return (
    <ul id={listId} role="listbox" aria-label={label} className="absolute right-0 bottom-full left-0 z-20 mb-2 max-h-64 overflow-y-auto rounded-xl border bg-popover p-1 text-popover-foreground shadow-md">
      {items.length === 0 && empty && <li role="presentation" className="px-3 py-2 text-sm text-muted-foreground">{empty}</li>}
      {items.map((item, i) => (
        <ListOption key={itemKey(item)} id={fbOptionId(listId, i)} active={i === active} onPick={() => onPick(item)} onHover={() => onHover(i)}>
          {children(item)}
        </ListOption>
      ))}
      {status}
    </ul>
  );
}

interface Props {
  listId: string;
  items: readonly InboxRow[];
  active: number;
  loading: boolean;
  onPick: (row: InboxRow) => void;
  onHover: (i: number) => void;
}

/** The `#fb` menu: open feedback reports. */
export function FeedbackMenu({ listId, items, active, loading, onPick, onHover }: Props) {
  return (
    <ListMenu listId={listId} label="Open feedback reports" items={items} active={active} empty={loading ? "Loading reports…" : "No open reports"} itemKey={(r) => r.id} onPick={onPick} onHover={onHover}>
      {(r) => (
        <>
          <MessageSquareWarning aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span className="shrink-0 font-mono">#{r.id}</span>
          <span className="min-w-0 flex-1 truncate">{r.title}</span>
          <span className="shrink-0 text-xs text-muted-foreground">{r.kind}</span>
        </>
      )}
    </ListMenu>
  );
}
