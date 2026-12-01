import { useState, type FormEvent } from "react";
import { ReminderModal } from "@/components/reminder.modal.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useApi } from "@/lib/api.client.ts";
import { couldnt } from "@/lib/error.copy.ts";
import { fromLocalInput, quickPicks, toLocalInput, type Reminder } from "@/lib/reminders.client.ts";
import { NEXT_SESSION, REMINDER_TEXT_MAX } from "../../reminders/reminder.types.ts";
import type { ClaudeProject } from "../../server/claude.types.ts";

export type ReminderDialogMode = "add" | "edit" | "snooze";
/** What the dialog sends: `at` is an ISO time or "next-session"; `global`/`project` only when adding. */
export interface ReminderForm { text?: string; at: string; global?: boolean; project?: string }

const TITLE: Record<ReminderDialogMode, string> = { add: "Add reminder", edit: "Edit reminder", snooze: "Snooze reminder" };
const SUBMIT: Record<ReminderDialogMode, string> = { add: "Add reminder", edit: "Save", snooze: "Snooze" };
const FIELD = "min-h-11 w-full rounded-md border border-input bg-transparent px-3 py-2 text-base outline-hidden focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:min-h-9 sm:text-sm dark:bg-input/30";
const LABEL = "flex flex-col gap-1.5 text-sm font-medium";

function Form({ mode, reminder, onSubmit, onClose }: { mode: ReminderDialogMode; reminder?: Reminder; onSubmit: (f: ReminderForm) => Promise<void>; onClose: () => void }) {
  const [text, setText] = useState(reminder?.text ?? "");
  const [when, setWhen] = useState(reminder && reminder.due !== NEXT_SESSION ? toLocalInput(reminder.due) : "");
  const [next, setNext] = useState(reminder?.due === NEXT_SESSION);
  const [global, setGlobal] = useState(true);
  const [project, setProject] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const projects = useApi<ClaudeProject[]>(mode === "add" && !global ? "/api/claude/projects" : null).data ?? [];
  const at = next ? NEXT_SESSION : fromLocalInput(when);

  const pick = (due: string) => { setNext(due === NEXT_SESSION); setWhen(due === NEXT_SESSION ? "" : toLocalInput(due)); };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!at) return setError("Pick a time, or choose Next session.");
    if (mode === "add" && !global && !project) return setError("Pick a project, or tick Global.");
    setBusy(true);
    setError(null);
    try {
      await onSubmit({ ...(mode === "snooze" ? {} : { text }), at, ...(mode === "add" ? { global, ...(global ? {} : { project }) } : {}) });
      onClose();
    } catch (err) {
      setError(couldnt(`${mode === "add" ? "add" : mode === "edit" ? "save" : "snooze"} the reminder`, err instanceof Error ? err.message : String(err)));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={(e) => void submit(e)} className="mt-3 flex flex-col gap-4">
      {mode === "snooze" && <p className="text-sm text-muted-foreground">{reminder?.text}</p>}
      {mode !== "snooze" && (
        <label className={LABEL}>Reminder
          <textarea value={text} onChange={(e) => setText(e.target.value)} required maxLength={REMINDER_TEXT_MAX} rows={3} autoFocus className={FIELD} />
        </label>
      )}
      <div className="flex flex-col gap-2">
        <label className={LABEL}>Due
          <input type="datetime-local" value={when} onChange={(e) => { setWhen(e.target.value); setNext(false); }} disabled={next} className={FIELD} />
        </label>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Quick times">
          {quickPicks().map((q) => <Button key={q.label} type="button" size="sm" variant={(q.due === NEXT_SESSION && next) ? "default" : "outline"} onClick={() => pick(q.due)}>{q.label}</Button>)}
        </div>
      </div>
      {mode === "add" && (
        <div className="flex flex-col gap-2">
          <label className="flex min-h-11 items-center gap-2 text-sm sm:min-h-0">
            <input type="checkbox" checked={global} onChange={(e) => setGlobal(e.target.checked)} className="size-5 accent-primary sm:size-4" />
            Global (remind me in every project)
          </label>
          {!global && (
            <label className={LABEL}>Project
              <select value={project} onChange={(e) => setProject(e.target.value)} className={FIELD}>
                <option value="">Choose a project…</option>
                {projects.map((p) => <option key={p.cwd} value={p.cwd}>{p.name}</option>)}
              </select>
            </label>
          )}
        </div>
      )}
      {error && <p role="alert" className="text-sm text-tone-danger-fg">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" disabled={busy} onClick={onClose}>Cancel</Button>
        <Button type="submit" disabled={busy}>{busy ? "Working…" : SUBMIT[mode]}</Button>
      </div>
    </form>
  );
}

/** Add, edit or snooze one reminder; the form is mounted only while open, so it always starts from `reminder`. `onSubmit` throws to show its message in the dialog. */
export function ReminderDialog({ mode, reminder, open, onSubmit, onClose }: { mode: ReminderDialogMode; reminder?: Reminder; open: boolean; onSubmit: (f: ReminderForm) => Promise<void>; onClose: () => void }) {
  return (
    <ReminderModal open={open} title={TITLE[mode]} onClose={onClose}>
      <Form mode={mode} reminder={reminder} onSubmit={onSubmit} onClose={onClose} />
    </ReminderModal>
  );
}
