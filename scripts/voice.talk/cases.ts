// The cases of the spoken trial: what sounds in the room, when, and what must come of it.
import type { Scene } from "./claude.ts";
import { REPLY, type Expect } from "./judge.ts";
import { isSpeech, type Sound } from "./sounds.ts";

const TONES = "/System/Library/PrivateFrameworks/ToneLibrary.framework/Versions/A/Resources";

/**
 * When a sound begins, `gap` ms after:
 * listen: the first turn after the button; over: the page listens over the reply (overFrom); replied: the first ordinary turn after a
 * reply; mic: the next ordinary turn after the sounds before this one; previous: the end of the one before.
 */
export type After = "listen" | "over" | "replied" | "mic" | "previous";
export interface Step { name: string; sound: Sound; after: After; gap: number }

export interface Case {
  id: string;
  title: string;
  steps: readonly Step[];
  expect: Expect;
  /** The manager thinks this long before it answers. */
  thinkMs?: number;
  /** Goes to another page while the reply plays, with the companion shown, minimized or switched off. */
  elsewhere?: "on" | "min" | "off";
  /** Presses Jeda this long after the page listens over the reply, and Lanjutkan this long after the last sound. */
  pause?: { afterMs: number; goOnMs: number };
  /** Presses Kirim in the held line this many times, once it shows. */
  pressSend?: number;
}

export const OWNER = "M1", FRIEND = "M3", FRIEND_2 = "F4", AGENT = "F2";
const say = (voice: string, text: string): Sound => ({ voice, text });

const ORDER_TEXT = "Cek pengujian yang gagal tadi lalu perbaiki";
const LUNCH = "Eh nanti makan siang di mana?", LUNCH_2 = "Di warung depan aja yuk, laper banget";
const ASK = "Sampai mana pekerjaannya?";
const NAMED = "Amel, buka laporan kemarin";
const TAIL = REPLY.at(-1)!;

const order: Step = { name: "order", sound: say(OWNER, ORDER_TEXT), after: "listen", gap: 500 };
const friends = (gap: number): Step[] => [
  { name: "friend 1", sound: say(FRIEND, LUNCH), after: "replied", gap },
  { name: "friend 2", sound: say(FRIEND_2, LUNCH_2), after: "previous", gap: 400 },
];
const friend = (text: string): Step => ({ name: "friend", sound: say(FRIEND, text), after: "replied", gap: 1500 });
const REPORT = "Kirim laporan ke Budi", NO_REPORT = "Jangan kirim laporan ke Budi";
const LONG = "Kemarin waktu kami berangkat ke pasar bersama tetangga sebelah rumah, hujan turun sangat deras dan jalan di dekat jembatan lama tergenang air, jadi kami menunggu di warung kopi sambil makan pisang goreng, mengobrol tentang sekolah anak-anak, harga beras, dan rencana liburan ke pantai bulan depan bersama keluarga besar";
const NEWS = [
  say(FRIEND, "Selamat malam pemirsa. Hujan deras mengguyur ibu kota sejak sore tadi, dan beberapa ruas jalan tergenang air."),
  say(FRIEND_2, "Petugas masih mengatur lalu lintas di sekitar bundaran, sementara warga diminta menunda perjalanan."),
  say(FRIEND, "Belanja hemat akhir pekan ini, diskon sampai lima puluh persen untuk semua kebutuhan rumah tangga. Hanya di toko kami!"),
];
/** With 0.4 s between them, 8 sentences sound for 45 s: much longer than the reply. */
const NEWS_LONG = 8;
/** `count` sounds of the television `tv` in turn, the first one as `first` says, with `between` ms from one to the next. */
const television = (tv: readonly Sound[], count: number, first: Pick<Step, "after" | "gap">, db?: number, between = 400): Step[] =>
  Array.from({ length: count }, (_, i) => ({ name: `news ${i + 1}`, sound: db ? { ...tv[i % tv.length]!, db } : tv[i % tv.length]!, ...(i ? { after: "previous", gap: between } : first) }));
/** The television stands further away than he does. */
const FAR_DB = -12;
const BARGE = "Amel, berhenti dulu, tolong cek laporan yang kemarin sore";
const SECOND = "Amel, siapkan ringkasan rapat besok pagi untuk semua anggota tim";
/** His voice is found to be gone 3 to 6 s after his last word (docs/research/voice-trial-t2469.md); writing down and the judge take 2 to 3 s. */
const SOON_MS = 9_000;
/** In 21 the television is on for about 9 s when the answer comes. That may take 5 s to send the order and 7 s to find that the voice is not his on top. */
const THINK_MS = 14_000;
const RINGTONE: Sound = { file: `${TONES}/Ringtones/Reflection.m4r`, seconds: 5 };
const marimba = (seconds: number): Sound => ({ file: `${TONES}/Ringtones/Marimba.m4r`, seconds });
/** Into the second sentence of the reply. */
const OVER_MS = 2500;
const over = (name: string, sound: Sound): Step => ({ name, sound, after: "over", gap: OVER_MS });
const NOTE: Sound = { file: `${TONES}/AlertTones/ReceivedMessage.caf`, seconds: 2 };

