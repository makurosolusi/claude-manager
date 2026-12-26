import { words } from "../../lang/lang.ts";
import { IDLE_UNITS, PROC_REASONS, PROTECT_REASONS, suggestReason, zombieReason, type IdleUnit } from "../../machine/reasons.ts";
import { fmtFixed } from "./format.ts";

const REASONS_EN = { ...PROC_REASONS, ...PROTECT_REASONS };
const REASONS = words(
  { ...REASONS_EN, zombie: (ppid: string) => `already exited; its parent pid ${ppid} must reap it` },
  {
    detached: "Bukan dijalankan oleh claude-manager. Kalau ini job terjadwal Anda, jangan dihentikan.",
    dashboardLeftover: "dashboard yang induknya sudah tidak ada",
    dashboard: "dashboard yang dijalankan dari terminal yang masih hidup; hentikan dari sana",
    chromeInUse: "Chrome tanpa jendela yang induknya masih jalan atau tidak terlihat; hentikan induknya saja",
    qaBrowser: "browser QA dengan profil sementara yang ditinggalkan test atau agent",
    chromeLeft: "Chrome tanpa jendela yang ditinggalkan test atau agent",
    bunOrphan: "process bun dari checkout ini yang induknya sudah tidak ada",
    manager: "manager yang masih hidup; hentikan dari halamannya",
    managerLeftover: "catatan managernya sudah selesai atau host sedang mati",
    managerChild: "dijalankan oleh host atau manager; hentikan managernya saja",
    hasTerminal: "punya terminal: salah satu session Anda",
    liveApp: "dijalankan aplikasi yang masih hidup (terminal, IDE, desktop): salah satu session Anda",
    unseenParent: "induknya tidak terlihat, jadi dianggap milik Anda",
    self: "dashboard ini atau process yang menjalankannya",
    host: "host yang sedang berjalan (host.pid)",
    mcpOrphan: "server MCP yang managernya sudah tidak ada",
    mcp: "server MCP dari claude yang sedang berjalan",
    strayUnnamed: "host.pid hilang atau basi, jadi ini mungkin host yang sedang berjalan",
    strayAttached: "host yang dijalankan dari process yang masih hidup; hentikan dari sana",
    strayBusy: "host yang masih punya process anak; mungkin ini host yang dipakai",
    stray: "host yang tidak disebut host.pid, tanpa induk atau anak",
    background: "aplikasi menu bar atau latar belakang",
    macos: "bagian dari macOS",
    desktop: "bagian dari desktop atau terminal",
    unreadable: "process aplikasinya tidak bisa dibaca",
    remoteAccess: "akses remote ke Mac ini",
    remoteOrVpn: "menjalankan akses remote atau VPN",
    claudeCode: "menjalankan Claude Code",
    claudeManager: "menjalankan claude-manager",
    claudeApp: "aplikasi Claude",
    terminalSession: "ada session terminal yang terbuka",
    inFront: "sedang di depan layar",
    zombie: (ppid) => `sudah selesai; induknya (pid ${ppid}) yang harus membersihkan`,
  },
);
const ZOMBIE_PID = /parent pid (\d+) /;

/** A reason the server sent (src/machine/reasons.ts) in the language in use; any other text is shown as it came. */
export function reasonText(reason: string): string {
  const t = REASONS();
  const ppid = ZOMBIE_PID.exec(reason)?.[1];
  if (ppid && reason === zombieReason(Number(ppid))) return t.zombie(ppid);
  const key = (Object.keys(REASONS_EN) as (keyof typeof REASONS_EN)[]).find((k) => REASONS_EN[k] === reason);
  return key ? t[key] : reason;
}

const SUGGEST = words(
  { why: suggestReason, units: IDLE_UNITS as Record<keyof typeof IDLE_UNITS, string> },
  { why: (name, size, idle) => `${name} · ${size} · tidak dipakai selama ${idle}`, units: { min: "mnt", hour: "jam", day: "hari" } },
);
const SUGGEST_WHY = new RegExp(`^${suggestReason("([\\s\\S]*)", "([\\d.]+) (GB|MB)", `(\\d+) (${Object.values(IDLE_UNITS).join("|")})`)}$`);

