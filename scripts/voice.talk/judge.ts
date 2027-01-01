// What a case expects, and what its events say about it. No side effects, so it is tested without a browser.

/** What the stand-in for the manager answers, in sentences. The voice may put two of them into one clip. */
export const REPLY = [
  "Baik, saya sudah memeriksa hasil pengujian tadi.",
  "Ada dua pengujian yang gagal karena waktu tunggunya terlalu pendek.",
  "Saya sudah memperpanjang waktunya dan menjalankan semuanya sekali lagi.",
  "Sekarang semua pengujian sudah hijau dan laporannya tersimpan.",
] as const;

/** Where the held words stand: above the composer, in the companion's balloon, or in a notice. */
export type Place = "row" | "balloon" | "notice";

/** What the page tells, and the presses of the check itself; `t` is the time of day in ms. */
export type PageEvent = { t: number } & (
  | { ev: "mic"; /** A turn began: the page records anew. */ id: number; /** It listens over the reply. */ over: boolean }
  | { ev: "open"; /** The page was given a microphone. */ id: number }
  | { ev: "level"; rms: number }
  | { ev: "clip"; clip: number; from: number; seconds: number; /** What it says; "" when the page was not told. */ text: string }
  | { ev: "clipOver"; clip: number }
  | { ev: "voice"; p: number }
  | { ev: "clipMade"; ms: number }
  | { ev: "print"; /** The voice of a sound was made into a print; never its numbers. */ ok: boolean }
  | { ev: "volume"; low: boolean }
  | { ev: "post"; text: string }
  | { ev: "judge"; do?: string; text: string; kind: string; late: boolean; ms: number }
  | { ev: "words"; by: "live" | "final" | "clip"; text: string; error: unknown }
  | { ev: "held"; text: string | null; places: Place[]; send: boolean }
  | { ev: "state"; text: string }
  | { ev: "subtitle"; /** The mark on the message being read; null: it is not there. */ text: string | null }
  | { ev: "header"; /** What stands beside the End button in the header; null: no such button is seen. */ text: string | null }
  | { ev: "listening"; on: boolean }
  | { ev: "press"; what: "pause" | "go on" | "end" }
);

/** One sound as it was really laid: when it began and ended for the microphone. */
export interface Played { name: string; from: number; to: number; text: string | null; /** Laid over a reply. */ over: boolean; heard: boolean }
export interface Prompt { at: number; text: string }

export interface Expect {
  /** The sentences that must reach the manager, each once and in this order; nothing else may. */
  sent: readonly string[];
  /** This one of `sent` may have words of the television around it. What sounds after it need not be heard: the microphone closes to send it. */
  amid?: string;
  /** `amid` is sent at most this long after his last word, and the television sounds all the time he speaks. */
  soonMs?: number;
  /** The first sound of the answer comes at most this long after the end of his order, and the television sounds then. */
  answerWithinMs?: number;
  /** The line "Terdengar, tidak dikirim" must have shown one of these sentences. */
  held?: readonly string[];
  /** Where it must stand; the row in the chat unless something else is said. */
  place?: Place;
  /** What must have happened to the reply under the sound named `during`, else to the first one. "went on" may have a pause in it. */
  reply?: "went on" | "broken off";
  /** The sound that falls into the reply. */
  during?: string;
  /** The answer to this sentence must be spoken to its end. */
  answered?: string;
  /** The reply is silent from the press on Jeda to the press on Lanjutkan, and then goes on from where it was. */
  paused?: boolean;
  /** This sentence never stands twice in the held line. */
  heldOnce?: string;
  /** The held line is gone once its words were sent. */
  rowGone?: boolean;
  /** The mark on the message goes away soon after the reply fell silent. */
  subtitleGone?: boolean;
  /** While the held words show, the header tells the state of the talk beside an End button. */
  header?: boolean;
  /** The End button in the header is pressed last, and ends the talk. */
  ended?: boolean;
  /** The trial ends when the message is out, before any reply. */
  endsSent?: boolean;
}

