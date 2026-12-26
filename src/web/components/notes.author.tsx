import { useEffect, useState } from "react";
import { Bot, User, UserRound, Users } from "lucide-react";
import { words } from "../../lang/lang.ts";
import { actorOf, authorKind, authorName } from "../../notes/notes.author.ts";
import { NOTE_AUTHOR_KINDS, type NoteAuthorKind, type NoteMeta } from "../../notes/notes.types.ts";
import { Select } from "@/components/ui/select.tsx";
import { cn } from "@/lib/cn.ts";
import { SELECTED_PRESSED } from "@/lib/selected.style.ts";
import { callNameOf } from "@/lib/manager.callname.ts";
import { listManagers } from "@/lib/managers.client.ts";
import { ago, stamp } from "@/lib/notes.view.ts";
import { managerName, someManager, type ManagerLabel } from "@/lib/plain.names.ts";

// Who wrote a note: the author chip of a list row and the note header, "edited by" when someone else changed it last, and the author filters.

export type ManagerNameOf = (session: string) => string | undefined;

let names: Promise<Record<string, string> | null> | null = null;
/** Manager session id to call name (parrot), read once per page load; null when the list can't be reached. */
function loadNames(): Promise<Record<string, string> | null> {
  names ??= listManagers()
    .then((r) => {
      if (!Array.isArray(r?.managers)) throw new Error("the reply has no managers list");
      return Object.fromEntries(r.managers.map((m) => [m.id, callNameOf(m)]));
    })
    .catch((e: unknown) => { console.debug(`manager names unavailable: ${(e as Error).message}`); names = null; return null; });
  return names;
}

function useNameMap(): Record<string, string> | null {
  const [map, setMap] = useState<Record<string, string> | null>(null);
  useEffect(() => { let alive = true; void loadNames().then((m) => alive && setMap(m)); return () => { alive = false; }; }, []);
  return map;
}

/** What to call a manager in a line: its call name, or words for one that is gone; never the id. */
export function useManagerLabel(): ManagerLabel {
  const map = useNameMap();
  return (session) => (map ? managerName(session, (id) => map[id]) : someManager());
}

/** `useManagerLabel` for the note author chips and filters. */
export const useManagerNames: () => ManagerNameOf = useManagerLabel;

const ICON = { me: User, managers: Bot, workers: Users } as const;

const SAY = words(
  {
    you: "you", youOn: (device: string) => `you on ${device}`, chip: "You", writtenBy: (who: string) => `Written by ${who}`, author: "Author",
    editedBy: (who: string, when: string) => `edited by ${who}, ${when}`, me: "Me", managers: "Managers", helpers: "Helpers",
    group: "Written by", anyone: "Anyone", one: "One writer", any: "Any writer",
  },
  {
    you: "Anda", youOn: (device) => `Anda di ${device}`, chip: "Anda", writtenBy: (who) => `Ditulis oleh ${who}`, author: "Penulis",
    editedBy: (who, when) => `disunting oleh ${who}, ${when}`, me: "Saya", managers: "Manager", helpers: "Helper",
    group: "Ditulis oleh", anyone: "Siapa saja", one: "Satu penulis", any: "Penulis mana pun",
  },
);

/** Who it was, inside a sentence. The owner is "you" on every device; `device` says which one, for tooltips. */
export const personIn =(author: string | undefined, nameOf: ManagerNameOf, device = false): string => {
  if (authorKind(author) !== "me") return authorName(author, nameOf);
  return device && author && actorOf(author) !== "owner" ? SAY().youOn(authorName(author, nameOf).replace(/ \(device\)$/, "")) : SAY().you;
};

/**
 * One author as a small chip: an icon for the kind and the name ("You", "parrot", "coder of parrot"); the tooltip names the device.
 * Nothing for a note from before authors were kept: "Unknown" on every old note says nothing (most are the owner's own).
 */
