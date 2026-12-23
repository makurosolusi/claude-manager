// "Looks like: <request>": whether what he types now was asked before. Words only, no model; silent unless it is hard to miss.
import { normalizeText } from "../../brain/brain.score.ts";
import { containment } from "../../tasks/tasks.link.ts";
import { FUZZY_MIN, isOpen, type Task, type TaskDetail } from "../../tasks/tasks.types.ts";
import { fmtDuration, fmtInt, plural } from "./format.ts";
import { taskWhy } from "./host.words.ts";
import { words } from "../../lang/lang.ts";

const DAY_MONTH = { day: "numeric", month: "short" } as const;
const SAY = words(
  {
    done: (at: number) => `done ${new Date(at).toLocaleDateString("en-GB", DAY_MONTH)}`, after: (span: string) => `, ${span} after it started`,
    sentBack: (n: number) => `sent back ${n === 1 ? "once" : `${n} times`}`, stuck: (why: string) => `got stuck: ${why}`,
    failed: (n: number) => `${plural(n, "helper")} failed`, unchecked: "closed without a check",
  },
  {
    done: (at) => `selesai ${new Date(at).toLocaleDateString("id-ID", DAY_MONTH)}`, after: (span) => `, ${span} setelah dimulai`,
    sentBack: (n) => `dikembalikan ${fmtInt(n)} kali`, stuck: (why) => `sempat macet: ${why}`,
    failed: (n) => `${fmtInt(n)} pembantu gagal`, unchecked: "ditutup tanpa diperiksa",
  },
);

export type PastRequest = Pick<Task, "id" | "title" | "status" | "kind" | "doneAt" | "updatedAt" | "managerId">;
/** A finished request is worth naming this long; an older one only when each says what the other says, for how it went then. */
const RECENT_MS = 7 * 86_400_000;
const OLD_MS = 180 * 86_400_000;
/** Words that carry a request; shorter ones ("yang", "saya") are in every sentence. */
const WORD_CHARS = 5;
/** So many of them must be shared. */
const SHARED_MIN = 3;

const carrying = (text: string): Set<string> => new Set(normalizeText(text).split(" ").filter((w) => w.length >= WORD_CHARS));

/** How a finished request went, from its own record: when it was done and how long after its start, and what went wrong on the way. */
export function howItWent({ task: t, history, runs, bounces }: Pick<TaskDetail, "task" | "history" | "runs" | "bounces">): string | null {
  if (t.status !== "done" || t.doneAt === null) return null;
  const stuck = history.find((h) => h.kind === "status" && h.new === "blocked" && h.why)?.why;
  const failed = runs.filter((r) => r.outcome === "failed" || r.outcome === "stalled").length;
  const say = SAY();
  return [
    `${say.done(t.doneAt)}${t.startedAt !== null && t.doneAt > t.startedAt ? say.after(fmtDuration(t.doneAt - t.startedAt)) : ""}`,
    bounces ? say.sentBack(bounces) : "",
    stuck ? say.stuck(taskWhy(stuck)) : failed ? say.failed(failed) : "",
    t.unverified ? say.unchecked : "",
  ].filter(Boolean).join(" · ");
}

/** The one open or finished request that says the same as `text`; null when none clearly does. Those of `chat`, where he writes, stand above it already. */
export function similarRequest(text: string, requests: readonly PastRequest[], now: number, chat?: string): PastRequest | null {
  const own = carrying(text);
  if (own.size < SHARED_MIN || /^\s*[/@]/.test(text)) return null;
  let best: { r: PastRequest; score: number } | null = null;
  for (const r of requests) {
    const age = isOpen(r.status) ? 0 : now - (r.doneAt ?? r.updatedAt);
    if (r.kind !== "request" || (chat && r.managerId === chat) || (!isOpen(r.status) && r.status !== "done") || age > OLD_MS) continue;
    if ([...carrying(r.title)].filter((w) => own.has(w)).length < SHARED_MIN) continue;
    const [title, typed] = [containment(r.title, text), containment(text, r.title)];
    if ((age > RECENT_MS ? Math.min(title, typed) : Math.max(title, typed)) >= FUZZY_MIN && (!best || title + typed > best.score)) best = { r, score: title + typed };
  }
  return best?.r ?? null;
}
