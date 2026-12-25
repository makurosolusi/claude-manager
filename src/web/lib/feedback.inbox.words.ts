// The words of Inbox › Feedback and of the feedback banner, in both languages.
import { words } from "../../lang/lang.ts";
import { plural } from "./format.ts";

export const FEEDBACK_INBOX_SAY = words(
  {
    status: { new: "New", claimed: "Taken", done: "Done", all: "All" }, filterLabel: "Filter by status", refresh: "Refresh", reports: (n: number) => plural(n, "report"),
    theManager: "the manager", fixedIn: (id: number, sha: string) => `Fixed in T-${id} (${sha})`, fixNote: (id: number, sha: string) => `Fixed in T-${id}, commit ${sha}`,
    resolveNote: "Resolve note:", repeats: "Repeats", comments: "Comments", sentTo: (name: string) => `Sent to ${name}.`,
    noManagerRunning: (folder: string | null) => `No manager is running${folder ? ` in ${folder}` : ""}. Start a manager there, then ask again.`,
    by: (who: string) => `by ${who}`, noProject: "no project", times: (n: number) => `${n} times`, asked: (name: string, ago: string) => `Asked ${name} ${ago} ago`,
    openChat: "Open chat", openTheChat: "Open the chat", resolveWith: "Resolve with this", askAgain: "Ask again", askManager: "Ask manager",
    take: "Take", release: "Release", resolve: "Resolve", details: "Details", noteOptional: "Note (optional)", cancel: "Cancel",
    loading: "Loading…", detailFailed: (why: string) => `Couldn't load the details. ${why}`, noFolder: "No project folder",
    managerOf: (name: string | null) => `Manager: ${name ?? "open chat"}`, noManager: "No manager running",
    taken: "Taken. It is yours now.", released: "Released.", resolved: "Resolved.",
    noReader: "No reader token is saved, so there is no inbox to show.", addToken: "Add one in Settings › Feedback (Advanced)", noNeed: "You don't need one to send reports.",
    openSettings: "Open Feedback settings",
  },
  {
    status: { new: "Baru", claimed: "Diambil", done: "Selesai", all: "Semua" }, filterLabel: "Saring menurut status", refresh: "Segarkan", reports: (n: number) => `${n} laporan`,
    theManager: "manager", fixedIn: (id: number, sha: string) => `Sudah diperbaiki di T-${id} (${sha})`, fixNote: (id: number, sha: string) => `Sudah diperbaiki di T-${id}, commit ${sha}`,
    resolveNote: "Catatan penyelesaian:", repeats: "Terulang", comments: "Komentar", sentTo: (name: string) => `Terkirim ke ${name}.`,
    noManagerRunning: (folder: string | null) => `Tidak ada manager yang berjalan${folder ? ` di ${folder}` : ""}. Jalankan manager di sana, lalu tanya lagi.`,
    by: (who: string) => `oleh ${who}`, noProject: "tanpa proyek", times: (n: number) => `${n} kali`, asked: (name: string, ago: string) => `Ditanyakan ke ${name} ${ago} lalu`,
    openChat: "Buka chat", openTheChat: "Buka chat-nya", resolveWith: "Selesaikan dengan ini", askAgain: "Tanya lagi", askManager: "Tanya manager",
    take: "Ambil", release: "Lepaskan", resolve: "Selesaikan", details: "Rincian", noteOptional: "Catatan (opsional)", cancel: "Tidak jadi",
    loading: "Memuat…", detailFailed: (why: string) => `Gagal memuat rincian. ${why}`, noFolder: "Tanpa folder proyek",
    managerOf: (name: string | null) => `Manager: ${name ?? "buka chat"}`, noManager: "Tidak ada manager yang berjalan",
    taken: "Diambil. Sekarang ini milik Anda.", released: "Dilepaskan.", resolved: "Selesai.",
    noReader: "Belum ada token pembaca yang tersimpan, jadi tidak ada inbox untuk ditampilkan.", addToken: "Tambahkan di Settings › Feedback (Advanced)", noNeed: "Anda tidak perlu token untuk mengirim laporan.",
    openSettings: "Buka pengaturan Feedback",
  },
);