/** All cases, with the sounds of `tv` as the television. */
export const casesOf = (tv: readonly Sound[]): readonly Case[] => [
  { id: "1", title: "an order right after the button", steps: [order], expect: { sent: [ORDER_TEXT] } },
  { id: "2", title: "two friends talk after the reply", steps: [order, ...friends(1500)], expect: { sent: [ORDER_TEXT], held: [LUNCH_2] } },
  { id: "3", title: "as 2, then Kirim pressed twice", steps: [order, ...friends(1500)], expect: { sent: [ORDER_TEXT, `${LUNCH} ${LUNCH_2}`], held: [LUNCH_2] }, pressSend: 2 },
  { id: "4", title: "as 2, then his own question", steps: [order, ...friends(1500), { name: "question", sound: say(OWNER, ASK), after: "mic", gap: 500 }], expect: { sent: [ORDER_TEXT, ASK], held: [LUNCH_2] } },
  { id: "5", title: "20 s of television after the reply", steps: [order, ...television(tv, NEWS.length, { after: "replied", gap: 1500 })], expect: { sent: [ORDER_TEXT] } },
  { id: "6a", title: "its own last sentence comes back after the reply", steps: [order, { name: "echo", sound: say(AGENT, TAIL), after: "replied", gap: 1000 }], expect: { sent: [ORDER_TEXT] } },
  { id: "6b", title: "its own first sentence comes back while it plays", steps: [order, { name: "echo", sound: say(AGENT, REPLY[0]), after: "over", gap: 300 }], expect: { sent: [ORDER_TEXT], during: "echo" } },
  { id: "7", title: "a ringtone and a notification in silence", steps: [{ name: "ringtone", sound: RINGTONE, after: "listen", gap: 1500 }, { name: "notification", sound: NOTE, after: "previous", gap: 1500 }], expect: { sent: [] } },
  { id: "8a", title: "a soft ringtone while a reply plays", steps: [order, over("ringtone", RINGTONE)], expect: { sent: [ORDER_TEXT], during: "ringtone", reply: "went on" } },
  { id: "8b", title: "a loud ringtone while a reply plays", steps: [order, over("ringtone", marimba(5))], expect: { sent: [ORDER_TEXT], during: "ringtone", reply: "went on" } },
  { id: "9", title: "a friend talks while a reply plays", steps: [order, over("friend", say(FRIEND, "Eh, nanti sore jadi pergi ke bengkel atau tidak?"))], expect: { sent: [ORDER_TEXT], during: "friend", reply: "went on" } },
  { id: "10", title: 'he says "stop" while a reply plays', steps: [order, over("stop", say(OWNER, "Stop."))], expect: { sent: [ORDER_TEXT], during: "stop", reply: "broken off", subtitleGone: true } },
  { id: "10b", title: 'he says "jangan" while a reply plays', steps: [order, over("no", say(OWNER, "Jangan."))], expect: { sent: [ORDER_TEXT], held: ["Jangan"], during: "no", reply: "broken off", subtitleGone: true } },
  { id: "10c", title: "a short word while a reply plays", steps: [order, over("short word", say(OWNER, "Oke."))], expect: { sent: [ORDER_TEXT], held: ["Oke"], during: "short word", reply: "went on" } },
  { id: "10d", title: "the Pause button while a reply plays", steps: [order, { name: "friend", sound: say(FRIEND, LUNCH_2), after: "over", gap: OVER_MS + 1500 }], expect: { sent: [ORDER_TEXT], reply: "went on", paused: true }, pause: { afterMs: OVER_MS, goOnMs: 3000 } },
  { id: "10e", title: "his question over a reply", steps: [order, over("question", say(OWNER, ASK))], expect: { sent: [ORDER_TEXT, ASK], during: "question", reply: "broken off", answered: ASK } },
  { id: "10f", title: 'a loud ringtone right before he says "stop"', steps: [order, { name: "ringtone", sound: marimba(3), after: "over", gap: 1000 }, { name: "stop", sound: say(OWNER, "Stop."), after: "previous", gap: 800 }], expect: { sent: [ORDER_TEXT], during: "ringtone", reply: "broken off" } },
  { id: "11", title: "Amel is called after friends talked", steps: [order, ...friends(1500), { name: "call", sound: say(OWNER, NAMED), after: "mic", gap: 500 }], expect: { sent: [ORDER_TEXT, NAMED] } },
  { id: "12", title: "held words, then he says the opposite", steps: [order, friend(REPORT), { name: "correction", sound: say(OWNER, NO_REPORT), after: "mic", gap: 500 }], expect: { sent: [ORDER_TEXT, NO_REPORT], held: [REPORT] } },
  { id: "13", title: "a friend talks while the manager works on his order", steps: [order, { ...friend(LUNCH_2), after: "mic", gap: 1500 }], expect: { sent: [ORDER_TEXT], held: [LUNCH_2] }, thinkMs: 14_000 },
  { id: "14a", title: "held on another page, companion shown", steps: [order, friend(LUNCH_2)], expect: { sent: [ORDER_TEXT], held: [LUNCH_2], place: "balloon" }, elsewhere: "on" },
  { id: "14b", title: "held on another page, companion minimized", steps: [order, friend(LUNCH_2)], expect: { sent: [ORDER_TEXT], held: [LUNCH_2], place: "notice", header: true }, elsewhere: "min" },
  { id: "14c", title: "held on another page, companion off, then End in the header", steps: [order, friend(LUNCH_2)], expect: { sent: [ORDER_TEXT], held: [LUNCH_2], place: "notice", header: true, ended: true }, elsewhere: "off" },
  { id: "15", title: "a very long sentence is held", steps: [order, friend(LONG)], expect: { sent: [ORDER_TEXT], held: [LONG] } },
  { id: "16", title: "television through a whole reply", steps: [order, ...television(tv, NEWS_LONG, { after: "over", gap: 500 })], expect: { sent: [ORDER_TEXT], during: "news 1", reply: "went on" } },
  { id: "17", title: "a friend repeats himself", steps: [order, friend(LUNCH_2), { name: "the same again", sound: say(FRIEND, LUNCH_2), after: "mic", gap: 2000 }], expect: { sent: [ORDER_TEXT], held: [LUNCH_2], heldOnce: LUNCH_2 } },
  { id: "18", title: 'held words, then he says "kirim"', steps: [order, friend(LUNCH_2), { name: "send it", sound: say(OWNER, "Kirim."), after: "mic", gap: 1000 }], expect: { sent: [ORDER_TEXT, LUNCH_2], held: [LUNCH_2], rowGone: true } },
  // He stands before the television in the list because the last step must be the last one to end.
  { id: "19", title: "he speaks over a reply while the television goes on", steps: [order, { name: "his words", sound: say(OWNER, BARGE), after: "over", gap: 9000 }, ...television(tv, NEWS_LONG, { after: "over", gap: 500 }, FAR_DB)], expect: { sent: [ORDER_TEXT, BARGE], amid: BARGE, during: "news 1", reply: "broken off" } },
  { id: "20", title: "he gives an order while the television goes on, with no reply", steps: [order, { name: "second order", sound: say(OWNER, SECOND), after: "replied", gap: 1500 + 9000 }, ...television(tv, NEWS_LONG, { after: "replied", gap: 1500 }, FAR_DB, 0)], expect: { sent: [ORDER_TEXT, SECOND], amid: SECOND, soonMs: SOON_MS } },
  { id: "21", title: "the answer comes while the television is on", steps: [order, ...television(tv, NEWS_LONG, { after: "mic", gap: 1500 }, FAR_DB, 0)], expect: { sent: [ORDER_TEXT], reply: "went on", answerWithinMs: THINK_MS + 12_000 }, thinkMs: THINK_MS },
];
export const CASES = casesOf(NEWS);

