import { useState } from "react";
import { Plus } from "lucide-react";
import type { NoteTemplate } from "../../notes/notes.types.ts";
import { Button } from "@/components/ui/button.tsx";
import { templateChoices } from "@/lib/notes.view.ts";
import { words } from "../../lang/lang.ts";

const SAY = words({ newNote: "New note", from: "Start from" }, { newNote: "Catatan baru", from: "Mulai dari" });

/** "New note":opens a row of starting points (blank, Meeting, Idea, Daily); choosing one makes the note. */
export function NewNote({ disabled, busy, onCreate }: { disabled: boolean; busy: boolean; onCreate: (template: NoteTemplate) => void }) {
  const [open, setOpen] = useState(false);
  const say = SAY();
  return (
    <div className="flex flex-col gap-2">
      <Button size="sm" disabled={disabled || busy} aria-expanded={open} onClick={() => setOpen((v) => !v)}><Plus aria-hidden />{say.newNote}</Button>
      {open && (
        <ul aria-label={say.from}className="grid grid-cols-2 gap-2">
          {templateChoices().map((t) => (
            <li key={t.id}>
              <button type="button" disabled={busy} onClick={() => { setOpen(false); onCreate(t.id); }}
                className="focus-ring flex h-full w-full flex-col gap-0.5 rounded-lg border bg-card px-3 py-2 text-left hover:bg-surface-hover disabled:opacity-50 max-sm:min-h-touch">
                <span className="text-ui font-medium">{t.label}</span>
                <span className="text-meta text-muted-foreground">{t.hint}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
