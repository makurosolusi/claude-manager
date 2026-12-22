import { useCallback, useState, type ReactNode } from "react";
import { Link2, Mic, NotebookPen, Pin, PinOff, Search, Trash2, X } from "lucide-react";
import { authorName } from "../../notes/notes.author.ts";
import { GLOBAL_PROJECT, type NoteAuthorKind, type NoteMeta } from "../../notes/notes.types.ts";
import { EmptyState, type EmptyStateProps } from "@/components/empty.state.tsx";
import { AuthorChip, editedByOther, NoteAuthorFilter, useManagerNames, type ManagerNameOf } from "@/components/notes.author.tsx";
import { PanelSection } from "@/components/panel.section.tsx";
import { ShowMore, SHOW_MORE_PANEL, useShowMore } from "@/components/show.more.tsx";
import { Toast } from "@/components/toaster.tsx";
import { IconButton } from "@/components/ui/icon.button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import { cn } from "@/lib/cn.ts";
import { SELECTED } from "@/lib/selected.style.ts";
import { couldnt } from "@/lib/error.copy.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { keysHint, KEYS_HINT_CLASS, useListKeys, type ListKeys } from "@/lib/list.keys.ts";
import { ANY_VERSION, restoreNote, saveNote, trashNote } from "@/lib/notes.client.ts";
import { ago, groupNotes, previewOf, sortNotes, tagCounts, timesTitle, titleOf } from "@/lib/notes.view.ts";
import { fmtRecTime } from "@/lib/rec.cut.ts";
import { whyFailed } from "@/lib/workspace.files.ts";

/** The hover / focus quick actions of a row. */
export interface NoteQuickActions {
  onPin: (n: NoteMeta) => void;
  onCopy: (n: NoteMeta) => void;
  onTrash: (n: NoteMeta) => void;
}

interface Props {
  items: readonly NoteMeta[];
  total: number;
  loading: boolean;
  error: string | null;
  selectedId: string | null;
  query: string;
  tag: string | null;
  /** The clock the "x min ago" labels and the Today / This week sections count from. */
  now: number;
  onQuery: (q: string) => void;
  onTag: (tag: string | null) => void;
  onOpen: (id: string) => void;
  /** An empty list: its words (a search found nothing, the trash is empty, no note yet), or a full empty state with an action. */
  empty: string | Omit<EmptyStateProps, "size">;
  /** The author filters (shown when `onBy` is given): the quick kind, one writer, and the writers to pick from. */
  by?: NoteAuthorKind | null;
  author?: string | null;
  authors?: readonly string[];
  onBy?: (by: NoteAuthorKind | null) => void;
  onAuthor?: (author: string | null) => void;
  /** Pin, Copy link and Trash on each row (on hover or focus; always on touch screens). */
  actions?: NoteQuickActions;
  /** A control at the end of the search row (the panel's New note). */
  toolbar?: ReactNode;
}

const SHOW_ACTIONS = "sm:pointer-events-none sm:opacity-0 sm:group-hover:pointer-events-auto sm:group-hover:opacity-100 sm:group-focus-within:pointer-events-auto sm:group-focus-within:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100";

function RowActions({ n, title, actions }: { n: NoteMeta; title: string; actions: NoteQuickActions }) {
  return (
    <div role="group" aria-label={`Actions for ${title}`}
      className={cn("flex flex-none justify-end gap-1 max-sm:px-2 max-sm:pb-1 sm:absolute sm:top-1.5 sm:right-1.5 sm:rounded-md sm:bg-popover sm:p-0.5 sm:shadow-sm sm:ring-1 sm:ring-border motion-safe:transition-opacity motion-safe:duration-(--motion-press)", SHOW_ACTIONS)}>
      <IconButton label={n.pinned ? "Unpin" : "Pin"} side="top" onClick={() => actions.onPin(n)}>{n.pinned ? <PinOff aria-hidden className="size-4" /> : <Pin aria-hidden className="size-4" />}</IconButton>
      <IconButton label="Copy link" side="top" onClick={() => actions.onCopy(n)}><Link2 aria-hidden className="size-4" /></IconButton>
      <IconButton label="Move to trash" side="top" onClick={() => actions.onTrash(n)}><Trash2 aria-hidden className="size-4" /></IconButton>
    </div>
  );
}