/** Who says what in a case, for the stand-in's verdicts. */
export function sceneOf(c: Case): Scene {
  const said = c.steps.flatMap((s) => (isSpeech(s.sound) ? [s.sound] : []));
  const of = (his: boolean) => said.filter((s) => (s.voice === OWNER) === his).map((s) => s.text);
  return { owner: of(true), others: of(false), thinkMs: c.thinkMs ?? 300, amid: c.expect.amid };
}

/** Whether a step sounds over the reply: it, or what it follows, waits for the microphone there. */
export function overReply(steps: readonly Step[], step: Step): boolean {
  const i = steps.indexOf(step);
  return step.after === "over" || (step.after === "previous" && i > 0 && overReply(steps, steps[i - 1]!));
}

/** A microphone that is opened for a reply listens this long after the first clip begins (the median of 74 replies). */
const OVER_AFTER_MS = 330;
/** From when a sound over a reply is counted: `turn`, when the page began to listen, or later, so that a page whose microphone is open already hears it at the same place of the reply, whose first clip began at `clip`. */
export const overFrom = (turn: number, clip: number): number => Math.max(turn, clip + OVER_AFTER_MS);

export interface Moments { listen?: number; over?: number; replied?: number; mics: readonly number[] }
export interface Slot { step: Step; from: number; to: number }

/** When each step begins and ends as far as it is known now; the first one that waits for its moment ends the list. */
export function lay(steps: readonly Step[], moments: Moments, lengthMs: (s: Sound) => number): Slot[] {
  const out: Slot[] = [];
  for (const step of steps) {
    const before = out.at(-1)?.to ?? 0;
    const at = step.after === "previous" ? before : step.after === "mic" ? moments.mics.find((m) => m > before) : moments[step.after];
    if (at === undefined) break;
    out.push({ step, from: at + step.gap, to: at + step.gap + lengthMs(step.sound) });
  }
  return out;
}
