import { useEffect, useId, useRef } from "react";
import type { CleanupId, CleanupPreview } from "../../server/machine.types.ts";
import { Button } from "@/components/ui/button.tsx";
import { Select } from "@/components/ui/select.tsx";
import { fmtInt, fmtTime } from "@/lib/format.ts";
import { fmtBytes, OLDER_THAN } from "@/lib/machine.ts";
import { olderLabel } from "@/lib/machine.text.ts";
import { MACHINE_SAY } from "@/lib/machine.words.ts";

const FOCUS = "focus-ring";
const MS_PER_DAY = 86_400_000;

/** The "Claude Code would keep these until <date>" line, or null when the choice is not below R. */
export function keepNote(p: CleanupPreview, now: number): string | null {
  if (p.retentionDays === null || p.olderThanDays >= p.retentionDays) return null;
  return MACHINE_SAY().keepUntil(fmtTime(new Date(now + (p.retentionDays - p.olderThanDays) * MS_PER_DAY).toISOString(), now));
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
  const t = MACHINE_SAY();
  return (
    <dialog ref={ref} aria-labelledby={`${id}-t`} onCancel={(e) => { e.preventDefault(); if (!busy) onCancel(); }} className={`m-auto w-[min(32rem,calc(100vw-2rem))] rounded-lg border border-border bg-card p-5 text-card-foreground shadow-lg backdrop:bg-black/50 ${FOCUS}`}>
      <h2 id={`${id}-t`} className="text-base font-semibold">{t.cleanUp}</h2>
      {item && <p className="mt-2 text-sm text-muted-foreground">{t.itemText[item]}</p>}
      <label className="mt-3 flex flex-wrap items-center gap-2 text-sm">
        {t.olderThan}
        <Select label={t.olderThan} value={older} onChange={(e) => onOlder(e.target.value)} disabled={busy}>
          {OLDER_THAN.map((o) => <option key={o} value={o}>{olderLabel(o)}</option>)}
        </Select>
      </label>
      <div className="mt-3 flex flex-col gap-2 text-sm" aria-live="polite">
        {loading && <p role="status" className="text-muted-foreground">{t.checking}</p>}
        {!loading && preview?.blocked && <p role="alert" className="text-tone-danger-fg">{preview.blocked}</p>}
        {!loading && preview && !preview.blocked && (
          <>
            {preview.count > 0
              ? <p><strong className="tabular-nums">{fmtInt(preview.count)}</strong> {t.items} · <strong className="tabular-nums">{fmtBytes(preview.bytes)}</strong>. {t.trashNote}</p>
              : <p>{t.nothingToClean}</p>}
            {preview.partialReason && <p className="text-tone-warning-fg">{t.partialPreview(preview.partialReason)}</p>}
            {preview.protectedSkipped > 0 && <p className="text-muted-foreground">{t.kept(fmtInt(preview.protectedSkipped))}</p>}
            {note && preview.count > 0 && <p className="text-muted-foreground">{note}</p>}
            {preview.sample.length > 0 && <ul className="max-h-40 overflow-auto rounded-md bg-muted/40 p-2 font-mono text-xs break-all">{preview.sample.map((s) => <li key={s}>{s}</li>)}</ul>}
          </>
        )}
      </div>
      <div className="mt-5 flex justify-end gap-2">
        <Button type="button" variant="outline" autoFocus disabled={busy} onClick={onCancel} className={FOCUS}>{t.cancel}</Button>
        {preview && !preview.blocked && preview.count > 0 && <Button type="button" busy={busy && "tool"} disabled={busy || loading} onClick={onConfirm} className={FOCUS}>{busy ? t.working : t.moveToTrash}</Button>}
      </div>
    </dialog>
  );
}
