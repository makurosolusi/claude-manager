// The note that is open on the Notes page: its text, its etag, the autosave and what a conflict needs. Written once for the page.
import { useCallback, useEffect, useRef, useState } from "react";
import type { Note, SpokenPassage } from "../../notes/notes.types.ts";
import { createAutosave, type Autosave, type NotePatch, type SaveState } from "./notes.autosave.ts";
import { addSpoken, ANY_VERSION, createNote, getNote, isConflict, saveNote, type NoteReply } from "./notes.client.ts";
import { whyFailed } from "./workspace.files.ts";

export interface OpenNote {
  note: Note | null;
  /** The text as the owner has it now (the editor owns it between saves). */
  body: string;
  title: string;
  loading: boolean;
  loadError: string | null;
  save: SaveState;
  saveError: string | null;
  /** Changes whenever the editor must load `body` again (another version came in); the page keys the editor on it. */
  rev: number;
  /** Records an edit (text, title, tags or pin); it is saved after a short pause. */
  edit: (patch: NotePatch) => void;
  /** Saves what is pending; true when nothing is left unsaved (false after a conflict or an error). */
  flush: () => Promise<boolean>;
  /** Takes a note the host answered with (a version restore): becomes the text and the etag, and the editor loads it again. */
  adopt: (r: NoteReply) => void;
  /** Reads the note from disk and adopts it (drops unsaved edits). */
  reload: () => Promise<void>;
  /** After a conflict: saves the owner's edits over what is on disk. */
  keepMine: () => Promise<void>;
  /** Keeps words the owner spoke into the note as its original text; rejects when the host did not keep them. */
  keepSpoken: (text: string) => Promise<void>;
}

/** `next` as the note on screen: the answer to a write leaves `recording`, `kind` and `spoken` out, so the same note keeps the ones it had. */
export const keepRecording = (cur: Note | null, next: Note): Note =>
  (cur?.id === next.id ? { ...next, recording: next.recording ?? cur.recording, kind: next.kind ?? cur.kind, spoken: next.spoken ?? cur.spoken } : next);

/** `note` with a passage the host has just kept: its original text shows without reading the note (and the editor) again. */
export const withSpoken = (note: Note, passage: SpokenPassage): Note =>
  ({ ...note, kind: note.recording ? "recording" : "voice", spoken: [...(note.spoken ?? []), passage] });

/** A note that is not stored yet: `onStored` gets its id once the first letter made it. */
export interface NoteDraft { project: string; onStored: (id: string) => void }

/** The blank note a draft shows until it is stored; no id says "not stored". */
const blankNote = (project: string): Note => {
  const now = new Date().toISOString();
  return { id: "", project, path: "", title: "", tags: [], pinned: false, template: "none", created: now, updated: now, body: "", etag: "" };
};

/** True when a draft with this text is worth storing: a letter in the title or the body. */
export const hasText = (p: NotePatch): boolean => !!(p.title?.trim() || p.body?.trim());

/** Saves a draft: the first save creates the note (once), the later ones change it. `stored` gets every answer, and whether it is the first. */
export function draftSaver(project: string, stored: (note: Note, first: boolean) => void, io = { createNote, saveNote }): (patch: NotePatch, etag: string) => Promise<{ etag: string }> {
  let id: string | null = null;
  return async (patch, etag) => {
    const first = id === null;
    if (first && !hasText(patch)) return { etag }; // written and taken back before it was stored
    const out = id === null
      ? await io.createNote({ project, ...(patch.title?.trim() ? { title: patch.title } : {}), ...(patch.body?.trim() ? { body: patch.body } : {}) })
      : await io.saveNote(id, patch, etag);
    id = out.note.id;
    stored(out.note, first);
    return { etag: out.etag };
  };
}

