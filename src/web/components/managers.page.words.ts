import { words } from "../../lang/lang.ts";

/** The words of the Managers page: header, states, summary, sections, table and view tabs. */
export const VIEW_SAY = words(
  {
    title: "Managers", description: "Managers plan work and hand it to helpers. Your main Claude session is one too.", newManager: "New manager",
    loadFailed: (why: string) => `Couldn't load managers. ${why}.`, retry: "Try again", older: "Older saved managers",
  },
  {
    title: "Managers", description: "Manager merencanakan pekerjaan dan membaginya ke helper. Sesi utama Claude Anda juga manager.", newManager: "Manager baru",
    loadFailed: (why) => `List manager belum bisa dimuat. ${why}.`, retry: "Coba lagi", older: "Manager tersimpan yang lebih lama",
  },
);

export const STATES_SAY = words(
  {
    loading: "Loading managers…", stoppedByYou: "Host stopped by you", notRunning: "The manager host is not running", stayDown: "No manager works or answers until you start it.",
    starting: "Starting…", startHost: "Start host", reload: "Reload", startFrom: "Start it from a terminal with", reconnecting: "Live updates paused. Reconnecting…",
    noneTitle: "No managers yet", noneLine: "Start one to plan work and hand it to helpers.", newManager: "New manager", readOnly: "Read-only here. Start managers from a terminal with",
  },
  {
    loading: "Memuat manager…", stoppedByYou: "Anda menghentikan layanan latar aplikasi", notRunning: "Layanan latar aplikasi tidak berjalan", stayDown: "Tidak ada manager yang bekerja atau menjawab sampai Anda menjalankannya.",
    starting: "Menjalankan…", startHost: "Jalankan", reload: "Muat ulang", startFrom: "Jalankan dari terminal dengan", reconnecting: "Pembaruan langsung terhenti. Menyambung lagi…",
    noneTitle: "Belum ada manager", noneLine: "Mulai satu untuk merencanakan pekerjaan dan membaginya ke helper.", newManager: "Manager baru", readOnly: "Di sini hanya bisa melihat. Mulai manager dari terminal dengan",
  },
);

export const SUMMARY_SAY = words(
  {
    summary: "Summary", budget: "Budget", today: (spent: string) => `Today est. ${spent}`, budgetUsed: "Budget used today", budgetSettings: "Budget settings",
    live: (seconds: number) => `Live · every ${seconds} s`, paused: "Live updates paused", running: "Running managers", costToday: "Cost today", est: (usd: string) => `est. ${usd}`, loading: "Loading…",
    costFailed: "Couldn't read today's cost; trying again.",
    working: "Working now", noBots: "No bots working", attention: "Needs you", nothing: "Nothing needs you",
  },
  {
    summary: "Ringkasan", budget: "Anggaran", today: (spent) => `Perkiraan hari ini ${spent}`, budgetUsed: "Anggaran terpakai hari ini", budgetSettings: "Pengaturan Budget",
    live: (seconds) => `Langsung · tiap ${seconds} dtk`, paused: "Pembaruan langsung terhenti", running: "Manager yang berjalan", costToday: "Biaya hari ini", est: (usd) => `perkiraan ${usd}`, loading: "Memuat…",
    costFailed: "Biaya hari ini belum bisa dibaca; dicoba lagi.",
    working: "Sedang bekerja", noBots: "Tidak ada bot yang bekerja", attention: "Menunggu Anda", nothing: "Tidak ada yang menunggu Anda",
  },
);

export const SECTIONS_SAY = words(
  {
    runningEmpty: "No managers are running. Start one with New manager, or run `claude --agent manager` in a project.",
    savedNote: "Not running — send a message or Resume to start. Nothing here uses tokens until then.",
    status: "Status", source: "Source", division: "Division", project: "Project", runningNow: "Running managers", nothingRunning: "Nothing running",
    search: "Search managers", searchRunning: "Search running managers", shown: (shown: number, total: number) => `${shown} of ${total} ${total === 1 ? "manager" : "managers"}`,
    noMatch: "No running managers match these filters", clear: "Clear filters", running: "Running managers", savedTitle: "Saved managers (not running)", saved: "Saved managers",
  },
  {
    runningEmpty: "Belum ada manager yang berjalan. Mulai lewat Manager baru, atau jalankan `claude --agent manager` di sebuah proyek.",
    savedNote: "Tidak berjalan. Kirim pesan atau tekan Lanjutkan untuk memulai. Sebelum itu tidak ada token yang terpakai.",
    status: "Status", source: "Sumber", division: "Division", project: "Proyek", runningNow: "Manager yang berjalan", nothingRunning: "Tidak ada yang berjalan",
    search: "Cari manager", searchRunning: "Cari manager yang berjalan", shown: (shown, total) => `${shown} dari ${total} manager`,
    noMatch: "Tidak ada manager berjalan yang cocok dengan saringan ini", clear: "Hapus saringan", running: "Manager yang berjalan", savedTitle: "Manager tersimpan (tidak berjalan)", saved: "Manager tersimpan",
  },
);

/** The words of one row's sentence (`managerSentence`). */
export const SENTENCE_SAY = words(
  {
    answer: "Waits for your answer", approval: (tool?: string) => (tool ? `Waits for your approval (${tool})` : "Waits for your approval"), since: (what: string, at: string) => `${what} since ${at}`,
    stuck: "Stuck, no progress", stuckFor: (min: number) => `Stuck, no progress for ${min} min`, working: "Working", progress: (done: number, total: number) => `${done} of ${total} done`,
    helpers: (n: number) => `${n} helper${n === 1 ? "" : "s"}`, idle: "Idle", next: (step: string) => `Idle; next is "${step}"`, finished: "Finished",
    debt: (n: number) => `${n} ${n === 1 ? "thing" : "things"} left to settle`, ready: "Ready", cardOpen: "Last card: still open", cardDone: "Last card: done", answerButton: "Answer",
  },
  {
    answer: "Menunggu jawaban Anda", approval: (tool) => (tool ? `Menunggu persetujuan Anda (${tool})` : "Menunggu persetujuan Anda"), since: (what, at) => `${what} sejak ${at}`,
    stuck: "Macet, tidak ada kemajuan", stuckFor: (min) => `Macet, tidak ada kemajuan ${min} mnt`, working: "Bekerja", progress: (done, total) => `${done} dari ${total} selesai`,
    helpers: (n) => `${n} helper`, idle: "Menganggur", next: (step) => `Menganggur; berikutnya "${step}"`, finished: "Selesai",
    debt: (n) => `${n} hal belum dibereskan`, ready: "Siap", cardOpen: "Kartu terakhir: masih terbuka", cardDone: "Kartu terakhir: selesai", answerButton: "Jawab",
  },
);

export const LIST_SAY = words(
  {
    workingFor: (name: string) => `Working for ${name}`, openChatWith: (name: string) => `Open chat with ${name}`, openChat: "Open chat", peekAt: (name: string) => `Peek at ${name}`, peek: "Peek",
    manager: "Manager", division: "Division", status: "What is happening", helpers: "Helpers", cost: "Cost", lastActivity: "Last activity", source: "Source", actions: "Actions",
  },
  {
    workingFor: (name) => `Bekerja untuk ${name}`, openChatWith: (name) => `Buka chat dengan ${name}`, openChat: "Buka chat", peekAt: (name) => `Intip ${name}`, peek: "Intip",
    manager: "Manager", division: "Division", status: "Yang terjadi", helpers: "Helper", cost: "Biaya", lastActivity: "Aktivitas terakhir", source: "Sumber", actions: "Tindakan",
  },
);

