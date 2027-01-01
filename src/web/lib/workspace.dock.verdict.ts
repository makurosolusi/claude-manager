// The one sentence at the top of the Overview: is he needed, and who is at work (docs/plans/overview-redesign-t1662.md §1).
import type { ToneKey } from "./color.tokens.ts";
import { fmtInt } from "./format.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    waits: (n: number) => `${n} ${n === 1 ? "thing waits" : "things wait"} for you`, andWork: (waits: string, n: number) => `${waits}, ${n} at work`,
    work: (n: number) => `${n} at work`, andNothing: (work: string) => `${work}, nothing needs you`, calm: "All calm, nothing needs you",
    empty: "Nothing here yet", loading: "Checking…", unknown: "Couldn't check what waits for you", readOnly: "You can look here, not answer.",
    due: (n: number) => `${n} ${n === 1 ? "reminder is" : "reminders are"} due`, unread: "Couldn't read your reminders",
    stuck: (n: number) => `${n} stuck`, andStuck: (text: string, n: number) => `${text}, ${n} stuck`,
    ready: (n: number) => `${n} ${n === 1 ? "request is" : "requests are"} ready to check`,
    out: "This connection has no tokens left", almost: "Tokens are almost used up", trouble: "This connection has a problem",
    calmReady: (ready: string) => `All calm, ${ready}`, andReady: (work: string, ready: string) => `${work}, ${ready}`,
  },
  {
    waits: (n) => `${fmtInt(n)} hal menunggu Anda`, andWork: (waits, n) => `${waits}, ${fmtInt(n)} bekerja`,
    work: (n) => `${fmtInt(n)} bekerja`, andNothing: (work) => `${work}, tidak ada yang perlu Anda`, calm: "Semua tenang, tidak ada yang perlu Anda",
    empty: "Belum ada apa-apa", loading: "Memeriksa…", unknown: "Tidak bisa memeriksa apa yang menunggu Anda", readOnly: "Di sini hanya bisa melihat.",
    due: (n) => `${fmtInt(n)} pengingat jatuh tempo`, unread: "Pengingat tidak bisa dibaca",
    stuck: (n) => `${fmtInt(n)} macet`, andStuck: (text, n) => `${text}, ${fmtInt(n)} macet`,
    ready: (n) => `${fmtInt(n)} permintaan siap dicek`,
    out: "Token koneksi ini habis", almost: "Token hampir habis", trouble: "Koneksi ini bermasalah",
    calmReady: (ready) => `Semua tenang, ${ready}`, andReady: (work, ready) => `${work}, ${ready}`,
  },
);

export interface VerdictInput {
  /** `max(needs.count, now.waiting)`, so one question is never counted twice. */
  waits: number;
  working: number;
  /** Reminders that are due, the card hidden or not. */
  due: number;
  /** This chat's stuck tasks that Needs you does not already ask about. */
  stuck: number;
  /** What is the matter with this chat's connection: no tokens left, nearly none, or it does not work or answer. */
  connection?: "out" | "almost" | "trouble" | null;
  /** His requests that are ready for him to check: said only when all is calm. */
  ready: number;
  /** How the read behind `due` stands: unless it is "ok", a zero there says nothing. */
  reminders: "ok" | "loading" | "failed";
  /** Nothing waits, and that is known (needs.store.ts). Without it nothing here says calm. */
  allClear: boolean;
  loading: boolean;
  /** Nothing has happened here yet. */
  empty: boolean;
  readOnly: boolean;
  /** Why the check is old or incomplete. */
  note?: string;
}

/** `warning` means something waits for him; the headline is then the way to it: Needs you, unless `to` says otherwise. With `to` it leads there in a calm tone too. */
export interface Verdict { tone: ToneKey; text: string; hint?: string; to?: "reminders" | "work" | "connection" | "requests" }

const hinted = (...lines: (string | false | undefined)[]): { hint?: string } => {
  const hint = lines.filter(Boolean).join(" · ");
  return hint ? { hint } : {};
};

export function verdict({ waits, working, due, stuck, connection, ready, reminders, allClear, loading, empty, readOnly, note }: VerdictInput): Verdict {
  const t = SAY();
  const unread = reminders === "failed" && t.unread;
  const andWork = (text: string) => (working > 0 ? t.andWork(text, working) : text);
  const andStuck = (text: string) => (stuck > 0 ? t.andStuck(text, stuck) : text);
  if (waits > 0) return { tone: "warning", text: andStuck(andWork(t.waits(waits))), ...hinted(readOnly && t.readOnly, unread) };
  const hint = hinted(!allClear && note, unread);
  if (due > 0) return { tone: "warning", to: "reminders", text: andStuck(andWork(t.due(due))), ...hint };
  if (stuck > 0) return { tone: "warning", to: "work", text: working > 0 ? andStuck(t.work(working)) : t.stuck(stuck), ...hint };
  if (connection) return { tone: connection === "out" ? "danger" : "warning", to: "connection", text: andWork(t[connection]), ...hint };
  // With nothing else to check, a reminders read on its way is still a check on its way.
  if (loading || (reminders === "loading" && allClear)) return { tone: "neutral", text: t.loading };
  const check = allClear && !unread && ready > 0 ? t.ready(ready) : undefined;
  if (working > 0) {
    if (check) return { tone: "info", to: "requests", text: t.andReady(t.work(working), check) };
    return { tone: "info", text: allClear && !unread ? t.andNothing(t.work(working)) : t.work(working), ...hint };
  }
  if (!allClear) return { tone: "neutral", text: t.unknown, ...hint };
  if (unread) return { tone: "neutral", text: unread };
  if (check) return { tone: "success", to: "requests", text: t.calmReady(check) };
  return empty ? { tone: "neutral", text: t.empty } : { tone: "success", text: t.calm };
}
