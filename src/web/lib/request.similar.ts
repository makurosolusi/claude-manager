// "Looks like: <request>": whether what he types now was asked before. Words only, no model; silent unless it is hard to miss.
import { normalizeText } from "../../brain/brain.score.ts";
import { containment } from "../../tasks/tasks.link.ts";
import { FUZZY_MIN, isOpen, type Task } from "../../tasks/tasks.types.ts";

export type PastRequest = Pick<Task, "id" | "title" | "status" | "kind" | "doneAt" | "updatedAt" | "managerId">;
/** A finished request is worth naming this long. */
const RECENT_MS = 7 * 86_400_000;
/** Words that carry a request; shorter ones ("yang", "saya") are in every sentence. */
const WORD_CHARS = 5;
/** So many of them must be shared. */
const SHARED_MIN = 3;

const carrying = (text: string): Set<string> => new Set(normalizeText(text).split(" ").filter((w) => w.length >= WORD_CHARS));

/** The one open or recently finished request that says the same as `text`; null when none clearly does. Those of `chat`, where he writes, stand above it already. */
export function similarRequest(text: string, requests: readonly PastRequest[], now: number, chat?: string): PastRequest | null {
  const own = carrying(text);
  if (own.size < SHARED_MIN || /^\s*[/@]/.test(text)) return null;
  let best: { r: PastRequest; score: number } | null = null;
  for (const r of requests) {
    if (r.kind !== "request" || (chat && r.managerId === chat) || (!isOpen(r.status) && (r.status !== "done" || now - (r.doneAt ?? r.updatedAt) > RECENT_MS))) continue;
    if ([...carrying(r.title)].filter((w) => own.has(w)).length < SHARED_MIN) continue;
    const [title, typed] = [containment(r.title, text), containment(text, r.title)];
    if (Math.max(title, typed) >= FUZZY_MIN && (!best || title + typed > best.score)) best = { r, score: title + typed };
  }
  return best?.r ?? null;
}
