// Indonesian words the quick search also finds a page or a setting by. Never shown; a test checks that every page has some.

import { wordHit, wordsOf } from "./palette.match.ts";

/** Shorter words say too little: "pe" starts half of the list. */
const MIN_CHARS = 3;
/**
 * Every typed word is one of `words`: just under the same hit on the shown name. Only the start of one ("pro" of "proyek"): below an
 * English name that starts so. Else -1: no fuzzy letters and no typos, so English searches gain no noise.
 */
export function otherWordScore(q: string, words: string | undefined): number {
  const flat = q.replace(/\s+/g, "");
  const list = wordsOf(words ?? "");
  if (flat.length < MIN_CHARS || wordHit(q, list) !== 2) return -1;
  return wordsOf(q).every((w) => list.includes(w)) ? 3 * flat.length - 1 : flat.length;
}

/** By page path (a section and its first tab share one). */
export const PAGE_WORDS: Record<string, string> = {
  "/workspace": "beranda kerja ruang obrolan chat proyek",
  "/workspace?view=tasks": "tugas pekerjaan daftar papan",
  "/browser": "peramban situs web internet halaman",
  "/inbox": "kotak masuk percakapan pesan surat",
  "/messages": "pesan butuh jawaban izin",
  "/contacts": "kontak orang teman hubungkan perangkat",
  "/telegram": "pesan bot hp ponsel",
  "/managers": "tim manajer pengelola",
  "/agents": "agen pembantu pekerja",
  "/divisions": "divisi bagian kelompok",
  "/reminders": "pengingat ingatkan alarm jadwal",
  "/jobs": "jadwal pekerjaan terjadwal otomatis berulang",
  "/notes": "catatan tulis rekaman pengetahuan",
  "/memory": "ingatan memori pengetahuan otak",
  "/logs": "aktivitas kegiatan riwayat log",
  "/analytics": "biaya pemakaian penggunaan ringkasan pengeluaran",
  "/projects": "proyek biaya",
  "/sessions": "sesi riwayat percakapan",
  "/machine": "mesin komputer perangkat penyimpanan",
  "/remotes": "jarak jauh komputer lain perangkat",
  "/roles": "peran",
  "/faces": "wajah avatar gambar",
  "/whatsnew": "apa yang baru pembaruan versi perubahan",
  "/market": "pasar rekrut sewa agen",
  "/settings": "pengaturan setelan atur",
  "/settings/protection": "perlindungan izin aman keamanan",
  "/settings/claude-code": "pengaturan koneksi masuk",
};

/** By settings section. */
export const SETTING_WORDS: Record<string, string> = {
  general: "umum",
  notifications: "pemberitahuan notifikasi",
  messages: "pesan",
  voice: "suara bicara",
  managers: "manajer pengelola",
  protection: "perlindungan izin aman keamanan",
  budget: "biaya anggaran batas pengeluaran",
  models: "model",
  "claude-code": "koneksi",
  market: "pasar",
  feedback: "masukan saran laporan",
  system: "sistem layanan",
};

/** By setting, for the words its section does not have. */
export const ENTRY_WORDS: Record<string, string> = {
  theme: "tema tampilan gelap terang warna",
  "copy-select": "salin seleksi pilih teks",
  privacy: "privasi sembunyikan",
  about: "tentang versi pembaruan",
  telegram: "hp ponsel",
  sounds: "suara bunyi",
  "voice-subtitles": "teks terjemahan",
  "voice-companion": "robot teman",
  "speech-listen": "mikrofon dengar",
  service: "latar belakang",
  devices: "perangkat hp ponsel laptop",
};
