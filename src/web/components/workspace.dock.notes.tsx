import { useState } from "react";
import { NotebookPen, Pin, Plus } from "lucide-react";
import { GLOBAL_PROJECT, NOTES_PAGE_MAX, type NoteMeta } from "../../notes/notes.types.ts";
import { actorOf, authorKind, authorName } from "../../notes/notes.author.ts";
import { EmptyState } from "@/components/empty.state.tsx";
import { useManagerNames, type ManagerNameOf } from "@/components/notes.author.tsx";
import { NoteKindIcon } from "@/components/notes.filter.tsx";
import { ShowMore, SHOW_MORE_WIDGET, useShowMore } from "@/components/show.more.tsx";
import { cardCount, StaleNote, type CardCount, type CardView } from "@/components/workspace.dock.cards.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import { cn } from "@/lib/cn.ts";
import { fmtInt, fmtRelative } from "@/lib/format.ts";
import { parseHash } from "@/lib/hash.route.ts";
import { words } from "../../lang/lang.ts";
import { createNote, listNotes } from "@/lib/notes.client.ts";
import { openNotesPanel } from "@/lib/notes.float.ts";
import { ago, kindOf, previewOf, recordingWords, sortNotes, timesTitle, titleOf } from "@/lib/notes.view.ts";
import { useNow } from "@/lib/now.ts";
import { COULDNT, useDockRead } from "@/lib/workspace.dock.read.ts";
import { whyFailed } from "@/lib/workspace.files.ts";
import { BADGE_POLL_MS, changedSince, readSeen, SEEN_KEY } from "@/lib/workspace.floats.ts";

/** Notes the widget lists before Show more (pinned first, then newest); See all opens the Notes page. */
export const NOTES_SHOWN = SHOW_MORE_WIDGET;
const FOCUS = "outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";

/** The age as format.ts says it; nothing for a time that cannot be read, as `ago` does in English. */
const agoId = (iso: string, now: number): string => (Number.isNaN(Date.parse(iso)) ? "" : fmtRelative(iso, now));

const SAY = words(
  {
    one: "note", many: "notes", total: (n: number) => `${n} ${n === 1 ? "note" : "notes"}`, fresh: (n: number) => `${n} new`, you: "You",
    wrote: (who: string, when: string) => `${who} wrote a note ${when}`, lastBy: (count: number | null, who: string, when: string) => `${count === null ? "" : `${count} new notes, `}the last by ${who} ${when}`,
    ago: (iso: string, now: number) => ago(iso, now), agoInSentence: (iso: string, now: number) => ago(iso, now).toLowerCase(), // "Just now" stands inside a sentence here
    emptyTitle: "No notes yet", emptyLine: "Ideas, meeting notes and decisions, yours and your managers'.", create: "New note", pinned: "Pinned", list: "Notes", seeAll: "See all",
    start: "start a note", starting: "Starting…", stale: "the notes", loading: "Loading notes", newList: "New notes",
  },
  {
    one: "catatan", many: "catatan", total: (n) => `${fmtInt(n)} catatan`, fresh: (n) => `${fmtInt(n)} baru`, you: "Anda",
    wrote: (who, when) => `${who} menulis catatan ${when}`, lastBy: (count, who, when) => `${count === null ? "" : `${fmtInt(count)} catatan baru, `}terakhir oleh ${who} ${when}`,
    ago: (iso, now) => agoId(iso, now), agoInSentence: (iso, now) => agoId(iso, now),
    emptyTitle: "Belum ada catatan", emptyLine: "Ide, catatan rapat, dan keputusan, dari Anda dan para manager.", create: "Catatan baru", pinned: "Disematkan", list: "Catatan", seeAll: "Lihat semua",
    start: "membuat catatan", starting: "Membuat…", stale: "catatan", loading: "Memuat catatan", newList: "Catatan baru",
  },
);

/** The notes the card lists; with a plus when there are more than one read brings. */
export const notesCount = ({ items, total }: { items: readonly NoteMeta[]; total: number }) => cardCount(items.length, SAY().one, SAY().many, { more: total > items.length });

