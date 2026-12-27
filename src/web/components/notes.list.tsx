import { useCallback, useMemo, useState, type KeyboardEvent, type ReactNode } from "react";
import { AudioLines, Ellipsis, FolderGit2, Link2, NotebookPen, Pin, PinOff, Trash2 } from "lucide-react";
import { authorKind } from "../../notes/notes.author.ts";
import { GLOBAL_PROJECT, type NoteFacets, type NoteMeta } from "../../notes/notes.types.ts";
import { EmptyState } from "@/components/empty.state.tsx";
import { HostDownNotice } from "@/components/host.down.notice.tsx";
import { AuthorChip, editedByOther, personIn, useManagerNames, type ManagerNameOf } from "@/components/notes.author.tsx";
import { emptyNotes, NoteFilterBar, NoteKindIcon } from "@/components/notes.filter.tsx";
import { NoteGroupSection, type ListSurface } from "@/components/notes.group.tsx";
import { MenuRows } from "@/components/people.menu.tsx";
import { RecMark } from "@/components/recording.mark.tsx";
import { ShowMore, SHOW_MORE_PANEL } from "@/components/show.more.tsx";
import { Toast } from "@/components/toaster.tsx";
import { IconButton } from "@/components/ui/icon.button.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import { cn } from "@/lib/cn.ts";
import { SELECTED_FILL } from "@/lib/selected.style.ts";
import { COULDNT } from "@/lib/error.copy.ts";
import { fmtInt, fmtTime } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { keysHint, KEYS_HINT_CLASS, useListKeys, type ListKeys } from "@/lib/list.keys.ts";
import { ANY_VERSION, restoreNote, saveNote, trashNote } from "@/lib/notes.client.ts";
import { useNoteGrouping } from "@/lib/notes.list.use.ts";
import { cutGroups, groupNotes, heardParts, kindOf, lineOf, NO_FILTER, previewOf, projectNamer, recordingWords, rowTime, tagCounts, timesTitle, titleOf, type NoteFilter } from "@/lib/notes.view.ts";
import type { WorkspaceRoot } from "@/lib/workspace.client.ts";
import { whyFailed } from "@/lib/workspace.files.ts";

/** The quick actions of a row. */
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
  /** `error` is that the host is stopped; `reload` reads again once it was started. */
  hostDown?: boolean;
  reload?: () => void;
  /** Counts for the filters; the filters also work without them. */
  facets?: NoteFacets;
  /** The writers to pick from. */
  authors?: readonly string[];
  /** The project folders the page knows: the names of projects. */
  roots?: readonly WorkspaceRoot[];
  filter: NoteFilter;
  onFilter: (patch: Partial<NoteFilter>) => void;
  selectedId: string | null;
  /** The clock the times and the Today / Yesterday groups count from. */
  now: number;
  /** `at`: the spoken line the search found (`lineOf`), when the row shows one. */
  onOpen: (id: string, at?: string) => void;
  /** Pin, Copy link and Trash on each row: on hover or focus, behind one button on touch screens. */
  actions?: NoteQuickActions;
  surface?: ListSurface;
}

const SAY = words(
  {
    pin: "Pin", unpin: "Unpin", copyLink: "Copy link", toTrash: "Move to trash", actionsFor: (title: string) => `Actions for ${title}`, more: "More", said: "Said: ", pinned: "Pinned",
    editedBy: (who: string) => `Edited by ${who}`, count: (n: number) => `${n} ${n === 1 ? "note" : "notes"}`, loading: "Loading notes", list: "Notes",
    showing: (n: number, total: number) => `Showing ${n} of ${total}. Search to narrow the list.`, keyOpen: "open", keyPin: "pin", keySearch: "search",
    moved: (title: string) => `Moved "${title}" to the trash.`, unpinWhat: "unpin the note", pinWhat: "pin the note", copied: "Link copied.", copyWhat: "copy the link",
    trashWhat: "move the note to the trash", undo: "Undo", restoreWhat: "restore the note",
  },
  {
    pin: "Sematkan", unpin: "Lepas sematan", copyLink: "Salin link", toTrash: "Pindahkan ke sampah", actionsFor: (title) => `Tindakan untuk ${title}`, more: "Lainnya", said: "Diucapkan: ", pinned: "Disematkan",
    editedBy: (who) => `Diubah oleh ${who}`, count: (n) => `${fmtInt(n)} catatan`, loading: "Memuat catatan", list: "Notes",
    showing: (n, total) => `Menampilkan ${fmtInt(n)} dari ${fmtInt(total)}. Cari untuk mempersempit list.`, keyOpen: "buka", keyPin: "sematkan", keySearch: "cari",
    moved: (title) => `"${title}" dipindahkan ke sampah.`, unpinWhat: "melepas sematan catatan", pinWhat: "menyematkan catatan", copied: "Link disalin.", copyWhat: "menyalin link",
    trashWhat: "memindahkan catatan ke sampah", undo: "Batalkan", restoreWhat: "memulihkan catatan",
  },
);

