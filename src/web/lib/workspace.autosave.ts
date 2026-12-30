import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { EditorHandle } from "@/components/workspace.monaco.ts";
import { words } from "../../lang/lang.ts";
import { clearClaude, noteDiskChange, publishSave } from "./workspace.badges.ts";
import { useFsEvents } from "./workspace.fs.ts";
import { FilesError, readText, saveText, whyFailed } from "./workspace.files.ts";

export type SaveState = "saved" | "unsaved" | "saving" | "conflict" | "error";
export type SaveAction =
  | { type: "edit"; dirty: boolean }
  | { type: "saveStart" }
  | { type: "saved"; dirty: boolean }
  | { type: "conflict" }
  | { type: "failed" }
  /** The file changed on disk and its etag differs from the one we hold. */
  | { type: "external" }
  /** The owner chose Use disk version (dirty false) or Keep mine (dirty true). */
  | { type: "resolved"; dirty: boolean };

/** Every save-state transition; a conflict only ends through `resolved`, so autosave stays stopped until the owner chooses. */
export function saveReducer(s: SaveState, a: SaveAction): SaveState {
  switch (a.type) {
    case "edit": return s === "conflict" || s === "saving" ? s : a.dirty ? "unsaved" : "saved";
    case "saveStart": return s === "unsaved" || s === "error" ? "saving" : s;
    case "saved": return s === "saving" ? (a.dirty ? "unsaved" : "saved") : s;
    case "conflict": return "conflict";
    case "failed": return s === "saving" ? "error" : s;
    case "external": return s === "saved" ? s : "conflict";
    case "resolved": return s === "conflict" ? (a.dirty ? "unsaved" : "saved") : s;
  }
}

/** A failed save in the owner's words; a 404 means the file was deleted on disk, so the next save must recreate it (`If-Match: *`). */
export function describeSaveFailure(e: unknown): { deleted: boolean; message: string } {
  if (e instanceof FilesError && e.status === 404) return { deleted: true, message: deletedNote() };
  return { deleted: false, message: whyFailed(e) };
}
const SAY = words({ deleted: "file was deleted, saving recreates it" }, { deleted: "file sudah dihapus, menyimpan akan membuatnya lagi" });
export const deletedNote = (): string => SAY().deleted;

export const AUTOSAVE_MS = 800;
/** The server closes an autosave burst after this much quiet (src/server/workspace.autosave.marks.ts AFTER_MS), so a new edit id starts then. */
const BURST_MS = 15_000;
/** Browsers cap a keepalive request body at 64 KiB. */
const KEEPALIVE_MAX = 64 * 1024;
const encoder = new TextEncoder();

interface Disk { text: string; etag: string }
interface Args { root: string; path: string; handle: RefObject<EditorHandle | null>; host: RefObject<HTMLElement | null>; initial: Disk; ready: boolean; active: boolean }

