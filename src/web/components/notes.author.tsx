import { useEffect, useState } from "react";
import { Bot, Laptop, User, UserRound, Users } from "lucide-react";
import { actorOf, authorKind, authorName } from "../../notes/notes.author.ts";
import type { NoteAuthorKind, NoteMeta } from "../../notes/notes.types.ts";
import { Select } from "@/components/ui/select.tsx";
import { cn } from "@/lib/cn.ts";
import { callNameOf } from "@/lib/manager.callname.ts";
import { listManagers } from "@/lib/managers.client.ts";
import { ago, stamp } from "@/lib/notes.view.ts";

// Who wrote a note: the author chip of a list row and the note header, "edited by" when someone else changed it last, and the author filters.

export type ManagerNameOf = (session: string) => string | undefined;

let names: Promise<Record<string, string>> | null = null;
/** Manager session id to call name (parrot), read once per page load; an unreachable list leaves the short id. */
function loadNames(): Promise<Record<string, string>> {
  names ??= listManagers().then(
    (r) => Object.fromEntries(r.managers.map((m) => [m.id, callNameOf(m)])),
    (e: unknown) => { console.debug(`manager names for note authors unavailable: ${(e as Error).message}`); names = null; return {}; },
  );
  return names;
}

/** The call name of a manager session, once the managers list has loaded. */
export function useManagerNames(): ManagerNameOf {
  const [map, setMap] = useState<Record<string, string>>({});
  useEffect(() => { let alive = true; void loadNames().then((m) => alive && setMap(m)); return () => { alive = false; }; }, []);
  return (session) => map[session];
}

const ICON = { me: User, managers: Bot, workers: Users } as const;

/**
 * One author as a small chip: an icon for the kind and the name ("You", "parrot", "coder of parrot", "Phone (device)").
 * Nothing for a note from before authors were kept: "Unknown" on every old note says nothing (most are the owner's own).
 */
export function AuthorChip({ author, nameOf, className }: { author: string | undefined; nameOf: ManagerNameOf; className?: string }) {
  if (!author) return null;
  const kind = authorKind(author);
  const Icon = kind ? (kind === "me" && author && actorOf(author).startsWith("device:") ? Laptop : ICON[kind]) : UserRound;
  const name = authorName(author, nameOf);
  return (
    <span title={`Written by ${name}`} className={cn("inline-flex max-w-40 min-w-0 items-center gap-1 rounded-full bg-muted px-1.5 text-meta text-muted-foreground", className)}>
      <Icon aria-hidden className="size-3 shrink-0" />
      <span className="truncate">{name}</span>
    </span>
  );
}

/** True when the last editor is known and is not the writer. */
export const editedByOther = (n: Pick<NoteMeta, "createdBy" | "updatedBy">): boolean => !!n.updatedBy && (!n.createdBy || actorOf(n.updatedBy) !== actorOf(n.createdBy));

/** The note header's author line: the writer's chip, then "edited by X, 5 min ago" when someone else changed it last. */
export function NoteAuthorLine({ note, now }: { note: Pick<NoteMeta, "createdBy" | "updatedBy" | "updated">; now: number }) {
  const nameOf = useManagerNames();
  return (
    <span className="inline-flex min-w-0 flex-wrap items-center gap-1.5" aria-label="Author">
      <AuthorChip author={note.createdBy} nameOf={nameOf} />
      {editedByOther(note) && <span title={stamp(note.updated)}>edited by {authorName(note.updatedBy, nameOf)}, {ago(note.updated, now)}</span>}
    </span>
  );
}

const KINDS: readonly { id: NoteAuthorKind | null; label: string }[] = [{ id: null, label: "All" }, { id: "me", label: "By me" }, { id: "managers", label: "By managers" }, { id: "workers", label: "By workers" }];
const ANY = "";

/** All / By me / By managers / By workers, and a picker of the writers the list has. */
export function NoteAuthorFilter({ by, author, authors, onBy, onAuthor }: {
  by: NoteAuthorKind | null; author: string | null; authors: readonly string[]; onBy: (by: NoteAuthorKind | null) => void; onAuthor: (author: string | null) => void;
}) {
  const nameOf = useManagerNames();
  const actors = [...new Map(authors.map((a) => [actorOf(a), a])).entries()];
  if (author && !actors.some(([a]) => a === author)) actors.unshift([author, author]);
  return (
    <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Author">
      {KINDS.map((k) => (
        <button key={k.label} type="button" aria-pressed={k.id === by} onClick={() => onBy(k.id)}
          className={cn("focus-ring rounded-full border px-2 py-0.5 text-meta max-sm:min-h-touch max-sm:min-w-touch", k.id === by ? "border-primary bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-surface-hover")}>
          {k.label}
        </button>
      ))}
      {actors.length > 0 && (
        <Select label="Written by" value={author ?? ANY} className="w-36" onChange={(e) => onAuthor(e.target.value || null)}>
          <option value={ANY}>Any author</option>
          {actors.map(([a, full]) => <option key={a} value={a}>{authorName(full, nameOf)}</option>)}
        </Select>
      )}
    </div>
  );
}
