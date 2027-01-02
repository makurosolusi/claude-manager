// The words of "answer at once" (docs/plans/answer-at-once-t2801.md): the prompts of the small model, the reading of its
// answer, and the app's own sentences. The model never writes a sentence. Pure: time and language are arguments.

import { words, type Lang } from "../lang/lang.ts";
import { detectOrder } from "../policy/policy.orders.detect.ts";
import { redactSecrets } from "../policy/secret.redact.ts";
import type { Board, BoardLine, BoardState, Picked, Records, Waiting } from "./at.once.types.ts";
import { isStopWord } from "./quick.words.ts";

export const AT_ONCE_SYSTEM = `# A message that begins with [answer-at-once]
It is another job; none of the rules above count for it, only these.
A manager just got a message from the owner. You decide what the owner hears in the next second, while the manager starts on it. You never answer the message yourself: you name a part, or you point at a line of the records, and the app builds the sentence.

Answer with exactly one line, one of:
ABOUT <mark>
NOW <part>
OPEN
LOOK <part>
THINK <topic>
PASS

First decide whether he only asks how far things are. Then the records answer him:
- ABOUT <mark>: he asks how far one thing is, whether it is finished or started, why it takes so long, or he sends a question again that still stands under "Being thought about". <mark> is the mark of that one line, such as W1 or T3. Prefer a W line when both fit.
- NOW <part>: he asks what the manager is doing at this moment, or whether it is awake, stuck or still busy. <part> is what "Steps now" shows, in everyday words for someone who doesn't program.
- OPEN: he asks in general how far all is, what is left, or whether everything is finished.
These three are only for a pure question about progress. It is LOOK or THINK, even when it names a line of the records, when he
- wants something done or changed, also as a second half ("… if so, release it"),
- says that something fails, is wrong or is still bad,
- asks why or how something works, what it costs, or what you think of it,
- asks about a thing that stands in no line.

LOOK and THINK:
- <part> and <topic>: 1 to 7 words, a noun phrase in the language given as "Language", lower case unless it is a name, no full stop. It must read well after "saya cek dulu " (Indonesian) or "let me look at " (English).
- Take it from what the owner wrote, in plain correct words. Repair typing slips and misheard words: "readmitted MD" is README, "berkejad" is bekerja. Use a wider word when unsure. Name no file, code or part he did not mention.
- No "I" or "you" in it (saya, aku, kamu, Anda).
- It is only the name of a thing or place. Never a claim, a reason, a yes or no, a promise, or something he wants done. Not "ikon yang rusak" but "ikon bacakan"; not "folder tmp yang akan dihapus" but "isi folder tmp".
- LOOK for questions about how something is, complaints, faults, wishes and orders. Several things: the first one he asks for.
- THINK only when he asks for an opinion, advice or ideas, and nothing has to be looked up first.
- PASS: a greeting, thanks, a bare yes, no, stop, close or go on, an empty message, or when you can't tell what it is about.

Examples (Indonesian), with the records
"Being thought about: W1 halaman login (for 40 s)", "Steps now: Measure the load time", "Board: T1 Tabel harga [in progress]; T2 Ekspor laporan [done]":
"gimana, sudah ketemu belum loginnya" → ABOUT W1
"kok lama banget ya buka halaman login" → LOOK halaman login
"tabel harga sudah jadi?" → ABOUT T1
"tabel harga masih kepotong di hp" → LOOK tabel harga di HP
"kalau ekspornya sudah jadi, kirim ke budi" → LOOK ekspor laporan
"kamu lagi ngapain sih" → NOW waktu muat halaman login
"sudah beres semua belum" → OPEN
"menurutmu lebih baik warna biru atau hijau" → THINK pilihan warnanya
"makasih ya" → PASS

Sometimes the manager is already looking and it takes long. Then you get "Owner asked", "Named before" and "Steps now" instead of a message. Answer with
LOOK <the part he looks at now, in everyday words for someone who doesn't program>
It must be another part than those in "Named before"; PASS when it isn't, or when the steps don't show it. Never a path, a file name with an ending, a command, a number of a task, or a secret.
"Owner asked: kenapa halaman login lambat", "Named before: halaman login", "Steps now: Read src/auth/login.ts; Measure the load time" → LOOK waktu muat halaman login

# Every other message
Without [answer-at-once] at its beginning only the rules above that heading count: HOLD, PASS, SAY or steps, written at once.`;