/** The header: "12 notes · 2 new" (new = changed since the owner last opened Notes); a part with nothing in it, or that `count` says, is left out. */
export function notesMeta(total: number, fresh: number, count?: CardCount): string {
  return [total && total !== count?.n ? SAY().total(total) : "", fresh ? SAY().fresh(fresh) : ""].filter(Boolean).join(" · ");
}

/** A manager's note counts as news for this long. */
export const NOTE_NEWS_MS = 24 * 3_600_000;

/** The notes a manager wrote here lately, newest first: in this chat's project (`root`, its folder), or by this chat's own manager. */
export function managerNotes(items: readonly NoteMeta[], { chat, root, now }: { chat?: string; root?: string; now: number }): NoteMeta[] {
  const project = root?.replace(/[^a-zA-Z0-9]/g, "-"); // how the server names a project (projectKeyOf)
  return items.filter((n) => authorKind(n.createdBy) === "managers" && now - Date.parse(n.created) < NOTE_NEWS_MS && (n.project === project || (!!chat && actorOf(n.createdBy!) === `manager:${chat}`)))
    .sort((a, b) => Date.parse(b.created) - Date.parse(a.created));
}

/** "robin wrote a note 10m ago", "3 new notes, the last by robin 10m ago". */
export function noteNews(news: readonly NoteMeta[], nameOf: ManagerNameOf, now: number, count?: CardCount): string {
  const last = news[0];
  if (!last) return "";
  const who = authorName(last.createdBy, nameOf);
  const t = SAY();
  const when = t.agoInSentence(last.created, now);
  if (news.length === 1) return t.wrote(who, when);
  return t.lastBy(news.length === count?.n ? null : news.length, who, when);
}

/** The notes, read with the page's token (`listNotes`) every BADGE_POLL_MS while the tab is visible; a failed read keeps the last list. */
const useNotesRead = (on: boolean) => useDockRead(() => listNotes({ limit: NOTES_PAGE_MAX }), { on, ms: BADGE_POLL_MS });
type NotesRead = ReturnType<typeof useNotesRead>;

