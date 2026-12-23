import { requestKind, type Usual, type UsualByKind } from "../../tasks/tasks.usual.kind.ts";
import { fetchUsual } from "./tasks.client.ts";

// "Usually 20 to 40 min, $3 to $6", for what he is writing now: measured requests of the same kind in this project, no model.

/** The answer changes only when a request finishes. */
const FRESH_MS = 5 * 60_000;
const read = new Map<string, { at: number; usual: Promise<UsualByKind> }>();

export function usualFor(project: string, now: number): Promise<UsualByKind> {
  const known = read.get(project);
  if (known && now - known.at < FRESH_MS) return known.usual;
  const usual = fetchUsual(project).then((r) => r.usual);
  read.set(project, { at: now, usual });
  usual.catch(() => read.delete(project)); // asked again at his next pause
  return usual;
}

/** Fewer words are an answer or a nudge, not a piece of work. */
const WORDS_MIN = 4;

const five = (n: number) => Math.max(5, Math.round(n / 5) * 5);
const half = (n: number) => Math.round(n * 2) / 2;
const span = (lo: string, hi: string) => (lo === hi ? lo : `${lo} to ${hi}`);
const time = ([lo, hi]: Usual["min"]) => (hi < 90 ? `${span(`${five(lo)}`, `${five(hi)}`)} min` : `${span(`${half(lo / 60)}`, `${half(hi / 60)}`)} hours`);
const dollars = (n: number) => (n >= 2 ? `$${Math.round(n)}` : `$${n.toFixed(2)}`);

export const usualWords = (u: Usual): string => `Usually ${time(u.min)}${u.usd ? `, ${span(dollars(u.usd[0]), dollars(u.usd[1]))}` : ""}`;

/** The line for `text`, or null: a question, a command, a few words, or a kind nothing is known about. */
export function usualLine(text: string, usual: UsualByKind): string | null {
  const t = text.trim();
  if (/^[/@?]/.test(t) || t.endsWith("?") || t.split(/\s+/).length < WORDS_MIN) return null;
  const kind = requestKind(t);
  const u = kind && usual[kind];
  return u ? usualWords(u) : null;
}
