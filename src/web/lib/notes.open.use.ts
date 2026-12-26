// The note that is open on the Notes page: its text, its etag, the autosave and what a conflict needs. Written once for the page.
import { useCallback, useEffect, useRef, useState } from "react";
import { words } from "../../lang/lang.ts";
import type { Note, SpokenPassage } from "../../notes/notes.types.ts";
import { createAutosave, type Autosave, type NotePatch, type SaveState } from "./notes.autosave.ts";
import { addSpoken, ANY_VERSION, createNote, getNote, isConflict, saveNote, type NoteReply } from "./notes.client.ts";
import { heldKey, hold, peek } from "./api.store.ts";
import { startVisiblePoll } from "./poll.visible.ts";
import { FilesError, whyFailed } from "./workspace.files.ts";

const SAY = words({ notStored: "The note is not stored yet." }, { notStored: "Catatan belum tersimpan." });

export interface OpenNote {
  note: Note | null;
  /** The text as the owner has it now (the editor owns it between saves). */
  body: string;
  title: string;
  loading: boolean;
  loadError: string | null;
  /** The load failed because there is no such note. */
  loadGone?: boolean;
  /** Reads the note again after a failed load. */
  retry?: () => void;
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

/** Text a closed note could not store (the service was off), by note id ("" for the new note), with the version it was written on. Taken back when that note opens again. */
export interface Unstored { title: string; body: string; etag: string }
const unstored = new Map<string, Unstored>();
const DRAFT_KEY = "";
/** True while the words of a new note wait to be stored. */
export const draftWaits = (kept: ReadonlyMap<string, Unstored> = unstored): boolean => kept.has(DRAFT_KEY);
/** The kept text of note `key`, once; null when the note changed since (the newer text wins). */
export function takeUnstored(key: string, etag: string, kept: Map<string, Unstored> = unstored): Unstored | null {
  const was = kept.get(key);
  kept.delete(key);
  return was?.etag === etag ? was : null;
}

/** Closing a note: saves what is pending; what could not be stored is kept for the next opening. */
export async function leaveNote(auto: Pick<Autosave, "flush" | "state" | "dispose">, words: () => Unstored & { key: string }, kept: Map<string, Unstored> = unstored): Promise<void> {
  await auto.flush();
  if (auto.state() === "error") { const { key, ...rest } = words(); if (hasText(rest)) kept.set(key, rest); }
  auto.dispose();
}

/** How often a note shown from an earlier visit is read again until the host answers. */
const REREAD_MS = 5_000;
/** A note as it was last read, held between visits. */
const heldName = (id: string): string => `page:notes.open?id=${encodeURIComponent(id)}`;
const heldNote = (id: string | null): NoteReply | undefined => (id ? (peek(heldKey(heldName(id)))?.data as NoteReply | undefined) : undefined);
/** Without the spoken words: privacy mode takes them away, so they are only shown from a read. */
function holdNote(id: string, { note: { spoken: _, ...note }, etag }: NoteReply): void {
  hold(heldName(id), { note, etag });
}

/** Opens note `id` (null: none, or the new note `draft`). Edits save on their own after a short pause, a draft's first letter at once; leaving the note saves what is pending. */
export function useOpenNote(id: string | null, draft?: NoteDraft): OpenNote {
  const [first] = useState(() => heldNote(id));
  const [note, setNote] = useState<Note | null>(first?.note ?? null);
  const [body, setBody] = useState(first?.note.body ?? "");
  const [title, setTitle] = useState(first?.note.title ?? "");
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadGone, setLoadGone] = useState(false);
  const [tries, setTries] = useState(0);
  const retry = useCallback(() => setTries((n) => n + 1), []);
  const [save, setSave] = useState<SaveState>("saved");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [rev, setRev] = useState(0);
  const auto = useRef<Autosave | null>(null);
  const idRef = useRef<string | null>(null);
  const text = useRef({ title: "", body: "" }); // the text as he has it now, for when the note closes before it is stored
  /** Edits made on a held note before its read landed: nothing is saved without the version the host has. */
  const early = useRef<{ patch: NotePatch | null }>({ patch: null });
  const reading = useRef<Promise<void>>(undefined);

  /** `read`: a full read of the note, which also says what it no longer has (privacy mode takes the spoken words away). */
  const take = useCallback((r: NoteReply, read = false) => {
    setNote((cur) => (read ? r.note : keepRecording(cur, r.note))); setBody(r.note.body); setTitle(r.note.title); setRev((n) => n + 1);
    text.current = { title: r.note.title, body: r.note.body };
    auto.current?.reset(r.etag);
    if (idRef.current) holdNote(idRef.current, r);
  }, []);
  const adopt = useCallback((r: NoteReply) => take(r), [take]);
  const draftProject = draft?.project;
  const onStored = useRef(draft?.onStored);
  onStored.current = draft?.onStored;