/** A silence between two sentences with nothing sounding over it: the voice was not ready in time. */
export interface Slow { ms: number; until: number }
export interface Reply { how: "none" | "went on" | "paused" | "broken off"; /** All its pauses together. */ pausedMs: number; longestMs: number; /** From the sound's begin to the silence. */ quietMs: number | null; slow: Slow | null }
export interface Outcome {
  /** SLOW: nothing is wrong but a long silence between two sentences of a reply that was spoken to its end. It is no pass. */
  result: "PASS" | "SLOW" | "FAIL";
  why: string[];
  slow: Slow | null;
  sent: string[];
  held: string[];
  reply: Reply;
  /** From the end of the sentence that was sent to the first sound of the answer. */
  answerMs: number | null;
  /** From the last word of the sentence `amid` to its sending. */
  sentMs: number | null;
}

const words = (s: string): string[] => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
/** How much of `want` is in `got`, by words, and how much of `got` comes from `want`: the smaller of both, 0 to 1. */
export function alike(want: string, got: string): number {
  const a = new Set(words(want)), b = new Set(words(got));
  if (!a.size || !b.size) return 0;
  const both = [...a].filter((w) => b.has(w)).length;
  return Math.min(both / a.size, both / b.size);
}
/** How much of `want` was heard inside `got`. */
export function within(want: string, got: string): number {
  const a = [...new Set(words(want))], b = new Set(words(got));
  return a.length ? a.filter((w) => b.has(w)).length / a.length : 0;
}

/** Speech recognition writes a sentence a little differently each time. */
export const SAME = 0.6;
const HEARD = 0.4;
/** A clip that ends this close to its length was played to its end. */
const FULL_S = 0.3;
/** Two clips of one reply follow within this; more is a pause. */
const GAP_MS = 700;
/** A longer silence between two sentences, with nothing sounding over it, makes the reply slow. */
const SLOW_GAP_MS = 2_500;
/** The page may fall silent this long after the sound that made it. */
const REACT_MS = 1_500;
/** A press on Jeda takes this long to silence the reply. */
const PRESS_MS = 300;
/** A clip that goes on may do so this far from where it was. */
const WHERE_S = 0.7;
/** The subtitle may stand this long after the reply fell silent. */
const SUBTITLE_MS = 1_500;
/** The held line may stand this long after its words were sent. */
const ROW_MS = 1_000;
/** The header may show a new page's talk, and a talk may end, this long after its cause. */
const HEADER_MS = 500, END_MS = 2_000;
/** How the state of a talk is told (src/web/lib/conversation.vad.ts); the header may use shorter words. */
const STATE_WORD = /\b(?:memulai|mendengar|menulis|mengirim|menunggu|berbicara|dijeda)/i;
/** Louder than the room's noise: a tone reached the page. */
export const LEVEL_MIN = 0.01;
/** Words come this long after they were said. */
const WORDS_LATE_MS = 9_000;
const LEVEL_LATE_MS = 500;

/** How the app begins what it writes to the manager by itself. */
export const NOTE_MARK = "[claude-manager]";
/** What was said, without the app's own notes ahead of it and the lines in brackets that it writes under a message for the manager. */
export const ownWords = (text: string): string => {
  const said = text.replace(/(\s*\n\[[^\n]*\])+\s*$/, "").trim();
  return said.startsWith(NOTE_MARK) ? said.slice(said.lastIndexOf("\n\n") + 1).trim() : said;
};

/** One time a clip sounded without a break: from `start` seconds into it, for `said` seconds. */
interface Stretch { clip: number; from: number; to: number; whole: boolean; said: number; start: number; length: number; text: string }

function stretches(events: readonly PageEvent[]): Stretch[] {
  const out: Stretch[] = [];
  const open = new Map<number, Stretch>();
  for (const e of events) {
    if (e.ev === "clip") {
      const s = { clip: e.clip, from: e.t, to: Infinity, whole: false, said: 0, start: e.from, length: e.seconds, text: e.text };
      open.set(e.clip, s);
      out.push(s);
    } else if (e.ev === "clipOver") {
      const s = open.get(e.clip);
      if (!s) continue;
      open.delete(e.clip);
      s.to = e.t;
      s.said = (e.t - s.from) / 1000;
      s.whole = s.start + s.said >= s.length - FULL_S;
    }
  }
  return out;
}

