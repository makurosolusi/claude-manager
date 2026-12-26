import { words } from "../../lang/lang.ts";
import type { SidebarDoc } from "../../server/workspace.sidebar.types.ts";
import { apiJson, FilesError, whyFailed } from "./workspace.files.ts";
import { emptySidebar, removedChanged, type Edit } from "./workspace.sidebar.ops.ts";

// The sidebar document's copy in the browser and its save queue, without React so it can be tested with a mocked fetch.
// `useSidebarDoc` (workspace.sidebar.use.ts) is a thin wrapper that puts `onDoc` into state.

const SAY = words(
  { noReload: (why: string) => `Could not reload your project groups: ${why}`, noSave: (why: string) => `Could not save the sidebar change: ${why}` },
  { noReload: (why) => `Grup proyek tidak bisa dimuat ulang: ${why}`, noSave: (why) => `Perubahan sidebar tidak bisa disimpan: ${why}` },
);

export const SIDEBAR_URL = "/api/workspace/sidebar";
const STALE = 412;

export interface View { doc: SidebarDoc; etag: string }

export interface SidebarSyncHooks {
  /** The document to show (after an edit, a read, or a failed save falling back to what is stored). */
  onDoc: (doc: SidebarDoc) => void;
  onError: (message: string) => void;
  /** A `reload()` ended: null when the document was read, else why not. Kept apart from `onError`, so a read that works again never clears a failed save's note. */
  onRead?: (failure: string | null) => void;
  /**
   * The stored "removed from the Workspace" list changed after the first read, by a save here or by a re-read after a 412.
   * The server filters that list out of the project list, so whoever holds the project list must read it again.
   * A plain `reload()` does not call this: its caller is the one that just read the project list.
   */
  onRemovedChange?: () => void;
  /** An edit is stored: what the other copies on the page should show. */
  onSaved?: (saved: View) => void;
}

export interface SidebarSync {
  /** First read; rejects when the document cannot be read. */
  load: () => Promise<void>;
  /** Reads the stored document again, after the saves already queued. */
  reload: () => Promise<void>;
  /** Shows an edit at once, then saves it; a 412 re-reads and re-applies it once. */
  apply: (edit: Edit) => void;
  /** Takes the document another copy on this page just saved, after the saves already queued. */
  adopt: (saved: View) => void;
}

/** `shown` is the document already on screen: an edit made before the first read is drawn on it, and saved on what is stored. */
export function createSidebarSync(hooks: SidebarSyncHooks, shown: SidebarDoc = emptySidebar()): SidebarSync {
  let current = shown;
  let server: View | null = null;
  let chain: Promise<unknown> = Promise.resolve();

  const show = (doc: SidebarDoc) => { current = doc; hooks.onDoc(doc); };
  /** Takes a stored view as the server's state; `notify` tells the project list's owner when the removed list moved. */
  const take = (v: View, notify: boolean) => {
    const was = server;
    server = v;
    if (notify && was && removedChanged(was.doc.removed, v.doc.removed)) hooks.onRemovedChange?.();
  };
  const read = (notify: boolean) => apiJson<View>("GET", SIDEBAR_URL).then((v) => { take(v, notify); show(v.doc); return v; });

  const save = async (edit: Edit, retry: boolean): Promise<void> => {
    const base = server ?? (await read(true));
    try {
      const saved = await apiJson<View>("PUT", SIDEBAR_URL, { json: edit(base.doc), headers: { "If-Match": base.etag } });
      take(saved, true);
      hooks.onSaved?.(saved);
    } catch (e) {
      if (retry && e instanceof FilesError && e.status === STALE) { await read(true); return save(edit, false); }
      throw e;
    }
  };

  return {
    load: () => read(true).then(() => undefined),
    reload: () => {
      const run = chain.then(() => read(false)).then(() => hooks.onRead?.(null), (e: unknown) => hooks.onRead?.(SAY().noReload(whyFailed(e))));
      chain = run;
      return run;
    },
    adopt: (saved) => { chain = chain.then(() => { take(saved, true); show(saved.doc); }); },
    apply: (edit) => {
      show(edit(current));
      chain = chain.then(() => save(edit, true)).catch((e: unknown) => {
        hooks.onError(SAY().noSave(whyFailed(e)));
        if (server) show(server.doc); // show what is really stored
      });
    },
  };
}
