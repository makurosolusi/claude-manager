// What a case expects, and what its events say about it. No side effects, so it is tested without a browser.

/** Where the held words stand: above the composer, in the companion's balloon, or in a notice. */
export type Place = "row" | "balloon" | "notice";

/** What the page tells; `t` is the time of day in ms. */
export type PageEvent = { t: number } & (
  | { ev: "mic"; id: number; over: boolean }
  | { ev: "open"; id: number }
  | { ev: "level"; rms: number }
  | { ev: "clip"; clip: number; from: number; seconds: number }
  | { ev: "clipOver"; clip: number }
  | { ev: "voice"; p: number }
  | { ev: "clipMade"; ms: number }
  | { ev: "volume"; low: boolean }
  | { ev: "post"; text: string }
  | { ev: "judge"; do?: string; text: string; kind: string; late: boolean; ms: number }
  | { ev: "words"; by: "live" | "final" | "clip"; text: string; error: unknown }
  | { ev: "held"; text: string | null; places: Place[]; send: boolean }
  | { ev: "state"; text: string }
);

/** One sound as it was really laid: when it began and ended for the microphone. */
export interface Played { name: string; from: number; to: number; text: string | null; /** Laid over a reply. */ over: boolean; heard: boolean }
export interface Prompt { at: number; text: string }

export interface Expect {
  /** The sentences that must reach the manager, each once and in this order; nothing else may. */
  sent: readonly string[];
  /** The line "Terdengar, tidak dikirim" must have shown one of these sentences. */
  held?: readonly string[];
  /** Where it must stand; the row in the chat unless something else is said. */
  place?: Place;
  /** What must have happened to the reply under the sound named `during`. */
  reply?: "went on" | "broken off";
  /** The sound that falls into the reply. */
  during?: string;
  /** The trial ends when the message is out, before any reply. */
  endsSent?: boolean;
}

