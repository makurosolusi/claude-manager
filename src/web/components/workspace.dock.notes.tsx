import { useEffect, useState, type ComponentProps } from "react";
import { NotebookPen, Pin, Plus } from "lucide-react";
import { GLOBAL_PROJECT, NOTES_PAGE_MAX, type NoteMeta } from "../../notes/notes.types.ts";
import { authorName } from "../../notes/notes.author.ts";
import { EmptyState } from "@/components/empty.state.tsx";
import { useManagerNames, type ManagerNameOf } from "@/components/notes.author.tsx";
import { NoteKindIcon } from "@/components/notes.filter.tsx";
import { ShowMore, SHOW_MORE_WIDGET, useShowMore } from "@/components/show.more.tsx";
import { DockCard } from "@/components/workspace.dock.cards.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import { cn } from "@/lib/cn.ts";
import { couldnt } from "@/lib/error.copy.ts";
import { parseHash } from "@/lib/hash.route.ts";
import { createNote, listNotes } from "@/lib/notes.client.ts";
import { openNotesPanel } from "@/lib/notes.float.ts";
import { ago, kindOf, previewOf, recordingWords, sortNotes, timesTitle, titleOf } from "@/lib/notes.view.ts";
import { useNow } from "@/lib/now.ts";
import { whyFailed } from "@/lib/workspace.files.ts";
import { BADGE_POLL_MS, changedSince, readSeen, SEEN_KEY } from "@/lib/workspace.floats.ts";

/** Notes the widget lists before Show more (pinned first, then newest); See all opens the Notes page. */
export const NOTES_SHOWN = SHOW_MORE_WIDGET;
const FOCUS = "outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";

/** The header: "12 notes · 2 new" (new = changed since the owner last opened Notes); a part with nothing in it is left out. */
export function notesMeta(total: number, fresh: number): string {
  return [total ? `${total} ${total === 1 ? "note" : "notes"}` : "", fresh ? `${fresh} new` : ""].filter(Boolean).join(" · ");
}

interface NotesRead { items: NoteMeta[]; total: number; error: string | null; loaded: boolean }

/**
 * The notes, read with the page's token (`listNotes`) every BADGE_POLL_MS while the tab is visible (the shared clock pauses on a
 * hidden tab) and after `version` changes; a failed read keeps the last list and says why.
 */
function useNotesWidget(version: number): NotesRead {
  const tick = useNow(BADGE_POLL_MS) + version;
  const [read, setRead] = useState<NotesRead>({ items: [], total: 0, error: null, loaded: false });
  useEffect(() => {
    let alive = true;
    listNotes({ limit: NOTES_PAGE_MAX }).then(
      (p) => { if (alive) setRead({ items: p.items, total: p.total, error: null, loaded: true }); },
      (e: unknown) => { if (alive) setRead((r) => ({ ...r, error: couldnt("load the notes", whyFailed(e)) })); },
    );
    return () => { alive = false; };
  }, [tick]);
  return read;
}

