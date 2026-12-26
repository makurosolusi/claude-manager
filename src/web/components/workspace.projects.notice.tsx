import { FOCUS } from "@/components/workspace.header.tsx";
import { words } from "../../lang/lang.ts";

const SAY = words({ undo: "Undo", dismiss: "Dismiss" }, { undo: "Batalkan", dismiss: "Tutup" });

/** The one-line status under the project tree: a save error, or the outcome of an action with an Undo when it has one. */
export function ProjectsNotice({ error, text, onUndo, onDismiss }: { error: string | null; text?: string; onUndo?: () => void; onDismiss: () => void }) {
  return (
    <div role={error ? "alert" : "status"} className="mx-1 mt-2 flex items-center gap-2 rounded-md bg-foreground/[0.05] px-2 py-1.5 text-xs">
      <span className={error ? "flex-1 text-tone-danger-fg" : "flex-1"}>{error ?? text}</span>
      {onUndo && !error && <button type="button" onClick={onUndo} className={`rounded px-1.5 py-0.5 font-medium text-primary hover:bg-accent ${FOCUS}`}>{SAY().undo}</button>}
      <button type="button" aria-label={SAY().dismiss} onClick={onDismiss} className={`rounded px-1.5 py-0.5 text-muted-foreground hover:bg-accent ${FOCUS}`}>✕</button>
    </div>
  );
}