export function AuthorChip({ author, nameOf, className }: { author: string | undefined; nameOf: ManagerNameOf; className?: string }) {
  if (!author) return null;
  const kind = authorKind(author);
  const Icon = kind ? ICON[kind] : UserRound;
  const name = kind === "me" ? SAY().chip : authorName(author, nameOf);
  return (
    <span title={SAY().writtenBy(personIn(author, nameOf, true))} className={cn("inline-flex max-w-40 min-w-0 items-center gap-1 rounded-full bg-muted px-1.5 text-meta text-muted-foreground", className)}>
      <Icon aria-hidden className="size-3 shrink-0" />
      <span className="truncate">{name}</span>
    </span>
  );
}

/** True when the last editor is known and is not the writer; the owner on another device is the same person. */
export const editedByOther = (n: Pick<NoteMeta, "createdBy" | "updatedBy">): boolean =>
  !!n.updatedBy && (!n.createdBy || (actorOf(n.updatedBy) !== actorOf(n.createdBy) && !(authorKind(n.updatedBy) === "me" && authorKind(n.createdBy) === "me")));
/** The note header's author line: the writer's chip, then "edited by X, 5 min ago" when someone else changed it last. */
export function NoteAuthorLine({ note, now }: { note: Pick<NoteMeta, "createdBy" | "updatedBy" | "updated">; now: number }) {
  const nameOf = useManagerNames();
  return (
    <span className="inline-flex min-w-0 flex-wrap items-center gap-1.5" aria-label={SAY().author}>
      <AuthorChip author={note.createdBy} nameOf={nameOf} />
      {editedByOther(note) && <span title={stamp(note.updated)}>{SAY().editedBy(personIn(note.updatedBy, nameOf), ago(note.updated, now))}</span>}
    </span>
  );
}

/** One choice of the note filters as a chip; `aria-pressed` gives it the selected look. */
export const FILTER_CHIP = cn("focus-ring-inset inline-flex min-h-7 min-w-0 items-center justify-center gap-1 rounded-full border px-2.5 text-meta font-medium whitespace-nowrap text-muted-foreground hover:bg-surface-hover hover:text-foreground motion-safe:transition-colors motion-safe:duration-(--motion-press) max-sm:min-h-touch max-sm:min-w-touch", SELECTED_PRESSED);

/** The names of the author filters: in the filter list, and as an active filter. */
export const BY_LABEL: Readonly<Record<NoteAuthorKind, string>> = { get me() { return SAY().me; }, get managers() { return SAY().managers; }, get workers() { return SAY().helpers; } };
const ANY = "";

/** "Written by" in the filter list: anyone, me, managers or workers with their counts, and one writer when the notes have several. A writer of another kind goes when the kind changes. */
export function NoteAuthorOptions({ by, author, authors, counts, onChange }: {
  by: NoteAuthorKind | null; author: string | null; authors: readonly string[]; counts?: Readonly<Record<NoteAuthorKind, number>>; onChange: (patch: { by?: NoteAuthorKind | null; author?: string | null }) => void;
}) {
  const nameOf = useManagerNames();
  const actors = [...new Map(authors.map((a) => [actorOf(a), a])).entries()].filter(([a]) => !by || authorKind(a) === by);
  if (author && !actors.some(([a]) => a === author)) actors.unshift([author, author]);
  const pick = (next: NoteAuthorKind | null) => onChange({ by: next, author: next && author && authorKind(author) !== next ? null : author });
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-1.5" role="group" aria-label={SAY().group}>
        <button type="button" aria-pressed={!by} onClick={() => pick(null)} className={FILTER_CHIP}>{SAY().anyone}</button>
        {NOTE_AUTHOR_KINDS.map((k) => (
          <button key={k} type="button" aria-pressed={k === by} onClick={() => pick(k === by ? null : k)} className={FILTER_CHIP}>
            {BY_LABEL[k]}{counts && <span className="tabular-nums">{counts[k]}</span>}
          </button>
        ))}
      </div>
      {(actors.length > 1 || author) && (
        <Select label={SAY().one} value={author ?? ANY} className="w-full" onChange={(e) => onChange({ author: e.target.value || null })}>
          <option value={ANY}>{SAY().any}</option>
          {actors.map(([a, full]) => <option key={a} value={a}>{authorName(full, nameOf)}</option>)}
        </Select>
      )}
    </div>
  );
}
