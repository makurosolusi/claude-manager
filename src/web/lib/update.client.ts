import { useEffect, useSyncExternalStore } from "react";
import { currentLang, words } from "../../lang/lang.ts";
import type { UpdateAnswer } from "../../server/update.api.ts";
import type { UpdateOffer, UpdateRunRequest } from "../../update/update.offer.types.ts";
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
export const startUpdate = (body: UpdateRunRequest = {}) => sendJson<{ run: UpdateRunState }>("POST", UPDATE_RUN_PATH, body, ANY);
export const isFinal = (run: UpdateRunState): boolean => FINAL.includes(run.phase);

/** GET /api/update as the page reads it: an older server sends none of the offer fields. */
export type PageUpdate = UpdateAnswer & Partial<UpdateOffer>;
/** The one rule for the dialog, the chip and the button; without the server's word: newer and installable here. */
export const offerOf = (view: PageUpdate): boolean => view.offer ?? (view.newer && view.install?.ok !== false);

/** localStorage, never fatal: a blocked storage only means a thing is shown again at the next load. */
export function readKept(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch (err) {
    console.warn(`update: ${key} could not be read: ${(err as Error).message}`);
    return null;
  }
}
export function keep(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch (err) {
    console.warn(`update: ${key} could not be saved: ${(err as Error).message}`);
  }
}

/** The failed run he already pressed Continue on. */
export const SEEN_KEY = "cm.update.seen";
let seenHere: string | null = null;
const runKey = (run: UpdateRunState): string => `${run.pid}|${run.from}|${run.to}|${run.phase}`;
/** The version kept stopping, so the computer went back with nobody pressing. */
export const wentBackByItself = (run: UpdateRunState): boolean => run.kind === "back" && !!run.crashed && run.phase === "done";
const didNotWork = (run: UpdateRunState): boolean => run.phase === "failed" || run.phase === "rolled-back" || wentBackByItself(run);
const seen = (run: UpdateRunState): boolean => didNotWork(run) && (seenHere ?? readKept(SEEN_KEY)) === runKey(run);

/** Megabytes with one decimal (the server's `mb` lives in a file that imports node:fs, which the page can't bundle). */
export const mb = (bytes: number): string => (bytes / MB).toFixed(1);

const SAY = words(
  {
    newVersion: "the new version", checking: "Checking the new version…",
    downloadingOf: (done: string, total: string) => `Downloading ${done} of ${total} MB`, downloading: (done: string) => `Downloading ${done} MB`,
    installing: "Installing…",
    restartingDashboard: "Restarting the dashboard; this page reloads when it is back…", updated: (to: string) => `Updated to ${to}`,
    rollingBack: "The new version did not start; going back to the old one…",
    rolledBack: (to: string, from: string) => `The update to ${to} did not work, so ${from} is back.`, reason: (why: string) => `Reason: ${why}`,
    failed: "The update failed.",
    byHand: (to: string) => `Updated to ${to}. This dashboard was started by hand: restart it from its terminal to use the new version.`,
    notBack: (seconds: number, why: string) => `The dashboard did not come back within ${seconds} s: ${why}. Reload this page.`,
    notStarted: (why: string) => `Couldn't start the update: ${why}`,
    checkingBack: "Checking the previous version…", backOn: (to: string) => `Back on ${to}`,
    backRolling: "That did not work; returning to the newer version…",
    backRolledBack: (to: string, from: string) => `Going back to ${to} did not work, so ${from} is still in use.`,
    backFailed: "Going back failed.",
    backByHand: (to: string) => `Back on ${to}. This dashboard was started by hand: restart it from its terminal to use it.`,
  },
  {
    newVersion: "versi baru", checking: "Memeriksa versi baru…",
    downloadingOf: (done, total) => `Men-download ${done} dari ${total} MB`, downloading: (done) => `Men-download ${done} MB`,
    installing: "Memasang…",
    restartingDashboard: "Memulai ulang dashboard; halaman ini dimuat ulang saat sudah kembali…", updated: (to) => `Diperbarui ke ${to}`,
    rollingBack: "Versi baru tidak mau berjalan; kembali ke versi lama…",
    rolledBack: (to, from) => `Pembaruan ke ${to} tidak berhasil, jadi ${from} dipakai lagi.`, reason: (why) => `Alasan: ${why}`,
    failed: "Pembaruan gagal.",
    byHand: (to) => `Diperbarui ke ${to}. Dashboard ini dijalankan sendiri: mulai ulang dari terminalnya untuk memakai versi baru.`,
    notBack: (seconds, why) => `Dashboard tidak kembali dalam ${seconds} detik: ${why}. Muat ulang halaman ini.`,
    notStarted: (why) => `Pembaruan tidak bisa dimulai: ${why}`,
    checkingBack: "Memeriksa versi sebelumnya…", backOn: (to) => `Kembali ke ${to}`,
    backRolling: "Tidak berhasil; memakai versi yang lebih baru lagi…",
    backRolledBack: (to, from) => `Kembali ke ${to} tidak berhasil, jadi ${from} masih dipakai.`,
    backFailed: "Gagal kembali ke versi sebelumnya.",
    backByHand: (to) => `Kembali ke ${to}. Dashboard ini dijalankan sendiri: mulai ulang dari terminalnya untuk memakainya.`,
  },
);