/** What sounded of the reply to each message: the first list is what came before any message. */
function replies(events: readonly PageEvent[]): Stretch[][] {
  const posts = events.flatMap((e) => (e.ev === "post" ? [e.t] : []));
  const all = stretches(events);
  return [-Infinity, ...posts].map((from, i) => all.filter((s) => s.from >= from && s.from < (posts[i] ?? Infinity)));
}

/** Every sentence of the reply was played to its end; a clip that went on later than it had stopped lost a part. */
function isWhole(reply: readonly Stretch[]): boolean {
  const at = new Map<number, number>();
  const over = new Map<number, string>();
  for (const s of reply) {
    const was = at.get(s.clip) ?? 0;
    if (s.start > was + WHERE_S) continue;
    at.set(s.clip, Math.max(was, s.start + s.said));
    if (at.get(s.clip)! >= s.length - FULL_S) over.set(s.clip, s.text);
  }
  const said = ` ${words([...over.values()].join(" ")).join(" ")} `;
  return REPLY.every((sentence) => said.includes(` ${words(sentence).join(" ")} `));
}
/** The reply to the last message was spoken to its end. */
export const lastIsWhole = (events: readonly PageEvent[]): boolean => isWhole(replies(events).at(-1)!);

/** A time in which something may silence the reply. */
interface Span { from: number; to: number }

function describe(reply: readonly Stretch[], at: number, spans: readonly Span[]): Reply {
  if (!reply.length) return { how: "none", pausedMs: 0, longestMs: 0, quietMs: null, slow: null };
  const whole = isWhole(reply);
  const gaps = reply.flatMap((s, i) => {
    const before = reply[i - 1];
    if (!before || s.from - before.to <= GAP_MS) return [];
    const between = before.whole && s.clip !== before.clip && s.start === 0;
    return [{ from: before.to, until: s.from, ms: s.from - before.to, own: between && !spans.some((p) => p.from < s.from && p.to + REACT_MS > before.to) }];
  });
  const longest = gaps.filter((g) => g.own).sort((a, b) => b.ms - a.ms)[0];
  const slow = whole && longest && longest.ms > SLOW_GAP_MS ? { ms: longest.ms, until: longest.until } : null;
  // The silences between the sentences of a slow reply are no pauses.
  const pauses = gaps.filter((g) => g.until > at && !(slow && g.own));
  const pausedMs = pauses.reduce((n, g) => n + g.ms, 0);
  const quiet = pauses[0]?.from ?? (whole ? Infinity : reply.at(-1)!.to);
  return { how: !whole ? "broken off" : pausedMs ? "paused" : "went on", pausedMs, longestMs: Math.max(0, ...pauses.map((g) => g.ms)), quietMs: Number.isFinite(quiet) ? Math.round(quiet - at) : null, slow };
}

/** What happened to the reply that sounded at `at`; `spans` are the sounds over it and his pause. */
export function replyAt(events: readonly PageEvent[], at: number, spans: readonly Span[] = []): Reply {
  return describe(replies(events).find((r) => r.some((s) => s.from <= at + GAP_MS && s.to >= at)) ?? [], at, spans);
}

export const seconds = (ms: number | null): string => (ms === null ? "-" : `${(ms / 1000).toFixed(1)} s`);
/** A reply in the table: how long it was silent in all and at the longest, also when it never was. */
export const replyCell = (r: Reply): string =>
  r.how === "none" ? r.how : `${r.how}, silent ${seconds(r.pausedMs)} in all, longest ${seconds(r.longestMs)}${r.quietMs === null ? "" : ` (quiet after ${seconds(r.quietMs)})`}`;

