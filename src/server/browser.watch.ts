import type { Runner } from "../browser/browser.runner.ts";
import type { CdpDialog, CdpEvents } from "./browser.cdp.ts";
import type { ServerFrame } from "./managers.types.ts";

// While the owner holds a session, a CDP watcher (browser.cdp.ts) follows its popups and reports its JS dialogs, so
// the live view behaves like a normal browser (v2 plan wave 3). Started on take-over, stopped on hand-back and when
// the session ends; a failed connect or a dropped watcher is retried with backoff while the owner still holds it.
// Alerts are left out: agent-browser accepts them itself (spike WAVE3.md §1).

/** The first retry of a failed CDP watch waits this long; each next one twice as long, up to WATCH_RETRY_MAX_MS. */
export const WATCH_RETRY_FIRST_MS = 1000;
export const WATCH_RETRY_MAX_MS = 30_000;

export interface WatchHooks {
  run: () => Runner;
  cdpUrlOf: (run: Runner, id: string) => Promise<string>;
  watchCdp: (id: string, wsUrl: string, on: CdpEvents) => { close(): void };
  followPopup: (run: Runner, id: string, targetId: string) => Promise<string | null>;
  /** True while the owner holds the session: retries stop once not. */
  ownerHolds: (id: string) => boolean;
  /** The popup's tab (tN) is now the active one. */
  followed: (id: string, tab: string) => void;
  /** A dialog the page waits on opened, or (null) it closed. */
  dialog: (id: string, d: CdpDialog | null) => void;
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
  conn: { handle: { close(): void } | null } | null;
  timer: ReturnType<typeof setTimeout> | null;
  delay: number;
}

/** The CDP watchers of a broker, one per session the owner holds. */
export function createOwnerWatch(h: WatchHooks) {
  const watches = new Map<string, Watch>();
  const dialogs = new Map<string, CdpDialog>();
  const firstMs = h.retryFirstMs ?? WATCH_RETRY_FIRST_MS;
  const maxMs = h.retryMaxMs ?? WATCH_RETRY_MAX_MS;

  function closeDialog(id: string) {
    if (dialogs.delete(id)) h.dialog(id, null);
  }

  /** The connection failed or dropped: try again later while the owner holds the page. An open dialog is kept (the page still waits on it). */
  function retry(id: string, w: Watch, why: string) {
    w.conn?.handle?.close();
    w.conn = null;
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
  }

  return {
    start,
    stop,
    /** The page took the owner's answer: its dialog is gone even if no watcher saw it close. */
    answered: closeDialog,
    /** The dialog open now in a session, for a viewer who joins. */
    dialogOf: (id: string) => dialogs.get(id) ?? null,
    watching: (id: string) => watches.has(id),
    stopAll: () => [...watches.keys()].forEach(stop),
  };
}