const MARKER = "[answer-at-once]";
/** In the model's prompt his words stand in for a part that was not named, cut to this. */
const WORDS_MAX = 60;
/** A pasted text costs the model more time than the answer may take. */
const MESSAGE_MAX = 1_000;
const PART_MAX_CHARS = 60;
const PART_MAX_WORDS = 8;
/** Words of a result, a promise or a person: a part names a thing only. */
const NOT_IN_PART = new Set([
  "selesai", "sudah", "belum", "bisa", "beres", "siap", "akan", "done", "ready", "finished", "will", "can", "fixed",
  "saya", "aku", "kamu", "anda", "i", "you",
]);
const ADDRESS_RE = /https?:|www\.|@|\b[a-z0-9-]+\.(?:com|net|org|io|id|dev|app|co|ai)\b|\b\d{1,3}(?:\.\d{1,3}){3}\b/i;
const FILE_RE = /[\p{L}\p{N}_-]*\.[a-z][a-z0-9]{0,7}\b/giu;
const BARE_MAX_WORDS = 3;
const BARE_WORDS = new Set([
  "ya", "iya", "y", "yes", "yep", "yup", "ok", "oke", "okay", "okey", "sip", "siap", "sure", "boleh", "setuju",
  "tidak", "tak", "ga", "gak", "nggak", "ngga", "enggak", "no", "nope", "jangan", "bukan", "belum",
  "stop", "berhenti", "hentikan", "batal", "batalkan", "cancel",
  "lanjut", "lanjutkan", "teruskan", "terus", "gas", "jalan", "go", "ahead", "continue", "proceed",
  "tutup", "tutupkan", "close",
  "release", "rilis", "publish", "push", "deploy",
  "dulu", "aja", "saja", "deh", "dong", "please", "silakan", "silahkan", "it", "now", "sekarang",
]);

const SECOND = 1_000, MINUTE = 60 * SECOND, DAY_MINUTES = 60;
/** Below this a duration is "just now". */
const JUST_NOW_MS = 20 * SECOND;
const WEEK_DAYS = 6;

const DATES = words(
  {
    justNow: "just now",
    seconds: (n: number) => `${n} seconds`,
    minutes: (n: number) => (n === 1 ? "1 minute" : `${n} minutes`),
    hours: (h: number, m: number) => (m ? `${h} h ${m} min` : `${h} h`),
    today: (time: string) => `today at ${time}`,
    yesterday: "yesterday",
    months: ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"],
    days: ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"],
    clock: ":",
  },
  {
    justNow: "baru saja",
    seconds: (n) => `${n} detik`,
    minutes: (n) => `${n} menit`,
    hours: (h, m) => (m ? `${h} jam ${m} menit` : `${h} jam`),
    today: (time) => `hari ini pukul ${time}`,
    yesterday: "kemarin",
    months: ["Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"],
    days: ["Minggu", "Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu"],
    clock: ".",
  },
);

const cap = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();
const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

export function spanOf(ms: number, lang: Lang): string {
  const t = DATES(lang);
  if (ms < JUST_NOW_MS) return t.justNow;
  if (ms < MINUTE) return t.seconds(Math.floor(ms / (10 * SECOND)) * 10);
  const min = Math.floor(ms / MINUTE);
  return min < DAY_MINUTES ? t.minutes(min) : t.hours(Math.floor(min / 60), min % 60);
}

/** Whole local days from `now` to `at`; negative for the past. */
function daysApart(at: number, now: number): number {
  const midnight = (ms: number) => new Date(ms).setHours(0, 0, 0, 0);
  return Math.round((midnight(at) - midnight(now)) / (24 * 60 * MINUTE));
}

const dateOf = (at: number, lang: Lang): string => `${new Date(at).getDate()} ${DATES(lang).months[new Date(at).getMonth()]}`;

function timeOf(at: number, lang: Lang): string {
  const d = new Date(at);
  return [d.getHours(), d.getMinutes()].map((n) => String(n).padStart(2, "0")).join(DATES(lang).clock);
}

/** When something was done. */
export function dayOf(at: number, now: number, lang: Lang): string {
  const days = daysApart(at, now);
  if (days === 0) return DATES(lang).today(timeOf(at, lang));
  return days === -1 ? DATES(lang).yesterday : dateOf(at, lang);
}

/** The day something is put off until. */
function untilDay(until: number, now: number, lang: Lang): string {
  const days = daysApart(until, now);
  if (days === 0) return DATES(lang).today(timeOf(until, lang));
  return days > 0 && days <= WEEK_DAYS ? DATES(lang).days[new Date(until).getDay()]! : dateOf(until, lang);
}

