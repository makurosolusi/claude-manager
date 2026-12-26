import { useCallback, useEffect, useRef, useState } from "react";
import { currentLang, words } from "../../lang/lang.ts";
import { heldKey, hold, peek } from "@/lib/api.store.ts";
import { useHeld } from "@/lib/held.use.ts";
import { COULDNT } from "@/lib/error.copy.ts";
import { fmtTime } from "@/lib/format.ts";
import { whyOf } from "@/lib/managers.client.ts";
import { stampOf } from "@/lib/stamp.ts";
import { startVisiblePoll } from "@/lib/poll.visible.ts";
import { FilesError } from "@/lib/workspace.files.ts";

/** Why a card's read failed. `offline`: nobody answered, which the column says once for every card. */
export interface ReadFail { offline: boolean; message: string }

/** Every client marks an unanswered call differently: status 0, or getJson's "network error". */
const unanswered = (e: unknown): boolean => (e as { status?: unknown } | null)?.status === 0 || (e instanceof Error && /network error|Failed to fetch/i.test(e.message));

export const failOf = (e: unknown): ReadFail => ({ offline: unanswered(e), message: e instanceof FilesError ? e.serverMessage : whyOf(e) });

/** He stopped the service himself, which the page already says: not a failed check of a card that has something to show. */
const stoppedByOwner = (e: unknown): boolean => e instanceof FilesError && e.status === 503 && e.body.hostStoppedByOwner === true;

export interface DockRead<T> {
  data: T | null;
  fail: ReadFail | null;
  okAt: number | null;
  /** `data` is from before a reload and was not read again: show it, start nothing from it. */
  restored: boolean;
  reload: () => Promise<void>;
}

/** The held name of `name` for one `key`, so no key ever shows another's answer. */
export const heldName = (name: string, key: string): string => (key ? `${name}?k=${encodeURIComponent(key)}` : name);

/**
 * Reads now, every `ms` while the tab is visible (0: only when `key` or `stamp` changes) and on `reload`; `on` false reads nothing.
 * The answer is held as `name` + `key` (view.tab.allow.ts says whether it outlives a reload), so it is there on the first draw.
 * `key` says whose data it is; `stamp` only that it may be out of date, and what is shown stays. A failed read keeps the last data.
 */
export function useDockRead<T>(read: () => Promise<T>, { on, ms, name, key = "", stamp = "" }: { on: boolean; ms: number; name: string; key?: string; stamp?: string }): DockRead<T> {
  const at = heldName(name, key);
  const held = useHeld<T>(at);
  const [failed, setFailed] = useState<{ at: string; fail: ReadFail } | null>(null);
  const now = useRef({ read, at });
  now.current = { read, at };
  const reload = useCallback(async () => {
    const { read, at } = now.current;
    try {
      hold(at, await read());
      setFailed((f) => (f?.at === at ? null : f));
    } catch (e) {
      // A late failure of a key no longer shown says nothing.
      if (at !== now.current.at) return;
      setFailed(peek(heldKey(at))?.data != null && stoppedByOwner(e) ? null : { at, fail: failOf(e) });
    }
  }, []);
  useEffect(() => {
    if (!on) return;
    void reload();
    return ms > 0 ? startVisiblePoll(reload, ms) : undefined;
  }, [on, ms, at, stamp, reload]);
  return { data: held.data ?? null, fail: failed?.at === at ? failed.fail : null, okAt: held.okAt ?? null, restored: held.restored, reload };
}

/** "14:02", the time of day a kept number was read. Indonesian takes en-GB as format.ts does: a colon, whatever the browser's locale. */
export const clockAt = (ms: number): string => new Date(ms).toLocaleTimeString(currentLang() === "id" ? "en-GB" : [], { hour: "2-digit", minute: "2-digit", hour12: false });

const SAY = words(
  { asOf: (at: string) => `as of ${at}`, notChecked: "not checked" },
  { asOf: (at) => `per ${at}`, notChecked: "belum dicek" },
);
/** "as of 14:02 · 5m ago", the date too when it was not today, or "not checked" when nothing was ever read. */
export function asOf(okAt: number | null | undefined, now: number = Date.now()): string {
  if (!okAt) return SAY().notChecked;
  const iso = new Date(okAt).toISOString();
  const when = new Date(okAt).toDateString() === new Date(now).toDateString() ? clockAt(okAt) : fmtTime(iso, now);
  const age = stampOf(iso, now)?.age;
  return SAY().asOf(age ? `${when} · ${age}` : when);
}

export { COULDNT };
