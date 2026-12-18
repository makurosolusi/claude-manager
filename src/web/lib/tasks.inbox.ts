// The unfiled owner requests above the board: how a row reads, the title offered for "File", and the check before it is sent.
import { REQUEST_TITLE_MAX, REQUEST_TITLE_MIN, type InboxChannel, type InboxItem } from "../../tasks/tasks.types.ts";

/** Longest excerpt of a request in its row. */
export const EXCERPT_MAX = 140;
const TITLE_WORDS_MIN = 3;
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

export const CHANNEL_LABEL: Readonly<Record<InboxChannel, string>> = { web: "Chat", telegram: "Telegram", backfill: "Earlier chat" };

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
  if (t.length < REQUEST_TITLE_MIN || t.length > REQUEST_TITLE_MAX) return `Use ${REQUEST_TITLE_MIN} to ${REQUEST_TITLE_MAX} characters on one line.`;
  if (t.split(" ").length < TITLE_WORDS_MIN) return `Use at least ${TITLE_WORDS_MIN} words.`;
  return null;
}

/** "just now", "5 min ago", "3 h ago", "2 d ago". */
export function inboxAge(at: number, now: number): string {
  const d = Math.max(0, now - at);
  if (d < MINUTE_MS) return "just now";
  if (d < HOUR_MS) return `${Math.floor(d / MINUTE_MS)} min ago`;
  if (d < DAY_MS) return `${Math.floor(d / HOUR_MS)} h ago`;
  return `${Math.floor(d / DAY_MS)} d ago`;
}

/** The rows still waiting for a filing, oldest first (the one to file next). */
export const unfiled = (items: readonly InboxItem[]): InboxItem[] => items.filter((i) => i.state === "open").sort((a, b) => a.at - b.at || a.id - b.id);
