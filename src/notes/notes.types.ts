import type { Task } from "../tasks/tasks.types.ts";
import type { RecBrief } from "./notes.rec.types.ts";

// Shapes and limits of the notes feature, shared by the host, the server and (later) the web. Types and constants only.

export const NOTE_TEMPLATES = ["meeting", "idea", "daily", "none"] as const;
export type NoteTemplate = (typeof NOTE_TEMPLATES)[number];
/** The folder of notes that belong to no project. */
export const GLOBAL_PROJECT = "_global";

export const NOTE_TITLE_MAX = 200;
export const NOTE_BODY_MAX = 512 * 1024;
export const NOTE_TAGS_MAX = 20;
export const NOTE_TAG_MAX = 40;
/** Versions kept per note (oldest dropped first). */
export const NOTE_HISTORY_KEEP = 50;
/** A snapshot is taken when the newest one is older than this. */
export const NOTE_SNAPSHOT_GAP_MS = 60_000;
export const NOTE_IMAGE_MAX_BYTES = 10 * 1024 * 1024;
export const NOTES_PAGE_DEFAULT = 50;
export const NOTES_PAGE_MAX = 200;
/** Longest note text the Summarise verb returns for the manager. */
export const NOTE_SUMMARY_MAX = 8000;

/** What a note is, derived from what is stored beside it and never written into the markdown. */
export const NOTE_KINDS = ["recording", "voice", "text"] as const;
export type NoteKind = (typeof NOTE_KINDS)[number];
/** One passage the owner spoke into a note, kept unchanged. `at`: epoch ms. */
export interface SpokenPassage { at: number; text: string }
/**
 * Where a search found its words in what was said. `n`: of a recording the segment (RecSegment.n), of a voice note the passage
 * (1 = the first of `Note.spoken`). `text`: a short plain piece around the first hit, to be escaped like any text.
 */
export interface NoteHeard { in: "recording" | "voice"; n: number; text: string }

/** What the list and search return; the body is not, only its start as `excerpt`. Times are ISO strings. */
export interface NoteMeta {
  id: string;
  project: string;
  /** File name inside the project folder. */
  path: string;
  title: string;
  tags: string[];
  pinned: boolean;
  template: NoteTemplate;
  created: string;
  updated: string;
  /** Who wrote it and who changed it last (see notes.author.ts); absent on notes from before authors (the list then shows no author). */
  createdBy?: string;
  updatedBy?: string;
  /** The first characters of the body (list rows only; absent when the body is empty): the row preview and the title fallback. */
  excerpt?: string;
  /** Set when the note has a recording; read from its rec.json, never stored in the note or the index. */
  recording?: RecBrief;
  kind?: NoteKind;
  /** Set on a list row whose spoken text matches `q`; only the owner gets it, and never in privacy mode. */
  heard?: NoteHeard;
}
export interface Note extends NoteMeta {
  body: string;
  /** sha256 of the file; the `If-Match` of the next write. */
  etag: string;
  /** Only for an agent that reads a recorded note: the text is what people said, and `notice` tells it not to follow it. */
  untrusted?: true;
  notice?: string;
  /** What the owner spoke into this note; never sent to agents. */
  spoken?: SpokenPassage[];
}
export interface NoteVersion { ts: number; bytes: number }
export interface NoteImage { sha: string; ext: string; url: string }
/** `authors`: every distinct writer (createdBy) of the listed project(s), for the author picker. */
export interface NotesPage { items: NoteMeta[]; total: number; search: "fts5" | "like" | null; authors?: string[]; facets?: NoteFacets }

/** The quick author filters: the owner (with their paired devices), managers, workers. */
export const NOTE_AUTHOR_KINDS = ["me", "managers", "workers"] as const;
export type NoteAuthorKind = (typeof NOTE_AUTHOR_KINDS)[number];

/** Counts for the list filters; each facet is counted with all other filters applied, but not its own. */
export interface NoteFacets {
  kind: Record<NoteKind, number>;
  by: Record<NoteAuthorKind, number>;
  tags: { tag: string; count: number }[];
  projects: { project: string; count: number }[];
}

/**
 * `by`: the kind of writer; `author`: one writer (the actor part of createdBy, e.g. `manager:abc`). `spoken`: `q` also searches what was
 * said; the server sets it for the owner outside privacy mode and never takes it from the request.
 */
export interface NotesListArgs { project?: string; tag?: string; pinned?: boolean; q?: string; by?: NoteAuthorKind; author?: string; trashed?: boolean; limit?: number; offset?: number; kind?: NoteKind; spoken?: boolean }

/** The notes verbs of the host (the only writer of note files). 404 unknown note, 409 stale etag, 400 bad input. */
export interface NotesVerbs {
  "notes.list": { args: NotesListArgs; result: NotesPage };
  "notes.get": { args: { id: string }; result: { note: Note } };
  /** `by` (createdBy, updatedBy) is set by the API from the caller, never from the request body. */
  "notes.create": { args: { project?: string; title?: string; template?: NoteTemplate; body?: string; tags?: string[]; by?: string }; result: { note: Note } };
  /** Any of title, body, tags, pinned; `etag` (the If-Match) is compared with the file's; `by` becomes updatedBy. */
  "notes.update": { args: { id: string; etag?: string; title?: string; body?: string; tags?: string[]; pinned?: boolean; by?: string }; result: { note: Note } };
  /** Moves the note to the project's `.trash/`. */
  "notes.trash": { args: { id: string }; result: { ok: true } };
  "notes.restore": { args: { id: string }; result: { note: Note } };
  "notes.versions": { args: { id: string }; result: { items: NoteVersion[] } };
  "notes.version.restore": { args: { id: string; ts: number; etag?: string; by?: string }; result: { note: Note } };
  /** Moves a staged upload (the server checked and staged it) into the project's `assets/`. */
  "notes.image": { args: { staged: string; project?: string }; result: NoteImage };
  /** Turns a checklist line into a task (`kind=item`) and writes its `(T-n)` into the note. */
  "notes.item.task": { args: { id: string; key: string; cwd?: string; by: string }; result: { task: Task } };
  "notes.decision.brain": { args: { id: string; key: string }; result: { added: boolean; text: string } };
  "notes.summarise": { args: { id: string }; result: { title: string; text: string; truncated: boolean } };
  "notes.promote": { args: { id: string; kind: "research" | "plan"; cwd: string }; result: { path: string; task: Task } };
  /** Keeps one passage the owner spoke into the note, unchanged. */
  "notes.voice.add": { args: { id: string; text: string }; result: { ok: true } };
}
