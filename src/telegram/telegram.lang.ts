import { managersSettings } from "../config/config.managers.ts";
import { loadConfigSync } from "../config/config.store.ts";
import { WENT_ON_ONCE } from "../host/turn.error.classify.ts";

// The language of the host's own notes to the owner on Telegram: the configured `ownerLanguage` first, else the language of
// the owner's last message. Indonesian and English only; anything else is written in English.

export type OwnerLang = "id" | "en";

const ID_WORDS = new Set(["yang", "dan", "tidak", "apa", "berapa", "udah", "sudah", "belum", "sekarang", "ini", "itu", "dengan", "untuk", "bisa", "tolong", "kenapa", "bagaimana", "gimana", "saya", "aku", "kamu", "anda", "persen", "lagi", "dong", "nggak", "gak", "ya", "mau", "ada", "dari", "di", "ke", "kapan", "siapa", "kok", "sih", "masih", "kerja", "jawab"]);
const EN_WORDS = new Set(["the", "is", "what", "how", "are", "you", "please", "can", "why", "this", "that", "with", "and", "for", "did", "does", "percent", "now", "when", "who", "still", "done", "it", "of", "to", "a"]);
const ID_NAME_RE = /^(?:id|ind|indonesia|indonesian|bahasa)\b/i;
const EN_NAME_RE = /^(?:en|english)\b/i;

