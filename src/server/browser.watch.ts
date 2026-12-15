import type { Runner } from "../browser/browser.runner.ts";
import type { CdpDialog, CdpEvents } from "./browser.cdp.ts";
import type { ServerFrame } from "./managers.types.ts";

// While the owner holds a session, a CDP watcher (browser.cdp.ts) follows its popups and reports its JS dialogs, so
// the live view behaves like a normal browser (v2 plan wave 3). Started on take-over, stopped on hand-back and when
// the session ends. Alerts are left out: agent-browser accepts them itself (spike WAVE3.md §1).

export interface WatchHooks {
  run: () => Runner;
  cdpUrlOf: (run: Runner, id: string) => Promise<string>;
  watchCdp: (id: string, wsUrl: string, on: CdpEvents) => { close(): void };
  followPopup: (run: Runner, id: string, targetId: string) => Promise<string | null>;
  /** The popup's tab (tN) is now the active one. */
  followed: (id: string, tab: string) => void;
  /** A dialog the page waits on opened, or (null) it closed. */
  dialog: (id: string, d: CdpDialog | null) => void;
}

/** The bdialog frame for a dialog, or for its close (null). */
export function dialogFrame(id: string, d: CdpDialog | null): ServerFrame {
  if (!d) return { type: "bdialog", id, closed: true };
  return { type: "bdialog", id, kind: d.kind, message: d.message, ...(d.defaultPrompt === undefined ? {} : { prompt: d.defaultPrompt }) };
}

interface Watch {
  closed: boolean;
  handle: { close(): void } | null;
}

/** The CDP watchers of a broker, one per session the owner holds. */
export function createOwnerWatch(h: WatchHooks) {
  const watches = new Map<string, Watch>();
  const dialogs = new Map<string, CdpDialog>();

  function closeDialog(id: string) {
    if (dialogs.delete(id)) h.dialog(id, null);
  }

  function events(id: string, w: Watch): CdpEvents {
    return {
      popup(targetId) {
        if (w.closed) return;
        h.followPopup(h.run(), id, targetId)
          .then((tab) => {
            if (w.closed) return;
            if (tab) h.followed(id, tab);
            else console.warn(`dashboard: browser ${id}: a popup opened but could not be switched to`);
          })
          .catch((err: Error) => console.warn(`dashboard: browser ${id}: follow a popup: ${err.message}`));
      },
      dialog(d) {
        if (w.closed || d.kind === "alert") return;
        dialogs.set(id, d);
        h.dialog(id, d);
      },
      dialogClosed() {
        if (!w.closed) closeDialog(id);
      },
      error(e) {
        console.warn(`dashboard: browser ${id}: popups and dialogs are no longer followed: ${e.message}`);
        if (watches.get(id) === w) stop(id);
      },
    };
  }

  function start(id: string) {
    if (watches.has(id)) return;
    const w: Watch = { closed: false, handle: null };
    watches.set(id, w);
    h.cdpUrlOf(h.run(), id)
      .then((url) => {
        if (!w.closed) w.handle = h.watchCdp(id, url, events(id, w));
      })
      .catch((err: Error) => {
        console.warn(`dashboard: browser ${id}: popups and dialogs are not followed: ${err.message}`);
        if (watches.get(id) === w) watches.delete(id);
      });
  }

  function stop(id: string) {
    const w = watches.get(id);
    if (w) {
      w.closed = true;
      w.handle?.close();
      watches.delete(id);
    }
    closeDialog(id);
  }

  return {
    start,
    stop,
    /** The dialog open now in a session, for a viewer who joins. */
    dialogOf: (id: string) => dialogs.get(id) ?? null,
    watching: (id: string) => watches.has(id),
    stopAll: () => [...watches.keys()].forEach(stop),
  };
}
