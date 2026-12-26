import { words } from "../../lang/lang.ts";
import type { SidebarDoc } from "../../server/workspace.sidebar.types.ts";
import { PairingError } from "./api.write.ts";
import { apiJson, FilesError, whyFailed } from "./workspace.files.ts";
import { emptySidebar, removedChanged, type Edit } from "./workspace.sidebar.ops.ts";

// The sidebar document's copy in the browser and its save queue, without React so it can be tested with a mocked fetch.
// `useSidebarDoc` (workspace.sidebar.use.ts) is a thin wrapper that puts `onDoc` into state.

const SAY = words(
  {
    noReload: (why: string) => `Could not reload your project groups: ${why}`,
    noSave: (why: string) => `Could not save the sidebar change: ${why}`,
    stillSaving: "Still trying to save your sidebar change. It stays on screen.",
  },
  {
    noReload: (why) => `Grup proyek tidak bisa dimuat ulang: ${why}`,
    noSave: (why) => `Perubahan sidebar tidak bisa disimpan: ${why}`,
    stillSaving: "Masih mencoba menyimpan perubahan sidebar. Perubahan tetap tampil.",
  },
);

export const SIDEBAR_URL = "/api/workspace/sidebar";
const STALE = 412;
/** No answer, or a gateway saying the dashboard is away: worth another try. */
const AWAY = [0, 502, 503, 504];
/** Waits between the tries of one save; the last one repeats. */
const RETRY_WAITS_MS = [500, 1_000, 2_000, 4_000, 8_000, 10_000];
/** How long an outage stays silent. */
const RETRY_QUIET_MS = 10_000;
/** How long an unanswered save is tried before it counts as failed. */
const RETRY_LIMIT_MS = 120_000;

export interface View { doc: SidebarDoc; etag: string }

export interface SidebarClock {
  now: () => number;
  setTimeout: (run: () => void, ms: number) => unknown;
  clearTimeout: (timer: unknown) => void;
}
const realClock: SidebarClock = {
  now: () => Date.now(),
  setTimeout: (run, ms) => setTimeout(run, ms),
  clearTimeout: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
};

export interface SidebarSyncHooks {
  /** The document to show: what is stored, with the edits not yet saved on top. */
  onDoc: (doc: SidebarDoc) => void;
  onError: (message: string) => void;
  /** A `reload()` ended: null when the document was read, else why not. Kept apart from `onError`, so a read that works again never clears a failed save's note. */
  onRead?: (failure: string | null) => void;
  /** A message given to `onError` no longer holds (the save it was still trying is over). */
  onErrorOver?: (message: string) => void;
  /**
   * The stored "removed from the Workspace" list changed after the first read, by a save here or by a re-read after a 412.
   * The server filters that list out of the project list, so whoever holds the project list must read it again.
   * A plain `reload()` does not call this: its caller is the one that just read the project list.
   */
  onRemovedChange?: () => void;
  /** An edit is stored: what the other copies on the page should show. */
  onSaved?: (saved: View) => void;
  clock?: SidebarClock;
}

export interface SidebarSync {
  /** First read; rejects when the document cannot be read. */
  load: () => Promise<void>;
  /** Reads the stored document again, after the saves already queued (at once while one of them is being retried). */
  reload: () => Promise<void>;
  /** Shows an edit at once, then saves it, retrying while the dashboard does not answer; a 412 re-reads and re-applies it once. */
  apply: (edit: Edit) => void;
  /** Takes the document another copy on this page just saved; ordered like `reload`. */
  adopt: (saved: View) => void;
}

const isAway = (e: unknown): boolean =>
  e instanceof FilesError || e instanceof PairingError ? AWAY.includes(e.status) : e instanceof TypeError; // TypeError: fetch itself failed

/** Same content, whatever the key order. */
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