/** The rows: kind icon and title (2 lines, full on hover), a 1-line preview, then a recording's length, who wrote it (when known) and when; a row opens the note in the Notes panel. */
export function NotesView({ items, now, nameOf = () => undefined, onOpen = openNotesPanel, onNew }: { items: readonly NoteMeta[]; now: number; nameOf?: ManagerNameOf; onOpen?: (id: string) => void; onNew?: () => void }) {
  const { visible, left, more } = useShowMore(sortNotes(items), { initial: NOTES_SHOWN });
  const t = SAY();
  if (!items.length) {
    return <EmptyState size="compact" icon={NotebookPen} title={t.emptyTitle} line={t.emptyLine} action={onNew ? { label: t.create, onClick: onNew } : undefined} />;
  }
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <ul aria-label={t.list}className="flex min-w-0 flex-col divide-y rounded-md border">
        {visible.map((n) => {
          const preview = previewOf(n);
          return (
            <li key={n.id} className="min-w-0">
              <button type="button" onClick={() => onOpen(n.id)} className={cn("flex min-h-8 w-full min-w-0 flex-col items-start gap-0.5 px-2 py-1.5 text-left text-xs hover:bg-accent/50 max-sm:min-h-11", FOCUS)}>
                <span className="flex w-full min-w-0 items-start gap-1.5">
                  <NoteKindIcon kind={kindOf(n)} className="size-4 rounded-sm [&_svg]:size-3" />
                  {n.pinned && <Pin role="img" aria-label={t.pinned}className="mt-0.5 size-3 shrink-0 fill-current text-muted-foreground" />}
                  <span className="line-clamp-2 min-w-0 font-medium break-words" title={titleOf(n)}>{titleOf(n)}</span>
                </span>
                {preview && <span className="w-full min-w-0 truncate text-[11px] text-muted-foreground">{preview}</span>}
                <span className="flex w-full min-w-0 items-center gap-1 text-[11px] text-muted-foreground">
                  {n.recording && <><span className="shrink-0 tabular-nums">{recordingWords(n.recording)}</span><span aria-hidden>·</span></>}
                  {n.createdBy && <><span className="min-w-0 truncate">{authorKind(n.createdBy) === "me" ? t.you : authorName(n.createdBy, nameOf)}</span><span aria-hidden>·</span></>}
                  <time dateTime={n.updated} title={timesTitle(n)} className="shrink-0 whitespace-nowrap">{t.ago(n.updated, now)}</time>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      <ShowMore left={left} onMore={more} seeAll={{ href: "#/notes", label: t.seeAll }} />
    </div>
  );
}

/** Every note, with New note. */
function NotesBody({ read, nameOf, onOpen = openNotesPanel }: { read: NotesRead; nameOf: ManagerNameOf; onOpen?: (id: string) => void }) {
  const now = useNow();
  const [creating, setCreating] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const create = async () => {
    setCreating(true); setProblem(null);
    try {
      const root = parseHash(location.hash).params.get("root") ?? GLOBAL_PROJECT;
      onOpen((await createNote({ project: root })).note.id);
      void read.reload();
    } catch (e) { setProblem(COULDNT()(SAY().start, whyFailed(e))); } finally { setCreating(false); }
  };
  const { data } = read;
  const t = SAY();
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {data?.items.length !== 0 && <Button size="sm" variant="ghost" onClick={() => void create()} disabled={creating} className="self-start text-muted-foreground max-sm:h-11"><Plus aria-hidden />{creating ? t.starting : t.create}</Button>}
      {problem && <p role="alert" className="text-xs break-words text-tone-danger-fg">{problem}</p>}
      <StaleNote what={t.stale} facts={read} onRetry={() => void read.reload()} />
      {!data && !read.fail && <Skeleton label={t.loading}className="h-10" />}
      {data && <NotesView items={data.items} now={now} nameOf={nameOf} onOpen={onOpen} onNew={() => void create()} />}
    </div>
  );
}

/**
 * The Notes card: only what a manager wrote here lately. An owner who turned it on (`kept`) has every note, as one line while no
 * manager wrote anything new.
 */
export function useNotesCard(on: boolean, kept: boolean, { chat, root }: { chat?: string; root?: string }): CardView {
  const read = useNotesRead(on);
  const now = useNow();
  const nameOf = useManagerNames();
  const news = managerNotes(read.data?.items ?? [], { chat, root, now });
  const fresh = kept && read.data ? changedSince(read.data.items, readSeen(SEEN_KEY.notes, now)) : 0;
  const listed = kept ? read.data : { items: news, total: news.length };
  const count = !read.data || read.fail || !listed ? undefined : notesCount(listed);
  return {
    facts: { content: news.length > 0, loading: on && !read.data && !read.fail, fail: read.fail, okAt: read.okAt },
    count,
    meta: noteNews(news, nameOf, now, count) || (kept ? notesMeta(read.data?.total ?? 0, fresh, count) : ""),
    body: kept ? <NotesBody read={read} nameOf={nameOf} />
      : <><StaleNote what={SAY().stale} facts={read}onRetry={() => void read.reload()} /><NewsRows news={news} now={now} nameOf={nameOf} /></>,
  };
}

/** A manager's new notes, two lines each: the title, then who wrote it and when. A row opens the note in the Notes panel. */
function NewsRows({ news, now, nameOf }: { news: readonly NoteMeta[]; now: number; nameOf: ManagerNameOf }) {
  const { visible, left, more } = useShowMore(news, { initial: NOTES_SHOWN });
  return (
    <>
      <ul aria-label={SAY().newList}className="-m-2 flex min-w-0 flex-col">
        {visible.map((n) => (
          <li key={n.id} className="min-w-0">
            <button type="button" title={titleOf(n)} onClick={() => openNotesPanel(n.id)} className={cn("flex w-full min-w-0 flex-col rounded-md px-2 py-1 text-left hover:bg-accent/50 max-sm:min-h-11", FOCUS)}>
              <span className="w-full truncate text-sm">{titleOf(n)}</span>
              <span className="w-full truncate text-xs text-muted-foreground">{noteNews([n], nameOf, now)}</span>
            </button>
          </li>
        ))}
      </ul>
      <ShowMore left={left} onMore={more} />
    </>
  );
}

/** The expanded layer: every note, with its own reading; `onOpen` first closes the layer, so the Notes panel is not under a modal. */
export function NotesPanel({ onOpen }: { onOpen?: (id: string) => void }) {
  return <NotesBody read={useNotesRead(true)} nameOf={useManagerNames()} onOpen={onOpen} />;
}