  useEffect(() => {
    idRef.current = id;
    auto.current = null;
    const was = heldNote(id);
    const unread = (early.current = { patch: null as NotePatch | null });
    reading.current = undefined;
    text.current = { title: was?.note.title ?? "", body: was?.note.body ?? "" };
    setNote(was?.note ?? null); setLoadError(null); setLoadGone(false); setSave("saved"); setSaveError(null);
    if (was) { setBody(was.note.body); setTitle(was.note.title); setRev((n) => n + 1); }
    if (!id && draftProject !== undefined) {
      let alive = true, at = DRAFT_KEY, version = ANY_VERSION;
      const mine = createAutosave(ANY_VERSION, {
        save: draftSaver(draftProject, (n, first) => {
          at = n.id; version = n.etag;
          if (!alive) return;
          idRef.current = n.id;
          setNote((cur) => keepRecording(cur, n));
          if (first) onStored.current?.(n.id);
        }),
        isConflict, anyVersion: ANY_VERSION,
        onState: (s, error) => { if (alive) { setSave(s); setSaveError(error ?? null); } },
      });
      auto.current = mine;
      const back = takeUnstored(DRAFT_KEY, ANY_VERSION);
      text.current = { title: back?.title ?? "", body: back?.body ?? "" };
      setBody(text.current.body); setTitle(text.current.title); setNote(blankNote(draftProject)); setRev((n) => n + 1);
      if (back) { mine.edit(text.current); void mine.flush(); }
      return () => { alive = false; const words = text.current; void leaveNote(mine, () => ({ key: at, ...words, etag: version })); };
    }
    if (!id) return;
    let alive = true;
    let mine: Autosave | null = null;
    let version = was?.etag ?? "";
    let left = text.current;
    let stop: (() => void) | undefined;
    const leave = (auto: Autosave) => void leaveNote(auto, () => ({ key: id, ...left, etag: version }));
    setLoading(!was);
    const landed = (r: NoteReply) => {
      stop?.();
      const patch = unread.patch;
      // Words he typed on the held copy were written on its version: a note changed since answers with a conflict, not an overwrite.
      version = patch ? was!.etag : r.etag;
      mine = createAutosave(version, {
        save: async (patch, etag) => { const out = await saveNote(id, patch, etag); version = out.etag; holdNote(id, out); if (alive) setNote((cur) => keepRecording(cur, out.note)); return { etag: out.etag }; },
        isConflict, anyVersion: ANY_VERSION,
        onState: (s, error) => { if (alive) { setSave(s); setSaveError(error ?? null); } },
      });
      const back = takeUnstored(id, r.etag);
      if (!alive) { if (patch) { mine.edit(back ? { ...left, ...patch } : patch); leave(mine); } return; }
      auto.current = mine;
      if (patch) {
        const { body: _b, title: _t, ...rest } = patch;
        setNote({ ...r.note, ...rest });
        mine.edit(back ? { ...text.current, ...patch } : patch);
        return;
      }
      // The same words stay as they stand: the editor is not loaded again.
      if (was && r.note.body === was.note.body && r.note.title === was.note.title) { setNote(r.note); holdNote(id, r); }
      else take(r, true);
      if (back) { const { title, body } = back; setTitle(title); setBody(body); text.current = { title, body }; mine.edit(text.current); }
    };
    const failed = (e: unknown) => {
      const gone = e instanceof FilesError && e.status === 404;
      if (!alive) { if (unread.patch) unstored.set(id, { ...left, etag: version }); return; }
      if (was && !gone) return void (stop ??= startVisiblePoll(() => getNote(id).then((r) => { if (alive && !mine) landed(r); }, failed), REREAD_MS));
      stop?.();
      if (was) { hold(heldName(id), null); setNote(null); }
      setLoadError(whyFailed(e)); setLoadGone(gone);
    };
    reading.current = getNote(id).then(landed, failed).finally(() => alive && setLoading(false));
    // Leaving the note (another note, another page) saves what is pending first, then stops the autosave.
    return () => {
      alive = false; stop?.(); left = text.current;
      const cur = heldNote(id);
      // What he typed stands there when he comes back at once, while the save is still on its way.
      if (cur && mine?.state() !== "conflict") holdNote(id, { note: { ...cur.note, ...left }, etag: cur.etag });
      if (mine) leave(mine);
    };
  }, [id, take, draftProject, tries]);

  const edit = useCallback((patch: NotePatch) => {
    if (patch.body !== undefined) setBody(patch.body);
    if (patch.title !== undefined) setTitle(patch.title);
    text.current = { title: patch.title ?? text.current.title, body: patch.body ?? text.current.body };
    if (idRef.current && !auto.current) { early.current.patch = { ...early.current.patch, ...patch }; setSave("dirty"); return; }
    if (!idRef.current && !hasText(patch) && auto.current?.state() === "saved") return; // nothing written yet: nothing to store
    auto.current?.edit(patch);
    if (!idRef.current) void auto.current?.flush(); // a draft is stored from its first letter
  }, []);
  const flush = useCallback(async () => { await reading.current; await auto.current?.flush(); return auto.current?.state() === "saved"; }, []);
  const reload = useCallback(async () => { await reading.current; if (idRef.current) take(await getNote(idRef.current), true); }, [take]);
  const keepMine = useCallback(async () => { await auto.current?.keepMine(); }, []);
  const keepSpoken = useCallback(async (text: string) => {
    if (!idRef.current) await flush(); // a draft: the words just put in the text store it
    const at = idRef.current;
    if (!at) { if (draftProject === undefined) return; throw new Error(SAY().notStored); }
    await addSpoken(at, text);
    setNote((cur) => (cur?.id === at ? withSpoken(cur, { at: Date.now(), text }) : cur));
  }, [flush, draftProject]);

  return { note, body, title, loading, loadError, loadGone, retry, save, saveError, rev, edit, flush, adopt, reload, keepMine, keepSpoken };
}