/** Indonesian when the text has at least as many Indonesian as English common words and one of them; else English. */
export function detectLang(text: string): OwnerLang {
  const words = text.toLowerCase().match(/[a-z']+/g) ?? [];
  const id = words.filter((w) => ID_WORDS.has(w)).length;
  const en = words.filter((w) => EN_WORDS.has(w)).length;
  return id > 0 && id >= en ? "id" : "en";
}

/** The owner's language: the configured one when it names Indonesian or English, else detected from `lastOwnerText`. */
export function pickLang(configured: string | null | undefined, lastOwnerText: string): OwnerLang {
  return listenLang(configured) || detectLang(lastOwnerText);
}

/**
 * The language code to hand a transcriber: the configured one when it names Indonesian or English, else "" so the provider
 * detects the spoken language itself (a guessed "en" makes Whisper translate Indonesian speech to English).
 */
export function listenLang(configured: string | null | undefined): OwnerLang | "" {
  const c = configured?.trim() ?? "";
  return ID_NAME_RE.test(c) ? "id" : EN_NAME_RE.test(c) ? "en" : "";
}

/** The configured `ownerLanguage`, null when unset or when the config cannot be read (logged; detection takes over). */
export function configuredLanguage(log: (line: string) => void): string | null {
  try {
    return managersSettings(loadConfigSync()).settings.ownerLanguage;
  } catch (err) {
    log(`telegram: owner language not read from the config, detecting it instead: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

/** Minutes as a short phrase: "2 mnt" / "2 min". */
const mins = (l: OwnerLang, ms: number) => `${Math.max(1, Math.round(ms / 60_000))} ${l === "id" ? "mnt" : "min"}`;

export interface AckInfo { doing: string | null; elapsedMs: number | null }

/** Every host note, by language; `t(lang)` is the catalog for one. */
export function t(l: OwnerLang) {
  const id = l === "id";
  return {
    /** `/apps` and its buttons (telegram.apps.ts). */
    apps: {
      head: (machine: string) => (id ? `Aplikasi di ${machine} yang lama tidak dipakai:` : `Apps on ${machine} not used for a while:`),
      line: (name: string, gb: string, idle: string | null) => `${name} · ${gb} GB${idle ? (id ? ` · tidak dipakai ${idle}` : ` · idle ${idle}`) : ""}`,
      close: (name: string) => (id ? `Tutup ${name}…` : `Close ${name}…`),
      question: (name: string, machine: string) => (id ? `Tutup ${name} di ${machine}? Aplikasi itu bisa langsung tertutup tanpa menawarkan penyimpanan, jadi pekerjaan yang belum disimpan bisa hilang.` : `Close ${name} on ${machine}? The app may close right away without offering to save, so unsaved work can be lost.`),
      closeIt: () => (id ? "Tutup" : "Close it"),
      keep: () => (id ? "Biarkan terbuka" : "Keep it open"),
      kept: () => (id ? "Dibiarkan terbuka." : "Left open."),
      closing: (name: string) => (id ? `Sedang menutup ${name}…` : `Closing ${name}…`),
      closed: (name: string, gb: string) => (id ? `${name} sudah ditutup, sekitar ${gb} GB kosong.` : `${name} closed, about ${gb} GB free.`),
      ignored: (name: string) => (id ? `${name} tidak tertutup; mungkin ia menanyakan apakah perlu disimpan. Tidak ada yang dipaksa.` : `${name} did not close; it may be asking to save. Nothing was forced.`),
      unchecked: (name: string) => (id ? `${name} sudah diminta menutup, tetapi hasilnya tidak bisa dipastikan.` : `${name} was asked to close, but that could not be checked.`),
      gone: (name: string) => (id ? `${name} sudah tertutup lebih dulu.` : `${name} had already closed.`),
      refused: (name: string) => (id ? `${name} tidak ditutup: keadaannya berubah atau aplikasi itu dilindungi.` : `${name} was not closed: it changed or is protected.`),
      changed: () => (id ? "Tidak ada yang ditutup: aplikasi itu sedang dipakai lagi, sudah dimulai ulang, atau sekarang dilindungi." : "Nothing was closed: that app is in use again, was restarted or is now protected."),
      busy: () => (id ? "Aplikasi lain sedang ditutup. Kirim /apps lagi sebentar lagi." : "Another app is being closed. Send /apps again in a moment."),
      off: () => (id ? "Fitur ini sedang dimatikan." : "This is switched off."),
      howToTurnOn: () => (id ? "Menutup dari sini sedang dimatikan (pengaturan Telegram di dashboard)." : "Closing from here is switched off (Telegram settings in the dashboard)."),
      none: () => (id ? "Tidak ada aplikasi menganggur yang aman untuk disarankan ditutup." : "No idle app is safe to suggest closing."),
      unread: () => (id ? "Pemakaian aplikasi tidak bisa dibaca, jadi tidak ada saran." : "Could not read what apps use, so nothing is suggested."),
      privacy: () => (id ? "Mode privasi aktif: nama aplikasi tidak dikirim ke sini." : "Privacy mode is on: app names are not sent here."),
      notHere: () => (id ? "/apps tidak tersedia di komputer ini." : "/apps is not available on this computer."),
      askFailed: () => (id ? "Pertanyaannya tidak terkirim; tidak ada yang ditutup. Kirim /apps lagi." : "The question could not be shown; nothing was closed. Send /apps again."),
      failed: () => (id ? "Terjadi kesalahan; periksa di dashboard apakah aplikasinya masih terbuka." : "Something went wrong; check in the dashboard whether the app is still open."),
    },
    /** His quoted reply goes to the manager who wrote that message, not the usual one. */
    rerouted: (name: string) => (id ? `Balasan Anda diteruskan ke ${name}.` : `Your reply goes to ${name}.`),
    /** A sent voice note, as the history names it. */
    voiceLabel: () => (id ? "Pesan suara" : "Voice note"),
    voiceFailed: (why: string) => (id ? `Suara tidak terkirim: ${why}` : `Voice note not sent: ${why}`),
    /** His Allow on a waiting request became a deny. */
    voided: (expired: boolean) => {
      if (expired) return id ? "Tidak diizinkan: permintaan ini sudah kedaluwarsa, jadi tidak ada yang dijalankan." : "Not allowed: this request had already expired, so nothing ran.";
      return id ? "Tidak diizinkan: proyek atau berkasnya berubah selama menunggu, jadi tidak ada yang dijalankan." : "Not allowed: the project or file changed while this waited, so nothing ran.";
    },
    ack: ({ doing, elapsedMs }: AckInfo) => {
      const how = elapsedMs && elapsedMs >= 60_000 ? ` (${id ? "sudah" : "running for"} ${mins(l, elapsedMs)})` : "";
      return id
        ? `Saya sedang mengerjakan ${doing ?? "giliran sebelumnya"}${how}; saya jawab setelah giliran ini.`
        : `I am working on ${doing ?? "an earlier turn"}${how}; I will answer after this turn.`;
    },
    /** First line of an answer found after a host restart. */
    delayed: () => (id ? "(Jawaban ini tertunda karena host dimulai ulang.)" : "(This answer was delayed because the host restarted.)"),
    unanswered: () => (id ? "Belum menjawab pertanyaan Anda, saya ulangi." : "Your question was not answered yet, asking again."),
    /** The question quoted to the manager when it is asked a second time (read by the manager, not the owner). */
    reask: (question: string) => `${id ? "Pertanyaan pemilik di bawah belum dijawab. Jawab sekarang, dalam bahasa pemilik:" : "The owner's question below was not answered. Answer it now, in the owner's language:"}\n> ${question.replace(/\n/g, "\n> ")}`,
    noAnswer: (name: string) => (id ? `${name} selesai tanpa jawaban tertulis.` : `${name} finished without a written answer.`),
    interrupted: (name: string, last: string) => (id ? `${name}: giliran dihentikan${last ? `. Pesan terakhir:\n\n${last}` : " sebelum menjawab."}` : `${name}: the turn was interrupted${last ? `. Last message:\n\n${last}` : " before it answered."}`),
    failed: (name: string, en: string, cls: string) => {
      if (!id) return `${name}: the turn failed. ${en}.`;
      return en.includes(WENT_ON_ONCE)
        ? `${name}: aplikasi sudah mencoba lanjut sendiri tetapi terputus lagi (${cls}), jadi belum berhasil. Periksa hasilnya, lalu kirim ulang.`
        : `${name}: giliran gagal (${cls}). Buka Details di dashboard, lalu kirim ulang.`;
    },
    /** The chat was too full for his message and nothing helped (host.condense.ts gave up): a fact, nothing for him to do. */
    kept: (name: string) => (id ? `${name}: ingatan obrolan ini penuh dan belum bisa dirapikan. Pesan Anda tersimpan utuh dan ikut bersama pesan berikutnya.` : `${name}: this chat's memory is full and could not be tidied yet. Your message is kept whole and goes along with the next one.`),
    retrying: (name: string, en: string, cls: string) => (id ? `${name}: giliran gagal sementara (${cls}). Host mengirim ulang sekali.` : `${name}: ${en}.`),
    stopped: (name: string, status: string) => (id ? `${name} berhenti sebelum menjawab (${status}).` : `${name} stopped before it answered (${status}).`),
    ping: (name: string, doing: string | null, ms: number) => (id ? `${name} belum menjawab pesan Anda (${mins(l, ms)}). Sedang berjalan: ${doing ?? "tidak diketahui"}.` : `${name} has not answered your message yet (${mins(l, ms)}). Running now: ${doing ?? "unknown"}.`),
    alert: (name: string, cause: "busy" | "suspended" | "connection", doing: string | null, ms: number) => {
      const why = {
        busy: id ? `masih sibuk dengan ${doing ?? "giliran lain"}` : `still busy with ${doing ?? "another turn"}`,
        suspended: id ? "sesi dihentikan (suspended)" : "the session is suspended",
        connection: id ? "masalah koneksi ke Claude" : "a connection problem with Claude",
      }[cause];
      return id ? `${name} belum menjawab setelah ${mins(l, ms)}: ${why}.` : `${name} has not answered after ${mins(l, ms)}: ${why}.`;
    },
  };
}
