import { useState } from "react";
import { ApiWriteError } from "@/lib/api.write.ts";
import { cn } from "@/lib/cn.ts";
import { Z } from "@/lib/layers.ts";
import { Button } from "@/components/ui/button.tsx";
import { fileInbox, whyFailed, type FileInboxInput } from "@/lib/tasks.client.ts";
import { CHANNEL_LABEL, excerpt, inboxAge, suggestTitle, titleProblem } from "@/lib/tasks.inbox.ts";
import type { InboxSuggestion } from "@/lib/tasks.signals.ts";
import { REQUEST_TITLE_MAX, taskRef, type InboxItem } from "../../tasks/tasks.types.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    merge: (ref: string) => `Merge into ${ref}`, question: "Just a question", file: "File", more: "More", asNew: "File as a new task", mergeInto: "Merge into…", drop: "Drop",
    title: "Task title", make: "Make task", anyway: "File anyway", cancel: "Cancel", mergeTask: "Merge into task", choose: "Choose a task", doMerge: "Merge",
  },
  {
    merge: (ref) => `Gabungkan ke ${ref}`, question: "Hanya bertanya", file: "Catat", more: "Lainnya", asNew: "Catat sebagai tugas baru", mergeInto: "Gabungkan ke…", drop: "Buang",
    title: "Judul tugas", make: "Buat tugas", anyway: "Tetap catat", cancel: "Tidak jadi", mergeTask: "Gabungkan ke tugas", choose: "Pilih tugas", doMerge: "Gabungkan",
  },
);

const CONFLICT = 409;
const FIELD = "h-9 min-w-0 flex-1 rounded-md border bg-background px-2 text-sm outline-hidden focus-visible:ring-[3px] focus-visible:ring-ring/40 max-sm:min-h-11";

interface RowProps {
  item: InboxItem; now: number; readOnly: boolean; open: { id: number; title: string }[]; onFiled: () => void;
  /** The suggested filing: it becomes the one main button and the rest (with Drop) go under More. */
  suggest?: InboxSuggestion;
  /** One line on top saying why it needs the owner. */
  reason?: string;
}
type Mode = "task" | "merge" | null;

/** One unfiled request: its words, then File (editable title), Merge into an open task, or Just a question. */
export function InboxRow({ item, now, readOnly, open, onFiled, suggest, reason }: RowProps) {
  const [mode, setMode] = useState<Mode>(null);
  const [title, setTitle] = useState(() => suggestTitle(item.text));
  const [into, setInto] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [repeat, setRepeat] = useState(false);
  const problem = mode === "task" ? titleProblem(title) : null;
  const say = SAY();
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
      {reason && <p className="text-xs font-medium text-tone-info-fg">{reason}</p>}
      <p className="break-words" title={item.text}>{excerpt(item.text)}</p>
      <p className="text-xs text-muted-foreground">{CHANNEL_LABEL[item.channel]} · {inboxAge(item.at, now)}</p>
      {!readOnly && mode === null && suggest && (
        <div className="flex flex-wrap items-center gap-2">
          {suggest.action === "merge" && <Button size="sm" disabled={busy} onClick={() => void send({ action: "merge", into: suggest.into.id })}>{say.merge(taskRef(suggest.into.id))}</Button>}
          {suggest.action === "question" && <Button size="sm" disabled={busy} onClick={() => void send({ action: "question" })}>{say.question}</Button>}
          {suggest.action === "file" && <Button size="sm" onClick={() => setMode("task")}>{say.file}</Button>}
          <details className="relative">
            <summary className="inline-flex h-8 cursor-pointer list-none items-center rounded-md px-2 text-xs text-muted-foreground hover:bg-accent focus-ring max-sm:min-h-11">{say.more}</summary>
            <div className={cn(Z.raised, "absolute mt-1 flex min-w-40 flex-col gap-1 rounded-md border bg-popover p-1 shadow-md")}>
              {suggest.action !== "file" && <Button size="sm" variant="ghost" onClick={() => setMode("task")}>{say.asNew}</Button>}
              <Button size="sm" variant="ghost" disabled={open.length === 0} onClick={() => setMode("merge")}>{say.mergeInto}</Button>
              {suggest.action !== "question" && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void send({ action: "question" })}>{say.question}</Button>}
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => void send({ action: "drop" })}>{say.drop}</Button>
            </div>
          </details>
        </div>
      )}
      {!readOnly && mode === null && !suggest && (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={() => setMode("task")}>{say.file}</Button>
          <Button size="sm" variant="outline" disabled={open.length === 0} onClick={() => setMode("merge")}>{say.mergeInto}</Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void send({ action: "question" })}>{say.question}</Button>
        </div>
      )}
      {mode === "task" && (
        <form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); if (!problem) void send({ action: "task", title: title.trim() }); }}>
          <div className="flex flex-wrap gap-2">
            <input aria-label={say.title}value={title} maxLength={REQUEST_TITLE_MAX} onChange={(e) => setTitle(e.target.value)} className={FIELD} />
            <Button type="submit" size="sm" disabled={busy || problem !== null}>{say.make}</Button>
            {repeat && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void send({ action: "task", title: title.trim(), force: true })}>{say.anyway}</Button>}
            <Button type="button" size="sm" variant="ghost" onClick={() => { setMode(null); setError(null); }}>{say.cancel}</Button>
          </div>
          {problem && <p className="text-xs text-muted-foreground">{problem}</p>}
        </form>
      )}
      {mode === "merge" && (
        <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); if (into) void send({ action: "merge", into: Number(into) }); }}>
          <select aria-label={say.mergeTask} value={into} onChange={(e) => setInto(e.target.value)} className={FIELD}>
            <option value="">{say.choose}</option>
            {open.map((t) => <option key={t.id} value={t.id}>{taskRef(t.id)} {t.title}</option>)}
          </select>
          <Button type="submit" size="sm" disabled={busy || !into}>{say.doMerge}</Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => { setMode(null); setError(null); }}>{say.cancel}</Button>
        </form>
      )}
      {error && <p role="alert" className="text-xs text-tone-danger-fg">{error}</p>}
    </li>
  );
}
