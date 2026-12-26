import { useCallback, useEffect, useRef, useState } from "react";
import { currentLang, words } from "../../lang/lang.ts";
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

export interface DockRead<T> { data: T | null; fail: ReadFail | null; okAt: number | null; reload: () => Promise<void> }

/**
 * Reads now, every `ms` while the tab is visible (0: only when `key` changes) and on `reload`; `on` false reads nothing. A failed read
 * keeps the last data and when it was read.
 */
export function useDockRead<T>(read: () => Promise<T>, { on, ms, key = "" }: { on: boolean; ms: number; key?: string }): DockRead<T> {
  const [state, setState] = useState<Omit<DockRead<T>, "reload">>({ data: null, fail: null, okAt: null });
  const now = useRef(read);
  now.current = read;
  const reload = useCallback(async () => {
    try {
      const data = await now.current();
      setState({ data, fail: null, okAt: Date.now() });
    } catch (e) {
      setState((s) => ({ ...s, fail: s.data !== null && stoppedByOwner(e) ? null : failOf(e) }));
    }
  }, []);
  useEffect(() => {
    if (!on) return;
    void reload();
    return ms > 0 ? startVisiblePoll(reload, ms) : undefined;
  }, [on, ms, key, reload]);
  return { ...state, reload };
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
