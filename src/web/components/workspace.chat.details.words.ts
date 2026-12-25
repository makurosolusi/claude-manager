import { words } from "../../lang/lang.ts";

/** The words of the Chat details dialog. */
export const SAY = words(
  {
    title: "Chat details", loading: "Loading…", failed: (why: string) => `Couldn't load the chat details. ${why}`, retry: "Try again",
    overview: "Overview", copy: "Copy resume command", copied: "Copied", copyFailed: "Couldn't copy. Select the command below and copy it.",
    team: "Team and defaults", first: "Opens first for this project", firstHint: "The manager that opens for this project. This is not the pin in the chat list.",
    permissions: "Permissions", timeline: "Timeline", memory: "Memory", where: "Where it runs",
    takeOff: "Take off the list, keep the conversation", takeOffTitle: "Take this chat off the list?", takeOffConfirm: "Take it off",
    old: "Open technical view",
  },
  {
    title: "Rincian chat", loading: "Memuat…", failed: (why) => `Tidak bisa memuat rincian chat. ${why}`, retry: "Coba lagi",
    overview: "Ringkasan", copy: "Salin perintah lanjutkan", copied: "Tersalin", copyFailed: "Tidak bisa menyalin. Pilih perintah di bawah lalu salin.",
    team: "Tim dan bawaan", first: "Dibuka pertama untuk proyek ini", firstHint: "Manager yang dibuka untuk proyek ini. Ini bukan sematan di daftar chat.",
    permissions: "Izin", timeline: "Riwayat", memory: "Ingatan proyek", where: "Tempat chat berjalan",
    takeOff: "Keluarkan dari daftar, simpan percakapan", takeOffTitle: "Keluarkan chat ini dari daftar?", takeOffConfirm: "Keluarkan",
    old: "Buka tampilan teknis",
  },
);
