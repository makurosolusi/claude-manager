import { useState } from "react";
import { Plus } from "lucide-react";
import type { BrainSectionId, BrainSections } from "../../brain/brain.types.ts";
import { BrainItemRow, ItemEditor } from "@/components/brain.item.tsx";
import { Button } from "@/components/ui/button.tsx";
import { sectionRows, type BrainEdit, type SectionRow } from "@/lib/brain.model.ts";

export interface SectionsProps {
  sections: BrainSections;
  readOnly: boolean;
  /** Saves one edit; resolves with an error message or null. */
  onEdit: (edit: BrainEdit) => Promise<string | null>;
  onPin: (section: BrainSectionId, id: string, pinned: boolean) => void;
  /** Moves an item to the global notes; absent = no move button. */
  onMove?: (id: string) => void;
}

function AddItem({ row, onEdit }: { row: SectionRow; onEdit: SectionsProps["onEdit"] }) {
  const [open, setOpen] = useState(false);
  if (row.items.length >= row.cap) return <p className="py-1 text-xs text-muted-foreground">Full ({row.cap}). Remove an item to add another.</p>;
  if (!open) {
    return (
      <Button size="sm" variant="ghost" className="w-fit max-sm:min-h-11" onClick={() => setOpen(true)}>
        <Plus aria-hidden /> Add {row.id === "goal" ? "goal" : "item"}
      </Button>
    );
  }
  return (
    <ItemEditor
      label={`New item in ${row.title}`}
      onSave={async (text) => { const err = await onEdit({ kind: "add", section: row.id, text }); if (!err) setOpen(false); return err; }}
      onCancel={() => setOpen(false)}
    />
  );
}

/** The eight sections in order. An empty section shows only its heading and (for the owner) the add button. */
export function BrainSectionsList({ sections, readOnly, onEdit, onPin, onMove }: SectionsProps) {
  return (
    <div className="flex flex-col gap-4">
      {sectionRows(sections).map((row) => (
        <section key={row.id} aria-labelledby={`brain-${row.id}`} className="rounded-lg border bg-card p-4">
          <h2 id={`brain-${row.id}`} className="flex items-baseline justify-between gap-2 text-sm font-semibold">
            {row.title}
            <span className="text-xs font-normal text-muted-foreground tabular-nums">{row.items.length}/{row.cap}</span>
          </h2>
          {row.items.length > 0 && (
            <ul className="mt-1 flex flex-col divide-y">
              {row.items.map((item) => (
                <BrainItemRow
                  key={item.id}
                  item={item}
                  readOnly={readOnly}
                  onSave={(text) => onEdit({ kind: "update", section: row.id, id: item.id, text })}
                  onRemove={() => void onEdit({ kind: "remove", section: row.id, id: item.id })}
                  onPin={(p) => onPin(row.id, item.id, p)}
                  {...(onMove ? { onMove: () => onMove(item.id) } : {})}
                />
              ))}
            </ul>
          )}
          {!readOnly && <div className="mt-1"><AddItem row={row} onEdit={onEdit} /></div>}
        </section>
      ))}
    </div>
  );
}