/** Outside the table: the English says "workers", which a word table may not (workspace.words.ts), and it stays as it was. */
const restartingEngine = (): string => (currentLang() === "id" ? "Memulai ulang mesin; chat dan helper tetap berjalan…" : "Restarting the engine; chats and workers keep running…");

/** The step line under the bar, in the owner's words. */
export function phaseText(run: UpdateRunState): string {
  const t = SAY();
  const back = run.kind === "back";
  switch (run.phase) {
    case "starting": case "checking": return back ? t.checkingBack : t.checking;
    case "downloading": return run.total ? t.downloadingOf(mb(run.done), mb(run.total)) : t.downloading(mb(run.done));
    case "installing": return t.installing;
    case "restarting": return restartingEngine();
    case "ready": return t.restartingDashboard;
    case "done": return (back ? t.backOn : t.updated)(run.to ?? t.newVersion);
    case "rolling-back": return back ? t.backRolling : t.rollingBack;
    default: return run.step;
  }
}

/** The closing note of a run that did not end in a reload: tone and text, or null for a run that needs none. */
export function finalNote(run: UpdateRunState): { tone: "warning" | "danger" | "info"; text: string } | null {
  const t = SAY();
  const to = run.to ?? t.newVersion;
  const back = run.kind === "back";
  if (run.phase === "rolled-back") return { tone: "warning", text: `${(back ? t.backRolledBack : t.rolledBack)(to, run.from)}${run.error ? ` ${t.reason(run.error)}` : ""}` };
  if (run.phase === "failed") return { tone: "danger", text: `${back ? t.backFailed : t.failed}${run.error ? ` ${run.error}` : ""}` };
  if (run.phase === "done-by-hand") return { tone: "info", text: (back ? t.backByHand : t.byHand)(to) };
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
export interface UpdateStore { run: UpdateRunState | null; watching: boolean; starting: boolean; error: string | null; openShells: number; supervised: boolean; /** The big dialog started the run and still follows it. */ own?: boolean }
let store: UpdateStore = { run: null, watching: false, starting: false, error: null, openShells: 0, supervised: false };
const listeners = new Set<() => void>();
const set = (patch: Partial<UpdateStore>) => { store = { ...store, ...patch }; listeners.forEach((l) => l()); };
const subscribe = (l: () => void) => { listeners.add(l); return () => void listeners.delete(l); };

/** Test hook: back to the empty store. */
export const resetUpdateStore = (): void => { seenHere = null; store = { run: null, watching: false, starting: false, error: null, openShells: 0, supervised: false }; pumping = false; };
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
        if (d.now() - lostSince > WAIT_MS) { set({ error: SAY().notBack(WAIT_MS / 1000, (err as Error).message), watching: false }); return; }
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

/** The run under way, if any, after a 409: another tab or the server itself may have started it first. */
async function activeRun(d: PumpDeps): Promise<(RunAnswer & { run: UpdateRunState }) | null> {
  try {
    const a = await d.get();
    return a.run && !isFinal(a.run) ? { ...a, run: a.run } : null;
  } catch (err) {
    console.warn(`update: run state unavailable after a refused start: ${(err as Error).message}`);
    return null;
  }
}

/** Presses Update (or Go back): starts the run and follows it; a 409 while a run is active follows that run; any other refusal (app-managed copy, 403 from a paired device) becomes `error`. A second press while the first is on its way does nothing. */
export async function beginUpdate(body: UpdateRunRequest = {}, own = false, d: PumpDeps = PUMP_REAL): Promise<void> {
  if (store.starting) return;
  set({ starting: true, error: null, own });
  try {
    const { run } = await startUpdate(body);
    set({ run, watching: true, starting: false });
  } catch (err) {
    const a = err instanceof ApiWriteError && err.status === 409 ? await activeRun(d) : null;
    if (!a) {
      set({ starting: false, error: err instanceof ApiWriteError ? err.serverMessage : SAY().notStarted((err as Error).message) });
      return;
    }
    set({ run: a.run, openShells: a.openShells, supervised: a.supervised, watching: true, starting: false });
  }
  await pump(d);
}

/** Reads the run once (the page opened during a run, or the dialog needs the open-terminal count) and follows it when one is active. */
export async function loadRun(d: PumpDeps = PUMP_REAL): Promise<void> {
  try {
    const a = await d.get();
    const active = !!a.run && !isFinal(a.run);
    set({ run: store.watching ? store.run : a.run && seen(a.run) ? null : a.run, openShells: a.openShells, supervised: a.supervised, watching: store.watching || active });
  } catch (err) {
    console.warn(`update: run state unavailable: ${(err as Error).message}`);
    return;
  }
  if (store.watching) await pump(d);
}

/** The dialog lets go of the run; the chip goes on showing it. */
export const keepWorking = (): void => set({ own: false });

/** Dismisses a closing note or an error; a run that did not work is remembered, so a reload does not tell it again. */
export function dismissUpdate(): void {
  const { run } = store;
  if (run && didNotWork(run)) { seenHere = runKey(run); keep(SEEN_KEY, seenHere); }
  set({ run: null, watching: false, error: null, own: false });
}

/** The shared store, read once on mount. */
export function useUpdateStore(): UpdateStore {
  useEffect(() => { void loadRun(); }, []);
  return useSyncExternalStore(subscribe, updateStore, updateStore);
}
