// "Since you last looked": what is new on Activity, in one sentence. Counts only what is loaded and says when there may be more.
import { words } from "../../lang/lang.ts";
import { type FeedItem, foldKey } from "./activity.feed.ts";
import { dayKey } from "./telegram.history.client.ts";

const many = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const SAY = words(
  {
    since: (ago: string) => `Since you last looked, ${ago}`, today: "Today", nothing: "Nothing new since you last looked", nothingToday: "Today: nothing yet",
    unsure: "Some of it couldn't be loaded, so what is new is not known", atLeast: (list: string) => `at least ${list}`,
    now: "just now", mins: (n: number) => `${many(n, "minute")} ago`, hours: (n: number) => `${many(n, "hour")} ago`, days: (n: number) => `${many(n, "day")} ago`,
    chats: (n: number) => `${many(n, "chat")} worked`, problems: (n: number) => many(n, "problem"), decisions: (n: number) => many(n, "decision"),
    answers: (n: number) => many(n, "answer"), reminders: (n: number) => many(n, "reminder change"), events: (n: number) => many(n, "other event"),
  },
  {
    since: (ago) => `Sejak terakhir Anda lihat, ${ago}`, today: "Hari ini", nothing: "Tidak ada yang baru sejak terakhir Anda lihat", nothingToday: "Hari ini: belum ada apa-apa",
    unsure: "Sebagian tidak bisa dimuat, jadi yang baru belum diketahui", atLeast: (list) => `setidaknya ${list}`,
    now: "baru saja", mins: (n) => `${n} menit lalu`, hours: (n) => `${n} jam lalu`, days: (n) => `${n} hari lalu`,
    chats: (n) => `${n} chat bekerja`, problems: (n) => `${n} kendala`, decisions: (n) => `${n} keputusan`,
    answers: (n) => `${n} jawaban`, reminders: (n) => `${n} perubahan pengingat`, events: (n) => `${n} kejadian lain`,
  },
);

function ago(ms: number): string {
  const t = SAY();
  if (ms < MIN) return t.now;
  if (ms < HOUR) return t.mins(Math.floor(ms / MIN));
  return ms < DAY ? t.hours(Math.floor(ms / HOUR)) : t.days(Math.floor(ms / DAY));
}

type Kind = "chats" | "problems" | "decisions" | "answers" | "reminders" | "events";
const KINDS: readonly Kind[] = ["chats", "problems", "decisions", "answers", "reminders", "events"];

/** What one item counts as, and what makes it one of that kind; a window gap is not news. */
function tally(i: FeedItem): [Kind, string] | undefined {
  if (i.source === "work") {
    if (i.item.kind === "work") return ["chats", i.item.sessionId];
    if (i.item.kind === "problem" || i.item.state === "failed") return ["problems", foldKey(i)!];
    return ["events", foldKey(i)!];
  }
  if (i.source === "notices") {
    if ("gap" in i) return undefined;
    return [i.group.row.decision === "error" ? "problems" : "events", foldKey(i)!];
  }
  // Each decision, answer and reminder change is one of its own.
  return [i.source, i.key];
}

export interface Verdict { level: "good" | "warn" | "unknown"; title: string }

/**
 * The sentence over Activity. `since` = when he last looked (null on the first visit, which tells today instead). `more` = older
 * items exist that are not loaded; `failed` = a source could not be loaded.
 */
export function activityVerdict(items: readonly FeedItem[], since: string | null, now: number, { more = false, failed = false } = {}): Verdict {
  const t = SAY();
  const today = dayKey(new Date(now).toISOString());
  const fresh = (at: string) => (since ? Date.parse(at) > Date.parse(since) : dayKey(at) === today);
  const seen = new Map<Kind, Set<string>>();
  for (const item of items) {
    const found = fresh(item.at) ? tally(item) : undefined;
    if (!found) continue;
    const [kind, id] = found;
    if (!seen.has(kind)) seen.set(kind, new Set());
    seen.get(kind)!.add(id);
  }
  const list = KINDS.flatMap((k) => (seen.has(k) ? [t[k](seen.get(k)!.size)] : [])).join(", ");
  if (!list) return failed ? { level: "unknown", title: t.unsure } : { level: "good", title: since ? t.nothing : t.nothingToday };
  // Everything loaded is new while older items are still on the server: the counts are a floor.
  const partial = failed || (more && items.every((i) => fresh(i.at)));
  const head = since ? t.since(ago(now - Date.parse(since))) : t.today;
  return { level: seen.has("problems") ? "warn" : "good", title: `${head}: ${partial ? t.atLeast(list) : list}` };
}