function Row({ n, selected, now, nameOf, onOpen, actions, rowProps }: { rowProps: ListKeys["rowProps"]; n: NoteMeta; selected: boolean; now: number; nameOf: ManagerNameOf; onOpen: (id: string) => void; actions?: NoteQuickActions }) {
  const title = titleOf(n);
  const preview = previewOf(n);
  return (
    <li {...rowProps(n.id)} className="focus-ring group relative flex min-w-0 max-sm:flex-col">
      <button type="button" onClick={() => onOpen(n.id)} aria-current={selected ? "true" : undefined}
        className={cn("focus-ring flex w-full min-w-0 flex-1 flex-col gap-0.5 rounded-lg px-3 py-2 text-left transition-colors hover:bg-surface-hover max-sm:min-h-touch", selected && "bg-accent text-accent-foreground")}>
        <span className="flex min-w-0 items-center gap-1.5">
          {n.pinned && <Pin role="img" aria-label="Pinned" className="size-3 shrink-0 fill-current text-muted-foreground" />}
          <span className="truncate text-ui font-medium" title={title}>{title}</span>
        </span>
        {preview && <span className="line-clamp-2 text-meta break-words text-muted-foreground">{preview}</span>}
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-meta text-muted-foreground">
          <AuthorChip author={n.createdBy} nameOf={nameOf} />
          {editedByOther(n) && <span className="truncate">edited by {authorName(n.updatedBy, nameOf)}</span>}
          <time dateTime={n.updated} title={timesTitle(n)}>{ago(n.updated, now)}</time>
          {n.recording && <span className="inline-flex items-center gap-1 tabular-nums"><Mic role="img" aria-label="Recording" className="size-3 shrink-0" />{fmtRecTime(n.recording.seconds * 1000)}</span>}
          {n.project === GLOBAL_PROJECT &&<span className="rounded bg-muted px-1.5">Global</span>}
          {n.tags.slice(0, 3).map((t) => <span key={t} className="truncate">#{t}</span>)}
        </span>
      </button>
      {actions && <RowActions n={n} title={title} actions={actions} />}
    </li>
  );
}

/** The tags as toggle filters: "Filter:", then a chip per tag; the active chip is filled and carries an ×. */
function TagFilter({ tags, tag, onTag }: { tags: { tag: string; count: number }[]; tag: string | null; onTag: (tag: string | null) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter by tag">
      <span className="text-meta text-muted-foreground">Filter:</span>
      {(tag && !tags.some((t) => t.tag === tag) ? [{ tag, count: 0 }, ...tags] : tags).slice(0, 12).map((t) => {
        const on = t.tag === tag;
        return (
          <button key={t.tag} type="button" aria-pressed={on} onClick={() => onTag(on ? null : t.tag)} title={on ? `Clear the #${t.tag} filter` : `Show only #${t.tag}`}
            className={cn("focus-ring inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-meta max-sm:min-h-touch", on ? SELECTED : "text-muted-foreground hover:bg-surface-hover")}>
            #{t.tag}{on && <X aria-hidden className="size-3" />}
          </button>
        );
      })}
    </div>
  );
}

/** The notes of the chosen scope: search box, tag filters, then Pinned, Today, This week and Earlier, capped with Show more. */
export function NotesList({ items, total, loading, error, selectedId, query, tag, now, onQuery, onTag, onOpen, empty, by = null, author = null, authors = [], onBy, onAuthor, actions, toolbar }: Props) {
  const nameOf = useManagerNames();
  const { visible, left, more } = useShowMore(sortNotes(items), { initial: SHOW_MORE_PANEL });
  const tags = tagCounts(items);
  const { listProps, rowProps } = useListKeys({
    enter: onOpen,
    keys: { p: (id) => { const n = visible.find((x) => x.id === id); if (n && actions) actions.onPin(n); } },
  });
  return (
    <div className="flex min-h-0 flex-col gap-3">
      <div className="flex min-w-0 items-center gap-2">
        <div className="relative min-w-0 flex-1">
          <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input type="search" value={query} onChange={(e) => onQuery(e.target.value)} placeholder="Search notes" aria-label="Search notes" className="pl-9" />
        </div>
        {toolbar}
      </div>
      {onBy && <NoteAuthorFilter by={by} author={author} authors={authors} onBy={onBy} onAuthor={onAuthor ?? (() => undefined)} />}
      {(tags.length > 0 || tag) && <TagFilter tags={tags} tag={tag} onTag={onTag} />}
      {error && <p role="alert" className="text-sm text-tone-danger-fg">{error}</p>}
      {loading && items.length === 0 && <div className="flex flex-col gap-2"><Skeleton label="Loading notes" className="h-10" /><Skeleton label="Loading notes" className="h-10" /><Skeleton label="Loading notes" className="h-10" /></div>}
      {!loading && !error && items.length === 0 && <EmptyState size="compact" icon={NotebookPen} {...(typeof empty === "string" ? { title: empty } : empty)} />}
      <nav aria-label="Notes" {...listProps} className="flex min-h-0 flex-col gap-4 overflow-y-auto">
        {groupNotes(visible, now).map((g) => (
          <PanelSection key={g.group} title={g.group}>
            <ul className="flex flex-col gap-0.5">{g.items.map((n) => <Row key={n.id} n={n} selected={n.id === selectedId} now={now} nameOf={nameOf} onOpen={onOpen} actions={actions} rowProps={rowProps} />)}</ul>
          </PanelSection>
        ))}
        <ShowMore left={left} onMore={more} />
        {visible.length > 0 && <p className={KEYS_HINT_CLASS}>{actions ? keysHint(["Enter", "open"], ["P", "pin"]) : keysHint(["Enter", "open"])}</p>}
        {left === 0 && total > items.length && <p className="px-3 text-meta text-muted-foreground">Showing {items.length} of {total}. Search to narrow the list.</p>}
      </nav>
    </div>
  );
}

type QuickNotice = { tone: "success" | "danger"; text: string; undo?: string };

/** Pin, Copy link and Trash (with Undo) for a list, and the toast that reports them; `onChanged` reads the list again. */
export function useNoteQuickActions(onChanged: () => void): { actions: NoteQuickActions; toast: ReactNode } {
  const [notice, setNotice] = useState<QuickNotice | null>(null);
  const close = useCallback(() => setNotice(null), []);
  const fail = (what: string, e: unknown) => setNotice({ tone: "danger", text: couldnt(what, whyFailed(e)) });
  const actions: NoteQuickActions = {
    onPin: (n) => void saveNote(n.id, { pinned: !n.pinned }, ANY_VERSION).then(onChanged, (e: unknown) => fail(n.pinned ? "unpin the note" : "pin the note", e)),
    onCopy: (n) => void Promise.resolve()
      .then(() => navigator.clipboard.writeText(`${location.origin}${location.pathname}${hashHref("/notes", { id: n.id })}`))
      .then(() => setNotice({ tone: "success", text: "Link copied." }), (e: unknown) => fail("copy the link", e)),
    onTrash: (n) => void trashNote(n.id).then(
      () => { onChanged(); setNotice({ tone: "success", text: `Moved "${titleOf(n)}" to the trash.`, undo: n.id }); },
      (e: unknown) => fail("move the note to the trash", e)),
  };
  const undo = notice?.undo;
  const toast = notice && (
    <Toast tone={notice.tone} onClose={close} wide
      action={undo ? { label: "Undo", onClick: () => void restoreNote(undo).then(onChanged, (e: unknown) => fail("restore the note", e)) } : undefined}>
      {notice.text}
    </Toast>
  );
  return { actions, toast };
}
