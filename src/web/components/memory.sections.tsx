import { useState } from "react";
import { Archive, ChevronDown, Plus } from "lucide-react";
import { BRAIN_TITLES, type ArchivedItem, type BrainSectionId, type BrainSections } from "../../brain/brain.types.ts";
import { ItemEditor } from "@/components/brain.item.tsx";
import { Marked, NoteCard } from "@/components/memory.note.tsx";
import { PaginatedList } from "@/components/paginated.list.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { Button } from "@/components/ui/button.tsx";
import { sectionRows } from "@/lib/brain.model.ts";
import { plural } from "@/lib/format.ts";
import type { MemoryDetail } from "@/lib/memory.actions.ts";
import { ARCHIVE_STEP, AUTHOR_LABEL } from "@/lib/memory.model.ts";

/** What each section holds, under its title. */
const HINT: Record<BrainSectionId, string> = {
  goal: "What this project is for.",
  state: "Where things stand right now.",
  decisions: "Choices made, with the reason.",
  roadmap: "What comes next, in order.",
  tasks: "Open work; tick one off when it is done.",
  conventions: "How things are done here.",
  donts: "What never to do here.",
  risks: "What could go wrong.",
};

interface Props {
  sections: BrainSections;
  readOnly: boolean;
  /** Deep-linked section and note. */
  focusSection: string | null;
  focusNote: string | null;
  /** The section whose composer is open (the `n` key opens one). */
  composing: BrainSectionId | null;
  onCompose: (s: BrainSectionId | null) => void;
  d: Pick<MemoryDetail, "add" | "save" | "remove" | "done" | "pin">;
}

/** The eight sections as cards, in file order; each has its notes and an inline composer. */
export function MemorySections({ sections, readOnly, focusSection, focusNote, composing, onCompose, d }: Props) {
  return (
    <div className="flex flex-col gap-3">
      {sectionRows(sections).map((row) => {
        const full = row.items.length >= row.cap;
        return (
          <section key={row.id} id={`section-${row.id}`} aria-labelledby={`memory-${row.id}`} tabIndex={-1}
            className={`scroll-mt-20 rounded-lg border bg-card px-3 py-3 outline-hidden sm:px-4 ${focusSection === row.id ? "ring-1 ring-ring" : ""}`}>
            <header className="flex items-start gap-2 px-2">
              <div className="flex min-w-0 flex-1 flex-col">
                <h3 id={`memory-${row.id}`} className="flex items-baseline gap-2 text-sm font-semibold">
                  {row.title}
                  <span className="text-xs font-normal text-muted-foreground tabular-nums" aria-label={`${row.items.length} of ${row.cap}`}>{row.items.length}/{row.cap}</span>
                </h3>
                <p className="text-xs text-muted-foreground">{HINT[row.id]}</p>
              </div>
              {!readOnly && composing !== row.id && (
                <Button size="sm" variant="ghost" title={full ? `Full (${row.cap}): adding moves an older note to the archive` : undefined}
                  className="shrink-0 max-sm:min-h-11" onClick={() => onCompose(row.id)} aria-label={`Add to ${row.title}`}>
                  <Plus aria-hidden /> Add
                </Button>
              )}
            </header>
            {row.items.length > 0 && (
              <ul className="mt-1.5 flex flex-col">
                {row.items.map((item) => (
                  <NoteCard key={item.id} item={item} section={row.id} readOnly={readOnly} focused={focusNote === item.id}
                    act={{
                      save: (t) => d.save(row.id, item.id, t),
                      remove: () => void d.remove(row.id, item.id),
                      pin: (p) => d.pin(item.id, p),
                      ...(row.id === "tasks" ? { done: () => d.done(item.id) } : {}),
                    }} />
                ))}
              </ul>
            )}
            {composing === row.id && (
              <div className="mt-2 px-2">
                <ItemEditor label={`New note in ${row.title}`} onSave={async (t) => { const err = await d.add(row.id, t); if (!err) onCompose(null); return err; }} onCancel={() => onCompose(null)} />
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}


/** "N more in archive": notes that rolled out to make room, searched but never injected. Hidden until asked for. */
export function MemoryArchive({ items, total, more, q }: { items: readonly ArchivedItem[] | null; total?: number; more?: () => void; q?: string }) {
  const [open, setOpen] = useState(false);
  if (!items?.length) return null;
  return (
    <section aria-label="Archive" className="rounded-lg border border-dashed px-3 py-2 sm:px-4">
      <button type="button" aria-expanded={open} aria-controls="memory-archive" onClick={() => setOpen(!open)}
        className="flex min-h-11 w-full items-center gap-2 rounded-md px-2 text-left text-sm text-muted-foreground outline-hidden hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring sm:min-h-8">
        <Archive aria-hidden className="size-4" />
        <span className="flex-1">{plural(total ?? items.length, "more note")} in archive</span>
        <ChevronDown aria-hidden className={`size-4 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <ul id="memory-archive" className="mt-1 flex flex-col divide-y">
          <PaginatedList items={items} pageSize={ARCHIVE_STEP} noun="notes" inList {...(more && total !== undefined ? { more, hasMore: total > items.length, total } : {})} render={(i) => (
            <li key={i.id} className="flex min-w-0 flex-col gap-0.5 px-2 py-2 text-sm text-muted-foreground">
              <span className="break-words"><Marked text={i.text} q={q} /></span>
              <span className="text-xs">{BRAIN_TITLES[i.section]} · {AUTHOR_LABEL[i.src]}{i.at && <> · <RelativeTime iso={i.at} /></>}</span>
            </li>
          )} />
        </ul>
      )}
    </section>
  );
}
