// The words of the Telegram chat panel (the Inbox pane and the expanded widget), in both languages.
import { words } from "../../lang/lang.ts";

export const TG_SAY = words(
  {
    hostStopped: "Host stopped", listening: "Linked · listening", notLinked: "Not linked", loading: "Loading…",
    offHost: "The background service is off. Start it to send notes.", offLink: "Link Telegram in Settings to send notes.",
    back: "Back", search: "Search", closeSearch: "Close search", settings: "Telegram settings", loadingChat: "Loading the conversation",
    loadTitle: "Couldn't load the conversation", loadWhat: "load the Telegram conversation", tryAgain: "Try again",
    hostTitle: "The background service is off", hostLine: "Telegram history needs it running.", retry: "Retry",
    linkTitle: "Telegram is not linked", linkLine: "Link your bot to read your conversation here and send notes to your phone.", setUp: "Set up Telegram",
    noMatch: "No matches", noMatchLine: (q: string) => `Nothing in the conversation says "${q}".`, clear: "Clear search",
    noneTitle: "No messages yet", noneLine: "Send /status to your bot.", refreshWhat: "refresh the conversation",
    searchAria: "Search the conversation", searchHint: "Search messages", matches: (n: number) => `${n} match${n === 1 ? "" : "es"}`,
    log: "Telegram conversation", fullNote: (max: number) => `Showing the latest ${max}. Search to find older messages.`,
    offPlaceholder: "Message to your phone", noteAria: "Note to your phone", placeholder: "Note to your phone (sent by the bot)", send: "Send to your phone",
    sendNotLinked: "Telegram is not linked. Set it up in Settings first.", sendWhat: "send the note",
    notKept: (what: string) => `${what} not kept`, fromDashboard: "from dashboard", answerThere: "Answer in Telegram", forwarded: "Forwarded", you: "You", bot: "Bot",
  },
  {
    hostStopped: "Host berhenti", listening: "Aktif · mendengarkan", notLinked: "Belum aktif", loading: "Memuat…",
    offHost: "Layanan latar belakang mati. Nyalakan untuk mengirim catatan.", offLink: "Aktifkan Telegram di Settings untuk mengirim catatan.",
    back: "Kembali", search: "Cari", closeSearch: "Tutup pencarian", settings: "Pengaturan Telegram", loadingChat: "Memuat percakapan",
    loadTitle: "Tidak bisa memuat percakapan", loadWhat: "memuat percakapan Telegram", tryAgain: "Coba lagi",
    hostTitle: "Layanan latar belakang mati", hostLine: "Riwayat Telegram perlu layanan ini berjalan.", retry: "Coba lagi",
    linkTitle: "Telegram belum aktif", linkLine: "Hubungkan bot Anda untuk membaca percakapan di sini dan mengirim catatan ke ponsel Anda.", setUp: "Siapkan Telegram",
    noMatch: "Tidak ada yang cocok", noMatchLine: (q: string) => `Tidak ada pesan yang berisi "${q}".`, clear: "Bersihkan pencarian",
    noneTitle: "Belum ada pesan", noneLine: "Kirim /status ke bot Anda.", refreshWhat: "memperbarui percakapan",
    searchAria: "Cari di percakapan", searchHint: "Cari pesan", matches: (n: number) => `${n} cocok`,
    log: "Percakapan Telegram", fullNote: (max: number) => `Menampilkan ${max} yang terbaru. Cari untuk menemukan pesan lama.`,
    offPlaceholder: "Pesan ke ponsel Anda", noteAria: "Catatan ke ponsel Anda", placeholder: "Catatan ke ponsel Anda (dikirim oleh bot)", send: "Kirim ke ponsel Anda",
    sendNotLinked: "Telegram belum aktif. Siapkan dulu di Settings.", sendWhat: "mengirim catatan",
    notKept: (what: string) => `${what} tidak disimpan`, fromDashboard: "dari dashboard", answerThere: "Jawab di Telegram", forwarded: "Diteruskan", you: "Anda", bot: "Bot",
  },
);
