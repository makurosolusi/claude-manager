// The note that is open on the Notes page: its text, its etag, the autosave and what a conflict needs. Written once for the page.
import { useCallback, useEffect, useRef, useState } from "react";
import type { Note } from "../../notes/notes.types.ts";
import { createAutosave, type Autosave, type NotePatch, type SaveState } from "./notes.autosave.ts";
import { ANY_VERSION, getNote, isConflict, saveNote, type NoteReply } from "./notes.client.ts";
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
}

/** `next` as the note on screen: the answer to a write leaves `recording` out, so the same note keeps the one it had. */
export const keepRecording = (cur: Note | null, next: Note): Note =>
  (!next.recording && cur?.id === next.id && cur.recording ? { ...next, recording: cur.recording } : next);

/** Opens note `id` (null: none). Edits save on their own after a short pause; leaving the note saves what is pending. */
export function useOpenNote(id: string | null): OpenNote {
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

  const take = useCallback((r: NoteReply) => {
    setNote((cur) => keepRecording(cur, r.note)); setBody(r.note.body); setTitle(r.note.title); setRev((n) => n + 1);
    auto.current?.reset(r.etag);
  }, []);

  useEffect(() => {
    idRef.current = id;
    auto.current = null;
    setNote(null); setLoadError(null); setSave("saved"); setSaveError(null);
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
      take(r);
    }, (e: unknown) => alive && setLoadError(whyFailed(e))).finally(() => alive && setLoading(false));
    // Leaving the note (another note, another page) saves what is pending first, then stops the autosave.
    return () => { alive = false; const m = mine; if (m) void m.flush().finally(() => m.dispose()); };
  }, [id, take]);

  const edit = useCallback((patch: NotePatch) => {
    if (patch.body !== undefined) setBody(patch.body);
    if (patch.title !== undefined) setTitle(patch.title);
    auto.current?.edit(patch);
  }, []);
  const flush = useCallback(async () => { await auto.current?.flush(); return auto.current?.state() === "saved"; }, []);
  const reload = useCallback(async () => { if (idRef.current) take(await getNote(idRef.current)); }, [take]);
  const keepMine = useCallback(async () => { await auto.current?.keepMine(); }, []);

  return { note, body, title, loading, loadError, save, saveError, rev, edit, flush, adopt: take, reload, keepMine };
}
