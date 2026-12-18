// Autosave of one open note: edits are merged and saved after a pause with the etag last read (If-Match). A 409 stops saving and
// keeps the owner's edits until they choose: keep mine (overwrite) or take the version on disk. No React here; the timer is injectable.

export const AUTOSAVE_DELAY_MS = 800;

export type SaveState = "saved" | "dirty" | "saving" | "conflict" | "error";
export interface NotePatch { title?: string; body?: string; tags?: string[]; pinned?: boolean }

export interface AutosaveDeps {
  /** One save with the If-Match `etag`; resolves with the etag the file has now. */
  save: (patch: NotePatch, etag: string) => Promise<{ etag: string }>;
  isConflict: (e: unknown) => boolean;
  onState: (state: SaveState, error?: string) => void;
  /** The If-Match that overwrites whatever is there. */
  anyVersion: string;
  delayMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
}

export interface Autosave {
  /** Records an edit and (re)starts the pause before saving. Ignored while a conflict waits for a choice. */
  edit: (patch: NotePatch) => void;
  /** Saves now (leaving the note, closing the tab); resolves when nothing is left to save or a conflict stops it. */
  flush: () => Promise<void>;
  /** Conflict: saves the owner's edits over the file. */
  keepMine: () => Promise<void>;
  /** Drops pending edits and takes `etag` as the current version (after loading the note again). */
  reset: (etag: string) => void;
  state: () => SaveState;
  dispose: () => void;
}

/** An autosave for a note whose last read version is `etag`. */
export function createAutosave(initialEtag: string, d: AutosaveDeps): Autosave {
  const setTimer = d.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = d.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));
  let etag = initialEtag;
  let pending: NotePatch | null = null;
  let timer: unknown = null;
  let state: SaveState = "saved";
  let running: Promise<void> | null = null;
  let disposed = false;

  const set = (s: SaveState, error?: string) => {
    const same = s === state && s !== "error";
    state = s;
    if (!disposed && !same) d.onState(s, error);
  };
  const cancel = () => { if (timer !== null) { clearTimer(timer); timer = null; } };

  async function run(overwrite = false): Promise<void> {
    while (pending && !disposed && (state !== "conflict" || overwrite)) {
      const patch = pending;
      pending = null;
      set("saving");
      try {
        etag = (await d.save(patch, overwrite ? d.anyVersion : etag)).etag;
        overwrite = false;
      } catch (e) {
        // Edits made during the save are newer than `patch`; they win.
        pending = { ...patch, ...(pending as NotePatch | null) };
        if (d.isConflict(e)) set("conflict");
        else set("error", e instanceof Error ? e.message : String(e));
        return;
      }
    }
    if (!pending && state === "saving") set("saved");
  }

  const start = (overwrite = false): Promise<void> => {
    cancel();
    running = (running ?? Promise.resolve()).then(() => run(overwrite)).finally(() => { running = null; });
    return running;
  };

  return {
    edit(patch) {
      if (state === "conflict") { pending = { ...pending, ...patch }; return; }
      pending = { ...pending, ...patch };
      if (state !== "saving") set("dirty");
      cancel();
      timer = setTimer(() => { timer = null; void start(); }, d.delayMs ?? AUTOSAVE_DELAY_MS);
    },
    flush: () => (pending && state !== "conflict" ? start() : (running ?? Promise.resolve())),
    keepMine: () => (pending ? start(true) : Promise.resolve()),
    reset(next) { cancel(); pending = null; etag = next; set("saved"); },
    state: () => state,
    dispose() { cancel(); disposed = true; },
  };
}