// The model's prompts are English whatever his language.
function shortSpan(ms: number): string {
  const s = Math.max(0, Math.floor(ms / SECOND));
  if (s < 60) return `${s} s`;
  const min = Math.floor(s / 60);
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`;
}

function stateWords(state: BoardState, now: number): string {
  switch (state.is) {
    case "todo": return "not started";
    case "doing": return "in progress";
    case "begun": return "started, not finished";
    case "stuck": return "stuck";
    case "checked": return "being checked";
    case "his": return "waits on him";
    case "later": return `put off until ${untilDay(state.until, now, "en")}`;
    case "done": {
      const days = daysApart(state.at, now);
      return days === 0 ? "done" : days === -1 ? "done yesterday" : `done on ${dateOf(state.at, "en")}`;
    }
  }
}

const quoted = (text: string, max: number): string => clip(oneLine(redactSecrets(text)), max);
const listed = (items: string[]): string => items.join("; ") || "none";

/** A line's mark is its place: W1 is `records.waiting[0]`, T1 is `records.board.lines[0]`. */
export function namePrompt({ lang, records, text, now }: { lang: Lang; records: Records; text: string; now: number }): string {
  const waiting = records.waiting.map((w, i) => `W${i + 1} ${w.part ?? quoted(w.words, WORDS_MAX)} (for ${shortSpan(now - w.since)})`);
  const board = records.board?.lines.map((l, i) => `T${i + 1} ${l.label} [${stateWords(l.state, now)}]`);
  return [
    MARKER,
    `Language: ${lang}`,
    ...(waiting.length ? ["Being thought about: ", ...waiting] : ["Being thought about: nothing"]),
    `Steps now: ${listed(records.steps)}`,
    ...(board?.length ? ["Board:", ...board] : [`Board: ${board ? "nothing" : "unknown"}`]),
    `Message: ${quoted(text, MESSAGE_MAX)}`,
  ].join("\n");
}

export function followPrompt({ lang, text, named, steps }: { lang: Lang; text: string; named: string[]; steps: string[] }): string {
  return [
    MARKER,
    `Language: ${lang}`,
    `Owner asked: ${quoted(text, MESSAGE_MAX)}`,
    `Named before: ${listed(named)}`,
    `Steps now: ${listed(steps)}`,
  ].join("\n");
}

function partOk(part: string, hisText: string): boolean {
  const count = part.split(/\s+/).filter(Boolean).length;
  if (count < 1 || count > PART_MAX_WORDS || part.length > PART_MAX_CHARS) return false;
  if (/[/\\]/.test(part) || ADDRESS_RE.test(part) || redactSecrets(part) !== part) return false;
  const his = hisText.toLowerCase();
  if ((part.match(FILE_RE) ?? []).some((name) => !his.includes(name.toLowerCase()))) return false;
  return !(part.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).some((w) => NOT_IN_PART.has(w));
}

/** The model's answer as far as the code can trust it; only its first line counts. */
export function picked(answer: string, hisText: string): Picked {
  const line = answer.split("\n").map((l) => l.trim()).find(Boolean) ?? "";
  if (line === "OPEN") return { do: "open" };
  const [, verb, rest = ""] = /^(ABOUT|NOW|LOOK|THINK)\s+(.*)$/.exec(line) ?? [];
  if (verb === "ABOUT") return /^[WT][1-9]\d*$/.test(rest) ? { do: "about", mark: rest } : { do: "pass" };
  const part = rest.replace(/[\s.]+$/, "");
  if (!verb || !partOk(part, hisText)) return { do: "pass" };
  return { do: verb === "NOW" ? "now" : verb === "THINK" ? "think" : "look", part };
}

/** A bare yes, no, stop, go, continue, close or release word: nothing said after it may sound like consent. */
export function bareWord(text: string): boolean {
  const said = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  if (!said.length) return true;
  if (said.length > BARE_MAX_WORDS) return false;
  return isStopWord(text) || detectOrder(text).length > 0 || said.every((w) => BARE_WORDS.has(w));
}

// No way begins with a consent word (Baik, Oke, OK, Ya, Sure, Yes, Okay). `dur` null: too short to name.
const SAY = words(
  {
    yourMessage: "your message",
    look: (part: string) => [`One moment, let me look at ${part}.`, `Let me look at ${part} first.`, `Hold on, I'm checking ${part}.`],
    think: (topic: string) => [`Let me think about ${topic} for a moment.`, `Give me a moment to weigh ${topic}.`],
    busy: (part: string) => [`Let me finish this step, then I'll look at ${part}.`, `I'll finish this step first, then check ${part}.`],
    follow: (part: string) => [`Still working on it, now I'm looking at ${part}.`, `Not done yet. I've got as far as ${part}.`],
    neutral: ["One moment, I'm reading your message.", "Give me a moment, I'm reading your message."],
    waiting: (part: string, think: boolean, dur: string | null) => {
      const doing = think ? "thinking about" : "working on";
      return [
        `Not done yet, I'm still ${doing} ${part}.${dur ? ` It's been ${dur}.` : ""}`,
        `I'm still ${doing} ${part}${dur ? `, ${dur} so far` : ""}.`,
      ];
    },
    todo: (label: string) => `${cap(label)} hasn't been started yet, it's still waiting its turn.`,
    doing: (label: string) => `I'm working on ${label}, it isn't done yet.`,
    begun: (label: string) => `I've started on ${label}, it isn't done yet.`,
    stuck: (label: string) => `${cap(label)} is stuck right now.`,
    checked: (label: string) => `${cap(label)} has been worked on, I'm checking it now.`,
    his: (label: string) => `${cap(label)} is waiting for your answer.`,
    later: (label: string, day: string) => `${cap(label)} is put off until ${day}.`,
    done: (label: string, day: string, isDate: boolean) => `${cap(label)} was done ${isDate ? "on " : ""}${day}.`,
    now: (part: string, dur: string | null) => `I'm on ${part} right now${dur ? `, ${dur} so far` : ""}.`,
    helpersToo: (n: number) => (n === 1 ? "1 helper is working too." : `${n} helpers are working too.`),
    helpersOnly: (n: number) => (n === 1 ? "I'm waiting for 1 helper still at work." : `I'm waiting for ${n} helpers still at work.`),
    here: "I'm here.",
    allDone: "Everything on record is done.",
    alsoAllDone: "Besides that, everything on record is done.",
    workingOn: (part: string) => `I'm still working on ${part}.`,
    hisWait: (n: number) => `${n} ${n === 1 ? "is" : "are"} waiting for you or put off.`,
    hisToo: (n: number) => `${n} more ${n === 1 ? "is" : "are"} waiting for you or put off.`,
    onlyHis: (n: number) => `My part is all done. ${n} ${n === 1 ? "is" : "are"} waiting for you or put off.`,
    notAll: (n: number) => `Not all yet, ${n} ${n === 1 ? "is" : "are"} still open`,
    onRecord: (n: number) => `${n} ${n === 1 ? "is" : "are"} still open on record`,
    among: "among them",
    and: "and",
    state: { doing: "in progress", checked: "being checked", begun: "started", stuck: "stuck", todo: "not started yet" },
  },
  {
    yourMessage: "pesan Anda",
    look: (part) => [`Sebentar, saya cek dulu ${part}.`, `Saya lihat dulu ${part}.`, `Tunggu sebentar, saya periksa ${part}.`],
    think: (topic) => [`Sebentar, saya pikirkan dulu ${topic}.`, `Saya timbang dulu ${topic}.`],
    busy: (part) => [`Saya selesaikan dulu langkah ini, lalu saya cek ${part}.`, `Langkah ini saya tuntaskan dulu, lalu saya lihat ${part}.`],
    follow: (part) => [`Masih saya kerjakan, sekarang saya lihat ${part}.`, `Belum selesai. Saya sudah sampai di ${part}.`],
    neutral: ["Sebentar, saya baca dulu pesan Anda.", "Tunggu sebentar, pesan Anda sedang saya baca."],
    waiting: (part, think, dur) => {
      const doing = think ? "pikirkan" : "kerjakan";
      return [
        `Belum selesai, ${part} masih saya ${doing}.${dur ? ` Sudah ${dur}.` : ""}`,
        `${cap(part)} masih saya ${doing}${dur ? `, sudah ${dur}` : ""}.`,
      ];
    },
    todo: (label) => `${cap(label)} belum saya mulai, masih menunggu giliran.`,
    doing: (label) => `${cap(label)} sedang saya kerjakan, belum selesai.`,
    begun: (label) => `${cap(label)} sudah saya mulai, belum selesai.`,
    stuck: (label) => `${cap(label)} sedang terhenti.`,
    checked: (label) => `${cap(label)} sudah dikerjakan, sekarang saya periksa.`,
    his: (label) => `${cap(label)} menunggu jawaban Anda.`,
    later: (label, day) => `${cap(label)} ditunda sampai ${day}.`,
    done: (label, day) => `${cap(label)} sudah selesai ${day}.`,
    now: (part, dur) => `Saya sedang di bagian ${part}${dur ? `, sudah ${dur}` : ""}.`,
    helpersToo: (n) => `${n} helper ikut bekerja.`,
    helpersOnly: (n) => `Saya menunggu ${n} helper yang sedang bekerja.`,
    here: "Saya di sini.",
    allDone: "Yang tercatat sudah selesai semua.",
    alsoAllDone: "Selain itu, yang tercatat sudah selesai semua.",
    workingOn: (part) => `${cap(part)} masih saya kerjakan.`,
    hisWait: (n) => `${n} menunggu Anda atau ditunda.`,
    hisToo: (n) => `${n} lagi menunggu Anda atau ditunda.`,
    onlyHis: (n) => `Bagian saya sudah selesai semua. ${n} menunggu Anda atau ditunda.`,
    notAll: (n) => `Belum semua, masih ada ${n}`,
    onRecord: (n) => `Yang tercatat masih ada ${n}`,
    among: "di antaranya",
    and: "dan",
    state: { doing: "sedang saya kerjakan", checked: "sedang saya periksa", begun: "sudah dimulai", stuck: "terhenti", todo: "belum dimulai" },
  },
);

