import type { ReactNode } from "react";
import { ListTodo, MessageSquareWarning, NotebookPen } from "lucide-react";
import { cn } from "@/lib/cn.ts";
import { shown } from "@/lib/inbox.thread.view.ts";
import { refEmpty, refFailed, refKey, type Ref, type RefQuery, type RefsState } from "@/lib/workspace.refs.ts";
import { words } from "../../lang/lang.ts";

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

interface Props extends RefsState {
  listId: string;
  query: RefQuery;
  active: number;
  onPick: (ref: Ref) => void;
  onHover: (i: number) => void;
}

const SAY = words(
  { report: "Report", task: "Task", note: "Note", reports: "Open feedback reports", all: "Tasks, notes and reports" },
  { report: "Laporan", task: "Tugas", note: "Catatan", reports: "Laporan masukan yang terbuka", all: "Tugas, catatan, dan laporan" },
);

/** One row as the menu shows it: its icon, its number (a note has none), its title and what it is. Titles are written by others: plain text. */
const rowOf = (r: Ref) => (r.kind === "report" ? { Icon: MessageSquareWarning, no: `#${r.row.id}`, title: r.row.title, what: SAY().report }
  : r.kind === "task" ? { Icon: ListTodo, no: `T-${r.id}`, title: r.title, what: SAY().task } : { Icon: NotebookPen, no: null, title: r.title, what: SAY().note });

/** The `#` menu: tasks, notes and feedback reports (`#fb`: reports only). It always says something. */
export function RefMenu({ listId, query, items, active, loading, failed, onPick, onHover }: Props) {
  const line = refFailed(failed);
  return (
    <ListMenu listId={listId} label={query.reports ? SAY().reports : SAY().all} items={items} active={active} empty={refEmpty(query, loading, failed)}
      status={line && <li role="presentation" className="px-3 py-2 text-sm text-muted-foreground"><p role="status">{line}</p></li>} itemKey={refKey} onPick={onPick} onHover={onHover}>
      {(r) => {
        const { Icon, no, title, what } = rowOf(r);
        return (
          <>
            <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            {no && <span className="shrink-0 font-mono">{no}</span>}
            <span className="min-w-0 flex-1 truncate">{shown(title)}</span>
            <span className="shrink-0 text-xs text-muted-foreground">{what}</span>
          </>
        );
      }}
    </ListMenu>
  );
}
