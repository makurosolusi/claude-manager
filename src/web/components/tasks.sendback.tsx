import { useId, type FormEvent, type KeyboardEvent } from "react";
import { Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button.tsx";
import { REQUEST_WORDS } from "@/lib/requests.words.ts";
import { TASK_COMMENT_MAX } from "../../tasks/tasks.types.ts";
import { words } from "../../lang/lang.ts";

/**
 * Esc in the Send back box: closes only the box (the Tasks panel listens on the document and would close too, so the event is
 * stopped and marked handled) and keeps the note for the next open. Null for any other key.
 */
export function escSendBack(e: { key: string; preventDefault(): void; stopPropagation(): void }, back: string | null): { back: null; kept: string } | null {
  if (e.key !== "Escape") return null;
  e.preventDefault();
  e.stopPropagation();
  return { back: null, kept: back ?? "" };
}

interface Props {
  note: string;
  onNote: (note: string) => void;
  busy: boolean;
  size?: "sm" | "xs";
  /** The trimmed note; empty only when `optional`. */
  onSend: (note: string) => void;
  /** "Not yet" on a step he was asked to try: he may send it without words. */
  optional?: boolean;
  /** Esc: closed with the note kept. */
  onEsc: (kept: string) => void;
  onCancel: () => void;
}

const SAY = words(
  { change: "What should change?", still: "What is not done yet? (optional)", cancel: "Cancel" },
  { change: "Apa yang harus diubah?", still: "Apa yang belum beres? (boleh kosong)", cancel: "Tidak jadi" },
);

/** What should change, then "Not right yet": a finished task goes to the team again with his words. */
export function SendBackForm({ note, onNote, busy, size = "sm", onSend, onEsc, onCancel, optional }: Props) {
  const id = useId();
  const ready = !busy && (optional || !!note.trim());
  const send = (e: FormEvent) => { e.preventDefault(); if (ready) onSend(note.trim()); };
  const onKey = (e: KeyboardEvent<HTMLFormElement>) => { const next = escSendBack(e, note); if (next) onEsc(next.kept); };
  return (
    <form onSubmit={send} onKeyDown={onKey} className="flex min-w-0 flex-col gap-2">
      <label htmlFor={id} className="text-xs text-muted-foreground">{optional ? SAY().still : SAY().change}</label>
      <textarea id={id} autoFocus value={note} maxLength={TASK_COMMENT_MAX} rows={2} onChange={(e) => onNote(e.target.value)}
        aria-keyshortcuts="Escape" className="rounded-md border bg-background p-2 text-sm outline-hidden focus-visible:ring-[3px] focus-visible:ring-ring/40" />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size={size} disabled={!ready}><Undo2 aria-hidden />{optional ? REQUEST_WORDS().step.not : REQUEST_WORDS().act.reopen}</Button>
        <Button type="button" size={size} variant="ghost" onClick={onCancel}>{SAY().cancel}</Button>
      </div>
    </form>
  );
}