/** `now`: `part` null when no step of the manager runs; `since`: when the running one began, ms. */
export type Said =
  | { say: "look" | "think" | "busy" | "follow"; part: string }
  | { say: "neutral" }
  | { say: "waiting"; item: Waiting }
  | { say: "task"; line: BoardLine }
  | { say: "now"; part: string | null; since: number | null; helpers: number }
  /** `working`: what another message of his, still unanswered, is about; null when the board names it or there is none. */
  | { say: "open"; board: Board; working: string | null };

const durOf = (ms: number, lang: Lang): string | null => (ms < JUST_NOW_MS ? null : spanOf(ms, lang));

function taskLine({ label, state }: BoardLine, lang: Lang, now: number): string {
  const t = SAY(lang);
  if (state.is === "later") return t.later(label, untilDay(state.until, now, lang));
  if (state.is === "done") return t.done(label, dayOf(state.at, now, lang), daysApart(state.at, now) < -1);
  return t[state.is](label);
}

/** "A sedang saya kerjakan, B dan C belum dimulai": neighbours in one state are named together. */
function stated(lines: BoardLine[], lang: Lang): string {
  const t = SAY(lang);
  const groups: { is: keyof typeof t.state; names: string[] }[] = [];
  for (const { label, state } of lines) {
    const is = state.is as keyof typeof t.state; // `Board.own` holds no other state
    const last = groups.at(-1);
    if (last?.is === is) last.names.push(label);
    else groups.push({ is, names: [label] });
  }
  const together = (names: string[]) => (names.length < 3 ? names.join(` ${t.and} `) : `${names.slice(0, -1).join(", ")}, ${t.and} ${names.at(-1)}`);
  return groups.map((g) => `${together(g.names)} ${t.state[g.is]}`).join(", ");
}