/** Rows of the page before Show more: enough that its groups are in sight, not only the first two. */
const PAGE_ROWS = 60;
const TAGS_SHOWN = 3;
const SKELETON_ROWS = 4;
const SHOW_ACTIONS = "pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100";

function RowActions({ n, title, actions }: { n: NoteMeta; title: string; actions: NoteQuickActions }) {
  const t = SAY();
  const list = [
    { label: n.pinned ? t.unpin : t.pin, icon: n.pinned ? PinOff : Pin, onClick: () => actions.onPin(n) },
    { label: t.copyLink, icon: Link2, onClick: () => actions.onCopy(n) },
    { label: t.toTrash, icon: Trash2, onClick: () => actions.onTrash(n), danger: true },
  ];
  // Esc closes only the menu, not the floating panel under it.
  const onKeyDown = (e: KeyboardEvent) => { if (e.key === "Escape") e.stopPropagation(); };
  return (
    <>
      <div role="group" aria-label={t.actionsFor(title)}
        className={cn("absolute top-1 right-1 flex gap-0.5 rounded-md bg-popover p-0.5 shadow-sm ring-1 ring-border motion-safe:transition-opacity motion-safe:duration-(--motion-press) max-sm:hidden [@media(hover:none)]:hidden", SHOW_ACTIONS)}>
        {list.map(({ label, icon: Icon, onClick }) => <IconButton key={label} label={label} side="top" onClick={onClick} className="size-7"><Icon aria-hidden className="size-4" /></IconButton>)}
      </div>
      <div className="hidden flex-none max-sm:block [@media(hover:none)]:block">
        <Popover label={t.actionsFor(title)} align="end" trigger={(p) => <IconButton label={t.more} className="size-touch" {...p}><Ellipsis aria-hidden className="size-4" /></IconButton>}>
          <div onKeyDown={onKeyDown}><MenuRows label={t.actionsFor(title)} items={list} /></div>
        </Popover>
      </div>
    </>
  );
}

/** The piece of speech the search found, in place of the start of the text. */
function Said({ text, q }: { text: string; q: string }) {
  return (
    <span className="flex min-w-0 gap-1 text-meta text-muted-foreground">
      <AudioLines aria-hidden className="mt-0.5 size-3 shrink-0" />
      <span className="line-clamp-2 min-w-0 break-words">
        <span className="sr-only">{SAY().said}</span>
        {heardParts(text, q).map((p, i) => (p.hit ? <mark key={i} className="rounded-[2px] bg-tone-warning-bg text-foreground">{p.text}</mark> : p.text))}
      </span>
    </span>
  );
}

interface RowProps { n: NoteMeta; q: string; selected: boolean; time: string; nameOf: ManagerNameOf; project: string | null; onOpen: (id: string, at?: string) => void; actions?: NoteQuickActions; rowProps: ListKeys["rowProps"] }

