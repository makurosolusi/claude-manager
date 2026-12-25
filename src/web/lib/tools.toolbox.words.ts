import type { ToolboxProblem } from "../../tools/tools.types.ts";
import type { VersionState } from "../../toolbox/rules.state.ts";
import type { EventName } from "../../toolbox/store.types.ts";
import { fmtInt, plural } from "@/lib/format.ts";
import { reasonWords } from "@/lib/tools.reason.words.ts";
import { words } from "../../lang/lang.ts";

/** The words for the tools the agents made, on the Tools page. */
export const BOX_SAY = words(
  {
    none: "Your agents have not made a tool yet.",
    states: { draft: "Draft", tested: "Tested", reviewed: "Reviewed", approved: "Approved", shared: "Shared", archived: "Archived" } as Record<VersionState, string>,
    wontRun: "Will not run",
    problems: {
      changed: "This tool was changed outside the app, so it will not run.",
      unreadable: "This tool cannot be read properly, so it will not run.",
    } as Record<ToolboxProblem, string>,
    loading: "Loading this tool…", failed: "The details of this tool did not load.",
    about: "About", madeBy: "Made by", bornIn: "Made in project", newest: "Newest version", live: "Version in use everywhere", noLive: "None",
    draftNote: "It runs only in the project where it was made.", unknown: "Unknown",
    mayReach: "What it may reach", reachUnknown: "Not certain, because the tool cannot be trusted as it is.",
    project: { none: "No project files.", read: "It reads the project's files.", change: "It reads and changes the project's files." },
    hosts: (hosts: string) => `Sends to these sites only: ${hosts}.`, noNetwork: "No internet.", secrets: (names: string) => `Asks for secret values: ${names}.`,
    nothing: "Touches nothing", meant: "Meant for", anyone: "No role named.",
    versions: "Versions and code", version: (n: number) => `Version ${fmtInt(n)}`, code: (n: number) => `Code of version ${fmtInt(n)}`,
    cut: "Cut off here: the file is too long to show whole.", more: "Not every file is shown here.", noFiles: "No files to show.",
    tests: "Tests", noTests: "No test cases can be read.",
    testCase: (args: string, exit: number) => `Given ${args || "nothing"}: ends with code ${exit}`, input: "Input", expects: "Output must contain",
    history: "History", noHistory: "No history can be read.",
    events: {
      created: "Written", tested: "Tested", reviewed: "Reviewed", approved: "Approved by you", shared: "Shared", "rolled-back": "Went back to this version",
      archived: "Archived", restored: "Brought back", candidate: "Suggested as built-in",
    } as Record<EventName, string>,
    notPassed: { tested: "Test failed", reviewed: "Sent back", approved: "You said no" } as Partial<Record<EventName, string>>,
    review: { passed: "Passed the review", back: "Sent back", none: "Not reviewed yet" },
    passedNote: "It works in the project where it was made.", backNote: "It needs changed content, as a new version, before it can pass.",
    keep: "Archive or bring back",
    act: { archive: "Archive", undo: "Undo", restore: "Restore" },
    actBusy: { archive: "Archiving…", restore: "Bringing it back…" },
    archiveNote: "Agents can then no longer use this tool. You can undo it at any time.",
    archived: "This tool is archived. Agents can no longer use it.", restored: "This tool is back. Agents can use it again.",
    notDone: { archive: "It was not archived", restore: "It was not brought back" },
    hostDown: {
      archive: "It was not archived, because the app's background service is stopped.",
      restore: "It was not brought back, because the app's background service is stopped.",
    },
    noAnswer: { archive: "Archiving did not work. Try again.", restore: "Bringing it back did not work. Try again." },
    ownNote: (raw: string) => `The app's own note: "${raw}"`,
    you: "You", theApp: "The app",
    clicked: "Clicked on the Tools page", ranTests: "Ran its test cases", unused: (days: number) => `Not used for ${plural(days, "day")}`,
    runs: "Last 20 runs", noRuns: "It has not run yet.", runsFailed: "The record of runs cannot be read.", testRun: "Test run",
    ok: "Worked", notOk: "Failed", noEnd: "Running or no result recorded", timedOut: "Took too long", refused: "Refused",
    stopped: "Started, then stopped", interrupted: "The app stopped before it ended",
    survivors: (n: number | true) => `${n === true ? "Some of its processes" : plural(n, "process", "processes")} could not be ended and may still be running.`,
    exit: (code: number) => `code ${code}`, took: (ms: number) => (ms < 1000 ? `${fmtInt(ms)} ms` : plural(Math.round(ms / 1000), "second")),
  },
  {
    none: "Agen Anda belum membuat tool.",
    states: { draft: "Draf", tested: "Sudah diuji", reviewed: "Sudah ditinjau", approved: "Disetujui", shared: "Dibagikan", archived: "Diarsipkan" },
    wontRun: "Tidak akan jalan",
    problems: {
      changed: "Tool ini diubah dari luar aplikasi, jadi tidak akan dijalankan.",
      unreadable: "Tool ini tidak bisa dibaca dengan benar, jadi tidak akan dijalankan.",
    },
    loading: "Memuat tool ini…", failed: "Rincian tool ini tidak termuat.",
    about: "Tentang", madeBy: "Dibuat oleh", bornIn: "Dibuat di proyek", newest: "Versi terbaru", live: "Versi yang dipakai di semua proyek", noLive: "Belum ada",
    draftNote: "Hanya berjalan di proyek tempat tool ini dibuat.", unknown: "Tidak diketahui",
    mayReach: "Apa yang boleh dijangkau", reachUnknown: "Belum pasti, karena tool ini tidak bisa dipercaya dalam keadaan sekarang.",
    project: { none: "Tidak menyentuh file proyek.", read: "Membaca file proyek.", change: "Membaca dan mengubah file proyek." },
    hosts: (hosts) => `Mengirim hanya ke situs ini: ${hosts}.`, noNetwork: "Tanpa internet.", secrets: (names) => `Meminta nilai rahasia: ${names}.`,
    nothing: "Tidak menyentuh apa pun", meant: "Ditujukan untuk", anyone: "Tidak ada peran yang disebut.",
    versions: "Versi dan kode", version: (n) => `Versi ${fmtInt(n)}`, code: (n) => `Kode versi ${fmtInt(n)}`,
    cut: "Dipotong di sini: filenya terlalu panjang untuk ditampilkan utuh.", more: "Tidak semua file ditampilkan di sini.", noFiles: "Tidak ada file.",
    tests: "Uji coba", noTests: "Contoh uji tidak bisa dibaca.",
    testCase: (args, exit) => `Diberi ${args || "tanpa masukan"}: selesai dengan kode ${exit}`, input: "Masukan", expects: "Keluaran harus memuat",
    history: "Riwayat", noHistory: "Riwayat tidak bisa dibaca.",
    events: {
      created: "Ditulis", tested: "Diuji", reviewed: "Ditinjau", approved: "Anda setujui", shared: "Dibagikan", "rolled-back": "Kembali ke versi ini",
      archived: "Diarsipkan", restored: "Dikembalikan", candidate: "Diusulkan jadi bawaan",
    },
    notPassed: { tested: "Uji gagal", reviewed: "Diminta diperbaiki", approved: "Anda menolak" },
    review: { passed: "Lolos tinjauan", back: "Diminta diperbaiki", none: "Belum ditinjau" },
    passedNote: "Bisa dipakai di proyek tempat tool ini dibuat.", backNote: "Isinya perlu diubah dulu, sebagai versi baru, sebelum bisa lolos.",
    keep: "Arsipkan atau kembalikan",
    act: { archive: "Arsipkan", undo: "Batalkan", restore: "Kembalikan" },
    actBusy: { archive: "Mengarsipkan…", restore: "Mengembalikan…" },
    archiveNote: "Setelah itu agen tidak bisa lagi memakai tool ini. Anda bisa membatalkannya kapan saja.",
    archived: "Tool ini diarsipkan. Agen tidak bisa lagi memakainya.", restored: "Tool ini sudah kembali. Agen bisa memakainya lagi.",
    notDone: { archive: "Tool ini belum diarsipkan", restore: "Tool ini belum dikembalikan" },
    hostDown: {
      archive: "Tool ini belum diarsipkan karena layanan latar aplikasi sedang berhenti.",
      restore: "Tool ini belum dikembalikan karena layanan latar aplikasi sedang berhenti.",
    },
    noAnswer: { archive: "Belum berhasil diarsipkan. Coba lagi.", restore: "Belum berhasil dikembalikan. Coba lagi." },
    ownNote: (raw) => `Catatan aplikasi sendiri: "${raw}"`,
    you: "Anda", theApp: "Aplikasi",
    clicked: "Diklik di halaman Tools", ranTests: "Contoh ujinya dijalankan", unused: (days) => `Tidak dipakai ${fmtInt(days)} hari`,
    runs: "20 kali dijalankan terakhir", noRuns: "Belum pernah dijalankan.", runsFailed: "Catatan menjalankan tidak bisa dibaca.", testRun: "Uji coba",
    ok: "Berhasil", notOk: "Gagal", noEnd: "Sedang berjalan atau hasilnya tidak tercatat", timedOut: "Terlalu lama", refused: "Ditolak",
    stopped: "Sempat berjalan, lalu dihentikan", interrupted: "Aplikasi berhenti sebelum tool ini selesai",
    survivors: (n) => `${n === true ? "Sebagian prosesnya" : `${fmtInt(n)} prosesnya`} tidak bisa dihentikan dan mungkin masih berjalan.`,
    exit: (code) => `kode ${code}`, took: (ms) => (ms < 1000 ? `${fmtInt(ms)} md` : `${fmtInt(Math.round(ms / 1000))} detik`),
  },
);

/** `lead` with the reason in plain words; a reason without words stays as it was written, marked as the app's own note. */
export function withReason(lead: string, raw: string): string {
  const known = reasonWords(raw);
  return known ? `${lead}: ${known}.` : `${lead}. ${BOX_SAY().ownNote(raw)}`;
}
