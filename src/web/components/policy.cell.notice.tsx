import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { Button } from "@/components/ui/button.tsx";
import { type CellWrite, savedText } from "@/lib/policy.cell.write.ts";
import { allowConfirm } from "@/lib/policy.matrix.ts";

/** "Saved · Undo" notice (8 s, polite) and the Allow confirm for Push, Secrets and Settings, for one `useCellWrite`. */
export function CellWriteFeedback({ w }: { w: Pick<CellWrite, "busy" | "saved" | "canUndo" | "confirm" | "confirmed" | "cancel" | "undo" | "close"> }) {
  const ask = w.confirm && allowConfirm(w.confirm.row, w.confirm.cap);
  return (
    <>
      {w.saved && (
        <NoticeBar tone="success" onClose={w.close}>
          <span className="inline-flex flex-wrap items-center gap-2">
            {savedText(w.saved)}
            {w.canUndo && !w.saved.undone && <Button size="xs" variant="outline" className="max-sm:min-h-11" disabled={w.busy} onClick={w.undo}>Undo</Button>}
          </span>
        </NoticeBar>
      )}
      <ConfirmDialog open={!!ask} busy={w.busy} destructive title={ask?.title ?? ""} body={ask?.body ?? ""} confirmLabel={ask?.confirm ?? "Allow"}
        onConfirm={w.confirmed} onCancel={w.cancel} />
    </>
  );
}
