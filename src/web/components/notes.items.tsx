import { useState } from "react";
import { CheckSquare2, ListTodo, Square } from "lucide-react";
import type { ChecklistItem } from "../../tasks/tasks.docs.parse.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { Button } from "@/components/ui/button.tsx";
import { taskRef } from "../../tasks/tasks.types.ts";

interface Props {
  items: readonly ChecklistItem[];
  /** False while a save conflict waits for a choice: the host reads the saved file, so the edits must save first. */
  canMake: boolean;
  /** Makes the task for the checklist line `key` and answers its number. */
  onMake: (key: string) => Promise<void>;
  /** Makes a task of each of these lines, one after another. */
  onMakeAll: (items: readonly ChecklistItem[]) => Promise<void>;
  /** The link of the board's task `no`. */
  taskHref: (no: number) => string;
}

/** "Make all" is offered from this many lines on. */
const ALL_FROM = 2;
/** `busy` while all of them are being made; a line's own key is a slug, which has no space. */
const ALL = "all lines";

/** The checklist lines of the note, each with "Make task" (or its T-n link once it is one), and one button for all that are open. */
export function NoteItems({ items, canMake, onMake, onMakeAll, taskHref }: Props) {
  const [busy, setBusy] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  if (items.length === 0) return null;
  const during = async (what: string, fn: () => Promise<void>) => { setBusy(what); try { await fn(); } finally { setBusy(null); } };
  const make = (key: string) => during(key, () => onMake(key));
  const open = items.filter((i) => !i.checked && i.taskNo === null);
  return (
    <section aria-label="Action items" className="rounded-lg border bg-card p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-1.5 text-ui font-medium"><ListTodo aria-hidden className="size-4 text-muted-foreground" />Action items</h2>
        {open.length >= ALL_FROM && <Button size="xs" variant="outline" className="max-sm:min-h-touch" disabled={!canMake || busy !== null} onClick={() => setAsking(true)} title={canMake ? "Turn every open line into a task on the board" : "Resolve the save conflict first"}>{busy === ALL ? "Making…" : `Make all ${open.length} tasks`}</Button>}
      </div>
      {open.length >= ALL_FROM && <ConfirmDialog open={asking} title={`Make ${open.length} tasks`} confirmLabel={`Make ${open.length} tasks`} onCancel={() => setAsking(false)} onConfirm={() => { setAsking(false); void during(ALL, () => onMakeAll(open)); }}
        body={<>Each of these lines becomes a task on the board:<ul className="mt-2 flex list-disc flex-col gap-1 pl-5 text-foreground">{open.map((i) => <li key={i.key} className="[overflow-wrap:anywhere]">{i.text}</li>)}</ul></>} />}
      <ul className="flex flex-col gap-1">
        {items.map((i) => (
          <li key={i.key} className="flex min-w-0 flex-wrap items-center gap-2 py-0.5">
            {i.checked ? <CheckSquare2 aria-label="Done" className="size-4 shrink-0 text-ok" /> : <Square aria-label="Open" className="size-4 shrink-0 text-muted-foreground" />}
            <span className={i.checked ? "min-w-0 flex-1 text-sm text-muted-foreground line-through [overflow-wrap:anywhere]" : "min-w-0 flex-1 text-sm [overflow-wrap:anywhere]"}>{i.text}</span>
            {i.taskNo !== null ? (
              <a href={taskHref(i.taskNo)} className="focus-ring rounded px-1.5 text-meta font-medium text-primary underline-offset-4 hover:underline" title="Open this task on the board">{taskRef(i.taskNo)}</a>
            ) : (
              <Button size="xs" variant="outline" disabled={!canMake || busy !== null} onClick={() => void make(i.key)} title={canMake ? "Turn this line into a task on the board" : "Resolve the save conflict first"}>
                {busy === i.key ? "Making…" : "Make task"}
              </Button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