/** `shown` is the document already on screen: an edit made before the first read is drawn on it, and saved on what is stored. */
export function createSidebarSync(hooks: SidebarSyncHooks, shown: SidebarDoc = emptySidebar()): SidebarSync {
  const clock = hooks.clock ?? realClock;
  let current = shown;
  let server: View | null = null;
  let chain: Promise<unknown> = Promise.resolve();
  /** Edits shown but not yet saved, oldest first. */
  const pending: Edit[] = [];
  /** The last try for `pending[0]`: what was sent, on top of which document, and whether it may be stored although unanswered. */
  let attempt: { base: SidebarDoc; sent: SidebarDoc; unanswered: boolean } | undefined;
  /** Set from the first unanswered try until the queue gets through or gives up. */
  let outage: { since: number; timer: unknown; notice?: string } | undefined;
  /** Resolves when the queue starts retrying, so reads need not wait behind it. */
  let stall!: () => void;
  let stalled = new Promise<void>((resolve) => { stall = resolve; });
  /** Ends the current wait between two tries. */
  let wake: (() => void) | undefined;

  const show = (doc: SidebarDoc) => { current = doc; hooks.onDoc(doc); };
  /**
   * Whether `stored` already holds the edit of the last try. After an unanswered one only the fields the edit changed count:
   * whatever else moved meanwhile, applying a toggle again would flip it back.
   */
  const holdsAttempt = (stored: SidebarDoc): boolean => {
    if (!attempt) return false;
    const { base, sent, unanswered } = attempt;
    if (!unanswered) return same(stored, sent);
    return (Object.keys(sent) as (keyof SidebarDoc)[]).every((k) => same(base[k], sent[k]) || same(stored[k], sent[k]));
  };
  const showUnsaved = () => {
    if (!server) return;
    const stored = server.doc;
    const todo = holdsAttempt(stored) ? pending.slice(1) : pending;
    show(todo.reduce((doc, edit) => edit(doc), stored));
  };
  /** Takes a stored view as the server's state; `notify` tells the project list's owner when the removed list moved. */
  const take = (v: View, notify: boolean) => {
    const was = server;
    server = v;
    if (notify && was && removedChanged(was.doc.removed, v.doc.removed)) hooks.onRemovedChange?.();
  };
  const fetchView = () => apiJson<View>("GET", SIDEBAR_URL);
  const read = (notify: boolean) => fetchView().then((v) => { take(v, notify); showUnsaved(); return v; });

  const endOutage = () => {
    if (!outage) return;
    clock.clearTimeout(outage.timer);
    if (outage.notice) hooks.onErrorOver?.(outage.notice);
    outage = undefined;
    stalled = new Promise<void>((resolve) => { stall = resolve; });
  };

  /** Waits for the next try; the network coming back, the page being looked at again or a `reload()` end it early. */
  const pause = (ms: number) => new Promise<void>((resolve) => {
    const win = globalThis.window;
    const page = globalThis.document;
    const done = () => {
      wake = undefined;
      clock.clearTimeout(timer);
      win?.removeEventListener?.("online", done);
      page?.removeEventListener?.("visibilitychange", visible);
      resolve();
    };
    const visible = () => { if (page?.visibilityState === "visible") done(); };
    const timer = clock.setTimeout(done, ms);
    wake = done;
    win?.addEventListener?.("online", done);
    page?.addEventListener?.("visibilitychange", visible);
  });

  const save = async (edit: Edit): Promise<View> => {
    // `base` is kept across unanswered tries: if the server did store one of them, the next try gets a 412 and `attempt` tells.
    let base = server;
    let wasStale = false;
    for (let tries = 0; ; ) {
      try {
        base ??= await read(true);
        attempt = { base: base.doc, sent: edit(base.doc), unanswered: attempt?.unanswered ?? false };
        const saved = await apiJson<View>("PUT", SIDEBAR_URL, { json: attempt.sent, headers: { "If-Match": base.etag } });
        take(saved, true);
        return saved;
      } catch (e) {
        if (e instanceof FilesError && e.status === STALE && !wasStale) {
          try {
            const stored = await fetchView();
            take(stored, true);
            if (holdsAttempt(stored.doc)) return stored;
            attempt = undefined; // no earlier try is stored: start over on the newer copy
            base = stored;
            wasStale = true;
            showUnsaved();
            continue;
          } catch (readError) {
            if (!isAway(readError)) throw readError;
            e = readError;
          }
        }
        if (!isAway(e)) throw e;
        if (attempt) attempt.unanswered = true;
        if (!outage) {
          const started = { since: clock.now(), timer: undefined as unknown, notice: undefined as string | undefined };
          started.timer = clock.setTimeout(() => { started.notice = SAY().stillSaving; hooks.onError(started.notice); }, RETRY_QUIET_MS);
          outage = started;
          stall();
        }
        const left = outage.since + RETRY_LIMIT_MS - clock.now();
        if (left <= 0) throw e;
        await pause(Math.min(RETRY_WAITS_MS[Math.min(tries++, RETRY_WAITS_MS.length - 1)]!, left));
        wasStale = false;
      }
    }
  };

  const saveNext = async (edit: Edit) => {
    try {
      const saved = await save(edit);
      pending.shift();
      attempt = undefined;
      if (!pending.length) endOutage();
      showUnsaved();
      hooks.onSaved?.(saved);
    } catch (e) {
      pending.shift();
      attempt = undefined;
      if (!pending.length) endOutage();
      hooks.onError(SAY().noSave(whyFailed(e)));
      showUnsaved(); // what is really stored, with the later edits still waiting
    }
  };

  /** Runs `task` after the queue, or right away once the queue is retrying; later saves wait for it either way. */
  const soon = (task: () => unknown): Promise<void> => {
    const before = chain;
    const run = Promise.race([before, stalled]).then(task).then(() => undefined);
    chain = Promise.all([before, run]);
    return run;
  };

  return {
    load: () => read(true).then(() => undefined),
    reload: () => {
      wake?.();
      return soon(() => read(false).then(() => hooks.onRead?.(null), (e: unknown) => hooks.onRead?.(SAY().noReload(whyFailed(e)))));
    },
    adopt: (saved) => { void soon(() => { take(saved, true); showUnsaved(); }); },
    apply: (edit) => {
      pending.push(edit);
      show(edit(current));
      chain = chain.then(() => saveNext(edit));
    },
  };
}
