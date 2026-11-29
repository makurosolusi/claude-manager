import { useEffect, useId, useRef } from "react";
import type { CleanupId, CleanupPreview } from "../../server/machine.types.ts";
import { Button } from "@/components/ui/button.tsx";
import { fmtInt, fmtTime } from "@/lib/format.ts";
import { fmtBytes, NOTHING_TEXT, OLDER_THAN, TRASH_NOTE } from "@/lib/machine.ts";

const FOCUS = "outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
const MS_PER_DAY = 86_400_000;

export const ITEM_TEXT: Record<CleanupId, string> = {
  transcripts: "Old Claude Code transcripts, with their subagent and tool output. Project memory is never touched.",
  "file-history": "Old file checkpoint snapshots.",
  "shell-snapshots": "Shell snapshots left behind by crashed sessions.",
  "debug-logs": "Debug logs older than a day.",
  "legacy-dirs": "Folders Claude Code no longer writes (todos, statsig, logs, image cache).",
  plans: "Old plan files.",
  "paste-cache": "Old large pastes.",
  "session-env": "Old session metadata.",
  "plugin-orphans": "Superseded plugin versions that no running session loaded.",
  "vault-forgotten": "Vault copies of sessions that are no longer managers.",
  "cm-leftovers": "Leftover temp files from crashed claude-manager writes.",
};

/** The "Claude Code would keep these until <date>" line, or null when the choice is not below R. */
export function keepNote(p: CleanupPreview, now: number): string | null {
  if (p.retentionDays === null || p.olderThanDays >= p.retentionDays) return null;
  return `Claude Code would keep these until ${fmtTime(new Date(now + (p.retentionDays - p.olderThanDays) * MS_PER_DAY).toISOString(), now)}.`;
}

interface Props { item: CleanupId | null; older: string; preview: CleanupPreview | null; loading: boolean; busy: boolean; now: number; onOlder: (v: string) => void; onConfirm: () => void; onCancel: () => void }

/** Cleanup dialog: item, "Older than", count and size, kept sessions, samples, then Move to trash (or the blocked reason). */
export function CleanupDialog({ item, older, preview, loading, busy, now, onOlder, onConfirm, onCancel }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  const open = item !== null;
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    else if (!open && d.open) d.close();
  }, [open]);
  const note = preview ? keepNote(preview, now) : null;
  return (
    <dialog ref={ref} aria-labelledby={`${id}-t`} onCancel={(e) => { e.preventDefault(); if (!busy) onCancel(); }} className={`m-auto w-[min(32rem,calc(100vw-2rem))] rounded-lg border border-border bg-card p-5 text-card-foreground shadow-lg backdrop:bg-black/50 ${FOCUS}`}>
      <h2 id={`${id}-t`} className="text-base font-semibold">Clean up</h2>
      {item && <p className="mt-2 text-sm text-muted-foreground">{ITEM_TEXT[item]}</p>}
      <label className="mt-3 flex flex-wrap items-center gap-2 text-sm">
        Older than
        <select value={older} onChange={(e) => onOlder(e.target.value)} disabled={busy} className={`h-11 rounded-md border border-input bg-background px-2 text-sm sm:h-8 ${FOCUS}`}>
          {OLDER_THAN.map((o) => <option key={o.v} value={o.v}>{o.label}</option>)}
        </select>
      </label>
      <div className="mt-3 flex flex-col gap-2 text-sm" aria-live="polite">
        {loading && <p role="status" className="text-muted-foreground">Checking…</p>}
        {!loading && preview?.blocked && <p role="alert" className="text-tone-danger-fg">{preview.blocked}</p>}
        {!loading && preview && !preview.blocked && (
          <>
            {preview.count > 0
              ? <p><strong className="tabular-nums">{fmtInt(preview.count)}</strong> items · <strong className="tabular-nums">{fmtBytes(preview.bytes)}</strong>. {TRASH_NOTE}</p>
              : <p>{NOTHING_TEXT}</p>}
            {preview.partialReason && <p className="text-tone-warning-fg">Partial preview: {preview.partialReason}.</p>}
            {preview.protectedSkipped > 0 && <p className="text-muted-foreground">{fmtInt(preview.protectedSkipped)} active or recent sessions are kept.</p>}
            {note && preview.count > 0 && <p className="text-muted-foreground">{note}</p>}
            {preview.sample.length > 0 && <ul className="max-h-40 overflow-auto rounded-md border bg-muted/40 p-2 font-mono text-xs break-all">{preview.sample.map((s) => <li key={s}>{s}</li>)}</ul>}
          </>
        )}
      </div>
      <div className="mt-5 flex justify-end gap-2">
        <Button type="button" variant="outline" autoFocus disabled={busy} onClick={onCancel} className={FOCUS}>Cancel</Button>
        {preview && !preview.blocked && preview.count > 0 && <Button type="button" disabled={busy || loading} onClick={onConfirm} className={FOCUS}>{busy ? "Working…" : "Move to trash"}</Button>}
      </div>
    </dialog>
  );
}
