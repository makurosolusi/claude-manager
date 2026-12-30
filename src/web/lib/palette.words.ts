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
  "/workspace": "beranda kerja ruang obrolan chat proyek berkas file dokumen arsip diarsipkan perubahan pratinjau preview",
  "/central": "pusat rekan semua proyek diskusi strategi",
  "/tasks": "tugas pekerjaan daftar list papan permintaan board todo",
  "/requests": "permintaan saya my requests yang saya minta semua proyek",
  "/browser": "peramban situs web internet halaman",
  "/desktop": "mouse keyboard desktop layar screen control kendali ketik",
  "/inbox": "kotak masuk obrolan percakapan pesan surat",
  "/messages": "pesan butuh jawaban izin pertanyaan",
  "/contacts": "kontak orang teman hubungkan perangkat undang",
  "/telegram": "pesan bot hp ponsel",
  "/managers": "tim manajer pengelola",
  "/live": "sesi langsung sedang berjalan aktif",
  "/managers/work": "ringkasan kerja semua manajer komputer",
  "/agents": "agen pembantu pekerja",
  "/divisions": "divisi bagian kelompok",
  "/tools": "alat tool perkakas kemampuan izin",
  "/reminders": "pengingat ingatkan alarm jadwal",
  "/jobs": "jadwal pekerjaan terjadwal otomatis berulang",
  "/notes": "catatan tulis rekaman pengetahuan",
  "/memory": "ingatan memori pengetahuan otak",
  "/logs": "aktivitas kegiatan riwayat log",
  "/analytics": "biaya pemakaian penggunaan ringkasan pengeluaran uang laporan",
  "/projects": "proyek biaya",
  "/sessions": "sesi riwayat percakapan obrolan arsip",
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
  shortcuts: "pintasan tombol papan ketik",
  managers: "manajer pengelola",
  protection: "perlindungan izin aman keamanan",
  budget: "biaya anggaran batas pengeluaran uang",
  models: "model",
  "claude-code": "koneksi",
  market: "pasar",
  feedback: "masukan saran laporan",
  system: "sistem layanan",
};

/** By shortcut (its action id), for those whose name is English in both languages. */
export const SHORTCUT_WORDS: Readonly<Record<string, string>> = {
  notes: "catatan", reminders: "pengingat", jobs: "jadwal pekerjaan", messages: "pesan", settings: "pengaturan setelan",
};

/** By setting, for the words its section does not have. */
export const ENTRY_WORDS: Record<string, string> = {
  theme: "tema tampilan mode gelap terang malam siang warna",
  ownerLanguage: "bahasa balas tulis",
  ownerAddress: "panggilan sapaan pak bu mas mbak kak",
  ownerName: "nama panggilan",
  nameStyle: "bahasa nama gaya",
  "voice-lang": "bahasa",
  autoUpdate: "perbarui otomatis pembaruan",
  autopilot: "otomatis pulih",
  "manager-drive": "kendalikan kendali",
  terminalInput: "ketik",
  dashboardPort: "alamat",
  dashboardHost: "alamat",
  "copy-select": "salin seleksi pilih teks",
  privacy: "privasi sembunyikan",
  about: "tentang versi pembaruan",
  telegram: "hp ponsel",
  sounds: "suara bunyi",
  "voice-subtitles": "teks terjemahan",
  "voice-companion": "robot teman",
  "speech-providers": "mikrofon dengar",
  service: "latar belakang",
  devices: "perangkat hp ponsel laptop",
};
