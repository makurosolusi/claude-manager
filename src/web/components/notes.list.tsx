import { Pin, Search, Tag } from "lucide-react";
import { authorName } from "../../notes/notes.author.ts";
import { GLOBAL_PROJECT, type NoteAuthorKind, type NoteMeta } from "../../notes/notes.types.ts";
import { AuthorChip, editedByOther, NoteAuthorFilter, useManagerNames, type ManagerNameOf } from "@/components/notes.author.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import { cn } from "@/lib/cn.ts";
import { ago, sortNotes, stamp, tagCounts, titleOf } from "@/lib/notes.view.ts";

interface Props {
  items: readonly NoteMeta[];
  total: number;
  loading: boolean;
  error: string | null;
  selectedId: string | null;
  query: string;
  tag: string | null;
  /** The clock the "x min ago" labels count from. */
  now: number;
  onQuery: (q: string) => void;
  onTag: (tag: string | null) => void;
  onOpen: (id: string) => void;
  /** Words for an empty list (a search found nothing, the trash is empty, no note yet). */
  empty: string;
  /** The author filters (shown when `onBy` is given): the quick kind, one writer, and the writers to pick from. */
  by?: NoteAuthorKind | null;
  author?: string | null;
  authors?: readonly string[];
  onBy?: (by: NoteAuthorKind | null) => void;
  onAuthor?: (author: string | null) => void;
}

function Row({ n, selected, now, nameOf, onOpen }: { n: NoteMeta; selected: boolean; now: number; nameOf: ManagerNameOf; onOpen: (id: string) => void }) {
  return (
    <li>
      <button type="button" onClick={() => onOpen(n.id)} aria-current={selected ? "true" : undefined}
        className={cn("focus-ring flex w-full min-w-0 flex-col gap-1 rounded-lg px-3 py-2.5 text-left transition-colors hover:bg-surface-hover max-sm:min-h-touch", selected && "bg-accent text-accent-foreground")}>
        <span className="flex min-w-0 items-center gap-1.5">
          {n.pinned && <Pin aria-label="Pinned" className="size-3 shrink-0 text-muted-foreground" />}
          <span className="truncate text-ui font-medium">{titleOf(n)}</span>
        </span>
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-meta text-muted-foreground">
          <AuthorChip author={n.createdBy} nameOf={nameOf} />
          {editedByOther(n) && <span className="truncate">edited by {authorName(n.updatedBy, nameOf)}</span>}
          <time dateTime={n.updated} title={`Updated ${stamp(n.updated)}\nCreated ${stamp(n.created)}`}>{ago(n.updated, now)}</time>
          <span aria-hidden>·</span>
          <time dateTime={n.created} title={`Created ${stamp(n.created)}`}>Created {new Date(n.created).toLocaleDateString(undefined, { day: "numeric", month: "short" })}</time>
          {n.project === GLOBAL_PROJECT && <span className="rounded bg-muted px-1.5">Global</span>}
          {n.tags.slice(0, 3).map((t) => <span key={t} className="truncate">#{t}</span>)}
        </span>
      </button>
    </li>
  );
}

/** The notes of the chosen scope: search box, tag chips, pinned notes first, then by last change. */
export function NotesList({ items, total, loading, error, selectedId, query, tag, now, onQuery, onTag, onOpen, empty, by = null, author = null, authors = [], onBy, onAuthor }: Props) {
  const nameOf = useManagerNames();
  const sorted = sortNotes(items);
  const pinned = sorted.filter((n) => n.pinned);
  const rest = sorted.filter((n) => !n.pinned);
  const tags = tagCounts(items);
  return (
    <div className="flex min-h-0 flex-col gap-3">
      <div className="relative">
        <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input type="search" value={query} onChange={(e) => onQuery(e.target.value)} placeholder="Search notes" aria-label="Search notes" className="pl-9" />
      </div>
      {onBy && <NoteAuthorFilter by={by} author={author} authors={authors} onBy={onBy} onAuthor={onAuthor ?? (() => undefined)} />}
      {(tags.length > 0 || tag) && (
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Tags">
          <Tag aria-hidden className="size-3.5 text-muted-foreground" />
          {(tag && !tags.some((t) => t.tag === tag) ? [{ tag, count: 0 }, ...tags] : tags).slice(0, 12).map((t) => (
            <button key={t.tag} type="button" aria-pressed={t.tag === tag} onClick={() => onTag(t.tag === tag ? null : t.tag)}
              className={cn("focus-ring rounded-full border px-2 py-0.5 text-meta max-sm:min-h-touch", t.tag === tag ? "border-primary bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-surface-hover")}>
              #{t.tag}
            </button>
          ))}
        </div>
      )}
      {error && <p role="alert" className="text-sm text-tone-danger-fg">{error}</p>}
      {loading && items.length === 0 && <div className="flex flex-col gap-2"><Skeleton label="Loading notes" className="h-12" /><Skeleton label="Loading notes" className="h-12" /><Skeleton label="Loading notes" className="h-12" /></div>}
      {!loading && !error && items.length === 0 && <p className="px-1 py-6 text-center text-sm text-muted-foreground">{empty}</p>}
      <nav aria-label="Notes" className="flex min-h-0 flex-col gap-3 overflow-y-auto">
        {pinned.length > 0 && (
          <section aria-label="Pinned notes">
            <h2 className="px-3 pb-1 text-meta font-medium tracking-wide text-muted-foreground uppercase">Pinned</h2>
            <ul className="flex flex-col gap-0.5">{pinned.map((n) => <Row key={n.id} n={n} selected={n.id === selectedId} now={now} nameOf={nameOf} onOpen={onOpen} />)}</ul>
          </section>
        )}
        {rest.length > 0 && (
          <section aria-label="Notes">
            {pinned.length > 0 && <h2 className="px-3 pb-1 text-meta font-medium tracking-wide text-muted-foreground uppercase">Recent</h2>}
            <ul className="flex flex-col gap-0.5">{rest.map((n) => <Row key={n.id} n={n} selected={n.id === selectedId} now={now} nameOf={nameOf} onOpen={onOpen} />)}</ul>
          </section>
        )}
        {total > items.length && <p className="px-3 text-meta text-muted-foreground">Showing {items.length} of {total}. Search to narrow the list.</p>}
      </nav>
    </div>
  );
}
