import { useState } from "react";
import type { ManagersList } from "../../server/managers.types.ts";
import type { HistorySession, RecentPage, UsedPlace } from "../../browser/browser.history.ts";
import { useApi } from "./api.client.ts";
import type { BrowserFacts, ProfileView, Read } from "./browser.judge.ts";
import { sessionsOf, type BrowserSession } from "./browser.view.ts";
import { fmtBytes, usePoll } from "./machine.ts";
import { call } from "./managers.client.ts";
import { words } from "../../lang/lang.ts";

// The reads of the Browser page and what its profile writes answer in words.

export const SESSIONS = "/api/browser/sessions";
export const PROFILES = "/api/browser/profiles";
const RECENT = "/api/browser/recent";
const HISTORY = "/api/browser/history";
/** Who drives each session: call names, animals and projects for the cards, the History rows and its filters. */
const MANAGERS = "/api/managers";
const NO_MANAGERS: ManagersList["managers"] = [];
/** How often the managers and browser lists are re-read while the tab is visible. */
const MANAGERS_POLL_MS = 30_000;
const RECENT_LIMIT = 8;
/** The history read for the last day's suggestions. */
const DAY_MS = 24 * 3_600_000;
const DAY_LIMIT = 200;

const readOf = <T,>(state: { data?: unknown; error?: Error | null }, pick: (data: never) => T): Read<T> =>
  state.data !== undefined ? pick(state.data as never) : state.error ? "failed" : null;

/** Everything the page reads, and the facts the judgement takes. `pushed` is the live list from the hub, when it arrived. */
export function useBrowserData(tick: number, pushed: BrowserSession[] | null) {
  // Re-read on an interval too: a host that comes up later adds the call names the cards would otherwise lack,
  // and a list that can no longer be refreshed is noticed and dated.
  const [pollTick] = usePoll(MANAGERS_POLL_MS);
  const fetched = useApi<{ sessions?: BrowserSession[]; seen?: unknown; cap?: number }>(SESSIONS, {}, tick + pollTick);
  const profiles = useApi<{ profiles: ProfileView[] }>(PROFILES, {}, tick);
  const recent = useApi<{ recent: RecentPage[]; places: UsedPlace[] }>(RECENT, { limit: RECENT_LIMIT }, tick);
  // Fixed at the first render: a moving `from` would be a new read every second.
  const [dayStart] = useState(() => Date.now() - DAY_MS);
  const history = useApi<{ sessions: HistorySession[] }>(HISTORY, { from: dayStart, limit: DAY_LIMIT }, tick);
  const managers = useApi<ManagersList>(MANAGERS, {}, tick + pollTick).data?.managers ?? NO_MANAGERS;
  const facts: BrowserFacts = {
    sessions: pushed ?? readOf(fetched, sessionsOf),
    profiles: readOf(profiles, (d: { profiles: ProfileView[] }) => d.profiles),
    recent: readOf(recent, (d: { recent: RecentPage[] }) => d.recent),
    history: readOf(history, (d: { sessions: HistorySession[] }) => d.sessions),
    managers, cap: fetched.data?.cap ?? null,
    video: (fetched.data?.sessions ?? []).filter((s) => s.video).length,
  };
  return { fetched, profiles, places: recent.data?.places ?? [], managers, facts };
}

type Trashed = { batch: string; moved: string[]; bytes: number; skipped: { name: string; reason: string }[] };
type Restored = { restored: string[]; renamed: { from: string; to: string }[]; kept: string[] };
export interface Outcome { tone: "success" | "danger"; text: string; undo?: () => Promise<Outcome> }

const SAY = words(
  {
    moved: (n: number, size: string | null) => [`Moved ${n} profile${n === 1 ? "" : "s"} to the Trash`, size].filter(Boolean).join(" · "),
    restored: (n: number) => `Restored ${n} profile${n === 1 ? "" : "s"}.`, skipped: (list: string) => `Left in place: ${list}.`,
    renamed: (from: string, to: string) => `${from} is back in use, so the old one came back as ${to}.`,
    stayed: (list: string) => `Still in the Trash: ${list}.`, nothing: "Nothing was left in the Trash to restore.",
  },
  {
    moved: (n, size) => [`${n} profil dipindahkan ke Sampah`, size].filter(Boolean).join(" · "),
    restored: (n) => `${n} profil dikembalikan.`, skipped: (list) => `Tidak dipindahkan: ${list}.`,
    renamed: (from, to) => `${from} sudah dipakai lagi, jadi yang lama kembali sebagai ${to}.`,
    stayed: (list) => `Masih di Sampah: ${list}.`, nothing: "Tidak ada yang tersisa di Sampah untuk dikembalikan.",
  },
);

async function restore(batch: string): Promise<Outcome> {
  const r = await call<Restored>("POST", `${PROFILES}/restore`, { batch });
  const t = SAY();
  const plain = r.restored.length - r.renamed.length;
  const text = [
    plain > 0 ? t.restored(plain) : "",
    ...r.renamed.map((n) => t.renamed(n.from, n.to)),
    r.kept.length ? t.stayed(r.kept.join(", ")) : "",
  ].filter(Boolean).join(" ");
  return { tone: r.restored.length ? "success" : "danger", text: text || t.nothing };
}

/**
 * Moves profiles to the Trash: says how many and how big, names each one left with why, and offers the way back.
 * `picked`: the owner chose this one profile himself; otherwise the server judges each again.
 */
export async function trashProfiles(names: string[], picked = false): Promise<Outcome> {
  const r = await call<Trashed>("POST", `${PROFILES}/trash`, { names, ...(picked && { picked }) });
  const t = SAY();
  const moved = r.moved.length > 0;
  const text = [
    moved ? `${t.moved(r.moved.length, r.bytes > 0 ? fmtBytes(r.bytes) : null)}.` : "",
    r.skipped.length ? t.skipped(r.skipped.map((s) => `${s.name} (${s.reason})`).join(", ")) : "",
  ].filter(Boolean).join(" ");
  if (!moved) return { tone: "danger", text };
  return {
    tone: "success", text,
    undo: () => restore(r.batch),
  };
}
