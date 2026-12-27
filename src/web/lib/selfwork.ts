import { useEffect, useState } from "react";
import type { SelfWork } from "../../db/selfwork.repository.ts";
import { SELF_WORK_MAX_IDS } from "../../server/selfwork.limits.ts";
import { call } from "./managers.client.ts";
import { fmtInt, plural } from "./format.ts";
import { startVisiblePoll } from "./poll.visible.ts";
import { words } from "../../lang/lang.ts";

export type { SelfWork };

const SAY = words(
  {
    edit: (n: number) => plural(n, "edit"), shell: (n: number) => `${fmtInt(n)} shell`, read: (n: number) => plural(n, "read"),
    dispatch: (n: number) => plural(n, "dispatch", "dispatches"), line: (parts: string) => `Own work: ${parts}`,
    badge: "Doing the work itself", tip: "Managers should look, then delegate edits and long work.",
  },
  {
    edit: (n) => `${fmtInt(n)} suntingan`, shell: (n) => `${fmtInt(n)} perintah`, read: (n) => `${fmtInt(n)} bacaan`,
    dispatch: (n) => `${fmtInt(n)} tugas ke helper`, line: (parts) => `Dikerjakan sendiri: ${parts}`,
    badge: "Mengerjakannya sendiri", tip: "Manager sebaiknya melihat, lalu menyerahkan pengubahan dan pekerjaan panjang.",
  },
);

/** Own edits + shell calls needed before the badge can show (a handful of calls is normal for a manager). */
export const SELF_WORK_MIN = 10;
/** Own edit + shell calls must exceed this many times the dispatches for the badge to show. */
export const SELF_WORK_RATIO = 5;
export const SELF_WORK_POLL_MS = 30_000;

export const selfWorkBadge = () => SAY().badge;
export const selfWorkTip = () => SAY().tip;

/** True when the session does the work itself instead of delegating it. */
export const doingTheWork = (w: SelfWork) => {
  const hands = w.edit + w.shell;
  return hands >= SELF_WORK_MIN && hands > SELF_WORK_RATIO * w.dispatch;
};

/** "Own work: 12 edits · 8 shell · 30 reads · 4 dispatches"; parts that are 0 are left out, and "" when all are. */
export const selfWorkText = (w: SelfWork) => {
  const t = SAY();
  const parts = (["edit", "shell", "read", "dispatch"] as const).filter((k) => w[k] > 0).map((k) => t[k](w[k]));
  return parts.length ? t.line(parts.join(" · ")) : "";
};

/** GET /api/managers/self-work for up to SELF_WORK_MAX_IDS ids. */
export const loadSelfWork = (ids: readonly string[]) => call<Record<string, SelfWork>>("GET", `/api/managers/self-work?ids=${ids.map(encodeURIComponent).join(",")}`);

/** Own-work counts for `ids`, refreshed every SELF_WORK_POLL_MS; empty until loaded, and a failed load keeps the last value (the meter is a hint). */
export function useSelfWork(ids: readonly string[]): Record<string, SelfWork> {
  const [data, setData] = useState<Record<string, SelfWork>>({});
  const key = ids.slice(0, SELF_WORK_MAX_IDS).join(",");
  useEffect(() => {
    if (!key) return;
    let live = true;
    // One read at a time, the first one too: a read held for a lost line would get a second one beside it.
    let reading: Promise<unknown> | null = null;
    const load = () => (reading ??= loadSelfWork(key.split(",")).then((d) => live && setData(d))
      .catch((e: unknown) => console.warn(`self-work failed: ${(e as Error).message}`)).finally(() => { reading = null; }));
    void load();
    const stop = startVisiblePoll(load, SELF_WORK_POLL_MS);
    return () => { live = false; stop(); };
  }, [key]);
  return data;
}