/** One note: what kind it is, its title and when it changed; the start of its text; then the length, who wrote it (when not the owner), the project and the tags. */
function Row({ n, q, selected, time, nameOf, project, onOpen, actions, rowProps }: RowProps) {
  const title = titleOf(n);
  const preview = previewOf(n);
  // Rows of the last search stay until the next answer: without a search, none of them shows a hit.
  const heard = q.trim() ? n.heard : undefined;
  const writer = authorKind(n.createdBy) === "me" ? undefined : n.createdBy;
  const live = n.recording?.state === "recording";
  const details = !!(n.recording || writer || project || n.tags.length);
  return (
    <li {...rowProps(n.id)} className="focus-ring-inset group relative flex min-w-0 scroll-mt-10 rounded-lg max-md:scroll-mt-24">
      <button type="button" onClick={() => onOpen(n.id, heard && lineOf(heard))} aria-current={selected ? "true" : undefined}
        className={cn("focus-ring-inset flex w-full min-w-0 flex-1 items-start gap-2.5 rounded-lg px-2 py-2 text-left motion-safe:transition-colors motion-safe:duration-(--motion-press) max-sm:min-h-touch", selected ? SELECTED_FILL : "hover:bg-surface-hover")}>
        <NoteKindIcon kind={kindOf(n)} className="mt-0.5" />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-baseline gap-2">
            <span className="min-w-0 flex-1 truncate text-ui font-medium text-foreground" title={title}>{title}</span>
            {n.pinned && <Pin role="img" aria-label={SAY().pinned}className="size-3 shrink-0 self-center fill-current text-muted-foreground" />}
            <time dateTime={n.updated} title={`${timesTitle(n)}${editedByOther(n) ? `\n${SAY().editedBy(personIn(n.updatedBy, nameOf))}` : ""}`} aria-label={`${fmtTime(n.updated)} · ${time}`} className="shrink-0 text-meta text-muted-foreground tabular-nums">{time}</time>
          </span>
          {heard ? <Said text={heard.text} q={q} /> : preview && <span className="line-clamp-2 text-meta break-words text-muted-foreground">{preview}</span>}
          {details && (
            // One line: what doesn't fit wraps out of sight as a whole, so no row is cut in the middle of a word.
            <span className="flex h-4 min-w-0 flex-wrap items-center gap-x-2 overflow-hidden text-meta text-muted-foreground">
              {n.recording && (
                <span className={cn("inline-flex shrink-0 items-center gap-1 tabular-nums", live && "font-medium text-tone-danger-fg")}>
                  {(live || n.recording.state === "paused") && <RecMark phase={live ? "recording" : "paused"} />}{recordingWords(n.recording)}
                </span>
              )}
              {writer && <AuthorChip author={writer} nameOf={nameOf} />}
              {project && <span className="inline-flex max-w-40 min-w-0 items-center gap-1"><FolderGit2 aria-hidden className="size-3 shrink-0" /><span className="truncate">{project}</span></span>}
              {n.tags.slice(0, TAGS_SHOWN).map((t) => <span key={t} className="max-w-32 min-w-0 truncate">#{t}</span>)}
              {n.tags.length > TAGS_SHOWN && <span title={n.tags.slice(TAGS_SHOWN).map((t) => `#${t}`).join(" ")}>+{n.tags.length - TAGS_SHOWN}</span>}
            </span>
          )}
        </span>
      </button>
      {actions && <RowActions n={n} title={title} actions={actions} />}
    </li>
  );
}

/** The notes that pass the filters: the filter area, then the groups (built from the whole list, so their counts are true), with the first rows and Show more. */
export function NotesList({ items, total, loading, error, hostDown = false, reload, facets,authors = [], roots = [], filter, onFilter, selectedId, now, onOpen, actions, surface = "page" }: Props) {
  const nameOf = useManagerNames();
  const grouping = useNoteGrouping();
  const { by } = grouping;
  const [shown, setShown] = useState(surface === "page" ? PAGE_ROWS : SHOW_MORE_PANEL);
  const projectName = useMemo(() => projectNamer(roots), [roots]);
  const all = useMemo(() => groupNotes(items, now, by, projectName), [items, now, by, projectName]);
  const { groups, left } = cutGroups(all, grouping.isClosed, shown);
  // The host reads the newest notes first: by date only the last group can have more, in other groupings any can.
  const unread = total > items.length;
  const more = (key: string) => unread && (by !== "date" || key === all.at(-1)?.key);
  const { listProps, rowProps } = useListKeys({
    enter: (id) => { const heard = filter.q.trim() ? items.find((x) => x.id === id)?.heard : undefined; onOpen(id, heard && lineOf(heard)); },
    keys: { p: (id) => { const n = items.find((x) => x.id === id); if (n && actions) actions.onPin(n); } },
  });
  const empty = !loading && !error && items.length === 0;
  const t = SAY();
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <NoteFilterBar filter={filter} onFilter={onFilter} facets={facets} tags={tagCounts(items)} authors={authors} roots={roots} nameOf={nameOf} by={by} onGroupBy={grouping.setBy} surface={surface} />
      {error && (hostDown
        ? <HostDownNotice said={error} onStarted={() => reload?.()} />
        : <p role="alert" className="rounded-md bg-tone-warning-bg px-3 py-2 text-meta text-tone-warning-fg">{error}</p>)}
      <p role="status" className="sr-only">{loading ? "" : t.count(total)}</p>
      {loading && items.length === 0 && (
        <div className="flex flex-col gap-1">
          {Array.from({ length: SKELETON_ROWS }, (_, i) => <div key={i} className="flex gap-2.5 px-2 py-2"><Skeleton label={t.loading} className="size-7" /><div className="flex flex-1 flex-col gap-1.5"><Skeleton label={t.loading} className="h-4 w-2/3" /><Skeleton label={t.loading} className="h-3" /></div></div>)}
        </div>
      )}
      {empty && <EmptyState size="compact" icon={NotebookPen} {...emptyNotes(filter, roots, nameOf, { onClear: () => onFilter(NO_FILTER) })} />}
      <nav aria-label={t.list}{...listProps} className={cn("flex min-h-0 flex-col", surface === "page" ? "md:overflow-y-auto" : "overflow-y-auto")}>
        {groups.map((g) => (
          <NoteGroupSection key={g.key} title={g.title} count={g.items.length} more={more(g.key)} open={g.open} surface={surface} onToggle={() => grouping.toggle(g.key)}>
            <ul className="flex flex-col gap-0.5">
              {g.rows.map((n) => (
                <Row key={n.id} n={n} q={filter.q} selected={n.id === selectedId} time={rowTime(n.updated, now, by === "date" && !n.pinned)} nameOf={nameOf} onOpen={onOpen} actions={actions} rowProps={rowProps}
                  project={filter.scope.kind === "all" && by !== "project" && n.project !== GLOBAL_PROJECT ? projectName(n.project) : null} />
              ))}
            </ul>
          </NoteGroupSection>
        ))}
        <ShowMore left={left} onMore={() => setShown((s) => s + SHOW_MORE_PANEL)} />
        {left === 0 && unread && <p className="px-2 text-meta text-muted-foreground">{t.showing(items.length, total)}</p>}
        {items.length > 0 && <p className={cn(KEYS_HINT_CLASS, "pb-1 max-sm:hidden")}>{keysHint(["Enter", t.keyOpen], ...(actions ? [["P", t.keyPin] as [string, string]] : []), ["/", t.keySearch])}</p>}
      </nav>
    </div>
  );
}

type QuickNotice = { tone: "success" | "danger"; text: string; undo?: string };

/** Pin, Copy link and Trash (with Undo) for a list, and the toast that reports them; `onChanged` reads the list again. `trashed` offers Undo for a note that was moved elsewhere (the open note). */
export function useNoteQuickActions(onChanged: () => void): { actions: NoteQuickActions; trashed: (n: Pick<NoteMeta, "id" | "title" | "excerpt">) => void; toast: ReactNode } {
  const [notice, setNotice] = useState<QuickNotice | null>(null);
  const close = useCallback(() => setNotice(null), []);
  const fail = (what: string, e: unknown) => setNotice({ tone: "danger", text: COULDNT()(what, whyFailed(e)) });
  const trashed = (n: Pick<NoteMeta, "id" | "title" | "excerpt">) => { onChanged(); setNotice({ tone: "success", text: SAY().moved(titleOf(n)), undo: n.id }); };
  const actions: NoteQuickActions = {
    onPin: (n) => void saveNote(n.id, { pinned: !n.pinned }, ANY_VERSION).then(onChanged,(e: unknown) => fail(n.pinned ? SAY().unpinWhat : SAY().pinWhat, e)),
    onCopy: (n) => void Promise.resolve()
      .then(() => navigator.clipboard.writeText(`${location.origin}${location.pathname}${hashHref("/notes", { id: n.id })}`))
      .then(() => setNotice({ tone: "success", text: SAY().copied }), (e: unknown) => fail(SAY().copyWhat, e)),
    onTrash: (n) => void trashNote(n.id).then(() => trashed(n), (e: unknown) => fail(SAY().trashWhat, e)),
  };
  const undo = notice?.undo;
  const toast = notice && (
    <Toast tone={notice.tone} onClose={close} wide
      action={undo ? { label: SAY().undo, onClick: () => void restoreNote(undo).then(onChanged,(e: unknown) => fail(SAY().restoreWhat, e)) } : undefined}>
      {notice.text}
    </Toast>
  );
  return { actions, trashed, toast };
}
