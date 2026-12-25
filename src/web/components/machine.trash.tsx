import type { TrashView } from "../../server/machine.types.ts";
import { TAP } from "@/components/claude.ui.tsx";
import { Panel } from "@/components/panel.tsx";
import { Button } from "@/components/ui/button.tsx";
import { fmtInt, fmtRelative } from "@/lib/format.ts";
import { daysLeft, fmtBytes, ITEM_LABEL } from "@/lib/machine.ts";
import { words } from "../../lang/lang.ts";

export const EMPTY_TEXT = "Trash is empty.";
const CONFIRM = words(
  { body: (size: string) => `Permanently delete ${size} from the trash? This can't be undone.` },
  { body: (size) => `Hapus permanen ${size} dari sampah? Ini tidak bisa dibatalkan.` },
);
export const trashConfirm = (bytes: number): string => CONFIRM().body(fmtBytes(bytes));

interface Props { view: TrashView; readOnly: boolean; busy: boolean; now: number; onRestore: (id: string) => void; onEmpty: (id: string) => void }

/** Trash batches with item, size, age and days left; Restore per batch, Empty per batch and for all. Hook-free. */
export function TrashPanel({ view, readOnly, busy, now, onRestore, onEmpty }: Props) {
  return (
    <Panel title="Trash" count={view.batches.length} action={!readOnly && view.batches.length > 0 ? <Button size="xs" variant="outline" disabled={busy} onClick={() => onEmpty("all")} className={TAP}>Empty trash</Button> : undefined}>
      {!view.batches.length ? <p className="text-sm text-muted-foreground">{EMPTY_TEXT}</p> : (
        <ul className="flex flex-col divide-y">
          {view.batches.map((b) => (
            <li key={b.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
              <span className="min-w-0 flex-1">
                <span className="block text-sm">{ITEM_LABEL[b.item] ?? b.item} · {b.restorable ? `${fmtInt(b.count)} items · ${fmtBytes(b.bytes)}` : <span className="text-tone-warning-fg">needs attention</span>}</span>
                {b.attention
                  ? <span className="block text-xs text-tone-warning-fg">{b.attention}</span>
                  : <span className="block text-xs text-muted-foreground">Moved {fmtRelative(b.createdAt, now)} · deleted in {Math.min(daysLeft(b.expiresAt, now), view.retentionDays)} days</span>}
              </span>
              {!readOnly && (
                <span className="flex gap-2">
                  {(b.restorable || b.attention) && <Button size="xs" variant="outline" disabled={busy} onClick={() => onRestore(b.id)} className={TAP}>Restore</Button>}
                  <Button size="xs" variant="outline" disabled={busy} onClick={() => onEmpty(b.id)} className={TAP}>Empty</Button>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      <p className="text-xs text-muted-foreground">Space is freed when a batch expires, or at once with Empty.</p>
    </Panel>
  );
}