/** The rows: kind icon and title (2 lines, full on hover), a 1-line preview, then a recording's length, who wrote it (when known) and when; a row opens the note in the Notes panel. */
export function NotesView({ items, now, nameOf = () => undefined, onOpen = openNotesPanel, onNew }: { items: readonly NoteMeta[]; now: number; nameOf?: ManagerNameOf; onOpen?: (id: string) => void; onNew?: () => void }) {
  const { visible, left, more } = useShowMore(sortNotes(items), { initial: NOTES_SHOWN });
  if (!items.length) {
    return <EmptyState size="compact" icon={NotebookPen} title="No notes yet" line="Ideas, meeting notes and decisions, yours and your managers'." action={onNew ? { label: "New note", onClick: onNew } : undefined} />;
  }
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <ul aria-label="Notes" className="flex min-w-0 flex-col divide-y rounded-md border">
        {visible.map((n) => {
          const preview = previewOf(n);
          return (
            <li key={n.id} className="min-w-0">
              <button type="button" onClick={() => onOpen(n.id)} className={cn("flex min-h-8 w-full min-w-0 flex-col items-start gap-0.5 px-2 py-1.5 text-left text-xs hover:bg-accent/50 max-sm:min-h-11", FOCUS)}>
                <span className="flex w-full min-w-0 items-start gap-1.5">
                  <NoteKindIcon kind={kindOf(n)} className="size-4 rounded-sm [&_svg]:size-3" />
                  {n.pinned && <Pin role="img" aria-label="Pinned" className="mt-0.5 size-3 shrink-0 fill-current text-muted-foreground" />}
                  <span className="line-clamp-2 min-w-0 font-medium break-words" title={titleOf(n)}>{titleOf(n)}</span>
                </span>
                {preview && <span className="w-full min-w-0 truncate text-[11px] text-muted-foreground">{preview}</span>}
                <span className="flex w-full min-w-0 items-center gap-1 text-[11px] text-muted-foreground">
                  {n.recording && <><span className="shrink-0 tabular-nums">{recordingWords(n.recording)}</span><span aria-hidden>·</span></>}
                  {n.createdBy && <><span className="min-w-0 truncate">{authorName(n.createdBy, nameOf)}</span><span aria-hidden>·</span></>}
                  <time dateTime={n.updated} title={timesTitle(n)} className="shrink-0 whitespace-nowrap">{ago(n.updated, now)}</time>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      <ShowMore left={left} onMore={more} seeAll={{ href: "#/notes", label: "See all" }} />
    </div>
  );
}

function NotesBody({ read, onCreated, onOpen = openNotesPanel }: { read: NotesRead; onCreated: () => void; onOpen?: (id: string) => void }) {
  const now = useNow();
  const nameOf = useManagerNames();
  const [creating, setCreating] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const create = async () => {
    setCreating(true); setProblem(null);
    try {
      const root = parseHash(location.hash).params.get("root") ?? GLOBAL_PROJECT;
      onOpen((await createNote({ project: root })).note.id);
      onCreated();
    } catch (e) { setProblem(couldnt("start a note", whyFailed(e))); } finally { setCreating(false); }
  };
  const empty = read.loaded && read.items.length === 0;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {!empty && <Button size="sm" variant="ghost" onClick={() => void create()} disabled={creating} className="self-start text-muted-foreground max-sm:h-11"><Plus aria-hidden />{creating ? "Starting…" : "New note"}</Button>}
      {problem && <p role="alert" className="text-xs break-words text-tone-danger-fg">{problem}</p>}
      {read.error && <p role="alert" className="text-xs break-words text-tone-danger-fg">{read.error}</p>}
      {!read.loaded && !read.error && <Skeleton label="Loading notes" className="h-10" />}
      {read.loaded && <NotesView items={read.items} now={now} nameOf={nameOf} onOpen={onOpen} onNew={() => void create()} />}
    </div>
  );
}

function useNotesState() {
  const [version, setVersion] = useState(0);
  const read = useNotesWidget(version);
  return { read, onCreated: () => setVersion((v) => v + 1) };
}

/** The Notes widget: "What did I or my managers write down?" Its header counts the notes and the ones changed since Notes was last opened. */
export function NotesCard(props: Omit<ComponentProps<typeof DockCard>, "meta" | "children">) {
  const { read, onCreated } = useNotesState();
  const fresh = read.loaded ? changedSince(read.items, readSeen(SEEN_KEY.notes, Date.now())) : 0;
  return <DockCard {...props} meta={notesMeta(read.total, fresh)}><NotesBody read={read} onCreated={onCreated} /></DockCard>;
}

/** The expanded layer: the same widget, with its own reading; `onOpen` first closes the layer, so the Notes panel is not under a modal. */
export function NotesPanel({ onOpen }: { onOpen?: (id: string) => void }) {
  const { read, onCreated } = useNotesState();
  return <NotesBody read={read} onCreated={onCreated} onOpen={onOpen} />;
}
