import { useState } from "react";
import { STATUSES } from "../lib/types.ts";
import { Button } from "../ui/button.tsx";
import { Input } from "../ui/input.tsx";

export type BulkRequest =
  | { action: "trash" | "restore" | "delete-forever" | "merge" }
  | { action: "status"; status: string }
  | { action: "label"; label: string; remove: boolean };

/** The actions for the selected rows. `mode` picks the list set (status, label, trash) or the trash set (restore, delete forever). */
export function BulkBar({ count, mode, onRun, onClear }: { count: number; mode: "list" | "trash"; onRun: (r: BulkRequest) => void; onClear: () => void }) {
  const [label, setLabel] = useState("");
  if (count === 0) return null;
  return (
    <div role="toolbar" aria-label="Bulk actions" className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/50 px-3 py-2">
      <span className="text-sm font-medium">{count} selected</span>
      {mode === "list" ? (
        <>
          <select className="h-8 rounded-md border border-input bg-transparent px-2 text-sm" aria-label="Set status" value="" onChange={(e) => e.target.value && onRun({ action: "status", status: e.target.value })}>
            <option value="">Set status…</option>
            {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
          <Input className="h-8 max-w-32" placeholder="Label" aria-label="Bulk label" value={label} onChange={(e) => setLabel(e.target.value)} />
          <Button size="sm" variant="outline" disabled={!label.trim()} onClick={() => onRun({ action: "label", label: label.trim(), remove: false })}>Add label</Button>
          <Button size="sm" variant="outline" disabled={!label.trim()} onClick={() => onRun({ action: "label", label: label.trim(), remove: true })}>Remove label</Button>
          <Button size="sm" variant="outline" onClick={() => onRun({ action: "status", status: "new" })}>Not spam</Button>
          <Button size="sm" variant="outline" disabled={count < 2} title="Fold the selected items into the oldest one" onClick={() => onRun({ action: "merge" })}>Merge</Button>
          <Button size="sm" variant="destructive" onClick={() => onRun({ action: "trash" })}>Move to trash</Button>
        </>
      ) : (
        <>
          <Button size="sm" variant="outline" onClick={() => onRun({ action: "restore" })}>Restore</Button>
          <Button size="sm" variant="destructive" onClick={() => onRun({ action: "delete-forever" })}>Delete forever</Button>
        </>
      )}
      <Button size="sm" variant="ghost" onClick={onClear}>Clear</Button>
    </div>
  );
}
