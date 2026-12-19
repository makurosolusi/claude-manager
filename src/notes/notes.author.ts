import type { NoteAuthorKind } from "./notes.types.ts";

// Who wrote a note: the `createdBy` / `updatedBy` strings, set by the API from the caller (never from the request body).
// Form: `<actor>` or `<actor> <label>`. Actors: `owner` (the owner's page on this computer or terminal), `device:<id>` (a paired
// device, label = its name), `manager:<session>`, `worker:<role>@<manager session>`. Pure and node-free: the web reads it too.

const ID = "[A-Za-z0-9_.-]{1,64}";
const ACTOR_RE = new RegExp(`^(owner|device:${ID}|manager:${ID}|worker:[A-Za-z0-9_-]{1,40}@${ID})$`);
/** Longest label kept after the actor (a device name). */
export const AUTHOR_LABEL_MAX = 60;
export const UNKNOWN_AUTHOR = "Unknown";

/** The stored form of an author, or undefined when `raw` is not one (then the note shows "Unknown"). */
export function cleanAuthor(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const s = raw.replace(/[\r\n]+/g, " ").trim();
  const at = s.indexOf(" ");
  const actor = at < 0 ? s : s.slice(0, at);
  if (!ACTOR_RE.test(actor)) return undefined;
  const label = at < 0 ? "" : s.slice(at + 1).trim().slice(0, AUTHOR_LABEL_MAX);
  return label ? `${actor} ${label}` : actor;
}

/** An author with a label (a device name); the label is dropped when the result would not be a clean author. */
export const authorWith = (actor: string, label?: string): string | undefined => cleanAuthor(label ? `${actor} ${label}` : actor) ?? cleanAuthor(actor);

/** The actor part (`manager:abc`), the filter key of the author picker. */
export const actorOf = (author: string): string => author.split(" ", 1)[0]!;
const labelOf = (author: string): string => author.slice(actorOf(author).length).trim();

/** Which quick filter an author falls under; null when unknown. A paired device is the owner's own. */
export function authorKind(author: string | undefined): NoteAuthorKind | null {
  if (!author) return null;
  const a = actorOf(author);
  if (a === "owner" || a.startsWith("device:")) return "me";
  if (a.startsWith("manager:")) return "managers";
  return a.startsWith("worker:") ? "workers" : null;
}

/** What the page shows: "You", "<device> (device)", the manager's call name, "<role> of <manager>", or "Unknown". */
export function authorName(author: string | undefined, managerName: (session: string) => string | undefined = () => undefined): string {
  if (!author) return UNKNOWN_AUTHOR;
  const a = actorOf(author);
  const short = (session: string) => managerName(session) ?? `manager ${session.slice(0, 8)}`;
  if (a === "owner") return "You";
  if (a.startsWith("device:")) return `${labelOf(author) || a.slice("device:".length, "device:".length + 8)} (device)`;
  if (a.startsWith("manager:")) return short(a.slice("manager:".length));
  if (a.startsWith("worker:")) {
    const [role, session] = a.slice("worker:".length).split("@") as [string, string];
    return `${role} of ${short(session)}`;
  }
  return UNKNOWN_AUTHOR;
}
