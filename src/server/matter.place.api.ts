import { ID_ONLY } from "../tasks/reply.line.ts";
import { recordOf, sessionsOf, transcriptReader } from "./matter.api.ts";

// GET /api/managers/:id/place: the manager's message in which something that waits on the owner was talked about, read only.

/** Pages read beyond the first one that reaches the time asked about: how far back a message about it is looked for. */
const PAGES_BEFORE = 6;
/** Enough of a question to know it by; a reply may word the end differently. */
const MATCH_CHARS = 60;
const WORDS_MAX = 200;
const NUMBER = /^[1-9]\d{0,15}$/;
/** 0: the time of the question is not known. */
const TIME = /^(0|[1-9]\d{0,15})$/;
/** Words any reply holds, in Indonesian and English: sharing them says nothing about the matter. */
const COMMON = new Set(("yang dan untuk dengan dari ini itu atau juga sudah akan bisa ada tidak saya anda kita kami apa pada karena jadi agar kalau saja lagi masih belum mau perlu " +
  "the and for with from this that are was were will can has have not you your but all any its our what which when how should would could").split(" "));

const fail = (error: string) => Response.json({ error }, { status: 400 });
const plain = (s: string) => s.replace(/[*_`]/g, "").replace(/\s+/g, " ").trim().toLowerCase();

/** The message to show; `words` to mark in it, `task`: the part of it to land on. */
export interface Place { id: string; words: string; task?: number }

type Said = ReturnType<ReturnType<typeof transcriptReader>["said"]>[number];

const timeOf = (s: Said) => Date.parse(s.row.ts ?? "");
const wordsOf = (text: string) => new Set(text.toLowerCase().match(/\p{L}{3,}/gu)?.filter((w) => !COMMON.has(w)));

/** Of `replies`, the one said nearest to `since`; the newest when there is no time to go by. */
function nearest(replies: Said[], since: number): Said | undefined {
  if (!since) return replies.at(-1);
  const gap = (s: Said) => Math.abs(timeOf(s) - since);
  return replies.length ? replies.reduce((best, s) => (gap(s) <= gap(best) ? s : best)) : undefined;
}

/**
 * Of `among`, those in the owner's turn that holds `since` (without a time: anywhere) which share the most words with the
 * question; all of `among` when that turn has none. Only his own messages bound a turn: what the app or a helper sent is not in
 * `said`.
 */
function closest(among: Said[], said: Said[], since: number, question: string): Said[] {
  const his = said.filter((s) => s.mine).map(timeOf);
  const from = his.findLast((t) => t <= since) ?? -Infinity, to = his.find((t) => t > since) ?? Infinity;
  const turn = since ? among.filter((s) => timeOf(s) > from && timeOf(s) < to) : among;
  const asked = wordsOf(question);
  const shared = turn.map((s) => [...wordsOf(s.text)].filter((w) => asked.has(w)).length);
  const most = Math.max(...shared);
  return turn.length ? turn.filter((_, i) => shared[i] === most) : among;
}

/**
 * `?at=<ms>&task=<n>&words=<title>&done=1`. The reply that holds the words, nearest to `at`; else, of the replies with a part
 * about the task (all replies without one), the closest in the question's turn: the first from `at` on, else the last before.
 * `done` (a finished request): the last about it. `at=0` (time not known): the newest of those.
 */
export async function place(id: string, url: URL): Promise<Response> {
  const q = url.searchParams;
  const at = q.get("at") ?? "", raw = q.get("task"), words = (q.get("words") ?? "").slice(0, WORDS_MAX), done = q.get("done") === "1";
  if (!TIME.test(at)) return fail("invalid at: use the time of the question in epoch milliseconds");
  if (raw !== null && !NUMBER.test(raw)) return fail("invalid task: use its number, such as 12");
  const since = Number(at), task = raw === null ? null : Number(raw);

  const reader = transcriptReader(sessionsOf(id, await recordOf(id)));
  let before = 0;
  for (let page = await reader.next(); page; page = await reader.next()) {
    // Without a time only the newest pages are read.
    if (Date.parse(page[0]?.ts ?? "") < (since || Infinity) && ++before > PAGES_BEFORE) break;
  }

  const said = reader.said();
  const replies = said.filter((s) => !s.mine && s.text.trim() && ID_ONLY.test(s.key));
  const want = plain(words.replace(/…$/, "")).slice(0, MATCH_CHARS);
  const worded = done || !want ? undefined : nearest(replies.filter((s) => plain(s.text).includes(want)), since);
  if (worded) return Response.json({ id: worded.key, words } satisfies Place);

  const marked = task === null ? [] : replies.filter((s) => s.marks.some((m) => m.id === task));
  const among = marked.length ? marked : replies;
  const pool = done ? among : closest(among, said, since, words);
  const hit = ((done && marked.length) || !since ? undefined : pool.find((s) => timeOf(s) >= since)) ?? pool.at(-1);
  return Response.json(hit ? ({ id: hit.key, words: "", ...(marked.length && { task: task! }) } satisfies Place) : null);
}