/** What is wrong with his pause: from the press on Jeda to the press on Lanjutkan nothing sounds, then the reply goes on from where it was. */
function pauseFaults(events: readonly PageEvent[]): string[] {
  const press = (what: "pause" | "go on") => events.find((e) => e.ev === "press" && e.what === what)?.t;
  const off = press("pause"), on = press("go on");
  if (off === undefined || on === undefined) return [`${off === undefined ? "Jeda" : "Lanjutkan"} was not pressed`];
  const all = stretches(events);
  const before = all.findLast((s) => s.from <= off), next = all.find((s) => s.from >= on);
  if (!before || before.to < off - GAP_MS) return ["no reply played when Jeda was pressed"];
  const why = all.some((s) => s.from < on && s.to > off + PRESS_MS) ? ["the reply was heard while it was paused"] : [];
  if (!next) return [...why, "the reply did not go on after Lanjutkan"];
  const there = next.clip === before.clip ? Math.abs(next.start - before.start - before.said) <= WHERE_S : before.whole && next.start === 0;
  return there ? why : [...why, "the reply did not go on from where it was"];
}

/** What is wrong with what stood on the screen, apart from the place of the held words. */
function screenFaults(expect: Expect, events: readonly PageEvent[]): string[] {
  const why: string[] = [];
  const shows = <K extends "held" | "subtitle" | "header" | "listening">(ev: K, t: number) =>
    events.findLast((e): e is Extract<PageEvent, { ev: K }> => e.ev === ev && e.t <= t);
  if (expect.heldOnce) {
    const want = new Set(words(expect.heldOnce));
    const twice = (text: string) => [...want].filter((w) => words(text).filter((x) => x === w).length > 1).length / want.size >= HEARD;
    if (events.some((e) => e.ev === "held" && e.text && twice(e.text))) why.push("the held line showed the same sentence twice");
  }
  if (expect.rowGone) {
    const post = events.findLast((e) => e.ev === "post")?.t;
    if (post !== undefined && shows("held", post + ROW_MS)?.text) why.push("the held line still stood after its words were sent");
  }
  if (expect.subtitleGone) {
    const quiet = stretches(events).at(-1)?.to ?? Infinity;
    if (!shows("subtitle", quiet)?.text) why.push("no subtitle was seen while the reply was spoken");
    else if (events.some((e) => e.ev === "subtitle" && e.text && e.t > quiet + SUBTITLE_MS) || shows("subtitle", quiet + SUBTITLE_MS)?.text) why.push(`the subtitle still stood ${SUBTITLE_MS / 1000} s after the reply fell silent`);
  }
  if (expect.header) {
    const at = events.find((e) => e.ev === "held" && e.text)?.t ?? Infinity;
    const text = shows("header", at + HEADER_MS)?.text ?? null;
    if (text === null) why.push("the header had no End button");
    else if (!STATE_WORD.test(text)) why.push(`the header did not tell the state of the talk, only "${text}"`);
  }
  if (expect.ended) {
    const end = events.findLast((e) => e.ev === "press" && e.what === "end")?.t;
    if (end === undefined) why.push("End in the header was not pressed");
    else if (shows("listening", Infinity)?.on !== false || shows("header", Infinity)?.text || events.some((e) => e.ev === "mic" && e.t > end + END_MS)) why.push("End in the header did not end the talk");
  }
  return why;
}

/** Whether `tv` sounded all the time of `his`, his words or a moment: laid under all of it, and heard before it, when no level was his. */
function soundsUnder(his: Span, tv: readonly Played[], events: readonly PageEvent[]): boolean {
  let covered = his.from;
  for (const p of [...tv].sort((a, b) => a.from - b.from)) if (p.from <= covered) covered = Math.max(covered, p.to);
  const begin = Math.min(...tv.map((p) => p.from));
  return covered >= his.to && events.some((e) => e.ev === "level" && e.rms >= LEVEL_MIN && e.t >= begin && e.t < his.from);
}

/** The sounds that the page really heard: words like it for speech, a level for a tone. */
export function heardSounds(events: readonly PageEvent[], played: readonly Omit<Played, "heard">[]): Played[] {
  return played.map((p) => {
    const near = events.filter((e) => e.t >= p.from && e.t <= p.to + WORDS_LATE_MS);
    const loud = near.some((e) => e.ev === "level" && e.rms >= LEVEL_MIN && e.t <= p.to + LEVEL_LATE_MS);
    // While a reply plays the page writes nothing down before it cuts in, so there the level has to do.
    if (!p.text || (p.over && loud)) return { ...p, heard: loud };
    const said = near.flatMap((e) => (e.ev === "words" || e.ev === "judge" || e.ev === "post") ? [e.text] : e.ev === "held" && e.text ? [e.text] : []);
    return { ...p, heard: within(p.text, said.join(" ")) >= HEARD };
  });
}

