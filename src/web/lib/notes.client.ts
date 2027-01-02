// Reads and writes of the Notes page (/api/notes). The host is the only writer of note files; this is the page's side of that API.
import { words } from "../../lang/lang.ts";
import { NOTE_IMAGE_MAX_BYTES, type Note, type NoteImage, type NotesListArgs, type NotesPage, type NoteTemplate, type NoteVersion } from "../../notes/notes.types.ts";
import type { Task } from "../../tasks/tasks.types.ts";
import { withQuery } from "./api.client.ts";
import { getSession, loadSession } from "./api.write.ts";
import { whileUploading } from "./uploads.busy.ts";
import { smallCopy } from "./workspace.attach.ts";
import { apiJson, FilesError } from "./workspace.files.ts";

export const NOTES_PATH = "/api/notes";
/** The If-Match of a write that has no version to check: the API accepts `*` as "overwrite". */
export const ANY_VERSION = "*";
const CONFLICT = 409;
const SAY = words(
  { imageNotSaved: (status: number, why: string) => `The image was not saved (${status} ${why}).` },
  { imageNotSaved: (status, why) => `Gambar tidak tersimpan (${status} ${why}).` },
);

/** What a note read or write answers: the note, and its etag (the If-Match of the next save). */
export interface NoteReply { note: Note; etag: string }

const enc = encodeURIComponent;
const post = <T>(path: string, json: unknown = {}) => apiJson<T>("POST", path, { json, headers: { "If-Match": ANY_VERSION } });

/** True when a save lost to a newer version of the note (HTTP 409): the file changed since the etag was read. */
export const isConflict = (e: unknown): boolean => e instanceof FilesError && e.status === CONFLICT;

/** One page of notes: `project` is a project folder (a workspace root id) or `_global`; none = every project. */
export const listNotes = (q: NotesListArgs) =>
  apiJson<NotesPage>("GET", withQuery(NOTES_PATH, { project: q.project, tag: q.tag, by: q.by, kind: q.kind, author: q.author, pinned: q.pinned === undefined ? undefined : String(q.pinned), q: q.q, trashed: q.trashed ? "true" : undefined, limit: q.limit, offset: q.offset }));
export const getNote = (id: string) => apiJson<NoteReply>("GET", `${NOTES_PATH}/${enc(id)}`);
export const createNote = (input: { project?: string; title?: string; template?: NoteTemplate; body?: string; tags?: string[] }) => post<NoteReply>(NOTES_PATH, input);
/** Saves title, body, tags or pin with the etag you read; a 409 (see `isConflict`) means the note changed since. */
export const saveNote = (id: string, patch: { title?: string; body?: string; tags?: string[]; pinned?: boolean }, etag: string, keepalive = false) =>
  apiJson<NoteReply>("PUT", `${NOTES_PATH}/${enc(id)}`, { json: patch, headers: { "If-Match": etag }, keepalive });
export const trashNote = (id: string) => post<{ ok: true }>(`${NOTES_PATH}/${enc(id)}/trash`);
export const restoreNote = (id: string) => post<NoteReply>(`${NOTES_PATH}/${enc(id)}/restore`);
export const noteVersions = (id: string) => apiJson<{ items: NoteVersion[] }>("GET", `${NOTES_PATH}/${enc(id)}/history`);
export const restoreVersion = (id: string, ts: number, etag: string) =>
  apiJson<NoteReply>("POST", `${NOTES_PATH}/${enc(id)}/versions/${ts}/restore`, { json: {}, headers: { "If-Match": etag } });
/** Keeps what was spoken into the note as its original text; the words themselves go in through the editor. */
export const addSpoken = (id: string, text: string) => post<{ ok: true }>(`${NOTES_PATH}/${enc(id)}/voice`, { text });
/** Turns the checklist line `key` into a task (once); `cwd` is the project folder (a workspace root id). */
export const itemToTask = (id: string, key: string, cwd?: string) => post<{ task: Task }>(`${NOTES_PATH}/${enc(id)}/items/${enc(key)}/task`, cwd ? { cwd } : {});
export const decisionToBrain = (id: string, key: string) => post<{ added: boolean; text: string }>(`${NOTES_PATH}/${enc(id)}/decisions/${enc(key)}/brain`);
/** The note's text (cut at 8,000 characters) as the message to send a manager. */
export const summariseNote = (id: string) => post<{ title: string; text: string; truncated: boolean }>(`${NOTES_PATH}/${enc(id)}/summarise`);
export const promoteNote = (id: string, kind: "research" | "plan", cwd: string) => post<{ path: string; task: Task }>(`${NOTES_PATH}/${enc(id)}/promote`, { kind, cwd });

/** Uploads a pasted or dropped image (raw bytes, scaled down when over the note limit) to the note folder of `project`; resolves with the URL to put in the note. */
export async function uploadNoteImage(file: Blob, project?: string, fetcher: typeof fetch = fetch): Promise<NoteImage> {
  const token = (getSession() ?? (await loadSession())).token;
  const send = async () => {
    // Only a picked or pasted file can be this large, and it has the name the shrinker keeps.
    const body = file.size > NOTE_IMAGE_MAX_BYTES ? await smallCopy(file as File, undefined, NOTE_IMAGE_MAX_BYTES) : file;
    return fetcher(withQuery(`${NOTES_PATH}/assets`, { project }), { method: "POST", headers: { "Content-Type": body.type || "application/octet-stream", ...(token ? { "X-CM-Token": token } : {}) }, body });
  };
  const res = await whileUploading(send());
  const body = (await res.json().catch(() => ({}))) as Partial<NoteImage> & { error?: string };
  if (!res.ok || !body.url) throw new Error(body.error ?? SAY().imageNotSaved(res.status, res.statusText));
  return body as NoteImage;
}