/** Opens note `id` (null: none, or the new note `draft`). Edits save on their own after a short pause, a draft's first letter at once; leaving the note saves what is pending. */
export function useOpenNote(id: string | null, draft?: NoteDraft): OpenNote {
  const [note, setNote] = useState<Note | null>(null);
  const [body, setBody] = useState("");
  const [title, setTitle] = useState("");
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [save, setSave] = useState<SaveState>("saved");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [rev, setRev] = useState(0);
  const auto = useRef<Autosave | null>(null);
  const idRef = useRef<string | null>(null);

  /** `read`: a full read of the note, which also says what it no longer has (privacy mode takes the spoken words away). */
  const take = useCallback((r: NoteReply, read = false) => {
    setNote((cur) => (read ? r.note : keepRecording(cur, r.note))); setBody(r.note.body); setTitle(r.note.title); setRev((n) => n + 1);
    auto.current?.reset(r.etag);
  }, []);
  const adopt = useCallback((r: NoteReply) => take(r), [take]);
  const draftProject = draft?.project;
  const onStored = useRef(draft?.onStored);
  onStored.current = draft?.onStored;

  useEffect(() => {
    idRef.current = id;
    auto.current = null;
    setNote(null); setLoadError(null); setSave("saved"); setSaveError(null);
    if (!id && draftProject !== undefined) {
      let alive = true;
      const mine = createAutosave(ANY_VERSION, {
        save: draftSaver(draftProject, (n, first) => {
          if (!alive) return;
          idRef.current = n.id;
          setNote((cur) => keepRecording(cur, n));
          if (first) onStored.current?.(n.id);
        }),
        isConflict, anyVersion: ANY_VERSION,
        onState: (s, error) => { if (alive) { setSave(s); setSaveError(error ?? null); } },
      });
      auto.current = mine;
      setBody(""); setTitle(""); setNote(blankNote(draftProject));
      return () => { alive = false; void mine.flush().finally(() => mine.dispose()); };
    }
    if (!id) return;
    let alive = true;
    let mine: Autosave | null = null;
    setLoading(true);
    getNote(id).then((r) => {
      if (!alive) return;
      mine = createAutosave(r.etag, {
        save: async (patch, etag) => { const out = await saveNote(id, patch, etag); if (alive) setNote((cur) => keepRecording(cur, out.note)); return { etag: out.etag }; },
        isConflict, anyVersion: ANY_VERSION,
        onState: (s, error) => { if (alive) { setSave(s); setSaveError(error ?? null); } },
      });
      auto.current = mine;
      take(r, true);
    }, (e: unknown) => alive && setLoadError(whyFailed(e))).finally(() => alive && setLoading(false));
    // Leaving the note (another note, another page) saves what is pending first, then stops the autosave.
    return () => { alive = false; const m = mine; if (m) void m.flush().finally(() => m.dispose()); };
  }, [id, take, draftProject]);

  const edit = useCallback((patch: NotePatch) => {
    if (patch.body !== undefined) setBody(patch.body);
    if (patch.title !== undefined) setTitle(patch.title);
    if (!idRef.current && !hasText(patch) && auto.current?.state() === "saved") return; // nothing written yet: nothing to store
    auto.current?.edit(patch);
    if (!idRef.current) void auto.current?.flush(); // a draft is stored from its first letter
  }, []);
  const flush = useCallback(async () => { await auto.current?.flush(); return auto.current?.state() === "saved"; }, []);
  const reload = useCallback(async () => { if (idRef.current) take(await getNote(idRef.current), true); }, [take]);
  const keepMine = useCallback(async () => { await auto.current?.keepMine(); }, []);
  const keepSpoken = useCallback(async (text: string) => {
    if (!idRef.current) await flush(); // a draft: the words just put in the text store it
    const at = idRef.current;
    if (!at) { if (draftProject === undefined) return; throw new Error("The note is not stored yet."); }
    await addSpoken(at, text);
    setNote((cur) => (cur?.id === at ? withSpoken(cur, { at: Date.now(), text }) : cur));
  }, [flush, draftProject]);

  return { note, body, title, loading, loadError, save, saveError, rev, edit, flush, adopt, reload, keepMine, keepSpoken };
}