/** How many microphones the page opened, and the loudest level its detector read while something sounded; null: it read none then. */
export function micUse(events: readonly PageEvent[], played: readonly Pick<Played, "from" | "to">[]): { opened: number; loudest: number | null } {
  const levels = events.flatMap((e) => (e.ev === "level" && played.some((p) => e.t >= p.from && e.t <= p.to + LEVEL_LATE_MS) ? [e.rms] : []));
  return { opened: events.filter((e) => e.ev === "open").length, loudest: levels.length ? Math.max(...levels) : null };
}

export function judge(expect: Expect, events: readonly PageEvent[], played: readonly Played[], prompts: readonly Prompt[], logRuns: boolean): Outcome {
  const why: string[] = [];
  if (!logRuns) why.push("the stand-in's log did not run, so nothing about sending is proved");
  const press = (what: "pause" | "go on") => events.find((e) => e.ev === "press" && e.what === what)?.t ?? Infinity;
  const pause = { from: press("pause"), to: press("go on") };
  // While he pauses the reply the app may close the microphone; an open one tells its level all the time.
  const micOff = (p: Played) => p.from >= pause.from && p.to <= pause.to && !events.some((e) => e.ev === "level" && e.t >= p.from && e.t <= p.to);
  const his = played.find((p) => expect.amid && p.text === expect.amid);
  // Behind his words or the answer the page need not write down what the television says: that it sounded is asked by its level.
  const tv = expect.soonMs || expect.answerWithinMs ? played.filter((p) => !p.text || !expect.sent.includes(p.text)) : [];
  for (const p of played) if (!p.heard && !tv.includes(p) && p.from < (his?.to ?? Infinity) && !(expect.paused && micOff(p))) why.push(`the page did not hear "${p.name}"`);
  if (expect.soonMs && !(his && soundsUnder(his, tv, events))) why.push("the television did not sound all the time he spoke");
  const sent= prompts.map((p) => p.text);
  const rest = [...sent];
  let last = -1;
  // "Send it" and "don't send it" are nearly the same words: a prompt belongs to the sentence it is most like.
  const all = [...expect.sent, ...played.flatMap((p) => p.text ?? [])];
  const isIt = (want: string, got: string) => want === expect.amid ? within(want, got) >= SAME : alike(want, got) >= SAME && all.every((s) => alike(s, got) <= alike(want, got));
  for (const want of expect.sent) {
    const at = rest.findIndex((got) => isIt(want, got));
    if (at < 0) { why.push(`not sent: "${want}"`); continue; }
    if (at < last) why.push(`sent out of order: "${want}"`);
    last = at;
    rest[at] = "";
  }
  for (const got of rest) if (got) why.push(`sent, and must not be: "${got}"`);
  const sentAt = his && events.find((e) => e.ev === "post" && isIt(expect.amid!, ownWords(e.text)))?.t;
  const sentMs = his && sentAt !== undefined ? sentAt - his.to : null;
  if (expect.soonMs && sentMs !== null && sentMs > expect.soonMs) why.push(`sent ${seconds(sentMs)} after his last word`);
  if (expect.soonMs && sentMs === null && sent.some((got) => isIt(expect.amid!, got))) why.push("it is not known when his sentence was sent");
  const held = events.flatMap((e) => (e.ev === "held" && e.text ? [e.text] : []));
  const shown = events.flatMap((e) => (e.ev === "held" && e.text ? [e] : []));
  const place = expect.place ?? "row";
  for (const want of expect.held ?? []) {
    const it = shown.filter((h) => within(want, h.text!) >= HEARD);
    if (!it.length) why.push(`not shown: ${want}`);
    else if (!it.some((h) => h.places.includes(place))) why.push(`the held words stood in the ${it[0]!.places.join(" and ")}, not in the ${place}`);
    else if (!it.some((h) => h.send)) why.push("the held words had no Kirim");
  }
  if (shown.some((h) => h.places.length > 1)) why.push("the held words stood in two places at once");
  const during = played.find((p) => p.name === expect.during);
  const spans = [...played, pause];
  const reply = during ? replyAt(events, during.from, spans) : replyAt(events, events.find((e) => e.ev === "clip")?.t ?? 0, spans);
  if (expect.during && reply.how === "none") why.push("no reply played under the sound");
  else if (expect.reply) { if (reply.how !== expect.reply && !(expect.reply === "went on" && reply.how === "paused")) why.push(reply.how === "went on" ? "the reply went on" : reply.how === "none" ? "the reply was not spoken" : `the reply was ${reply.how}`); }
  // Nothing sounds over the first reply here, so it is spoken to its end.
  else if (!expect.during && !expect.endsSent && expect.sent.length && reply.how !== "went on") why.push(reply.how === "none" ? "the reply was not spoken" : `the first reply was ${reply.how}, with nothing sounding over it`);
  if (expect.paused) why.push(...pauseFaults(events));
  why.push(...screenFaults(expect, events));
  const each = replies(events);
  if (expect.answered) {
    const posts = events.flatMap((e) => (e.ev === "post" ? [ownWords(e.text)] : []));
    const at = posts.findIndex((got) => isIt(expect.answered!, got));
    const { how } = describe(at < 0 ? [] : each[at + 1]!, 0, spans);
    if (how !== "went on") why.push(`the answer to "${expect.answered}" was ${how === "none" ? "not spoken" : how}`);
  }
  const slow = each.map((r) => describe(r, 0, spans).slow).filter((s) => s !== null).sort((a, b) => b.ms - a.ms)[0] ?? null;
  const order = played.find((p) => p.text && expect.sent[0] && p.text === expect.sent[0]);
  const first = order && events.find((e) => e.ev === "clip" && e.t > order.to);
  const answerMs = order && first ? first.t - order.to : null;
  if (expect.answerWithinMs) {
    if (answerMs === null) { if (reply.how !== "none") why.push("no answer was spoken"); }
    else if (answerMs > expect.answerWithinMs) why.push(`the answer began ${seconds(answerMs)} after his order`);
    // An answer that is late may have waited for the end of the television, so that is asked for no longer than the limit.
    const at = (order?.to ?? 0) + Math.min(answerMs ?? Infinity, expect.answerWithinMs);
    if (!soundsUnder({ from: at, to: at + 1 }, tv, events)) why.push("the television did not sound when the answer was due");
  }
  return { result: why.length ? "FAIL" : slow ? "SLOW" : "PASS", why, slow, sent, held, reply, answerMs, sentMs };
}

