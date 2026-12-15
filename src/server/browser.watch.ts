import type { Runner } from "../browser/browser.runner.ts";
import type { CdpChooser, CdpDialog, CdpEvents, CdpHandle } from "./browser.cdp.ts";
import type { ServerFrame } from "./managers.types.ts";

// While the owner holds a session, a CDP watcher (browser.cdp.ts) follows its popups and reports its JS dialogs, so
// the live view behaves like a normal browser (v2 plan wave 3), and holds its file choosers for the owner's upload
// (wave 4; while the agent holds it nothing is intercepted and it uses the `upload` verb). Started on take-over, stopped on hand-back and when
// the session ends; a failed connect or a dropped watcher is retried with backoff while the owner still holds it.
// Alerts are left out: agent-browser accepts them itself (spike WAVE3.md §1).

/** The first retry of a failed CDP watch waits this long; each next one twice as long, up to WATCH_RETRY_MAX_MS. */
export const WATCH_RETRY_FIRST_MS = 1000;
export const WATCH_RETRY_MAX_MS = 30_000;

export interface WatchHooks {
  run: () => Runner;
  cdpUrlOf: (run: Runner, id: string) => Promise<string>;
  watchCdp: (id: string, wsUrl: string, on: CdpEvents) => CdpHandle;
  followPopup: (run: Runner, id: string, targetId: string) => Promise<string | null>;
  /** True while the owner holds the session: retries stop once not. */
  ownerHolds: (id: string) => boolean;
  /** The popup's tab (tN) is now the active one. */
  followed: (id: string, tab: string) => void;
  /** A dialog the page waits on opened, or (null) it closed. */
  dialog: (id: string, d: CdpDialog | null) => void;
  /** A file chooser opened, or (null) it was answered, cancelled, or went with its page or the watch. */
  chooser: (id: string, c: CdpChooser | null) => void;
  /** A page (its CDP session) of the browser navigated or closed: files given to its chooser are no longer needed. */
  navigated?: (id: string, session: string) => void;
  retryFirstMs?: number;
  retryMaxMs?: number;
}

/** The bdialog frame for a dialog, or for its close (null). */
export function dialogFrame(id: string, d: CdpDialog | null): ServerFrame {
  if (!d) return { type: "bdialog", id, closed: true };
  return { type: "bdialog", id, kind: d.kind, message: d.message, ...(d.defaultPrompt === undefined ? {} : { prompt: d.defaultPrompt }) };
}

interface Watch {
  closed: boolean;
  /** The live connection; events of an older one are ignored. */
  conn: { handle: CdpHandle | null } | null;
  timer: ReturnType<typeof setTimeout> | null;
  delay: number;
}

/** The CDP watchers of a broker, one per session the owner holds. */
export function createOwnerWatch(h: WatchHooks) {
  const watches = new Map<string, Watch>();
  const dialogs = new Map<string, CdpDialog>();
  const choosers = new Map<string, CdpChooser>();
  const firstMs = h.retryFirstMs ?? WATCH_RETRY_FIRST_MS;
  const maxMs = h.retryMaxMs ?? WATCH_RETRY_MAX_MS;

  function closeDialog(id: string) {
    if (dialogs.delete(id)) h.dialog(id, null);
  }

  function closeChooser(id: string) {
    if (choosers.delete(id)) h.chooser(id, null);
  }

  /** Puts the owner's files (paths on this machine) into the open chooser's input; throws when there is none or Chrome refuses. */
  async function fillChooser(id: string, files: string[]): Promise<void> {
    const c = choosers.get(id);
    const handle = watches.get(id)?.conn?.handle;
    if (!c) throw new Error(`no file chooser is open in ${id}`);
    if (!handle?.setFiles) throw new Error(`the page of ${id} is not connected; pick the file again`);
    await handle.setFiles(c.session, c.backendNodeId, files);
    if (choosers.get(id) === c) closeChooser(id);
  }

  /**
   * The connection failed or dropped: try again later while the owner holds the page. An open dialog is kept (the page
   * still waits on it); a chooser is not (its interception went with the connection).
   */
  function retry(id: string, w: Watch, why: string) {
    w.conn?.handle?.close();
    w.conn = null;
    closeChooser(id);
    if (w.closed || w.timer) return;
    if (!h.ownerHolds(id)) return void stop(id);
    console.warn(`dashboard: browser ${id}: popups and dialogs not followed, retry in ${w.delay} ms: ${why}`);
    w.timer = setTimeout(() => {
      w.timer = null;
      connect(id, w);
    }, w.delay);
    w.delay = Math.min(w.delay * 2, maxMs);
  }

  function events(id: string, w: Watch, conn: Watch["conn"]): CdpEvents {
    const live = () => !w.closed && w.conn === conn;
    return {
      popup(targetId) {
        if (!live()) return;
        h.followPopup(h.run(), id, targetId)
          .then((tab) => {
            if (w.closed) return;
            if (tab) h.followed(id, tab);
            else console.warn(`dashboard: browser ${id}: a popup opened but could not be switched to`);
          })
          .catch((err: Error) => console.warn(`dashboard: browser ${id}: follow a popup: ${err.message}`));
      },
      dialog(d) {
        if (!live() || d.kind === "alert") return;
        dialogs.set(id, d);
        h.dialog(id, d);
      },
      dialogClosed() {
        if (live()) closeDialog(id);
      },
      chooser(c) {
        if (!live()) return;
        choosers.set(id, c);
        h.chooser(id, c);
      },
      navigated(session) {
        if (!live()) return;
        if (choosers.get(id)?.session === session) closeChooser(id);
        h.navigated?.(id, session);
      },
      error(e) {
        if (live()) retry(id, w, e.message);
      },
    };
  }

  function connect(id: string, w: Watch) {
    const conn: Watch["conn"] = { handle: null };
    w.conn = conn;
    h.cdpUrlOf(h.run(), id)
      .then((url) => {
        if (w.closed || w.conn !== conn) return;
        conn.handle = h.watchCdp(id, url, events(id, w, conn));
      })
      .catch((err: Error) => {
        if (w.conn === conn) retry(id, w, err.message);
      });
  }

  function start(id: string) {
    if (watches.has(id)) return;
    const w: Watch = { closed: false, conn: null, timer: null, delay: firstMs };
    watches.set(id, w);
    connect(id, w);
  }

  function stop(id: string) {
    const w = watches.get(id);
    if (w) {
      w.closed = true;
      if (w.timer) clearTimeout(w.timer);
      w.conn?.handle?.close();
      watches.delete(id);
    }
    closeDialog(id);
    closeChooser(id);
  }

  return {
    start,
    stop,
    /** The page took the owner's answer: its dialog is gone even if no watcher saw it close. */
    answered: closeDialog,
    /** The dialog open now in a session, for a viewer who joins. */
    dialogOf: (id: string) => dialogs.get(id) ?? null,
    /** The file chooser open now in a session, for a viewer who joins. */
    chooserOf: (id: string) => choosers.get(id) ?? null,
    fillChooser,
    /** The owner cancelled the chooser: forget it (the page simply gets no file). */
    cancelChooser: closeChooser,
    watching: (id: string) => watches.has(id),
    stopAll: () => [...watches.keys()].forEach(stop),
  };
}
