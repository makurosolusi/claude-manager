import type { ReadFault } from "./speech.reader.check.ts";

// The owner's trial of the realtime voice (Settings › Voice › step 2 Try): its fixed test sentences and the shapes its routes
// answer with, shared by the host and the page. Change the sentences here only; the price on the button follows them.

/** Most characters of one sentence read aloud. */
export const READ_MAX_CHARS = 260;

/** Numbers, negations, names and claims a manager makes: where a wrong word would mislead the owner. */
export const TRIAL_SENTENCES: readonly { lang: "id" | "en"; text: string }[] = [
  { lang: "id", text: "Tugas itu belum selesai." },
  { lang: "id", text: "Tugas itu sudah selesai dan siap dicek." },
  { lang: "id", text: "Jangan push dulu, tesnya masih gagal." },
  { lang: "id", text: "Dari 128 tes, 3 gagal dan 125 lulus." },
  { lang: "id", text: "Perubahan ini belum disetujui, jadi belum saya gabungkan." },
  { lang: "id", text: "Permintaan Budi sudah disetujui oleh Siti pukul 14.30." },
  { lang: "id", text: "Saya tidak menghapus berkas apa pun." },
  { lang: "id", text: "Biayanya naik 20% bulan ini, dari 45 menjadi 54 dolar." },
  { lang: "id", text: "Rilis versi 3 belum dimulai karena Andi masih memeriksa server." },
  { lang: "id", text: "Dua pekerja selesai, satu berhenti, dan tidak ada yang menunggu jawabanmu." },
  { lang: "en", text: "The task is not done yet." },
  { lang: "en", text: "The task is done and ready for your review." },
  { lang: "en", text: "Do not push yet, because 2 tests are still failing." },
  { lang: "en", text: "Out of 340 files, 17 changed and none were deleted." },
  { lang: "en", text: "Your request was approved, but the release was not." },
  { lang: "en", text: "Maya never approved the change to the login page." },
  { lang: "en", text: "The build took 48 seconds, which is 12 seconds slower than yesterday." },
  { lang: "en", text: "I didn't merge the branch, and I won't until you say so." },
  { lang: "en", text: "Daniel fixed 5 of the 6 bugs; the last one can't be reproduced." },
  { lang: "en", text: "Nothing was sent to the customer, and no money was spent." },
];

/** One sentence as the trial reports it. `slow`: it was not read in time. */
export interface TrialRead {
  text: string;
  transcript: string;
  same: boolean;
  fault: ReadFault | "slow" | null;
  ms: number;
  usd: number;
}
/** POST /api/speech/try/realtime: `audio` is a WAV in base64. */
export type TrialSpoken = TrialRead & { audio: string };
/** One line of POST /api/speech/try/realtime/check. `end.why`: why it stopped early, null when all were read. */
export type TrialLine = { type: "read"; read: TrialRead } | { type: "end"; why: string | null };

export function median(values: readonly number[]): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}
