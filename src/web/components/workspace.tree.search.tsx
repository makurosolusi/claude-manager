import { FileIcon } from "@/components/workspace.file.icon.tsx";
import { SEARCH_LIMIT, splitMatch, type SearchHit } from "@/lib/workspace.files.search.ts";
import { fmtInt } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    matches: "Matches in the project",
    searching: "Searching the project…",
    failed: (why: string) => `Could not search the whole project: ${why}`,
    none: (q: string) => `No files match "${q}".`,
    capped: (n: number) => `Showing first ${n}. Type more to narrow it down.`,
  },
  {
    matches: "Yang cocok di proyek",
    searching: "Mencari di proyek…",
    failed: (why) => `Gagal mencari di seluruh proyek: ${why}`,
    none: (q) => `Tidak ada file yang cocok dengan "${q}".`,
    capped: (n) => `Menampilkan ${fmtInt(n)} pertama. Ketik lebih banyak untuk menyaring.`,
  },
);

interface Props {
  query: string;
  /** Matches from folders the tree has not shown, best first. */
  hits: readonly SearchHit[];
  /** Whether the tree above already shows matches (so "no match" is only true when there are none anywhere). */
  shown: boolean;
  busy: boolean;
  capped: boolean;
  error: string | null;
  onPick: (hit: SearchHit) => void;
}

/** Filter results from the whole project, under the tree's own matches: the path with the matching part marked; a click reveals it in the tree. */
export function SearchResults({ query, hits, shown, busy, capped, error, onPick }: Props) {
  const q = query.trim();
  const t = SAY();
  return (
    <div role="group" aria-label={t.matches}aria-busy={busy}>
      {hits.map((h) => {
        const { before, match, after } = splitMatch(h.path, q);
        return (
          <button key={h.path} type="button" title={h.path} onClick={() => onPick(h)}
            className="flex h-7 w-full min-w-0 cursor-pointer items-center gap-1.5 px-2 text-left text-[13px] hover:bg-accent/60 focus-ring-inset max-lg:h-11">
            <FileIcon name={h.path.split("/").pop() ?? h.path} kind={h.kind} open={false} muted={false} />
            <span className="block min-w-0 flex-1 truncate">{before}{match && <mark className="rounded-sm bg-primary/20 text-foreground">{match}</mark>}{after}</span>
          </button>
        );
      })}
      {busy && <p className="px-3 py-2 text-[13px] text-muted-foreground">{t.searching}</p>}
      {error && <p role="alert" className="px-3 py-2 text-[13px] text-tone-danger-fg">{t.failed(error)}</p>}
      {!busy && !error && !shown && hits.length === 0 && <p className="px-3 py-2 text-[13px] text-muted-foreground">{t.none(q)}</p>}
      {capped && <p className="px-3 py-2 text-xs text-muted-foreground">{t.capped(SEARCH_LIMIT)}</p>}
    </div>
  );
}