/** Autosave for one open text file: 800 ms after the last edit, plus a flush on blur, tab switch, panel close and page hide. */
export function useAutosave({ root, path, handle, host, initial, ready, active }: Args) {
  const [state, setState] = useState<SaveState>("saved");
  const [error, setError] = useState<string | null>(null);
  const [deleted, setDeleted] = useState(false);
  const [disk, setDisk] = useState<Disk | null>(null);
  const [untracked, setUntracked] = useState(false);
  const st = useRef<SaveState>("saved");
  const etag = useRef(initial.etag);
  const saved = useRef(initial.text);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const edit = useRef({ id: crypto.randomUUID(), at: 0 });
  const recheck = useRef(false);
  const diskRef = useRef<Disk | null>(null);

  const send = useCallback((a: SaveAction) => {
    st.current = saveReducer(st.current, a);
    setState(st.current);
  }, []);
  const setDiskBoth = (d: Disk | null) => { diskRef.current = d; setDisk(d); };

  const save = useCallback(async (match: string, keepalive = false) => {
    const h = handle.current;
    if (!h || (st.current !== "unsaved" && st.current !== "error")) return;
    const text = h.getValue();
    const now = Date.now();
    if (now - edit.current.at > BURST_MS) edit.current.id = crypto.randomUUID();
    edit.current.at = now;
    send({ type: "saveStart" });
    setError(null);
    setDeleted(false);
    try {
      const r = await saveText(root, path, text, match, { editId: edit.current.id, keepalive: keepalive && encoder.encode(JSON.stringify({ text })).length <= KEEPALIVE_MAX });
      etag.current = r.etag;
      saved.current = text;
      setUntracked(!r.tracked);
      send({ type: "saved", dirty: h.getValue() !== text });
    } catch (e) {
      if (e instanceof FilesError && e.status === 409 && e.code === "changed-since") {
        send({ type: "conflict" });
        noteDiskChange(root, path, true);
        // Best effort: the disk text feeds Compare and Use disk version; without it only Keep mine works.
        readText(root, path).then((d) => setDiskBoth({ text: d.text, etag: d.etag }), () => setDiskBoth(null));
      } else {
        const why = describeSaveFailure(e);
        if (why.deleted) etag.current = "*";
        // Still `*` after a later failure of another kind: the file is as deleted as before.
        setDeleted(etag.current === "*");
        setError(why.message);
        send({ type: "failed" });
      }
    }
    if (recheck.current) { recheck.current = false; void check(); }
    if (st.current === "unsaved") schedule();
  }, [root, path, handle, send]);

  /** `retry`: the owner asked (Save, Cmd/Ctrl+S, ×), so a failed save goes again. Nothing automatic or on the way out sets it: text he discarded must not reach the disk. */
  const flush = useCallback((keepalive = false, retry = false) => {
    clearTimeout(timer.current);
    // `*` overwrites whatever is on disk now, so a deleted file is only recreated when he asks.
    if (etag.current === "*" && !retry) return;
    if (st.current === "unsaved" || (retry && st.current === "error")) void save(etag.current, keepalive);
  }, [save]);
  const schedule = () => { clearTimeout(timer.current); timer.current = setTimeout(() => flush(), AUTOSAVE_MS); };

  /** Re-reads the file after a change event: a clean editor takes the new text (undo kept), a dirty one goes to conflict. */
  const check = useCallback(async () => {
    if (st.current === "saving") { recheck.current = true; return; }
    let d: Disk;
    try { const r = await readText(root, path); d = { text: r.text, etag: r.etag }; } catch { return; /* deleted or unreadable: the next save reports it */ }
    if (d.etag === etag.current) return;
    if (st.current === "saved") {
      setDeleted(false);
      etag.current = d.etag;
      saved.current = d.text;
      handle.current?.replaceKeepingUndo(d.text);
      noteDiskChange(root, path, false);
      return;
    }
    send({ type: "external" });
    noteDiskChange(root, path, true);
    setDiskBoth(d);
  }, [root, path, handle, send]);

  /** A change that came while the editor was still loading: looked at once it is ready. */
  const missed = useRef(false);
  useFsEvents(root, (paths) => {
    if (paths !== null && !paths.includes(path)) return;
    if (ready) void check();
    else missed.current = true;
  });
  useEffect(() => {
    if (!ready || !missed.current) return;
    missed.current = false;
    void check();
  }, [ready, check]);

  /** Call on every content change of the editor. */
  const onEdit = useCallback((value: string) => {
    send({ type: "edit", dirty: value !== saved.current });
    if (st.current === "unsaved") schedule();
  }, [send]);

  const takeDisk = () => {
    const d = diskRef.current;
    if (!d) return;
    etag.current = d.etag;
    saved.current = d.text;
    handle.current?.replaceKeepingUndo(d.text);
    setDiskBoth(null);
    setDeleted(false);
    send({ type: "resolved", dirty: false });
  };
  const keepMine = () => {
    etag.current = diskRef.current?.etag ?? "*";
    setDiskBoth(null);
    setDeleted(false);
    send({ type: "resolved", dirty: true });
    flush(false, true);
  };

  useEffect(() => { publishSave(root, path, state); }, [root, path, state]);
  useEffect(() => { clearClaude(root, path); }, [root, path]);
  useEffect(() => { if (!active) flush(); }, [active, flush]);
  useEffect(() => {
    const el = host.current;
    const blur = () => flush();
    const hide = () => flush(true);
    el?.addEventListener("focusout", blur);
    window.addEventListener("pagehide", hide);
    return () => {
      el?.removeEventListener("focusout", blur);
      window.removeEventListener("pagehide", hide);
      flush();
      publishSave(root, path, "saved");
    };
  }, [host, flush, root, path]);

  return { state, error, deleted, disk, untracked, onEdit, saveNow: () => flush(false, true), flush: () => flush(), takeDisk, keepMine };
}