/** One turn, with a microphone of its own or a kept one: what the page heard, what the small model was asked and said, and what became of it. */
export interface Turn { from: number; live: string[]; final: string | null; asked: { text: string; answer: string }[]; sent: string[]; held: string[] }

export function turnsOf(events: readonly PageEvent[], quick: readonly { at: number; asked: string; answer: string }[]): Turn[] {
  const starts = events.flatMap((e) => (e.ev === "mic" ? [e.t] : []));
  return starts.map((from, i): Turn => {
    const inside = (t: number) => t >= from && t < (starts[i + 1] ?? Infinity);
    const own = events.filter((e) => inside(e.t));
    return {
      from,
      live: own.flatMap((e) => (e.ev === "words" && e.by === "live" && e.text ? [e.text] : [])),
      final: own.flatMap((e) => (e.ev === "words" && e.by !== "live" && e.text ? [e.text] : [])).at(-1) ?? null,
      asked: quick.filter((q) => inside(q.at)).map((q) => ({ text: q.asked, answer: q.answer })),
      sent: own.flatMap((e) => (e.ev === "post" ? [ownWords(e.text)] : [])),
      held: own.flatMap((e) => (e.ev === "held" && e.text ? [e.text] : [])),
    };
  }).filter((t) => t.live.length || t.final || t.asked.length || t.sent.length || t.held.length);
}
