import { useEffect, useState } from "react";
import { getSession, loadSession } from "./api.write.ts";

/** localStorage key of the laptop dashboard port a remote dashboard links back to. */
const HOME_KEY = "cm.home";
const MAX_PORT = 65535;

/** `v` as a port (integer 1-65535) or null. */
export function parsePort(v: string | null): number | null {
  if (v === null || !/^\d{1,5}$/.test(v)) return null;
  const n = Number(v);
  return n >= 1 && n <= MAX_PORT ? n : null;
}

/** Reads `?home=<port>` once, saves it per origin and drops it from the address; falls back to the saved one. */
function readHome(): number | null {
  try {
    const url = new URL(location.href);
    const given = parsePort(url.searchParams.get("home"));
    if (url.searchParams.has("home")) {
      url.searchParams.delete("home");
      history.replaceState(history.state, "", url);
    }
    if (given !== null) { localStorage.setItem(HOME_KEY, String(given)); return given; }
    return parsePort(localStorage.getItem(HOME_KEY));
  } catch (e) {
    console.warn(`home link unavailable: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}

/** Where this dashboard is opened from: `local` (null = not loaded yet), `tunnel`, and the laptop port to link back to (null = unknown). */
export function useDashboardPlace(): { local: boolean | null; tunnel: boolean; home: number | null } {
  const [s, setS] = useState(getSession());
  const [home, setHome] = useState<number | null>(null);
  useEffect(() => {
    let alive = true;
    loadSession().then((v) => alive && setS(v), (e: unknown) => console.warn(`session load failed: ${e instanceof Error ? e.message : String(e)}`));
    setHome(readHome());
    return () => { alive = false; };
  }, []);
  // An old server sends no flag: treat it as local, as before.
  return { local: s === null ? null : s.local !== false, tunnel: s?.tunnel === true, home };
}

/** Whether `e` is the local-only refusal (403 code "local-only"). */
export function isLocalOnly(e: unknown): boolean {
  if (typeof e !== "object" || e === null) return false;
  const x = e as { status?: unknown; code?: unknown };
  return x.status === 403 && x.code === "local-only";
}