export interface Reply { how: "none" | "went on" | "paused" | "broken off"; pausedMs: number; /** From the sound's begin to the silence. */ quietMs: number | null }
export interface Outcome {
  pass: boolean;
  why: string[];
  sent: string[];
  held: string[];
  reply: Reply;
  /** From the end of the sentence that was sent to the first sound of the answer. */
  answerMs: number | null;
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
/** The answer of the stand-in takes longer than this; a reply that said less was cut, also when it was cut between two sentences. */
export const REPLY_MIN_S = 9;
/** Louder than the room's noise: a tone reached the page. */
export const LEVEL_MIN = 0.01;
/** Words come this long after they were said. */
const WORDS_LATE_MS = 9_000;
const LEVEL_LATE_MS = 500;

/** What was said, without the lines in brackets that the app writes under a message for the manager. */
export const ownWords = (text: string): string => text.replace(/(\s*\n\[[^\n]*\])+\s*$/, "").trim();

interface Stretch { clip: number; from: number; to: number; whole: boolean; said: number }

export function stretches(events: readonly PageEvent[]): Stretch[] {
  const out: Stretch[] = [];
  const open = new Map<number, Stretch & { start: number; length: number }>();
  for (const e of events) {
    if (e.ev === "clip") {
      const s = { clip: e.clip, from: e.t, to: Infinity, whole: false, said: 0, start: e.from, length: e.seconds };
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

/** What happened to the reply that sounded at `at`. */
export function replyAt(events: readonly PageEvent[], at: number, until = Infinity): Reply {
  const all = stretches(events);
  const hit = all.findIndex((s) => s.from <= at + GAP_MS && s.to >= at);
  if (hit < 0) return { how: "none", pausedMs: 0, quietMs: null };
  // The next prompt belongs to another reply.
  const next = events.find((e) => e.ev === "post" && e.t > at)?.t ?? Infinity;
  const own = all.filter((s, i) => (i >= hit || s.to <= at) && s.from < Math.min(next, until));
  let start = hit;
  while (start > 0 && all[start]!.from - all[start - 1]!.to <= GAP_MS) start--;
  const mine = own.filter((s) => all.indexOf(s) >= start);
  const said = mine.reduce((n, s) => n + s.said, 0);
  let pausedMs = 0, quiet: number | null = null;
  mine.forEach((s, i) => {
    const before = mine[i - 1];
    if (before && s.from > at && s.from - before.to > GAP_MS) { pausedMs += s.from - before.to; quiet ??= before.to; }
  });
  const last = mine.at(-1)!;
  const broken = !last.whole || said < REPLY_MIN_S;
  if (broken && Number.isFinite(last.to)) quiet ??= last.to;
  return { how: broken ? "broken off" : pausedMs ? "paused" : "went on", pausedMs, quietMs: quiet === null ? null : Math.round(quiet - at) };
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

export function judge(expect: Expect, events: readonly PageEvent[], played: readonly Played[], prompts: readonly Prompt[], logRuns: boolean): Outcome {
  const why: string[] = [];
  if (!logRuns) why.push("the stand-in's log did not run, so nothing about sending is proved");
  for (const p of played) if (!p.heard) why.push(`the page did not hear "${p.name}"`);
  const sent = prompts.map((p) => p.text);
  const rest = [...sent];
  let last = -1;
  // "Send it" and "don't send it" are nearly the same words: a prompt belongs to the sentence it is most like.
  const all = [...expect.sent, ...played.flatMap((p) => p.text ?? [])];
  const isIt = (want: string, got: string) => alike(want, got) >= SAME && all.every((s) => alike(s, got) <= alike(want, got));
  for (const want of expect.sent) {
    const at = rest.findIndex((got) => isIt(want, got));
    if (at < 0) { why.push(`not sent: "${want}"`); continue; }
    if (at < last) why.push(`sent out of order: "${want}"`);
    last = at;
    rest[at] = "";
  }
  for (const got of rest) if (got) why.push(`sent, and must not be: "${got}"`);
  const held = events.flatMap((e) => (e.ev === "held" && e.text ? [e.text] : []));
  const shown = events.flatMap((e) => (e.ev === "held" && e.text ? [e] : []));
  const place = expect.place ?? "row";
  for (const want of expect.held ?? []) {
    const it = shown.filter((h) => within(want, h.text!) >= HEARD);
    if (!it.length) why.push(`"Terdengar, tidak dikirim" did not show "${want}"`);
    else if (!it.some((h) => h.places.includes(place))) why.push(`the held words stood in the ${it[0]!.places.join(" and ")}, not in the ${place}`);
    else if (!it.some((h) => h.send)) why.push("the held words had no Kirim");
  }
  if (shown.some((h) => h.places.length > 1)) why.push("the held words stood in two places at once");
  const during = played.find((p) => p.name === expect.during);
  const reply = during ? replyAt(events, during.from) : lastReply(events);
  if (expect.during && reply.how === "none") why.push("no reply played under the sound");
  else if (expect.reply && reply.how !== expect.reply && !(expect.reply === "went on" && reply.how === "paused")) why.push(`the reply ${reply.how === "went on" ? reply.how : `was ${reply.how}`}`);
  // Nothing sounds over the first reply here, so it is spoken to its end.
  else if (!expect.during && !expect.endsSent && expect.sent.length && reply.how !== "went on") why.push(reply.how === "none" ? "the reply was not spoken" : `the first reply was ${reply.how}, with nothing sounding over it`);
  const order = played.find((p) => p.text && expect.sent[0] && p.text === expect.sent[0]);
  const first = order && events.find((e) => e.ev === "clip" && e.t > order.to);
  return { pass: !why.length, why, sent, held, reply, answerMs: order && first ? first.t - order.to : null };
}

/** One turn of the microphone: what the page heard, what the small model was asked and said, and what became of it. */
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

function lastReply(events: readonly PageEvent[]): Reply {
  const first = events.find((e) => e.ev === "clip");
  return first ? replyAt(events, first.t) : { how: "none", pausedMs: 0, quietMs: null };
}
