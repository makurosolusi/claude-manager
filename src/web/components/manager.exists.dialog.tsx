import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { Button } from "@/components/ui/button.tsx";
import { existsMessage, type ExistingManager } from "../../managers/manager.live.ts";
import { words } from "../../lang/lang.ts";

// The one question asked before a second manager starts in a project: open the live one, or start another anyway.
// A page asks it in this small dialog; a form that is already a dialog asks it inline (never a dialog on a dialog).

const SAY = words(
  { title: "A manager is already here", body: existsMessage, open: (label: string) => `Open ${label}`, another: "Start another manager anyway" },
  { title: "Sudah ada manager di sini", body: (label) => `${label} sudah berjalan di proyek ini.`, open: (label) => `Buka ${label}`, another: "Tetap mulai manager lain" },
);
export const anotherLabel = (): string => SAY().another;
/** The live manager's own chat page. */
export const managerHref = (id: string) => `#/managers/${encodeURIComponent(id)}`;

interface Props { existing: ExistingManager | null; busy?: boolean; onOpen: () => void; onAnother: () => void; onCancel: () => void }

/** "<name> is already running in this project." with Open (primary), Start another (secondary) and Cancel; Esc cancels. */
export function ManagerExistsDialog({ existing, busy, onOpen, onAnother, onCancel }: Props) {
  if (!existing) return null;
  const t = SAY();
  return (
    <ConfirmDialog open title={t.title} body={t.body(existing.label)} confirmLabel={t.open(existing.label)} busy={busy} secondary={{ label: t.another, onClick: onAnother }} onConfirm={onOpen} onCancel={onCancel} />
  );
}

/** The same question inside a form that is itself a dialog. */
export function ManagerExistsInline({ existing, busy, onOpen, onAnother }: Omit<Props, "existing" | "onCancel"> & { existing: ExistingManager }) {
  const t = SAY();
  return (
    <div role="alert" className="flex flex-col items-start gap-2 rounded-md border border-border bg-muted/40 p-3 text-sm">
      <p>{t.body(existing.label)}</p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" disabled={busy} onClick={onOpen} className="min-h-11 sm:min-h-0">{t.open(existing.label)}</Button>
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={onAnother} className="min-h-11 sm:min-h-0">{t.another}</Button>
      </div>
    </div>
  );
}
