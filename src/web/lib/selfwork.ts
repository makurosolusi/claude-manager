import { useEffect, useState } from "react";
import type { SelfWork } from "../../db/selfwork.repository.ts";
import { SELF_WORK_MAX_IDS } from "../../server/selfwork.limits.ts";
import { call } from "./managers.client.ts";
import { plural } from "./format.ts";

export type { SelfWork };

/** Own edits + shell calls needed before the badge can show (a handful of calls is normal for a manager). */
export const SELF_WORK_MIN = 10;
/** Own edit + shell calls must exceed this many times the dispatches for the badge to show. */
export const SELF_WORK_RATIO = 5;
export const SELF_WORK_POLL_MS = 30_000;
export const SELF_WORK_TIP = "Managers should look, then delegate edits and long work.";

/** True when the session does the work itself instead of delegating it. */
export const doingTheWork = (w: SelfWork) => {
  const hands = w.edit + w.shell;
  return hands >= SELF_WORK_MIN && hands > SELF_WORK_RATIO * w.dispatch;
};

/** "Own work: 12 edits · 8 shell · 30 reads · 4 dispatches". */
export const selfWorkText = (w: SelfWork) =>
  `Own work: ${plural(w.edit, "edit")} · ${w.shell} shell · ${plural(w.read, "read")} · ${plural(w.dispatch, "dispatch", "dispatches")}`;

/** GET /api/managers/self-work for up to SELF_WORK_MAX_IDS ids. */
export const loadSelfWork = (ids: readonly string[]) => call<Record<string, SelfWork>>("GET", `/api/managers/self-work?ids=${ids.map(encodeURIComponent).join(",")}`);

/** Own-work counts for `ids`, refreshed every SELF_WORK_POLL_MS; empty until loaded, and a failed load keeps the last value (the meter is a hint). */
export function useSelfWork(ids: readonly string[]): Record<string, SelfWork> {
  const [data, setData] = useState<Record<string, SelfWork>>({});
  const key = ids.slice(0, SELF_WORK_MAX_IDS).join(",");
  useEffect(() => {
    if (!key) return;
    let live = true;
    const load = () => loadSelfWork(key.split(",")).then((d) => live && setData(d)).catch((e: unknown) => console.warn(`self-work failed: ${(e as Error).message}`));
    void load();
    const t = setInterval(load, SELF_WORK_POLL_MS);
    return () => { live = false; clearInterval(t); };
  }, [key]);
  return data;
}
