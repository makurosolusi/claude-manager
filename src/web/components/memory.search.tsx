import { BRAIN_TITLES, type BrainListRow, type BrainSearchHit } from "../../brain/brain.types.ts";
import { Marked } from "@/components/memory.note.tsx";
import { GLOBAL_KEY, memoryHref, rowName } from "@/lib/memory.model.ts";

interface Props {
  q: string;
  hits: readonly BrainSearchHit[] | undefined;
  error: string | null;
  rows: readonly BrainListRow[];
}

/** Notes across every project that hold every word of the query; each hit links to its note. */
export function MemorySearchHits({ q, hits, error, rows }: Props) {
  const names = new Map<string, string>([[GLOBAL_KEY, "Global"]]);
  for (const r of rows) {
    names.set(r.key, rowName(r));
    for (const w of r.worktrees ?? []) names.set(w.key, `${rowName(r)} · ${rowName(w)}`);
  }
  return (
    <section aria-labelledby="memory-hits" className="flex flex-col gap-1">
      <h2 id="memory-hits" className="px-1 text-xs font-medium tracking-wide text-muted-foreground uppercase">Notes</h2>
      {error && <p role="alert" className="px-1 text-sm text-tone-danger-fg">{error}</p>}
      {!error && !hits && <p role="status" className="px-1 text-sm text-muted-foreground">Searching…</p>}
      {hits && !hits.length && <p role="status" className="px-1 text-sm text-muted-foreground">No note mentions “{q}”.</p>}
      {hits && hits.length > 0 && (
        <ul className="flex flex-col gap-0.5" aria-label={`${hits.length} matching notes`}>
          {hits.map((h) => (
            <li key={`${h.key}/${h.id}`}>
              <a href={memoryHref(h.key, { s: h.section, n: h.id })}
                className="flex flex-col gap-0.5 rounded-md px-2 py-2 text-sm outline-hidden hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring">
                <span className="line-clamp-2 break-words"><Marked text={h.text} q={q} /></span>
                <span className="truncate text-xs text-muted-foreground">{names.get(h.key) ?? "Unnamed project"}{h.section ? ` · ${BRAIN_TITLES[h.section]}` : ""}</span>
              </a>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
