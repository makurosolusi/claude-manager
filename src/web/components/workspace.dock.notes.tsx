import { useEffect, useState, type ComponentProps } from "react";
import { Pin, Plus } from "lucide-react";
import { GLOBAL_PROJECT, NOTES_PAGE_MAX, type NoteMeta } from "../../notes/notes.types.ts";
import { authorName } from "../../notes/notes.author.ts";
import { useManagerNames, type ManagerNameOf } from "@/components/notes.author.tsx";
import { DockCard } from "@/components/workspace.dock.cards.tsx";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { couldnt } from "@/lib/error.copy.ts";
import { parseHash } from "@/lib/hash.route.ts";
import { createNote, listNotes } from "@/lib/notes.client.ts";
import { openNotesPanel } from "@/lib/notes.float.ts";
import { ago, sortNotes, stamp, titleOf } from "@/lib/notes.view.ts";
import { useNow } from "@/lib/now.ts";
import { whyFailed } from "@/lib/workspace.files.ts";
import { BADGE_POLL_MS, changedSince, readSeen, SEEN_KEY } from "@/lib/workspace.floats.ts";

/** Notes the widget lists (pinned first, then newest); the rest are on the Notes page. */
export const NOTES_SHOWN = 5;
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

/** The rows: title (2 lines, full on hover), then who wrote it and when; a row opens the note in the Notes panel. */
export function NotesView({ items, now, nameOf = () => undefined, onOpen = openNotesPanel }: { items: readonly NoteMeta[]; now: number; nameOf?: ManagerNameOf; onOpen?: (id: string) => void }) {
  if (!items.length) return <p className="px-1 text-xs text-muted-foreground">No notes yet. Start one with New note.</p>;
  return (
    <ul aria-label="Notes" className="flex min-w-0 flex-col divide-y rounded-md border">
      {sortNotes(items).slice(0, NOTES_SHOWN).map((n) => (
        <li key={n.id} className="min-w-0">
          <button type="button" onClick={() => onOpen(n.id)} className={cn("flex min-h-8 w-full min-w-0 flex-col items-start gap-0.5 px-2 py-1.5 text-left text-xs hover:bg-accent/50 max-sm:min-h-11", FOCUS)}>
            <span className="flex w-full min-w-0 items-start gap-1">
              {n.pinned && <Pin role="img" aria-label="Pinned" className="mt-0.5 size-3 shrink-0 fill-current text-muted-foreground" />}
              <span className="line-clamp-2 min-w-0 font-medium break-words" title={titleOf(n)}>{titleOf(n)}</span>
            </span>
            <span className="flex w-full min-w-0 items-center gap-1 text-[11px] text-muted-foreground">
              <span className="min-w-0 truncate">{authorName(n.createdBy, nameOf)}</span>
              <span aria-hidden>·</span>
              <time dateTime={n.updated} title={stamp(n.updated)} className="shrink-0 whitespace-nowrap">{ago(n.updated, now)}</time>
            </span>
          </button>
        </li>
      ))}
    </ul>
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
  const more = read.total - Math.min(read.items.length, NOTES_SHOWN);
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <Button size="sm" variant="outline" onClick={() => void create()} disabled={creating} className="w-full max-sm:h-11"><Plus aria-hidden />{creating ? "Starting…" : "New note"}</Button>
      {problem && <p role="alert" className="text-xs break-words text-tone-danger-fg">{problem}</p>}
      {read.error && <p role="alert" className="text-xs break-words text-tone-danger-fg">{read.error}</p>}
      {!read.loaded && !read.error && <p role="status" className="px-1 text-xs text-muted-foreground">Loading notes…</p>}
      {read.loaded && <NotesView items={read.items} now={now} nameOf={nameOf} onOpen={onOpen} />}
      {read.loaded && more > 0 && <a href="#/notes" className="flex min-h-8 items-center px-1 text-xs text-muted-foreground underline max-sm:min-h-11">See {more} more on the Notes page</a>}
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
