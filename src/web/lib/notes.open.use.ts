// The note that is open on the Notes page: its text, its etag, the autosave and what a conflict needs. Written once for the page.
import { useCallback, useEffect, useRef, useState } from "react";
import { words } from "../../lang/lang.ts";
import type { Note, SpokenPassage } from "../../notes/notes.types.ts";
import { createAutosave, type Autosave, type NotePatch, type SaveState } from "./notes.autosave.ts";
import { addSpoken, ANY_VERSION, createNote, getNote, isConflict, saveNote, type NoteReply } from "./notes.client.ts";
import { heldKey, hold, peek } from "./api.store.ts";
import { listError } from "./notes.list.use.ts";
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
  /** The note is shown from an earlier visit and its read has not landed: it can be read, not changed. */
  unread?: boolean;
  /** Why that read has not landed yet, in the owner's words; it is tried again. */
  away?: string | null;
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

/** Text a closed note could not store (the service was off, or the note changed meanwhile), by note id ("" for the new note), with the version it was written on. Taken back when that note opens again. */
export interface Unstored { title: string; body: string; etag: string }
const unstored = new Map<string, Unstored>();
const DRAFT_KEY = "";
/** True while the words of a new note wait to be stored. */
export const draftWaits = (kept: ReadonlyMap<string, Unstored> = unstored): boolean => kept.has(DRAFT_KEY);
/** The kept text of note `key`, once; `changed`: the note is no longer the version (`etag`) it was written on, so he must choose. */
export function takeUnstored(key: string, etag: string, kept: Map<string, Unstored> = unstored): (Unstored & { changed: boolean }) | null {
  const was = kept.get(key);
  kept.delete(key);
  return was ? { ...was, changed: was.etag !== etag } : null;
}
/** True when `a` and `b` are the same words as the host stores them (it trims the title). */
const sameWords = (a: Pick<Unstored, "title" | "body">, b: Pick<Unstored, "title" | "body">): boolean =>
  a.body === b.body && a.title.replace(/\s+/g, " ").trim() === b.title;

/** Closing a note: saves what is pending; what could not be stored is kept for the next opening. */
export async function leaveNote(auto: Pick<Autosave, "flush" | "state" | "dispose">, words: () => Unstored & { key: string }, kept: Map<string, Unstored> = unstored): Promise<void> {
  await auto.flush();
  if (auto.state() === "error" || auto.state() === "conflict") { const { key, ...rest } = words(); if (hasText(rest)) kept.set(key, rest); }
  auto.dispose();
}

