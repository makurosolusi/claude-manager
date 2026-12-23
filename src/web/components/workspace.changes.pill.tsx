import { useState } from "react";
import { FileDiff } from "lucide-react";
import type { ChangeEntry } from "../../host/shadow.types.ts";
import { UndoDialogs, useUndo } from "@/components/workspace.changes.undo.tsx";
import { onlyPart, partlyTrackedNote, pillText, untrackedReplyNote, type ReplyEntry } from "@/lib/workspace.changes.ts";
import { fmtInt } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { changed: (n: number) => `${n === 1 ? "1 file" : `${n} files`} changed`, view: "View", undo: "Undo" },
  { changed: (n) => `${fmtInt(n)} file berubah`, view: "Lihat", undo: "Batalkan" },
);

const MINUS = "−";
const LINK = "inline-flex min-h-8 items-center rounded-sm px-1 font-medium underline-offset-2 outline-hidden hover:underline focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:opacity-60 max-sm:min-h-11 max-sm:px-2";

/** What Undo needs; absent on a read-only page. */
export interface PillUndo { root: string; entries: readonly ChangeEntry[]; onEntry: (e: ChangeEntry) => void }
interface Props { entry: ReplyEntry | undefined; onOpen: (entryId: string) => void; undo?: PillUndo }

/** Under an answer: "3 files changed +12 −4 · View · Undo"; hidden at 0 files or while the answer is still open. */
export function ChangesPill({ entry, onOpen, undo }: Props) {
  const [undone, setUndone] = useState<string | null>(null);
  const u = useUndo(undo?.root ?? "", undo?.onEntry ?? (() => {}), setUndone);
  if (!entry || entry.state === "open") return null;
  if (entry.state === "untracked") return <p className="text-xs text-muted-foreground">{untrackedReplyNote()}</p>;
  const text = pillText(entry);
  if (!text && !undone) return null;
  const n = entry.files.length;
  // An answer made of several parts (its helpers, a later turn) is undone part by part, where the parts are listed.
  const part = undo && onlyPart(undo.entries, entry);
  const t = SAY();
  return (
    <div role="group" aria-label={text ? `${text}` : undone!} className="flex flex-wrap items-center gap-x-1.5 text-xs">
      <FileDiff aria-hidden className="size-3.5 text-muted-foreground" />
      {text ? (
        <>
          <span>{t.changed(n)}</span>
          <span className="text-tone-success-fg">+{entry.added}</span>
          <span className="text-tone-danger-fg">{MINUS}{entry.removed}</span>
        </>
      ) : <span role="status">{undone}</span>}
      <span aria-hidden className="text-muted-foreground">·</span>
      <button type="button" onClick={() => onOpen(entry.id)} className={LINK}>{t.view}</button>
      {text && part && (
        <>
          <span aria-hidden className="text-muted-foreground">·</span>
          <button type="button" disabled={u.busy !== null} onClick={() => u.ask(part)} className={LINK}>{t.undo}</button>
        </>
      )}
      {entry.partial && <span className="text-muted-foreground">{partlyTrackedNote()}</span>}
      {u.message && <span role={u.message.ok ? "status" : "alert"} className={u.message.ok ? "text-muted-foreground" : "text-tone-danger-fg"}>{u.message.text}</span>}
      {undo && <UndoDialogs undo={u} />}
    </div>
  );
}
