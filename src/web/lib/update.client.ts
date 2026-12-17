import { useEffect, useSyncExternalStore } from "react";
import type { UpdatePhase, UpdateRunState } from "../../update/update.progress.ts";
import { getJson } from "./api.client.ts";
import { ApiWriteError, sendJson } from "./api.write.ts";

// The page's side of the Update button: starts the run, follows the helper's state file through GET /api/update/run, and
// reloads once the dashboard reports the new version. One shared store, so the sidebar card and Settings › About show the same run.

export const UPDATE_RUN_PATH = "/api/update/run";
export const POLL_MS = 500;
/** How long the page waits for the restarted dashboard (and the new version) before it reloads anyway. */
export const WAIT_MS = 120_000;
const WAIT_EVERY_MS = 1000;
const ANY = "*";
const MB = 1_048_576;
const FINAL: readonly UpdatePhase[] = ["done", "done-by-hand", "rolled-back", "failed"];

/** GET /api/update/run. */
export interface RunAnswer { run: UpdateRunState | null; supervised: boolean; openShells: number }

export const getUpdateRun = () => getJson<RunAnswer>(UPDATE_RUN_PATH);
export const startUpdate = () => sendJson<{ run: UpdateRunState }>("POST", UPDATE_RUN_PATH, {}, ANY);
export const isFinal = (run: UpdateRunState): boolean => FINAL.includes(run.phase);

/** Megabytes with one decimal (the server's `mb` lives in a file that imports node:fs, which the page can't bundle). */
export const mb = (bytes: number): string => (bytes / MB).toFixed(1);

/** The step line under the bar, in the owner's words. */
export function phaseText(run: UpdateRunState): string {
  switch (run.phase) {
    case "starting": case "checking": return "Checking the new version…";
    case "downloading": return run.total ? `Downloading ${mb(run.done)} of ${mb(run.total)} MB` : `Downloading ${mb(run.done)} MB`;
    case "installing": return "Installing…";
    case "restarting": return "Restarting the engine; chats and workers keep running…";
    case "ready": return "Restarting the dashboard; this page reloads when it is back…";
    case "done": return `Updated to ${run.to ?? "the new version"}`;
    case "rolling-back": return "The new version did not start; going back to the old one…";
    default: return run.step;
  }
}

/** The closing note of a run that did not end in a reload: tone and text, or null for a run that needs none. */
export function finalNote(run: UpdateRunState): { tone: "warning" | "danger" | "info"; text: string } | null {
  if (run.phase === "rolled-back") return { tone: "warning", text: `The update to ${run.to ?? "the new version"} did not work, so ${run.from} is back.${run.error ? ` Reason: ${run.error}` : ""}` };
  if (run.phase === "failed") return { tone: "danger", text: `The update failed.${run.error ? ` ${run.error}` : ""}` };
  if (run.phase === "done-by-hand") return { tone: "info", text: `Updated to ${run.to ?? "the new version"}. This dashboard was started by hand: restart it from its terminal to use the new version.` };
  return null;
}

/** What the waiting loops need; tests pass fakes. */
export interface WaitDeps { version: () => Promise<string | null>; sleep: (ms: number) => Promise<void>; now: () => number; reload: () => void }

const REAL: WaitDeps = {
  version: async () => {
    const res = await fetch("/api/session", { cache: "no-store" });
    if (!res.ok) throw new Error(`GET /api/session failed (${res.status})`);
    return ((await res.json()) as { version?: string }).version ?? null;
  },
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  now: Date.now,
  reload: () => location.reload(),
};

/**
 * Polls /api/session until it reports `target`, then reloads. Fetch errors while the dashboard restarts are expected and
 * keep polling; after WAIT_MS it reloads anyway (the page then shows whichever version is running). Returns whether `target` showed.
 */
export async function waitForVersion(target: string, d: WaitDeps = REAL): Promise<boolean> {
  const end = d.now() + WAIT_MS;
  while (d.now() < end) {
    try {
      if ((await d.version()) === target) { d.reload(); return true; }
    } catch { /* dashboard restarting: try again until the deadline */ }
    await d.sleep(WAIT_EVERY_MS);
  }
  d.reload();
  return false;
}

/** What the cards show. `watching`: a run started or found in this page, so its closing note belongs here. */
export interface UpdateStore { run: UpdateRunState | null; watching: boolean; starting: boolean; error: string | null; openShells: number; supervised: boolean }
let store: UpdateStore = { run: null, watching: false, starting: false, error: null, openShells: 0, supervised: false };
const listeners = new Set<() => void>();
const set = (patch: Partial<UpdateStore>) => { store = { ...store, ...patch }; listeners.forEach((l) => l()); };
const subscribe = (l: () => void) => { listeners.add(l); return () => void listeners.delete(l); };

/** Test hook: back to the empty store. */
export const resetUpdateStore = (): void => { store = { run: null, watching: false, starting: false, error: null, openShells: 0, supervised: false }; pumping = false; };
export const updateStore = (): UpdateStore => store;

export interface PumpDeps extends WaitDeps { get: () => Promise<RunAnswer> }
const PUMP_REAL: PumpDeps = { ...REAL, get: getUpdateRun };
let pumping = false;

/** Follows the run until it ends: a ready/done run with a target version hands over to waitForVersion. */
export async function pump(d: PumpDeps = PUMP_REAL): Promise<void> {
  if (pumping) return;
  pumping = true;
  let lostSince: number | null = null;
  try {
    while (store.watching) {
      try {
        const a = await d.get();
        lostSince = null;
        set({ run: a.run, openShells: a.openShells, supervised: a.supervised });
      } catch (err) {
        // The dashboard exits with 75 once the new binary is live; until the new one answers, fetches fail.
        lostSince ??= d.now();
        if (d.now() - lostSince > WAIT_MS) { set({ error: `The dashboard did not come back within ${WAIT_MS / 1000} s: ${(err as Error).message}. Reload this page.`, watching: false }); return; }
      }
      const run = store.run;
      if (run && (run.phase === "ready" || run.phase === "done") && run.to) { await waitForVersion(run.to, d); return; }
      if (run && isFinal(run)) return;
      await d.sleep(POLL_MS);
    }
  } finally {
    pumping = false;
  }
}

/** Presses Update: starts the run and follows it; a refusal (409 app-managed copy, 403 from a paired device) becomes `error`. */
export async function beginUpdate(d: PumpDeps = PUMP_REAL): Promise<void> {
  set({ starting: true, error: null });
  try {
    const { run } = await startUpdate();
    set({ run, watching: true, starting: false });
  } catch (err) {
    set({ starting: false, error: err instanceof ApiWriteError ? err.serverMessage : `Couldn't start the update: ${(err as Error).message}` });
    return;
  }
  await pump(d);
}

/** Reads the run once (the page opened during a run, or the dialog needs the open-terminal count) and follows it when one is active. */
export async function loadRun(d: PumpDeps = PUMP_REAL): Promise<void> {
  try {
    const a = await d.get();
    const active = !!a.run && !isFinal(a.run);
    set({ run: store.watching ? store.run : a.run, openShells: a.openShells, supervised: a.supervised, watching: store.watching || active });
  } catch (err) {
    console.warn(`update: run state unavailable: ${(err as Error).message}`);
    return;
  }
  if (store.watching) await pump(d);
}

/** Dismisses a closing note or an error. */
export const dismissUpdate = (): void => set({ run: null, watching: false, error: null });

/** The shared store, read once on mount. */
export function useUpdateStore(): UpdateStore {
  useEffect(() => { void loadRun(); }, []);
  return useSyncExternalStore(subscribe, updateStore, updateStore);
}
