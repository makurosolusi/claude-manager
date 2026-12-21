import { FileIcon } from "@/components/workspace.file.icon.tsx";
import { SEARCH_LIMIT, splitMatch, type SearchHit } from "@/lib/workspace.files.search.ts";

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
  return (
    <div role="group" aria-label="Matches in the project" aria-busy={busy}>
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
      {busy && <p className="px-3 py-2 text-[13px] text-muted-foreground">Searching the project…</p>}
      {error && <p role="alert" className="px-3 py-2 text-[13px] text-tone-danger-fg">Could not search the whole project: {error}</p>}
      {!busy && !error && !shown && hits.length === 0 && <p className="px-3 py-2 text-[13px] text-muted-foreground">No files match "{q}".</p>}
      {capped && <p className="px-3 py-2 text-xs text-muted-foreground">Showing first {SEARCH_LIMIT}. Type more to narrow it down.</p>}
    </div>
  );
}
