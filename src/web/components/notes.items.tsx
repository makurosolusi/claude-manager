import { useState } from "react";
import { CheckSquare2, ListTodo, Square } from "lucide-react";
import type { ChecklistItem } from "../../tasks/tasks.docs.parse.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { Button } from "@/components/ui/button.tsx";
import { taskRef } from "../../tasks/tasks.types.ts";
import { fmtInt } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";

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

const SAY = words(
  {
    title: "Action items", allHint: "Turn every open line into a task on the board", blocked: "Resolve the save conflict first", making: "Making…", makeAll: (n: number) => `Make all ${n} tasks`,
    ask: (n: number) => `Make ${n} tasks`, body: "Each of these lines becomes a task on the board:", done: "Done", open: "Open", openTask: "Open this task on the board", hint: "Turn this line into a task on the board", make: "Make task",
  },
  {
    title: "Tindak lanjut", allHint: "Jadikan setiap baris terbuka tugas di board", blocked: "Selesaikan dulu konflik penyimpanan", making: "Membuat…", makeAll: (n) => `Buat semua ${fmtInt(n)} tugas`,
    ask: (n) => `Buat ${fmtInt(n)} tugas`, body: "Setiap baris ini menjadi tugas di board:", done: "Selesai", open: "Belum selesai", openTask: "Buka tugas ini di board", hint: "Jadikan baris ini tugas di board", make: "Buat tugas",
  },
);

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
  const t = SAY();
  return (
    <section aria-label={t.title} className="rounded-lg bg-card p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-1.5 text-ui font-medium"><ListTodo aria-hidden className="size-4 text-muted-foreground" />{t.title}</h2>
        {open.length >= ALL_FROM && <Button size="xs" variant="outline" className="max-sm:min-h-touch" busy={busy === ALL && "write"} disabled={!canMake || busy !== null} onClick={() => setAsking(true)} title={canMake ? t.allHint : t.blocked}>{busy === ALL ? t.making : t.makeAll(open.length)}</Button>}
      </div>
      {open.length >= ALL_FROM && <ConfirmDialog open={asking} title={t.ask(open.length)} confirmLabel={t.ask(open.length)} onCancel={() => setAsking(false)} onConfirm={() => { setAsking(false); void during(ALL, () => onMakeAll(open)); }}
        body={<>{t.body}<ul className="mt-2 flex list-disc flex-col gap-1 pl-5 text-foreground">{open.map((i) => <li key={i.key} className="[overflow-wrap:anywhere]">{i.text}</li>)}</ul></>} />}
      <ul className="flex flex-col gap-1">
        {items.map((i) => (
          <li key={i.key} className="flex min-w-0 flex-wrap items-center gap-2 py-0.5">
            {i.checked ? <CheckSquare2 aria-label={t.done} className="size-4 shrink-0 text-ok" /> : <Square aria-label={t.open}className="size-4 shrink-0 text-muted-foreground" />}
            <span className={i.checked ? "min-w-0 flex-1 text-sm text-muted-foreground line-through [overflow-wrap:anywhere]" : "min-w-0 flex-1 text-sm [overflow-wrap:anywhere]"}>{i.text}</span>
            {i.taskNo !== null ? (
              <a href={taskHref(i.taskNo)} className="focus-ring rounded px-1.5 text-meta font-medium text-primary underline-offset-4 hover:underline" title={t.openTask}>{taskRef(i.taskNo)}</a>
            ) : (
              <Button size="xs" variant="outline" busy={busy === i.key && "write"} disabled={!canMake || busy !== null} onClick={() => void make(i.key)} title={canMake ? t.hint : t.blocked}>
                {busy === i.key ? t.making : t.make}
              </Button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
