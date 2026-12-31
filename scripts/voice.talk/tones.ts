// The tones of the phone and the Mac, one at a time into a silent room: which of them the page takes for words.
import { OWNER, type Case } from "./cases.ts";
import type { PageEvent, Prompt } from "./judge.ts";

const LIBRARY = "/System/Library/PrivateFrameworks/ToneLibrary.framework/Versions/A/Resources";
const TONES = [
  { name: "Reflection (ringtone)", file: `${LIBRARY}/Ringtones/Reflection.m4r`, seconds: 5 },
  { name: "ReceivedMessage (notification)", file: `${LIBRARY}/AlertTones/ReceivedMessage.caf`, seconds: 5 },
  ...["Glass", "Ping", "Submarine"].map((n) => ({ name: `${n} (macOS)`, file: `/System/Library/Sounds/${n}.aiff`, seconds: 5 })),
];

/** Short sentences of his, to compare: these must go through. A lone thanks counts as not understood: a cough is written down as one. */
const SHORT = [{ text: "Terima kasih.", goes: false }, { text: "Ya.", goes: true }, { text: "Sampai mana?", goes: true }];

export const TONE_CASES: readonly Case[] = [
  ...TONES.map(({ name, ...sound }): Case => ({ id: name.split(" ")[0]!, title: name, steps: [{ name, sound, after: "listen", gap: 1500 }], expect: { sent: [] } })),
  ...SHORT.map(({ text, goes }, i): Case => ({ id: `word${i + 1}`, title: `"${text}" said by a voice`, steps: [{ name: text, sound: { voice: OWNER, text }, after: "listen", gap: 1500 }], expect: goes ? { sent: [text], endsSent: true } : { sent: [] } })),
];

/** The detector's limits (src/web/lib/conversation.vad.ts): the probability that begins speech, and the one that keeps it going. */
const ON = 0.5, OFF = 0.35;
/** The detector reads the sound in pieces of this many ms. */
const FRAME_MS = 32;

export interface ToneResult {
  live: string[]; final: string[]; sent: string[];
  /** The recording the page closed, in ms; null when it closed none. */
  clipMs: number | null;
  /** What the detector took for speech, and from its first piece to its last. */
  speechMs: number; spanMs: number; topProb: number;
}

export function toneResult(events: readonly PageEvent[], prompts: readonly Prompt[]): ToneResult {
  let on = false, pieces = 0, first: number | null = null, last = 0, top = 0;
  const live = new Set<string>(), final = new Set<string>();
  let clipMs: number | null = null;
  // Only the first turn: what comes after a message was sent is the reply's.
  const until = events.find((e) => e.ev === "post")?.t ?? Infinity;
  for (const e of events) {
    if (e.t > until) break;
    if (e.ev === "voice") {
      top = Math.max(top, e.p);
      on = e.p >= (on ? OFF : ON);
      if (on) { pieces++; first ??= e.t; last = e.t; }
    } else if (e.ev === "words" && e.text.trim()) (e.by === "live" ? live : final).add(e.text.trim());
    else if (e.ev === "clipMade") clipMs ??= e.ms;
  }
  return { live: [...live], final: [...final], sent: prompts.map((p) => p.text), clipMs, speechMs: pieces * FRAME_MS, spanMs: first === null ? 0 : last - first + FRAME_MS, topProb: top };
}

const count = (lists: readonly string[][]): string => {
  const n = new Map<string, number>();
  for (const l of lists) for (const w of l) n.set(w, (n.get(w) ?? 0) + 1);
  return [...n].map(([w, k]) => `"${w}" ${k}x`).join(", ") || "none";
};
const range = (x: number[]): string => (x.length ? `${Math.min(...x)}-${Math.max(...x)}` : "-");

export function toneTable(rows: readonly { title: string; soundMs: number; runs: readonly ToneResult[] }[]): string {
  return [
    "| tone | sound ms | words in | live | final | sent | clip ms | taken for speech ms | first to last ms | top probability |",
    "|---|---|---|---|---|---|---|---|---|---|",
    ...rows.map(({ title, soundMs, runs }) => `| ${[
      title, Math.round(soundMs), `${runs.filter((r) => r.live.length || r.final.length).length}/${runs.length}`,
      count(runs.map((r) => r.live)), count(runs.map((r) => r.final)), count(runs.map((r) => r.sent)),
      range(runs.flatMap((r) => (r.clipMs === null ? [] : [r.clipMs]))), range(runs.map((r) => r.speechMs)), range(runs.map((r) => r.spanMs)),
      range(runs.map((r) => Math.round(r.topProb * 100) / 100)),
    ].join(" | ")} |`),
  ].join("\n");
}
