import type { TrashView } from "../../server/machine.types.ts";
import { TAP } from "@/components/claude.ui.tsx";
import { Panel } from "@/components/panel.tsx";
import { Button } from "@/components/ui/button.tsx";
import { fmtInt, fmtRelative } from "@/lib/format.ts";
import { daysLeft, fmtBytes } from "@/lib/machine.ts";
import { MACHINE_SAY } from "@/lib/machine.words.ts";

export const trashConfirm = (bytes: number): string => MACHINE_SAY().trashConfirm(fmtBytes(bytes));

interface Props { view: TrashView; readOnly: boolean; busy: boolean; now: number; onRestore: (id: string) => void; onEmpty: (id: string) => void }

/** Trash batches with item, size, age and days left; Restore per batch, Empty per batch and for all. Hook-free. */
export function TrashPanel({ view, readOnly, busy, now, onRestore, onEmpty }: Props) {
  const t = MACHINE_SAY();
  return (
    <Panel title={t.trash} count={view.batches.length} action={!readOnly && view.batches.length > 0 ? <Button size="xs" variant="outline" disabled={busy} onClick={() => onEmpty("all")} className={TAP}>{t.emptyTrash}</Button> : undefined}>
      {!view.batches.length ? <p className="text-sm text-muted-foreground">{t.trashIsEmpty}</p> : (
        <ul className="flex flex-col divide-y">
          {view.batches.map((b) => (
            <li key={b.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
              <span className="min-w-0 flex-1">
                <span className="block text-sm">{t.itemLabel[b.item] ?? b.item} · {b.restorable ? t.batchSize(fmtInt(b.count), fmtBytes(b.bytes)) : <span className="text-tone-warning-fg">{t.attention}</span>}</span>
                {b.attention
                  ? <span className="block text-xs text-tone-warning-fg">{b.attention}</span>
                  : <span className="block text-xs text-muted-foreground">{t.moved(fmtRelative(b.createdAt, now), Math.min(daysLeft(b.expiresAt, now), view.retentionDays))}</span>}
              </span>
              {!readOnly && (
                <span className="flex gap-2">
                  {(b.restorable || b.attention) && <Button size="xs" variant="outline" disabled={busy} onClick={() => onRestore(b.id)} className={TAP}>{t.restore}</Button>}
                  <Button size="xs" variant="outline" disabled={busy} onClick={() => onEmpty(b.id)} className={TAP}>{t.empty}</Button>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      <p className="text-xs text-muted-foreground">{t.freedWhen}</p>
    </Panel>
  );
}