/** The reason an app is suggested for closing, in the language in use; any other text is shown as it came. */
export function suggestText(why: string): string {
  const found = SUGGEST_WHY.exec(why);
  if (!found) return why;
  const [, name, size, sizeUnit, idle, unit] = found as unknown as [string, string, string, string, string, IdleUnit];
  const key = (Object.keys(IDLE_UNITS) as (keyof typeof IDLE_UNITS)[]).find((k) => IDLE_UNITS[k] === unit)!;
  const t = SUGGEST();
  return t.why(name, `${fmtFixed(Number(size), sizeUnit === "GB" ? 1 : 0)} ${sizeUnit}`, `${idle} ${t.units[key]}`);
}

/** The words of `#/machine`. Other text the server sends (process labels, scan notes, refusals) is shown as it came. */
export const MACHINE_SAY = words(
  {
    subtitle: "What Claude Code and claude-manager use on this computer. Cleanups go to a trash you can restore for 7 days.",
    readOnly: "Read-only dashboard: nothing here can be changed.",
    stop: "Stop", stopProcess: "Stop process", stopQuestion: (label: string) => `Stop ${label}?`, stopPid: (pid: number) => `Stop process ${pid}?`,
    stopAllQuestion: "Stop all leftovers?", ok: "OK", scanStarted: "Scan started.",
    emptyTrashQuestion: "Empty the trash?", deleteBatchQuestion: "Delete this batch?", emptyTrash: "Empty trash", deleteBatch: "Delete batch",
    trashEmptied: "Trash emptied.", emptyImagesQuestion: "Empty the deleted images?",
    what: { system: "system load", processes: "processes", apps: "apps", usage: "disk use", trash: "trash", storage: "chat images" },
    // processes
    processes: "Processes", process: "Process", cpu: "CPU", memory: "Memory", uptime: "Uptime", up: (age: string) => `up ${age}`, action: "Action",
    caption: "Processes, grouped; CPU, memory and uptime can be sorted",
    winTitle: "Not supported on Windows", winLine: "Listing processes isn't supported on Windows yet. Disk use, cleanup and the trash below still work.",
    nothing: "Nothing running", nothingLine: "No Claude Code or claude-manager processes are running. Start a session and it shows here.",
    managers: "Managers", managersHint: " · and the helpers they started", noManager: "Not tied to one manager",
    cmHint: " · host, dashboards, MCP", sessions: "Protected: your terminal sessions", sessionsHint: " · never stopped here in bulk",
    sessionsWhy: "Sessions you opened yourself are stopped one at a time, after you read the command",
    leftovers: "Leftovers", zombies: "Zombies", zombiesHint: " · already exited; their parent must reap them",
    // system
    pressure: { normal: "Normal", warning: "Warning", critical: "Critical", unknown: "Unknown" },
    pressureLine: (label: string) => `Memory pressure: ${label}`,
    free: (free: string, total: string) => `${free} free of ${total}`, diskUsed: (mount: string) => `Disk used ${mount}`,
    now: "Now", available: (avail: string, total: string) => `${avail} available of ${total}`, ramUsed: "RAM used",
    swapOf: (used: string, total: string) => `${used} of ${total}`, load: (cpus: number) => `Load 1/5/15 · ${cpus} cores`,
    freeSpace: "Free disk space", missing: (errors: string) => `Some readings are missing: ${errors}`,
    // disk use
    byProject: (n: number) => `By project (${n})`, project: "Project", size: "Size", sessionsHead: "Sessions", newest: "Newest",
    scanning: "Scanning…", scanned: (when: string) => `Scanned ${when}`, notScanned: "Not scanned yet", disk: "Disk use", rescan: "Rescan",
    scanFailed: (why: string) => `Scan failed: ${why}`, unknownError: "unknown error", partialResult: (why: string) => `Partial result: ${why}`,
    nothingMeasured: "Nothing measured yet.", copyCache: "Copy cache cleanup commands", partial: " · partial", files: (n: string) => `${n} files`,
    cleanUp: "Clean up", total: (bytes: string) => `Total ${bytes}`,
    // trash
    trash: "Trash", trashIsEmpty: "Trash is empty.", trashConfirm: (bytes: string) => `Permanently delete ${bytes} from the trash? This can't be undone.`,
    batchSize: (n: string, bytes: string) => `${n} items · ${bytes}`, attention: "needs you",
    moved: (when: string, days: number) => `Moved ${when} · deleted in ${days} days`, restore: "Restore", empty: "Empty",
    freedWhen: "Space is freed when a batch expires, or at once with Empty.",
    // cleanup dialog
    itemText: {
      transcripts: "Old Claude Code transcripts, with their helper and tool output. Project memory is never touched.",
      "file-history": "Old file checkpoint snapshots.",
      "shell-snapshots": "Shell snapshots left behind by crashed sessions.",
      "debug-logs": "Debug logs older than a day.",
      "legacy-dirs": "Folders Claude Code no longer writes (todos, statsig, logs, image cache).",
      plans: "Old plan files.",
      "paste-cache": "Old large pastes.",
      "session-env": "Old session metadata.",
      "plugin-orphans": "Superseded plugin versions that no running session loaded.",
      "vault-forgotten": "Vault copies of sessions that are no longer managers.",
      "cm-leftovers": "Leftover temp files from crashed claude-manager writes.",
    },
    itemLabel: {
      transcripts: "Transcripts", "file-history": "File history", "shell-snapshots": "Shell snapshots", "debug-logs": "Debug logs", "legacy-dirs": "Legacy folders",
      plans: "Plans", "paste-cache": "Paste cache", "session-env": "Session metadata", "plugin-orphans": "Superseded plugin versions",
      "vault-forgotten": "Session vault", "cm-leftovers": "Crashed writes and corrupt state", "browser-profiles": "Browser profiles",
    },
    keepUntil: (date: string) => `Claude Code would keep these until ${date}.`,
    olderThan: "Older than", days: (n: number) => `${n} days`, ccPeriod: "Claude Code's cleanupPeriodDays", checking: "Checking…",
    items: "items", partialPreview: (why: string) => `Partial preview: ${why}.`, kept: (n: string) => `${n} active or recent sessions are kept.`,
    cancel: "Cancel", working: "Working…", moveToTrash: "Move to trash",
    // stop texts and results
    detached: "Not started by claude-manager. If it's a scheduled job of yours, don't stop it.",
    killTail: "It gets SIGTERM, then SIGKILL after 3 s. Unsaved work in it is lost. This can't be undone.",
    stopOne: (label: string, pid: number, mem: string, up: string) => `Stop ${label} (pid ${pid}, ${mem}, up ${up})?`,
    stopAll: (n: number, mem: string) => `Stop all leftovers (${n} · ${mem})`,
    stopAllAsk: (n: number, mem: string) => `Stop ${n} leftover process${n === 1 ? "" : "es"} (${mem})?`,
    stopLook: (pid: number, command: string, started: string) => `Stop process ${pid}? Command: ${command}. Started ${started} UTC.`,
    stopped: (n: number) => `Stopped ${n} process${n === 1 ? "" : "es"}.`, gone: (n: number) => `${n} ${n === 1 ? "was" : "were"} already gone.`,
    refused: (list: string) => `Refused: ${list}`,
    trashNote: "Moved to trash. Space is freed when the trash empties in 7 days, or now with Empty trash.",
    nothingToClean: "Nothing to clean up with this setting.",
    expired: "That preview expired, so it was checked again. Review the new numbers, then confirm.",
    cleaned: (n: number, bytes: string) => `Cleaned up ${n} item${n === 1 ? "" : "s"} (${bytes}).`,
    skipped: (list: string) => ` Skipped: ${list}.`, partialRun: (why: string) => ` Partial run: ${why}.`,
    nothingToRestore: "Nothing to restore.", itemCount: (n: number) => `${n} item${n === 1 ? "" : "s"}`,
    restored: (items: string) => `Restored ${items}.`, keptWhy: (why: string) => `kept in the trash (${why})`,
    nothingRestored: (items: string, why: string) => `Nothing restored: ${items} ${why}.`,
    restoredKept: (done: string, items: string, why: string) => `Restored ${done}; ${items} ${why}.`,
    // apps
    suggested: "Suggested", didntQuit: "Didn't quit", show: "Show", quit: "Quit", forceQuit: "Force quit",
    showName: (name: string) => `Show ${name}`, quitName: (name: string) => `Quit ${name}`, forceName: (name: string) => `Force quit ${name}`,
    apps: "Apps using memory", notYet: "Not supported yet", room: (bytes: string, cap: number) => `${bytes} available, room for ${cap} helper${cap === 1 ? "" : "s"}.`,
    watching: " Watching which app you use, so suggestions start in about 15 minutes.", readHigh: " Sizes may read high.", nothingToClose: "Nothing to close right now.",
    appsUnsupported: "Finding apps to close isn't supported on this system yet. It works on macOS.",
    appsNote: "Show brings an app forward so you can save and quit it yourself. Quit stops it now: unsaved work may be lost.",
    quitWarning: "Quit stops the app at once. If it doesn't save on its own, unsaved work is lost. Use Show first to save it yourself.",
    forceWarning: "This app ignored the quit. Force quit ends it immediately and unsaved work is lost.",
    roomMore: (n: number, from: number, to: number) => `room for ${n} more helper${n === 1 ? "" : "s"} (${from} → ${to})`,
    noRoom: "not enough for another helper yet", frees: (bytes: string, room: string) => `Closing it frees about ${bytes}, ${room}.`,
    protectedBy: (why: string) => `Protected: ${why}.`, notTracked: "Not tracked yet.",
    appLine: (procs: number, cpu: string) => `${procs} process${procs === 1 ? "" : "es"} · ${cpu}% CPU`,
  },
  {
    subtitle: "Yang dipakai Claude Code dan claude-manager di komputer ini. Hasil bersih-bersih masuk Trash dan bisa Anda pulihkan selama 7 hari.",
    readOnly: "Dashboard ini hanya untuk dibaca: tidak ada yang bisa diubah di sini.",
    stop: "Hentikan", stopProcess: "Hentikan process", stopQuestion: (label) => `Hentikan ${label}?`, stopPid: (pid) => `Hentikan process ${pid}?`,
    stopAllQuestion: "Hentikan semua process sisa?", ok: "OK", scanStarted: "Pemindaian dimulai.",
    emptyTrashQuestion: "Kosongkan Trash?", deleteBatchQuestion: "Hapus kelompok ini?", emptyTrash: "Kosongkan Trash", deleteBatch: "Hapus kelompok",
    trashEmptied: "Trash sudah dikosongkan.", emptyImagesQuestion: "Kosongkan gambar yang dihapus?",
    what: { system: "beban sistem", processes: "list process", apps: "list aplikasi", usage: "pemakaian disk", trash: "Trash", storage: "gambar chat" },
    processes: "Process", process: "Process", cpu: "CPU", memory: "RAM", uptime: "Lama jalan", up: (age) => `jalan ${age}`, action: "Tindakan",
    caption: "Process per kelompok; CPU, RAM, dan lama jalan bisa diurutkan",
    winTitle: "Belum didukung di Windows", winLine: "List process belum didukung di Windows. Pemakaian disk, bersih-bersih, dan Trash di bawah tetap bisa dipakai.",
    nothing: "Tidak ada yang berjalan", nothingLine: "Belum ada process Claude Code atau claude-manager. Mulai satu session, nanti muncul di sini.",
    managers: "Manager", managersHint: " · beserta helper yang mereka jalankan", noManager: "Tidak terikat pada satu manager",
    cmHint: " · host, dashboard, MCP", sessions: "Dilindungi: session terminal Anda", sessionsHint: " · tidak pernah dihentikan sekaligus di sini",
    sessionsWhy: "Session yang Anda buka sendiri dihentikan satu per satu, setelah Anda membaca perintahnya",
    leftovers: "Process sisa", zombies: "Zombie", zombiesHint: " · sudah selesai; induknya yang harus membersihkan",
    pressure: { normal: "Normal", warning: "Waspada", critical: "Kritis", unknown: "Tidak diketahui" },
    pressureLine: (label) => `Tekanan RAM: ${label}`,
    free: (free, total) => `${free} kosong dari ${total}`, diskUsed: (mount) => `Disk terpakai ${mount}`,
    now: "Saat ini", available: (avail, total) => `${avail} tersedia dari ${total}`, ramUsed: "RAM terpakai",
    swapOf: (used, total) => `${used} dari ${total}`, load: (cpus) => `Load 1/5/15 · ${cpus} core`,
    freeSpace: "Ruang disk kosong", missing: (errors) => `Sebagian angka tidak terbaca: ${errors}`,
    byProject: (n) => `Per proyek (${n})`, project: "Proyek", size: "Ukuran", sessionsHead: "Session", newest: "Terbaru",
    scanning: "Memindai…", scanned: (when) => `Dipindai ${when}`, notScanned: "Belum dipindai", disk: "Pemakaian disk", rescan: "Pindai lagi",
    scanFailed: (why) => `Pemindaian gagal: ${why}`, unknownError: "error tidak diketahui", partialResult: (why) => `Hasil belum lengkap: ${why}`,
    nothingMeasured: "Belum ada yang diukur.", copyCache: "Salin perintah pembersih cache", partial: " · belum lengkap", files: (n) => `${n} file`,
    cleanUp: "Bersihkan", total: (bytes) => `Total ${bytes}`,
    trash: "Trash", trashIsEmpty: "Trash kosong.", trashConfirm: (bytes) => `Hapus permanen ${bytes} dari Trash? Ini tidak bisa dibatalkan.`,
    batchSize: (n, bytes) => `${n} item · ${bytes}`, attention: "perlu diperiksa",
    moved: (when, days) => `Dipindahkan ${when} · dihapus ${days} hari lagi`, restore: "Pulihkan", empty: "Kosongkan",
    freedWhen: "Ruang disk kembali saat kelompoknya kedaluwarsa, atau langsung dengan Kosongkan.",
    itemText: {
      transcripts: "Transcript lama Claude Code, termasuk keluaran helper dan tool. Memory proyek tidak pernah disentuh.",
      "file-history": "Snapshot checkpoint file yang lama.",
      "shell-snapshots": "Snapshot shell yang tertinggal dari session yang crash.",
      "debug-logs": "Log debug yang lebih tua dari sehari.",
      "legacy-dirs": "Folder yang tidak ditulis lagi oleh Claude Code (todos, statsig, logs, image cache).",
      plans: "File rencana yang lama.",
      "paste-cache": "Tempelan besar yang lama.",
      "session-env": "Metadata session yang lama.",
      "plugin-orphans": "Versi plugin lama yang tidak dimuat session mana pun.",
      "vault-forgotten": "Salinan vault dari session yang bukan manager lagi.",
      "cm-leftovers": "File sementara yang tertinggal dari penulisan claude-manager yang crash.",
    },
    itemLabel: {
      transcripts: "Transcript", "file-history": "Riwayat file", "shell-snapshots": "Snapshot shell", "debug-logs": "Log debug", "legacy-dirs": "Folder lama",
      plans: "Rencana", "paste-cache": "Cache tempelan", "session-env": "Metadata session", "plugin-orphans": "Versi plugin lama",
      "vault-forgotten": "Vault session", "cm-leftovers": "Tulisan crash dan state rusak", "browser-profiles": "Profil browser",
    },
    keepUntil: (date) => `Claude Code akan menyimpannya sampai ${date}.`,
    olderThan: "Lebih tua dari", days: (n) => `${n} hari`, ccPeriod: "cleanupPeriodDays milik Claude Code", checking: "Memeriksa…",
    items: "item", partialPreview: (why) => `Preview belum lengkap: ${why}.`, kept: (n) => `${n} session aktif atau baru tetap disimpan.`,
    cancel: "Tidak jadi", working: "Memproses…", moveToTrash: "Pindahkan ke Trash",
    detached: "Bukan dijalankan oleh claude-manager. Kalau ini job terjadwal Anda, jangan dihentikan.",
    killTail: "Process ini diberi SIGTERM, lalu SIGKILL setelah 3 detik. Pekerjaan yang belum disimpan akan hilang. Ini tidak bisa dibatalkan.",
    stopOne: (label, pid, mem, up) => `Hentikan ${label} (pid ${pid}, ${mem}, jalan ${up})?`,
    stopAll: (n, mem) => `Hentikan semua sisa (${n} · ${mem})`,
    stopAllAsk: (n, mem) => `Hentikan ${n} process sisa (${mem})?`,
    stopLook: (pid, command, started) => `Hentikan process ${pid}? Perintah: ${command}. Mulai ${started} UTC.`,
    stopped: (n) => `${n} process dihentikan.`, gone: (n) => `${n} sudah tidak ada.`,
    refused: (list) => `Ditolak: ${list}`,
    trashNote: "Sudah dipindahkan ke Trash. Ruang disk kembali saat Trash dikosongkan 7 hari lagi, atau sekarang dengan Kosongkan Trash.",
    nothingToClean: "Tidak ada yang perlu dibersihkan dengan pilihan ini.",
    expired: "Preview itu sudah kedaluwarsa, jadi diperiksa ulang. Lihat angka barunya, lalu konfirmasi.",
    cleaned: (n, bytes) => `${n} item dibersihkan (${bytes}).`,
    skipped: (list) => ` Dilewati: ${list}.`, partialRun: (why) => ` Belum selesai semua: ${why}.`,
    nothingToRestore: "Tidak ada yang perlu dipulihkan.", itemCount: (n) => `${n} item`,
    restored: (items) => `${items} dipulihkan.`, keptWhy: (why) => `tetap di Trash (${why})`,
    nothingRestored: (items, why) => `Tidak ada yang dipulihkan: ${items} ${why}.`,
    restoredKept: (done, items, why) => `${done} dipulihkan; ${items} ${why}.`,
    suggested: "Disarankan", didntQuit: "Tidak mau keluar", show: "Tampilkan", quit: "Tutup aplikasi", forceQuit: "Tutup paksa",
    showName: (name) => `Tampilkan ${name}`, quitName: (name) => `Tutup aplikasi ${name}`, forceName: (name) => `Tutup paksa ${name}`,
    apps: "Aplikasi pemakai RAM", notYet: "Belum didukung", room: (bytes, cap) => `${bytes} tersedia, cukup untuk ${cap} helper.`,
    watching: " Sedang diamati aplikasi mana yang Anda pakai; saran muncul sekitar 15 menit lagi.", readHigh: " Ukurannya bisa terbaca lebih besar.", nothingToClose: "Sekarang tidak ada yang perlu ditutup.",
    appsUnsupported: "Mencari aplikasi yang bisa ditutup belum didukung di sistem ini. Sudah bisa di macOS.",
    appsNote: "Tampilkan membawa aplikasinya ke depan agar Anda bisa menyimpan dan menutupnya sendiri. Tutup aplikasi langsung menghentikannya: pekerjaan yang belum disimpan bisa hilang.",
    quitWarning: "Tutup aplikasi langsung menghentikannya. Kalau tidak menyimpan sendiri, pekerjaan yang belum disimpan hilang. Pakai Tampilkan dulu untuk menyimpannya.",
    forceWarning: "Aplikasi ini tidak mau tertutup. Tutup paksa mengakhirinya seketika dan pekerjaan yang belum disimpan hilang.",
    roomMore: (n, from, to) => `cukup untuk ${n} helper lagi (${from} → ${to})`,
    noRoom: "belum cukup untuk satu helper lagi", frees: (bytes, room) => `Menutupnya mengosongkan sekitar ${bytes}, ${room}.`,
    protectedBy: (why) => `Dilindungi: ${reasonText(why)}.`, notTracked: "Belum diamati.",
    appLine: (procs, cpu) => `${procs} process · ${cpu.replace(".", ",")}% CPU`,
  },
);
