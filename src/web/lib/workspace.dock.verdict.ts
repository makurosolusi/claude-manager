// The one sentence at the top of the Overview: is he needed, and who is at work (docs/plans/overview-redesign-t1662.md §1).
import type { ToneKey } from "./color.tokens.ts";
import { fmtInt } from "./format.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    waits: (n: number) => `${n} ${n === 1 ? "thing waits" : "things wait"} for you`, andWork: (waits: string, n: number) => `${waits}, ${n} at work`,
    work: (n: number) => `${n} at work`, andNothing: (work: string) => `${work}, nothing needs you`, calm: "All calm, nothing needs you",
    empty: "Nothing here yet", loading: "Checking…", unknown: "Couldn't check what waits for you", readOnly: "You can look here, not answer.",
    due: (n: number) => `${n} ${n === 1 ? "reminder is" : "reminders are"} due`,
  },
  {
    waits: (n) => `${fmtInt(n)} hal menunggu Anda`, andWork: (waits, n) => `${waits}, ${fmtInt(n)} bekerja`,
    work: (n) => `${fmtInt(n)} bekerja`, andNothing: (work) => `${work}, tidak ada yang perlu Anda`, calm: "Semua tenang, tidak ada yang perlu Anda",
    empty: "Belum ada apa-apa", loading: "Memeriksa…", unknown: "Tidak bisa memeriksa apa yang menunggu Anda", readOnly: "Di sini hanya bisa melihat.",
    due: (n) => `${fmtInt(n)} pengingat jatuh tempo`,
  },
);

export interface VerdictInput {
  /** `max(needs.count, now.waiting)`, so one question is never counted twice. */
  waits: number;
  working: number;
  /** Reminders that are due, the card hidden or not. */
  due: number;
  /** Nothing waits, and that is known (needs.store.ts). Without it nothing here says calm. */
  allClear: boolean;
  loading: boolean;
  /** Nothing has happened here yet. */
  empty: boolean;
  readOnly: boolean;
  /** Why the check is old or incomplete. */
  note?: string;
}

/** `warning` means something waits for him; the headline is then the way to it: Needs you, unless `to` says otherwise. */
export interface Verdict { tone: ToneKey; text: string; hint?: string; to?: "reminders" }

export function verdict({ waits, working, due, allClear, loading, empty, readOnly, note }: VerdictInput): Verdict {
  const t = SAY();
  if (waits > 0) {
    const text = working > 0 ? t.andWork(t.waits(waits), working) : t.waits(waits);
    return { tone: "warning", text, ...(readOnly ? { hint: t.readOnly } : {}) };
  }
  const hint = !allClear && note ? { hint: note } : {};
  if (due > 0) return { tone: "warning", to: "reminders", text: working > 0 ? t.andWork(t.due(due), working) : t.due(due), ...hint };
  if (loading) return { tone: "neutral", text: t.loading };
  if (working > 0) return { tone: "info", text: allClear ? t.andNothing(t.work(working)) : t.work(working), ...hint };
  if (!allClear) return { tone: "neutral", text: t.unknown, ...hint };
  return empty ? { tone: "neutral", text: t.empty } : { tone: "success", text: t.calm };
}
