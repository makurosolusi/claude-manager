import { useRef, useState } from "react";
import { ChevronDown, Inbox } from "lucide-react";
import { ApiWriteError } from "@/lib/api.write.ts";
import { Button } from "@/components/ui/button.tsx";
import { fileInbox, whyFailed, type FileInboxInput } from "@/lib/tasks.client.ts";
import { CHANNEL_LABEL, excerpt, inboxAge, suggestTitle, titleProblem, unfiled } from "@/lib/tasks.inbox.ts";
import { REQUEST_TITLE_MAX, taskRef, type InboxItem } from "../../tasks/tasks.types.ts";

const CONFLICT = 409;
const FIELD = "h-9 min-w-0 flex-1 rounded-md border bg-background px-2 text-sm outline-hidden focus-visible:ring-[3px] focus-visible:ring-ring/40 max-sm:min-h-11";

interface RowProps { item: InboxItem; now: number; readOnly: boolean; open: { id: number; title: string }[]; onFiled: () => void }
type Mode = "task" | "merge" | null;

/** One unfiled request: its words, then File (editable title), Merge into an open task, or Just a question. */
function InboxRow({ item, now, readOnly, open, onFiled }: RowProps) {
  const [mode, setMode] = useState<Mode>(null);
  const [title, setTitle] = useState(() => suggestTitle(item.text));
  const [into, setInto] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [repeat, setRepeat] = useState(false);
  const problem = mode === "task" ? titleProblem(title) : null;
  const send = async (input: Omit<FileInboxInput, "ids">) => {
    setBusy(true);
    setError(null);
    try {
      await fileInbox({ ids: [item.id], ...input });
      onFiled();
    } catch (e) {
      // 409: the host found an open task this repeats (its message names it); the owner may still file a new one.
      setRepeat(e instanceof ApiWriteError && e.status === CONFLICT);
      setError(e instanceof ApiWriteError ? e.serverMessage : whyFailed(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className="flex flex-col gap-2 rounded-md border bg-background p-2.5 text-sm">
      <p className="break-words" title={item.text}>{excerpt(item.text)}</p>
      <p className="text-xs text-muted-foreground">{CHANNEL_LABEL[item.channel]} · {inboxAge(item.at, now)}</p>
      {!readOnly && mode === null && (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={() => setMode("task")}>File</Button>
          <Button size="sm" variant="outline" disabled={open.length === 0} onClick={() => setMode("merge")}>Merge into…</Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void send({ action: "question" })}>Just a question</Button>
        </div>
      )}
      {mode === "task" && (
        <form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); if (!problem) void send({ action: "task", title: title.trim() }); }}>
          <div className="flex flex-wrap gap-2">
            <input aria-label="Task title" value={title} maxLength={REQUEST_TITLE_MAX} onChange={(e) => setTitle(e.target.value)} className={FIELD} />
            <Button type="submit" size="sm" disabled={busy || problem !== null}>Make task</Button>
            {repeat && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void send({ action: "task", title: title.trim(), force: true })}>File anyway</Button>}
            <Button type="button" size="sm" variant="ghost" onClick={() => { setMode(null); setError(null); }}>Cancel</Button>
          </div>
          {problem && <p className="text-xs text-muted-foreground">{problem}</p>}
        </form>
      )}
      {mode === "merge" && (
        <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); if (into) void send({ action: "merge", into: Number(into) }); }}>
          <select aria-label="Merge into task" value={into} onChange={(e) => setInto(e.target.value)} className={FIELD}>
            <option value="">Choose a task</option>
            {open.map((t) => <option key={t.id} value={t.id}>{taskRef(t.id)} {t.title}</option>)}
          </select>
          <Button type="submit" size="sm" disabled={busy || !into}>Merge</Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => { setMode(null); setError(null); }}>Cancel</Button>
        </form>
      )}
      {error && <p role="alert" className="text-xs text-tone-danger-fg">{error}</p>}
    </li>
  );
}

interface Props { items: InboxItem[]; now: number; readOnly: boolean; open: { id: number; title: string }[]; onFiled: () => void }

const OPEN_MAX = 2;

/** Above the board: the owner's requests nobody has filed yet, so none is forgotten. A one-line fold, open only for a few. Hidden when there are none. */
export function TasksInbox({ items, now, readOnly, open, onFiled }: Props) {
  const rows = unfiled(items);
  const openAtFirst = useRef<boolean | null>(null); // decided once, when messages first show; later count changes leave the owner's toggle alone
  if (rows.length === 0) return null;
  openAtFirst.current ??= rows.length <= OPEN_MAX;
  return (
    <section aria-label="Inbox"><details open={openAtFirst.current} className="group rounded-lg border border-dashed p-3">
      <summary className="flex cursor-pointer items-center gap-2 text-sm font-semibold focus-ring max-sm:min-h-11">
        <Inbox aria-hidden className="size-4" />
        <span className="tabular-nums">{rows.length} {rows.length === 1 ? "message" : "messages"} to sort</span>
        <ChevronDown aria-hidden className="ml-auto size-4 text-muted-foreground transition-transform group-open:rotate-180 motion-reduce:transition-none" />
      </summary>
      <ul className="mt-2 flex flex-col gap-2">{rows.map((r) => <InboxRow key={r.id} item={r} now={now} readOnly={readOnly} open={open} onFiled={onFiled} />)}</ul>
    </details></section>
  );
}
