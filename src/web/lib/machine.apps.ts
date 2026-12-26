import { useEffect, useState } from "react";
import type { AppQuitResult, AppQuitTarget, AppRow, AppsView } from "../../server/machine.types.ts";
import type { ApiState } from "./api.client.ts";
import { getSession, loadSession, sendJson } from "./api.write.ts";
import { useHeld } from "./held.use.ts";
import { fmtBytes } from "./machine.ts";
import { MACHINE_SAY } from "./machine.words.ts";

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

/** The apps view, re-read whenever `tick` changes; a refresh or a return keeps the old data on screen. */
export function useApps(tick: number): ApiState<AppsView> {
  // Held with the time it was read; not in view.tab.allow.ts, since a reload must not show the apps of another moment.
  const { data, okAt, hold } = useHeld<AppsView>("card:machine.apps");
  const [error, setError] = useState<Error>();
  useEffect(() => {
    const ctrl = new AbortController();
    getApps(ctrl.signal).then(
      (view) => { hold(view); setError(undefined); },
      (e: unknown) => { if (!ctrl.signal.aborted) setError(e instanceof Error ? e : new Error(String(e))); },
    );
    return () => ctrl.abort();
  }, [tick, hold]);
  return { data, error, okAt, loading: data === undefined && error === undefined, stale: false };
}

/** The app list is refetched this often; the server caches a scan for 30 s. */
export const APPS_POLL_MS = 30_000;
/** Most apps shown: the suggestions plus the biggest others. */
export const APPS_SHOWN = 15;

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
  const t = MACHINE_SAY();
  const room = s.extraWorkers > 0 ? t.roomMore(s.extraWorkers, cap, cap + s.extraWorkers) : t.noRoom;
  return t.frees(fmtBytes(a.freedBytes), room);
}

/** The muted second line of an app that isn't suggested. */
export function plainLine(a: AppRow): string {
  const t = MACHINE_SAY();
  if (a.protected) return t.protectedBy(a.protected);
  if (a.idleMin === null) return t.notTracked;
  return t.appLine(a.procs, a.cpu.toFixed(1));
}
