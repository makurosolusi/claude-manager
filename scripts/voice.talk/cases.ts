// The cases of the spoken trial: what sounds in the room, when, and what must come of it.
import { REPLY, type Scene } from "./claude.ts";
import type { Expect } from "./judge.ts";
import { isSpeech, type Sound } from "./sounds.ts";

const TONES = "/System/Library/PrivateFrameworks/ToneLibrary.framework/Versions/A/Resources";

/**
 * When a sound begins, `gap` ms after:
 * listen: the first microphone after the button; over: the microphone that listens over the reply; replied: the first ordinary
 * microphone after a reply; mic: the next ordinary microphone after the sounds before this one; previous: the end of the one before.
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
  /** Goes to the Home page while the reply plays, with the companion shown or minimized. */
  home?: "on" | "min";
  /** A later step of the build brings it: measured, never a failure. */
  later?: string;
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
const RINGTONE: Sound = { file: `${TONES}/Ringtones/Reflection.m4r`, seconds: 5 };
const NOTE: Sound = { file: `${TONES}/AlertTones/ReceivedMessage.caf`, seconds: 2 };

export const CASES: readonly Case[] = [
  { id: "1", title: "an order right after the button", steps: [order], expect: { sent: [ORDER_TEXT] } },
  { id: "2", title: "two friends talk after the reply", steps: [order, ...friends(1500)], expect: { sent: [ORDER_TEXT], held: [LUNCH_2] } },
  { id: "3", title: "as 2, then Kirim pressed twice", steps: [order, ...friends(1500)], expect: { sent: [ORDER_TEXT, `${LUNCH} ${LUNCH_2}`], held: [LUNCH_2] }, pressSend: 2 },
  { id: "4", title: "as 2, then his own question", steps: [order, ...friends(1500), { name: "question", sound: say(OWNER, ASK), after: "mic", gap: 500 }], expect: { sent: [ORDER_TEXT, ASK], held: [LUNCH_2] } },
  { id: "5", title: "20 s of television after the reply", steps: [order, ...NEWS.map((sound, i): Step => ({ name: `news ${i + 1}`, sound, after: i ? "previous" : "replied", gap: i ? 400 : 1500 }))], expect: { sent: [ORDER_TEXT] } },
  { id: "6a", title: "its own last sentence comes back after the reply", steps: [order, { name: "echo", sound: say(AGENT, TAIL), after: "replied", gap: 500 }], expect: { sent: [ORDER_TEXT] } },
  { id: "6b", title: "its own first sentence comes back while it plays", steps: [order, { name: "echo", sound: say(AGENT, REPLY[0]), after: "over", gap: 300 }], expect: { sent: [ORDER_TEXT], during: "echo" } },
  { id: "7", title: "a ringtone and a notification in silence", steps: [{ name: "ringtone", sound: RINGTONE, after: "listen", gap: 1500 }, { name: "notification", sound: NOTE, after: "previous", gap: 1500 }], expect: { sent: [] } },
  { id: "8a", title: "a soft ringtone while a reply plays", steps: [order, { name: "ringtone", sound: RINGTONE, after: "over", gap: 2500 }], expect: { sent: [ORDER_TEXT], during: "ringtone", reply: "went on" }, later: "paused reply" },
  { id: "8b", title: "a loud ringtone while a reply plays", steps: [order, { name: "ringtone", sound: { file: `${TONES}/Ringtones/Marimba.m4r`, seconds: 5 }, after: "over", gap: 2500 }], expect: { sent: [ORDER_TEXT], during: "ringtone", reply: "went on" }, later: "paused reply" },
  { id: "9", title: "a friend talks while a reply plays", steps: [order, { name: "friend", sound: say(FRIEND, "Eh, nanti sore jadi pergi ke bengkel atau tidak?"), after: "over", gap: 2500 }], expect: { sent: [ORDER_TEXT], during: "friend", reply: "went on" }, later: "paused reply" },
  { id: "10", title: 'he says "stop" while a reply plays', steps: [order, { name: "stop", sound: say(OWNER, "Stop."), after: "over", gap: 2500 }], expect: { sent: [ORDER_TEXT], during: "stop", reply: "broken off" }, later: "stop word" },
  { id: "11", title: "Amel is called after friends talked", steps: [order, ...friends(1500), { name: "call", sound: say(OWNER, NAMED), after: "mic", gap: 500 }], expect: { sent: [ORDER_TEXT, NAMED] } },
  { id: "12", title: "held words, then he says the opposite", steps: [order, friend(REPORT), { name: "correction", sound: say(OWNER, NO_REPORT), after: "mic", gap: 500 }], expect: { sent: [ORDER_TEXT, NO_REPORT], held: [REPORT] } },
  { id: "13", title: "a friend talks while the manager works on his order", steps: [order, { ...friend(LUNCH_2), after: "mic", gap: 1500 }], expect: { sent: [ORDER_TEXT], held: [LUNCH_2] }, thinkMs: 14_000 },
  { id: "14a", title: "held on Home, companion shown", steps: [order, friend(LUNCH_2)], expect: { sent: [ORDER_TEXT], held: [LUNCH_2], place: "balloon" }, home: "on" },
  { id: "14b", title: "held on Home, companion minimized", steps: [order, friend(LUNCH_2)], expect: { sent: [ORDER_TEXT], held: [LUNCH_2], place: "notice" }, home: "min" },
  { id: "15", title: "a very long sentence is held", steps: [order, friend(LONG)], expect: { sent: [ORDER_TEXT], held: [LONG] } },
];

/** Who says what in a case, for the stand-in's verdicts. */
export function sceneOf(c: Case): Scene {
  const said = c.steps.flatMap((s) => (isSpeech(s.sound) ? [s.sound] : []));
  const of = (his: boolean) => said.filter((s) => (s.voice === OWNER) === his).map((s) => s.text);
  return { owner: of(true), others: of(false), thinkMs: c.thinkMs ?? 300 };
}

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
