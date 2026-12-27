import { useState } from "react";
import { Archive, ChevronDown, NotebookPen, Plus } from "lucide-react";
import { type ArchivedItem, type BrainSectionId, type BrainSections } from "../../brain/brain.types.ts";
import { ItemEditor } from "@/components/brain.item.tsx";
import { EmptySections } from "@/components/empty.sections.tsx";
import { Marked, NoteCard } from "@/components/memory.note.tsx";
import { PaginatedList } from "@/components/paginated.list.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { Button } from "@/components/ui/button.tsx";
import { sectionRows } from "@/lib/brain.model.ts";
import { fmtInt, plural } from "@/lib/format.ts";
import type { MemoryDetail } from "@/lib/memory.actions.ts";
import { ARCHIVE_STEP, authorLabel, sectionTitle } from "@/lib/memory.model.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    /** What each section holds, under its title. */
    hint: {
      goal: "What this project is for.", state: "Where things stand right now.", decisions: "Choices made, with the reason.", roadmap: "What comes next, in order.",
      tasks: "Open work; tick one off when it is done.", conventions: "How things are done here.", donts: "What never to do here.", risks: "What could go wrong.",
    },
    of: (n: number, cap: number) => `${n} of ${cap}`, full: (cap: number) => `Full (${cap}): adding moves an older note to the archive`, addTo: (s: string) => `Add to ${s}`, add: "Add",
    newNote: (s: string) => `New note in ${s}`, archive: "Archive", inArchive: (n: number) => `${plural(n, "more note")} in archive`, notes: "notes",
  },
  {
    hint: {
      goal: "Untuk apa proyek ini.", state: "Keadaan sekarang.", decisions: "Pilihan yang sudah dibuat, beserta alasannya.", roadmap: "Yang dikerjakan berikutnya, berurutan.",
      tasks: "Pekerjaan terbuka; centang kalau sudah selesai.", conventions: "Cara kerja di sini.", donts: "Yang tidak boleh dilakukan di sini.", risks: "Yang bisa salah.",
    },
    of: (n, cap) => `${n} dari ${cap}`, full: (cap) => `Penuh (${cap}): menambah akan memindahkan catatan lama ke arsip`, addTo: (s) => `Tambah ke ${s}`, add: "Tambah",
    newNote: (s) => `Catatan baru di ${s}`, archive: "Arsip", inArchive: (n) => `${fmtInt(n)} catatan lagi di arsip`, notes: "catatan",
  },
);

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

/** The sections with notes (or being written in, or linked to) as cards in file order, then the empty ones as one line. */
export function MemorySections({ sections, readOnly, focusSection, focusNote, composing, onCompose, d }: Props) {
  /** The word to give focus back to after Cancel. */
  const [cancelled, setCancelled] = useState<BrainSectionId | null>(null);
  const rows = sectionRows(sections);
  const shown = (r: (typeof rows)[number]) => r.items.length > 0 || r.id === composing || r.id === focusSection;
  const filled = rows.filter((r) => r.items.length);
  return (
    <div className="flex flex-col gap-3">
      {[...filled, ...rows.filter((r) => !r.items.length && shown(r))].map((row) => {
        const full = row.items.length >= row.cap;
        const t = SAY();
        const title = sectionTitle(row.id);
        return (
          <section key={row.id} id={`section-${row.id}`} aria-labelledby={`memory-${row.id}`} tabIndex={-1}
            className={`scroll-mt-20 rounded-lg border bg-card px-3 py-3 outline-hidden sm:px-4 ${focusSection === row.id ? "ring-1 ring-ring" : ""}`}>
            <header className="flex items-start gap-2 px-2">
              <div className="flex min-w-0 flex-1 flex-col">
                <h3 id={`memory-${row.id}`} className="flex items-baseline gap-2 text-sm font-semibold">
                  <NotebookPen aria-hidden className="size-4 shrink-0 self-center text-muted-foreground" />
                  {title}
                  <span className="text-xs font-normal text-muted-foreground tabular-nums" aria-label={t.of(row.items.length, row.cap)}>{row.items.length}/{row.cap}</span>
                </h3>
                <p className="text-xs text-muted-foreground">{t.hint[row.id]}</p>
              </div>
              {!readOnly && composing !== row.id && (
                <Button size="sm" variant="ghost" title={full ? t.full(row.cap) : undefined}
                  className="shrink-0 max-sm:min-h-11" onClick={() => onCompose(row.id)} aria-label={t.addTo(title)}>
                  <Plus aria-hidden /> {t.add}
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
                <ItemEditor label={t.newNote(title)} onSave={async (t) => { const err = await d.add(row.id, t); if (!err) onCompose(null); return err; }} onCancel={() => { onCompose(null); setCancelled(row.id); }} />
              </div>
            )}
          </section>
        );
      })}
      <EmptySections items={rows.filter((r) => !shown(r)).map((r) => ({ id: r.id, title: sectionTitle(r.id), hint: SAY().hint[r.id] }))} readOnly={readOnly} focus={cancelled} onAdd={onCompose} />
    </div>
  );
}


/** "N more in archive": notes that rolled out to make room, searched but never injected. Hidden until asked for. */
export function MemoryArchive({ items, total, more, q }: { items: readonly ArchivedItem[] | null; total?: number; more?: () => void; q?: string }) {
  const [open, setOpen] = useState(false);
  if (!items?.length) return null;
  const t = SAY();
  return (
    <section aria-label={t.archive} className="rounded-lg bg-card px-3 py-2 sm:px-4">
      <button type="button" aria-expanded={open} aria-controls="memory-archive" onClick={() => setOpen(!open)}
        className="flex min-h-11 w-full items-center gap-2 rounded-md px-2 text-left text-sm text-muted-foreground outline-hidden hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring sm:min-h-8">
        <Archive aria-hidden className="size-4" />
        <span className="flex-1">{t.inArchive(total ?? items.length)}</span>
        <ChevronDown aria-hidden className={`size-4 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <ul id="memory-archive" className="mt-1 flex flex-col gap-1">
          <PaginatedList items={items} pageSize={ARCHIVE_STEP} noun={t.notes} inList {...(more && total !== undefined ? { more, hasMore: total > items.length, total } : {})} render={(i) => (
            <li key={i.id} className="flex min-w-0 flex-col gap-0.5 px-2 py-2 text-sm text-muted-foreground">
              <span className="break-words"><Marked text={i.text} q={q} /></span>
              <span className="text-xs">{sectionTitle(i.section)} · {authorLabel(i.src)}{i.at && <> · <RelativeTime iso={i.at} clock /></>}</span>
            </li>
          )} />
        </ul>
      )}
    </section>
  );
}