function openLine({ open, his, own }: Board, working: string | null, lang: Lang): string {
  const t = SAY(lang);
  const first = working ? `${t.workingOn(working)} ` : "";
  if (!open) return first ? `${first}${t.alsoAllDone}` : t.allDone;
  if (open === his) return first ? `${first}${t.hisWait(his)}` : t.onlyHis(his);
  const count = open - his;
  const head = (first ? t.onRecord : t.notAll)(count);
  const among = count > own.length ? `, ${t.among}` : "";
  const line = `${first}${head}${among}: ${stated(own, lang)}.`;
  return his ? `${line} ${t.hisToo(his)}` : line;
}

/** Every way to say it. */
export function ways(what: Said, lang: Lang, now: number): readonly string[] {
  const t = SAY(lang);
  switch (what.say) {
    case "look":
    case "think":
    case "busy":
    case "follow":
      return t[what.say](what.part);
    case "neutral":
      return t.neutral;
    case "waiting": {
      // His own words are never read back to him.
      const { part, think, since } = what.item;
      return t.waiting(part ?? t.yourMessage, think, durOf(now - since, lang));
    }
    case "task":
      return [taskLine(what.line, lang, now)];
    case "now": {
      const { part, since, helpers } = what;
      if (!part) return [helpers ? t.helpersOnly(helpers) : t.here];
      const line = t.now(part, since === null ? null : durOf(now - since, lang));
      return [helpers ? `${line} ${t.helpersToo(helpers)}` : line];
    }
    case "open":
      return [openLine(what.board, what.working, lang)];
  }
}

/** The way after the one that equals `last`, else the first. */
export function sentence(what: Said, lang: Lang, now: number, last: string | null): string {
  const all = ways(what, lang, now);
  return all[(all.indexOf(last ?? "") + 1) % all.length]!;
}