/** The longest a note that opens again waits for the save of its last visit, so a hung save never blocks reading. */
const LEAVING_WAIT_MS = 10_000;
/** The saves still running for closed notes, by note id. */
const leaving = new Map<string, Promise<void>>();
/** `leaveNote`, remembered until it is done when there is something to save. */
function leave(key: string, auto: Autosave, words: () => Unstored & { key: string }): void {
  const saving = auto.state() !== "saved";
  const done = leaveNote(auto, words);
  if (!saving) return;
  leaving.set(key, done);
  void done.finally(() => { if (leaving.get(key) === done) leaving.delete(key); });
}
/** Reads note `id` once the save of its last visit is done, so what that save could not store is given back on this opening. */
async function readAfterLeaving(id: string, before: Promise<void>): Promise<NoteReply> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([before, new Promise<void>((resolve) => { timer = setTimeout(resolve, LEAVING_WAIT_MS); })]);
  clearTimeout(timer);
  return getNote(id);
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
  const version = useRef({ etag: "" }); // the version his text stands on; every opening has its own, so a late save can't touch the next one's
  const [unread, setUnread] = useState(!!first);
  const [away, setAway] = useState<string | null>(null);
  const reading = useRef<Promise<void>>(undefined);

  /** `read`: a full read of the note, which also says what it no longer has (privacy mode takes the spoken words away). */
  const take = useCallback((r: NoteReply, read = false) => {
    setNote((cur) => (read ? r.note : keepRecording(cur, r.note))); setBody(r.note.body); setTitle(r.note.title); setRev((n) => n + 1);
    text.current = { title: r.note.title, body: r.note.body };
    auto.current?.reset(r.etag);
    version.current.etag = r.etag;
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
    setUnread(!!was); setAway(null);
    reading.current = undefined;
    text.current = { title: was?.note.title ?? "", body: was?.note.body ?? "" };
    setNote(was?.note ?? null); setLoadError(null); setLoadGone(false); setSave("saved"); setSaveError(null);
    if (was) { setBody(was.note.body); setTitle(was.note.title); setRev((n) => n + 1); }
    if (!id && draftProject !== undefined) {
      let alive = true, at = DRAFT_KEY;
      const on = version.current = { etag: ANY_VERSION };
      const mine = createAutosave(ANY_VERSION, {
        save: draftSaver(draftProject, (n, first) => {
          at = n.id; on.etag = n.etag;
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
      return () => { alive = false; const words = text.current; leave(at, mine, () => ({ key: at, ...words, etag: on.etag })); };
    }
    if (!id) return;
    let alive = true;
    let mine: Autosave | null = null;
    const on = version.current = { etag: "" };
    let stop: (() => void) | undefined;
    setLoading(!was);
    const landed = (r: NoteReply) => {
      if (!alive) return;
      stop?.();
      const kept = takeUnstored(id, r.etag);
      const back = kept && !sameWords(kept, r.note) ? kept : null; // what is stored by now needs no second save, and no choice
      const { title, body } = back ?? r.note;
      // The same words stay as they stand: the editor is not loaded again.
      if (was && body === text.current.body && title === text.current.title) { setNote(r.note); holdNote(id, r); }
      else take(r, true);
      // His words save on the version they were written on: when the note changed since, the host refuses and he chooses.
      on.etag = back?.etag ?? r.etag;
      mine = createAutosave(on.etag, {
        save: async (patch, etag) => { const out = await saveNote(id, patch, etag); on.etag = out.etag; holdNote(id, out); if (alive) setNote((cur) => keepRecording(cur, out.note)); return { etag: out.etag }; },
        isConflict, anyVersion: ANY_VERSION,
        onState: (s, error) => { if (alive) { setSave(s); setSaveError(error ?? null); } },
      });
      auto.current = mine;
      setUnread(false); setAway(null);
      if (back) {
        setTitle(title); setBody(body); text.current = { title, body }; mine.edit(text.current);
        if (back.changed) void mine.flush(); // asks at once
      }
    };
    const failed = (e: unknown) => {
      if (!alive) return;
      const gone = e instanceof FilesError && e.status === 404;
      if (was && !gone) { setAway(listError(e, false)); stop ??= startVisiblePoll(() => getNote(id).then((r) => { if (!mine) landed(r); }, failed), REREAD_MS); return; }
      stop?.();
      if (was) { hold(heldName(id), null); setNote(null); }
      setLoadError(whyFailed(e)); setLoadGone(gone);
    };
    const before = leaving.get(id);
    reading.current = (before ? readAfterLeaving(id, before) : getNote(id)).then(landed, failed).finally(() => alive && setLoading(false));
    // Leaving the note (another note, another page) saves what is pending first, then stops the autosave.
    return () => {
      alive = false; stop?.();
      if (!mine) return; // never read this time: nothing could be typed
      const cur = heldNote(id), left = text.current;
      // What he typed stands there when he comes back at once, while the save is still on its way.
      if (cur) holdNote(id, { note: { ...cur.note, ...left }, etag: cur.etag });
      leave(id, mine, () => ({ key: id, ...left, etag: on.etag }));
    };
  }, [id, take, draftProject, tries]);

  const edit = useCallback((patch: NotePatch) => {
    if (idRef.current && !auto.current) return; // not read yet: there is no version to save on
    if (patch.body !== undefined) setBody(patch.body);
    if (patch.title !== undefined) setTitle(patch.title);
    text.current = { title: patch.title ?? text.current.title, body: patch.body ?? text.current.body };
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

  return { note, body, title, loading, loadError, loadGone, retry, unread, away, save, saveError, rev, edit, flush, adopt, reload, keepMine, keepSpoken };
}
