import { NotebookPen } from "lucide-react";
import { type BrainListRow, type BrainSearchHit } from "../../brain/brain.types.ts";
import { Marked } from "@/components/memory.note.tsx";
import { GLOBAL_KEY, memoryHref, rowName, sectionTitle } from "@/lib/memory.model.ts";
import { words } from "../../lang/lang.ts";

interface Props {
  q: string;
  hits: readonly BrainSearchHit[] | undefined;
  error: string | null;
  rows: readonly BrainListRow[];
}

const SAY = words(
  { notes: "Notes", searching: "Searching…", none: (q: string) => `No note mentions “${q}”.`, matches: (n: number) => `${n} matching notes`, unnamed: "Unnamed project" },
  { notes: "Catatan", searching: "Mencari…", none: (q) => `Tidak ada catatan yang menyebut “${q}”.`, matches: (n) => `${n} catatan cocok`, unnamed: "Proyek tanpa nama" },
);

/** Notes across every project that hold every word of the query; each hit links to its note. */
export function MemorySearchHits({ q, hits, error, rows }: Props) {
  const names = new Map<string, string>([[GLOBAL_KEY, "Global"]]);
  for (const r of rows) {
    names.set(r.key, rowName(r));
    for (const w of r.worktrees ?? []) names.set(w.key, `${rowName(r)} · ${rowName(w)}`);
  }
  const t = SAY();
  return (
    <section aria-labelledby="memory-hits" className="flex flex-col gap-1">
      <h2 id="memory-hits" className="flex items-center gap-1.5 px-1 text-xs font-medium tracking-wide text-muted-foreground uppercase"><NotebookPen aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />{t.notes}</h2>
      {error && <p role="alert" className="px-1 text-sm text-tone-danger-fg">{error}</p>}
      {!error && !hits && <p role="status" className="px-1 text-sm text-muted-foreground">{t.searching}</p>}
      {hits && !hits.length && <p role="status" className="px-1 text-sm text-muted-foreground">{t.none(q)}</p>}
      {hits && hits.length > 0 && (
        <ul className="flex flex-col gap-0.5" aria-label={t.matches(hits.length)}>
          {hits.map((h) => (
            <li key={`${h.key}/${h.id}`}>
              <a href={memoryHref(h.key, { s: h.section, n: h.id })}
                className="flex flex-col gap-0.5 rounded-md px-2 py-2 text-sm outline-hidden hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring">
                <span className="line-clamp-2 break-words"><Marked text={h.text} q={q} /></span>
                <span className="truncate text-xs text-muted-foreground">{names.get(h.key) ?? t.unnamed}{h.section ? ` · ${sectionTitle(h.section)}` : ""}</span>
              </a>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
