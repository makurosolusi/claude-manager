// The unfiled owner requests above the board: how a row reads, the title offered for "File", and the check before it is sent.
import { REQUEST_TITLE_MAX, REQUEST_TITLE_MIN, type InboxChannel, type InboxItem } from "../../tasks/tasks.types.ts";
import { words } from "../../lang/lang.ts";
import { fmtInt } from "./format.ts";

/** Longest excerpt of a request in its row. */
export const EXCERPT_MAX = 140;
const TITLE_WORDS_MIN = 3;
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

const CHANNEL = words({ web: "Chat", telegram: "Telegram", backfill: "Earlier chat" }, { web: "Chat", telegram: "Telegram", backfill: "Chat terdahulu" });
/** Where a request came from; each name is read in the page's language when it is drawn. */
export const CHANNEL_LABEL: Readonly<Record<InboxChannel, string>> = {
  get web() { return CHANNEL().web; },
  get telegram() { return CHANNEL().telegram; },
  get backfill() { return CHANNEL().backfill; },
};
const SAY = words(
  {
    length: (min: number, max: number) => `Use ${min} to ${max} characters on one line.`, atLeast: (n: number) => `Use at least ${n} words.`,
    now: "just now", mins: (n: number) => `${n} min ago`, hours: (n: number) => `${n} h ago`, days: (n: number) => `${n} d ago`,
  },
  {
    length: (min, max) => `Gunakan ${fmtInt(min)} sampai ${fmtInt(max)} karakter dalam satu baris.`, atLeast: (n) => `Gunakan sedikitnya ${fmtInt(n)} kata.`,
    now: "baru saja", mins: (n) => `${fmtInt(n)} mnt lalu`, hours: (n) => `${fmtInt(n)} jam lalu`, days: (n) => `${fmtInt(n)} hari lalu`,
  },
);

const flat = (s: string) => s.replace(/\s+/g, " ").trim();
const cut = (s: string, max: number) => {
  if (s.length <= max) return s;
  const head = s.slice(0, max - 1);
  const at = head.lastIndexOf(" ");
  return `${(at > max / 2 ? head.slice(0, at) : head).trimEnd()}…`;
};

/** A request as one short line for its row. */
export const excerpt = (text: string): string => cut(flat(text), EXCERPT_MAX);

/** The title offered when the owner files a request: its first sentence or line, at most REQUEST_TITLE_MAX characters. */
export function suggestTitle(text: string): string {
  const first = flat(text.split(/\n/).find((l) => l.trim()) ?? "");
  const sentence = /^.*?[.!?](?=\s|$)/.exec(first)?.[0] ?? first;
  return cut(sentence.replace(/[.!?]+$/, ""), REQUEST_TITLE_MAX);
}

/** What is wrong with a title the host would refuse (length and word count), else null; the host's fragment and duplicate checks stay its own. */
export function titleProblem(title: string): string | null {
  const t = flat(title);
  if (t.length < REQUEST_TITLE_MIN || t.length > REQUEST_TITLE_MAX) return SAY().length(REQUEST_TITLE_MIN, REQUEST_TITLE_MAX);
  if (t.split(" ").length < TITLE_WORDS_MIN) return SAY().atLeast(TITLE_WORDS_MIN);
  return null;
}

/** "just now", "5 min ago", "3 h ago", "2 d ago". */
export function inboxAge(at: number, now: number): string {
  const d = Math.max(0, now - at);
  const t = SAY();
  if (d < MINUTE_MS) return t.now;
  if (d < HOUR_MS) return t.mins(Math.floor(d / MINUTE_MS));
  if (d < DAY_MS) return t.hours(Math.floor(d / HOUR_MS));
  return t.days(Math.floor(d / DAY_MS));
}

/** The rows still waiting for a filing, oldest first (the one to file next). */
export const unfiled = (items: readonly InboxItem[]): InboxItem[] => items.filter((i) => i.state === "open").sort((a, b) => a.at - b.at || a.id - b.id);
