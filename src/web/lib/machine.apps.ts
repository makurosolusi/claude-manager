import { useEffect, useState } from "react";
import type { AppQuitResult, AppQuitTarget, AppRow, AppsView } from "../../server/machine.types.ts";
import type { ApiState } from "./api.client.ts";
import { getSession, loadSession, sendJson } from "./api.write.ts";
import { fmtBytes } from "./machine.ts";

const APPS_API = "/api/machine/apps";
const FORBIDDEN = 403;

/** GET /api/machine/apps with the page token (the server answers only the owner's page); one retry with a fresh token after a 403. */
export async function getApps(signal?: AbortSignal): Promise<AppsView> {
  const once = async () => {
    const token = (getSession() ?? (await loadSession())).token;
    return fetch(APPS_API, { signal, cache: "no-store", headers: token ? { "X-CM-Token": token } : {} });
  };
  let res = await once();
  if (res.status === FORBIDDEN) {
    await loadSession(); // the dashboard restarted with a new token
    res = await once();
  }
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: unknown };
    throw new Error(`GET ${APPS_API} failed (${res.status}): ${typeof err.error === "string" ? err.error : res.statusText}`);
  }
  return (await res.json()) as AppsView;
}

/** The apps view, re-read whenever `tick` changes; a refresh keeps the old data on screen. */
export function useApps(tick: number): ApiState<AppsView> {
  const [state, setState] = useState<{ data: AppsView | undefined; error: Error | undefined }>({ data: undefined, error: undefined });
  useEffect(() => {
    const ctrl = new AbortController();
    getApps(ctrl.signal).then(
      (data) => setState({ data, error: undefined }),
      (error: unknown) => { if (!ctrl.signal.aborted) setState((s) => ({ data: s.data, error: error instanceof Error ? error : new Error(String(error)) })); },
    );
    return () => ctrl.abort();
  }, [tick]);
  return { ...state, loading: state.data === undefined && state.error === undefined, stale: false };
}

/** The app list is refetched this often; the server caches a scan for 30 s. */
export const APPS_POLL_MS = 30_000;
/** Most apps shown: the suggestions plus the biggest others. */
export const APPS_SHOWN = 15;
export const APPS_UNSUPPORTED = "Finding apps to close isn't supported on this system yet. It works on macOS.";
export const APPS_NOTE = "Show brings an app forward so you can save and quit it yourself. Quit stops it now: unsaved work may be lost.";
export const QUIT_WARNING = "Quit stops the app at once. If it doesn't save on its own, unsaved work is lost. Use Show first to save it yourself.";
export const FORCE_WARNING = "This app ignored the quit. Force quit ends it immediately and unsaved work is lost.";

/** Show, quit or force quit one listed app (POST /api/machine/apps/quit); the server rechecks it is still the app listed. */
export const closeApp = (a: AppRow, mode: AppQuitTarget["mode"]) =>
  sendJson<AppQuitResult>("POST", `${APPS_API}/quit`, { asn: a.asn, pid: a.pid, startedAt: a.startedAt, bundleId: a.bundleId, mode, confirm: true, ...(mode === "force" ? { confirmForce: true } : {}) }, "*");

/** The suggestions first, then the other apps (largest first), at most `APPS_SHOWN` rows. */
export function shownApps(view: AppsView): { suggested: AppRow[]; others: AppRow[] } {
  const suggested = view.apps.filter((a) => a.suggest);
  const others = view.apps.filter((a) => !a.suggest).slice(0, Math.max(0, APPS_SHOWN - suggested.length));
  return { suggested, others };
}

/** What closing a suggested app gives, in one sentence. */
export function suggestLine(a: AppRow, cap: number): string {
  const s = a.suggest;
  if (!s) return "";
  const room = s.extraWorkers > 0 ? `room for ${s.extraWorkers} more worker${s.extraWorkers === 1 ? "" : "s"} (${cap} → ${cap + s.extraWorkers})` : "not enough for another worker yet";
  return `Closing it frees about ${fmtBytes(a.freedBytes)}, ${room}.`;
}

/** The muted second line of an app that isn't suggested. */
export function plainLine(a: AppRow): string {
  if (a.protected) return `Protected: ${a.protected}.`;
  if (a.idleMin === null) return "Not tracked yet.";
  return `${a.procs} process${a.procs === 1 ? "" : "es"} · ${a.cpu.toFixed(1)}% CPU`;
}
